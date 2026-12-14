// A small OAuth 2.0 authorization server for Lined accounts, so an agent can
// read an API as the person who approved it.
//
//   GET  /.well-known/oauth-authorization-server   RFC 8414 metadata
//   GET  /.well-known/jwks.json                    the signing key, public half
//   POST /oauth/register                           RFC 7591 dynamic registration
//   GET  /oauth/authorize                          consent page (needs a session)
//   POST /oauth/authorize                          approve or deny → code
//   POST /oauth/token                              code + PKCE → bearer token
//
// Only the authorization-code flow exists, and only for public clients with
// PKCE (S256, required). There is no implicit flow, no password grant, no
// client secret and no refresh token: a token lives one hour and a person
// approves each grant in a browser, because only a person can sign in — account
// creation and sign-in sit behind the robot gate.
//
// What a token can do: read. `accountId` in server/auth.ts accepts a bearer
// token for GET and HEAD only, so an agent reads as the account it was granted,
// and every write stays in the browser session.

import fs from 'node:fs';
import path from 'node:path';
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  sign as signWith,
  verify as verifyWith,
  type KeyObject,
} from 'node:crypto';
import express, { Router, type Request, type Response } from 'express';
import {
  createOAuthClient,
  deleteOAuthCode,
  getOAuthClient,
  isOAuthTokenRevoked,
  oauthClientCount,
  peekOAuthCode,
  putOAuthCode,
  revokeOAuthToken,
} from './db';
import { clientIp, RateLimiter } from './security';
import { siteOrigin } from './api-catalog';

const SCOPE = 'lined.read';
const TOKEN_TTL_S = 60 * 60;
const CODE_TTL_MS = 60_000;
const MAX_CLIENTS = 500;

// ── Signing key ──────────────────────────────────────────────────────────────

type SigningKey = { privateKey: KeyObject; publicKey: KeyObject; kid: string; n: string; e: string };

let signing: SigningKey | undefined;

const keyDir = (): string =>
  process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(process.cwd(), 'data');
const keyFile = (): string => path.join(keyDir(), 'oauth-key.pem');

// One key per install, in the data directory, so a restart does not invalidate
// the tokens an agent already holds. Generated on first use (2048-bit RSA).
function signingKey(): SigningKey {
  if (signing) return signing;
  let pem: string | undefined;
  const file = keyFile();
  try {
    pem = fs.readFileSync(file, 'utf8');
  } catch {
    pem = undefined;
  }
  if (!pem) {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    try {
      fs.mkdirSync(keyDir(), { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, pem, { mode: 0o600 });
    } catch (err) {
      // A read-only data directory only costs stability across restarts.
      console.warn(`[oauth] could not persist ${file}: ${(err as Error).message}`);
    }
  }
  const privateKey = createPrivateKey(pem);
  const publicKey = createPublicKey(privateKey);
  const jwk = publicKey.export({ format: 'jwk' }) as { kty: string; n?: string; e?: string };
  const n = jwk.n ?? '';
  const kid = createHash('sha256').update(n).digest('base64url').slice(0, 16);
  signing = { privateKey, publicKey, kid, n, e: jwk.e ?? '' };
  return signing;
}

const b64u = (value: string | Buffer): string =>
  (typeof value === 'string' ? Buffer.from(value, 'utf8') : value).toString('base64url');

export type AccessTokenClaims = {
  iss: string;
  sub: string;
  aud: string;
  scope: string;
  iat: number;
  exp: number;
  // Token id, kept so POST /oauth/revoke can take this one token back.
  jti: string;
};

function signToken(claims: AccessTokenClaims): string {
  const key = signingKey();
  const header = b64u(JSON.stringify({ alg: 'RS256', typ: 'at+jwt', kid: key.kid }));
  const payload = b64u(JSON.stringify(claims));
  const signature = signWith('RSA-SHA256', Buffer.from(`${header}.${payload}`), key.privateKey);
  return `${header}.${payload}.${b64u(signature)}`;
}

// True when the token is ours, unexpired and carries the read scope.
export function verifyAccessToken(token: string, now: number = Date.now()): AccessTokenClaims | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    const header = JSON.parse(Buffer.from(parts[0]!, 'base64url').toString('utf8')) as { alg?: string };
    if (header.alg !== 'RS256') return null;
    const ok = verifyWith(
      'RSA-SHA256',
      Buffer.from(`${parts[0]}.${parts[1]}`),
      signingKey().publicKey,
      Buffer.from(parts[2]!, 'base64url'),
    );
    if (!ok) return null;
    const claims = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8')) as AccessTokenClaims;
    if (!claims.sub || !claims.exp || now >= claims.exp * 1000) return null;
    if (!String(claims.scope ?? '').split(' ').includes(SCOPE)) return null;
    if (claims.jti && isOAuthTokenRevoked(claims.jti)) return null;
    return claims;
  } catch {
    return null;
  }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

