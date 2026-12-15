// Agent discovery: the API catalog of RFC 9727 and the OpenAPI document it
// points at.
//
//   GET /.well-known/api-catalog   application/linkset+json
//   GET /openapi.json              application/vnd.oai.openapi+json;version=3.1
//
// The catalog is a linkset: one entry per API, each with an `anchor` (the API's
// base URL) and the relations a crawler looks for — `service-desc` for the
// machine description, `service-doc` for the human one, `status` for health.
//
// The API has one base URL, whatever the deployment: `/api` on the site. In the
// split stack some of those routes answer on a sibling host (leaderboards on
// player.lined.win, replays on replays.lined.win); the OpenAPI document lists
// them as extra servers, and the anchor stays the site's `/api`, which is where
// a person starts.

import { Router, type Request, type RequestHandler } from 'express';

// LINED_WEB_ORIGINS is the stack's public page origin; the first entry is the
// site. Without it (single container), the origin the request arrived on is
// right, so the document is built per request from the forwarded scheme/host.
export function siteOrigin(req: Request): string {
  const configured = (process.env.LINED_WEB_ORIGINS ?? '').split(',')[0]?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  const proto = String(req.headers['x-forwarded-proto'] ?? req.protocol).split(',')[0]!.trim();
  const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '').split(',')[0]!.trim();
  return `${proto === 'http' ? 'http' : 'https'}://${host || 'lined.win'}`;
}

const OPENAPI_TYPE = 'application/vnd.oai.openapi+json;version=3.1';

// The public surface: what an agent can call without a session, plus the four
// calls that make one. Every path is listed once, with the host it answers on.
function openapi(origin: string): Record<string, unknown> {
  const site = origin;
  const player = (process.env.LINED_PLAYER_ORIGIN ?? '').trim().replace(/\/+$/, '') || site;
  const auth = (process.env.LINED_AUTH_ORIGIN ?? '').trim().replace(/\/+$/, '') || site;
  const replays = (process.env.LINED_REPLAYS_ORIGIN ?? '').trim().replace(/\/+$/, '') || site;
  const json = { 'application/json': { schema: { type: 'object' } } };
  return {
    openapi: '3.1.0',
    info: {
      title: 'Lined API',
      version: '1.0.0',
      summary: 'Public reads, and the four calls that create or use a Lined session.',
      description:
        'Lined is a browser FPS. Reads are public. A session is the igsession cookie ' +
        'set by the auth service; see ' + origin + '/api.md. Writes from a browser ' +
        'must send an Origin header that matches a page origin of the stack.',
      contact: { url: origin + '/support' },
      license: { name: 'See the repository' },
    },
    servers: [
      { url: site, description: 'Site: health, live count' },
      { url: player, description: 'Player: leaderboard, stats, profile' },
      { url: auth, description: 'Auth: register, sign in, session' },
      { url: replays, description: 'Replays: stored replay data' },
    ],
    paths: {
      '/api/health': {
        get: {
          operationId: 'health',
          summary: 'Liveness and build state',
          tags: ['site'],
          responses: { '200': { description: 'The service is up', content: json } },
        },
      },
      '/api/live': {
        get: {
          operationId: 'live',
          summary: 'Players online now',
          tags: ['site'],
          responses: { '200': { description: 'Live counts', content: json } },
        },
      },
      '/api/leaderboard': {
        get: {
          operationId: 'leaderboard',
          summary: 'Top players, optionally pinned to the caller',
          tags: ['player'],
          parameters: [
            { name: 'sort', in: 'query', schema: { type: 'string', enum: ['kills', 'wins', 'accuracy'] } },
            { name: 'window', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } },
          ],
          responses: { '200': { description: 'A leaderboard page', content: json } },
        },
      },
      '/api/replays/{id}': {
        get: {
          operationId: 'replay',
          summary: 'One shared replay',
          tags: ['replays'],
          parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
          responses: {
            '200': { description: 'Replay bytes', content: { 'application/octet-stream': {} } },
            '404': { description: 'No such replay' },
          },
        },
      },
      '/api/auth/me': {
        get: {
          operationId: 'sessionAccount',
          summary: 'The account behind the igsession cookie, or null',
          tags: ['auth'],
          responses: { '200': { description: 'The current account', content: json } },
        },
      },
      '/api/auth/register': {
        post: {
          operationId: 'register',
          summary: 'Create an account (needs a robot ticket, so a browser)',
          tags: ['auth'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['username', 'password', 'robot'],
                  properties: {
                    username: { type: 'string', pattern: '^[a-zA-Z0-9_]{3,20}$' },
                    password: { type: 'string', minLength: 6, maxLength: 200 },
                    email: { type: 'string', format: 'email' },
                    robot: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'The new account, and the session cookie', content: json },
            '400': { description: 'A bad field, or a missing robot ticket', content: json },
            '409': { description: 'The username is taken', content: json },
            '429': { description: 'Too many attempts', content: json },
          },
        },
      },
      '/api/auth/login': {
        post: {
          operationId: 'login',
          summary: 'Sign in, or start the second factor',
          tags: ['auth'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['username', 'password', 'robot'],
                  properties: {
                    username: { type: 'string' },
                    password: { type: 'string' },
                    robot: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: {
            '200': { description: 'The account and a session cookie, or {twoFactor, ticket}', content: json },
            '401': { description: 'Wrong username or password', content: json },
            '429': { description: 'Too many attempts', content: json },
          },
        },
      },
      '/api/auth/logout': {
        post: {
          operationId: 'logout',
          summary: 'Revoke the session in the cookie',
          tags: ['auth'],
          responses: { '200': { description: 'The session is gone', content: json } },
        },
      },
    },
    components: {
      securitySchemes: {
        session: { type: 'apiKey', in: 'cookie', name: 'igsession' },
      },
    },
  };
}

// Every page response carries the discovery links (RFC 8288, and RFC 9727 §3):
// the catalog itself, the OpenAPI document, the human API page, and the agent
// auth page. Relative references resolve against the page URL, so no deployment
// setting is needed. Assets (a path with a file extension) stay untouched.
const DISCOVERY_LINKS = [
  '</.well-known/api-catalog>; rel="api-catalog"',
  `</openapi.json>; rel="service-desc"; type="${OPENAPI_TYPE}"`,
  '</api.md>; rel="service-doc"; type="text/markdown"',
  '</auth.md>; rel="describedby"; type="text/markdown"',
].join(', ');

export const discoveryLinkHeaders: RequestHandler = (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const last = req.path.split('/').pop() ?? '';
  if (last.includes('.')) return next();
  res.setHeader('Link', DISCOVERY_LINKS);
  next();
};

export const apiCatalogRouter = Router();

apiCatalogRouter.get('/.well-known/api-catalog', (req, res) => {
  const origin = siteOrigin(req);
  res.setHeader('Content-Type', 'application/linkset+json; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.json({
    linkset: [
      {
        anchor: `${origin}/api`,
        'service-desc': [{ href: `${origin}/openapi.json`, type: OPENAPI_TYPE }],
        'service-doc': [{ href: `${origin}/api.md`, type: 'text/markdown' }],
        status: [{ href: `${origin}/api/health`, type: 'application/json' }],
      },
    ],
  });
});

apiCatalogRouter.get('/openapi.json', (req, res) => {
  // `send` with a string, not `json`: the advertised media type keeps its own
  // parameters instead of gaining a charset Express would insert.
  res.setHeader('Content-Type', OPENAPI_TYPE);
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.send(JSON.stringify(openapi(siteOrigin(req)), null, 2));
});