const escape = (value: string): string =>
  value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

const CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/;
const VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;

type AuthorizeParams = {
  responseType: string;
  clientId: string;
  redirectUri: string;
  state: string;
  challenge: string;
  scope: string;
};

function readAuthorizeParams(req: Request): AuthorizeParams | { error: string; description: string } {
  const src = req.method === 'POST' ? ((req.body ?? {}) as Record<string, unknown>) : (req.query as Record<string, unknown>);
  const text = (key: string): string => (typeof src[key] === 'string' ? (src[key] as string) : '');
  const responseType = text('response_type');
  const clientId = text('client_id');
  const redirectUri = text('redirect_uri');
  const state = text('state');
  const challenge = text('code_challenge');
  const method = text('code_challenge_method');
  if (responseType !== 'code') return { error: 'unsupported_response_type', description: 'Only response_type=code.' };
  if (!clientId) return { error: 'invalid_request', description: 'client_id is required.' };
  const client = getOAuthClient(clientId);
  if (!client) return { error: 'invalid_client', description: 'Unknown client_id.' };
  if (!client.redirectUris.includes(redirectUri)) {
    return { error: 'invalid_request', description: 'redirect_uri is not registered for this client.' };
  }
  if (method !== 'S256' || !CHALLENGE_RE.test(challenge)) {
    return { error: 'invalid_request', description: 'PKCE is required: code_challenge with code_challenge_method=S256.' };
  }
  const asked = text('scope').split(/\s+/).filter(Boolean);
  const scope = asked.length && !asked.includes(SCOPE) ? '' : SCOPE;
  return { responseType, clientId, redirectUri, state, challenge, scope };
}

function redirect(res: Response, uri: string, params: Record<string, string>): void {
  const url = new URL(uri);
  for (const [key, value] of Object.entries(params)) if (value) url.searchParams.set(key, value);
  res.setHeader('Cache-Control', 'no-store');
  res.redirect(302, url.toString());
}

const page = (title: string, body: string): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${escape(title)} — Lined</title>
<style>
:root{color-scheme:dark}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0a0a0a;color:#e8e8e8;
font:16px/1.55 ui-sans-serif,system-ui,sans-serif}main{max-width:34rem;padding:2rem}
h1{font-size:1.35rem;margin:0 0 .75rem}code{background:#1b1b1b;padding:.1rem .35rem;border-radius:.25rem}
p{color:#b4b4b4}.row{display:flex;gap:.75rem;margin-top:1.5rem}
button{font:inherit;padding:.6rem 1.2rem;border-radius:.5rem;border:1px solid #333;background:#1b1b1b;color:#e8e8e8;cursor:pointer}
button[value="allow"]{background:#2563eb;border-color:#2563eb;color:#fff}
a{color:#93c5fd}
</style></head><body><main>${body}</main></body></html>`;

// ── Router ───────────────────────────────────────────────────────────────────

export type OAuthDeps = { accountId: (req: Request) => string };

export function createOAuthRouter(deps: OAuthDeps): Router {
  const router = Router();
  // OAuth clients post form-encoded bodies (RFC 6749 §4); a JSON body still
  // works, because the app already parsed it before this router ran.
  router.use(express.urlencoded({ extended: false, limit: '16kb' }));
  const registers = new RateLimiter(10, 60 * 60_000);
  const authorizes = new RateLimiter(30, 60_000);
  const tokens = new RateLimiter(30, 60_000);

  router.get('/.well-known/oauth-authorization-server', (req, res) => {
    const origin = siteOrigin(req);
    res.setHeader('Cache-Control', 'public, max-age=600');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.json({
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/oauth/token`,
      jwks_uri: `${origin}/.well-known/jwks.json`,
      registration_endpoint: `${origin}/oauth/register`,
      scopes_supported: [SCOPE],
      response_types_supported: ['code'],
      response_modes_supported: ['query'],
      grant_types_supported: ['authorization_code'],
      token_endpoint_auth_methods_supported: ['none'],
      code_challenge_methods_supported: ['S256'],
      revocation_endpoint: `${origin}/oauth/revoke`,
      revocation_endpoint_auth_methods_supported: ['none'],
      // Personal Agent Protocol: the domain this issuer speaks for.
      poppy_domains: [new URL(origin).host.replace(/^www\./, '')],
      service_documentation: `${origin}/auth.md`,
      // Agent auth discovery: where the skill and the registration endpoint are.
      agent_auth: {
        skill: `${origin}/auth.md`,
        register_uri: `${origin}/oauth/register`,
        methods: [
          {
            type: 'authorization_code',
            grant_types_supported: ['authorization_code'],
            response_types_supported: ['code'],
            code_challenge_methods_supported: ['S256'],
            token_endpoint_auth_methods_supported: ['none'],
            token_endpoint: `${origin}/oauth/token`,
            scopes_supported: [SCOPE],
          },
        ],
      },
    });
  });

  // RFC 9728: the resource an access token is for. Same origin, same scopes.
  router.get('/.well-known/oauth-protected-resource', (req, res) => {
    const origin = siteOrigin(req);
    res.setHeader('Cache-Control', 'public, max-age=600');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.json({
      resource: origin,
      authorization_servers: [origin],
      scopes_supported: [SCOPE],
      bearer_methods_supported: ['header'],
      resource_documentation: `${origin}/api.md`,
    });
  });

  router.get('/.well-known/jwks.json', (_req, res) => {
    const key = signingKey();
    res.setHeader('Cache-Control', 'public, max-age=600');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.json({ keys: [{ kty: 'RSA', use: 'sig', alg: 'RS256', kid: key.kid, n: key.n, e: key.e }] });
  });

  // RFC 7591 dynamic registration. Public clients only: no secret is issued, and
  // PKCE makes that safe. A cap keeps the table from growing without bound.
  router.post('/oauth/register', (req, res) => {
    if (!registers.allow(clientIp(req))) {
      res.status(429).json({ error: 'temporarily_unavailable', error_description: 'Too many registrations from this address.' });
      return;
    }
    if (oauthClientCount() >= MAX_CLIENTS) {
      res.status(503).json({ error: 'temporarily_unavailable', error_description: 'Too many registered clients.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const uris = Array.isArray(body.redirect_uris)
      ? body.redirect_uris.filter((u): u is string => typeof u === 'string')
      : [];
    // An absolute http(s) URL with no fragment, and a host: exactly what RFC 7591
    // asks of a registration request.
    const valid = [...new Set(uris)].filter((uri) => {
      try {
        const url = new URL(uri);
        return (url.protocol === 'https:' || url.protocol === 'http:') && !!url.host && !url.hash;
      } catch {
        return false;
      }
    });
    if (!valid.length) {
      res.status(400).json({
        error: 'invalid_redirect_uri',
        error_description: 'Send redirect_uris: an absolute http(s) URL, with no fragment.',
      });
      return;
    }
    const name = typeof body.client_name === 'string' && body.client_name.trim() ? body.client_name.trim().slice(0, 80) : 'Agent';
    const clientId = `lined-${randomBytes(12).toString('hex')}`;
    createOAuthClient({ clientId, name, redirectUris: valid.slice(0, 5), createdAt: Date.now() });
    res.status(201).json({
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      client_name: name,
      redirect_uris: valid.slice(0, 5),
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code'],
      response_types: ['code'],
    });
  });

  // The consent page. A person must already be signed in: this endpoint never
  // creates an account or a session.
  router.get('/oauth/authorize', (req, res) => {
    if (!authorizes.allow(clientIp(req))) {
      res.status(429).type('html').send(page('Slow down', '<h1>Too many requests</h1><p>Try again in a minute.</p>'));
      return;
    }
    const params = readAuthorizeParams(req);
    const origin = siteOrigin(req);
    if ('error' in params) {
      res
        .status(400)
        .type('html')
        .send(page('Request refused', `<h1>Request refused</h1><p>${escape(params.description)}</p><p><code>${escape(params.error)}</code></p>`));
      return;
    }
    const account = deps.accountId(req);
    if (!account) {
      res
        .status(401)
        .type('html')
        .send(
          page(
            'Sign in first',
            `<h1>Sign in first</h1><p>An agent asks to read your Lined account. Sign in on the site, then open this link again.</p>
             <p><a href="${escape(origin)}/">Go to Lined</a> · <a href="${escape(origin)}/auth.md">What this means</a></p>`,
          ),
        );
      return;
    }
    const client = getOAuthClient(params.clientId)!;
    const fields = Object.entries({
      response_type: params.responseType,
      client_id: params.clientId,
      redirect_uri: params.redirectUri,
      state: params.state,
      code_challenge: params.challenge,
      code_challenge_method: 'S256',
      scope: params.scope,
    })
      .filter(([, value]) => value)
      .map(([key, value]) => `<input type="hidden" name="${key}" value="${escape(value)}">`)
      .join('');
    res.setHeader('Cache-Control', 'no-store');
    res.type('html').send(
      page(
        'Allow access',
        `<h1>Allow ${escape(client.name)} to read your Lined account?</h1>
         <p>The agent will see what you see as a signed-in player: your stats, profile and the pages you can read.
            It will <strong>not</strong> be able to change anything, spend credits or post as you.</p>
         <p>It returns to <code>${escape(params.redirectUri)}</code> when you decide.</p>
         <form method="post" action="/oauth/authorize">${fields}
           <div class="row"><button name="decision" value="allow" type="submit">Allow</button>
           <button name="decision" value="deny" type="submit">Deny</button></div>
         </form>`,
      ),
    );
  });

  router.post('/oauth/authorize', (req, res) => {
    if (!authorizes.allow(clientIp(req))) {
      res.status(429).type('html').send(page('Slow down', '<h1>Too many requests</h1><p>Try again in a minute.</p>'));
      return;
    }
    const params = readAuthorizeParams(req);
    if ('error' in params) {
      res.status(400).type('html').send(page('Request refused', `<h1>Request refused</h1><p>${escape(params.description)}</p>`));
      return;
    }
    const account = deps.accountId(req);
    if (!account) {
      res.status(401).type('html').send(page('Sign in first', '<h1>Sign in first</h1><p>Your session expired. Open this link again.</p>'));
      return;
    }
    const decision = typeof (req.body as Record<string, unknown>)?.decision === 'string' ? String((req.body as Record<string, unknown>).decision) : '';
    if (decision !== 'allow') {
      redirect(res, params.redirectUri, { error: 'access_denied', state: params.state });
      return;
    }
    const code = randomBytes(32).toString('base64url');
    putOAuthCode({
      codeHash: sha256(code),
      clientId: params.clientId,
      userId: account,
      redirectUri: params.redirectUri,
      scope: params.scope,
      challenge: params.challenge,
      expiresAt: Date.now() + CODE_TTL_MS,
    });
    redirect(res, params.redirectUri, { code, state: params.state });
  });

  router.post('/oauth/token', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!tokens.allow(clientIp(req))) {
      res.status(429).json({ error: 'slow_down', error_description: 'Too many token requests.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const field = (key: string): string => (typeof body[key] === 'string' ? (body[key] as string) : '');
    if (field('grant_type') !== 'authorization_code') {
      res.status(400).json({ error: 'unsupported_grant_type', error_description: 'Only authorization_code.' });
      return;
    }
    const code = field('code');
    const verifier = field('code_verifier');
    if (!code || !VERIFIER_RE.test(verifier)) {
      res.status(400).json({ error: 'invalid_request', error_description: 'code and a 43-128 character code_verifier are required.' });
      return;
    }
    const codeHash = sha256(code);
    // Peek first: a mistyped verifier must not spend the code, so a retry with
    // the right one still works. The delete after the checks is what makes the
    // code single-use.
    const record = peekOAuthCode(codeHash, Date.now());
    if (!record) {
      res.status(400).json({ error: 'invalid_grant', error_description: 'Unknown, used or expired code.' });
      return;
    }
    if (field('client_id') && field('client_id') !== record.clientId) {
      res.status(400).json({ error: 'invalid_grant', error_description: 'The code belongs to another client.' });
      return;
    }
    if (field('redirect_uri') && field('redirect_uri') !== record.redirectUri) {
      res.status(400).json({ error: 'invalid_grant', error_description: 'redirect_uri does not match the code.' });
      return;
    }
    const expected = createHash('sha256').update(verifier).digest('base64url');
    if (expected !== record.challenge) {
      res.status(400).json({ error: 'invalid_grant', error_description: 'PKCE verification failed.' });
      return;
    }
    if (!deleteOAuthCode(codeHash)) {
      res.status(400).json({ error: 'invalid_grant', error_description: 'The code was already redeemed.' });
      return;
    }
    const now = Math.floor(Date.now() / 1000);
    const accessToken = signToken({
      iss: siteOrigin(req),
      sub: record.userId,
      aud: record.clientId,
      scope: record.scope,
      iat: now,
      exp: now + TOKEN_TTL_S,
      jti: randomBytes(12).toString('base64url'),
    });
    res.json({
      access_token: accessToken,
      token_type: 'Bearer',
      expires_in: TOKEN_TTL_S,
      scope: record.scope,
    });
  });

  // RFC 7009. The token is stateless, so revocation records its jti until the
  // token would have expired, and verifyAccessToken refuses that jti from then
  // on. An unknown or malformed token still answers 200: the caller learns
  // nothing about which tokens exist.
  router.post('/oauth/revoke', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!tokens.allow(clientIp(req))) {
      res.status(429).json({ error: 'slow_down', error_description: 'Too many requests.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const token = typeof body.token === 'string' ? body.token : '';
    if (token) {
      const claims = verifyAccessToken(token);
      if (claims?.jti) revokeOAuthToken(claims.jti, claims.exp * 1000);
    }
    res.status(200).json({ ok: true });
  });

  return router;
}
