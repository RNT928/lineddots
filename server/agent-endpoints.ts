// Agent discovery documents, and the two small JSON-RPC endpoints they point at.
//
//   GET  /.well-known/mcp/server-card.json        MCP Server Card (SEP-1649)
//   POST /mcp                                     MCP over Streamable HTTP
//   GET  /.well-known/agent-card.json             A2A Agent Card
//   POST /a2a                                     A2A JSON-RPC (message/send)
//   GET  /.well-known/agent-skills/index.json     skills discovery index (v0.2.0)
//   GET  /agent-skills/<name>/SKILL.md            the skills themselves
//   GET  /.well-known/ai-catalog.json             ARD manifest
//
// The tools behind MCP and A2A are read-only queries of the same store the
// public API reads: a leaderboard, recent matches, and a short description of
// the site. Nothing here writes, and nothing needs a session.

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Router, type Request, type Response } from 'express';
import { getLeaderboard, getRecentMatches } from './db';
import { siteOrigin } from './api-catalog';
import { clientIp, RateLimiter } from './security';

const SERVER_NAME = 'lined';
const SERVER_VERSION = '1.0.0';

// ── Tools ────────────────────────────────────────────────────────────────────

type Tool = {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (args: Record<string, unknown>) => unknown;
};

const SORTS = ['kills', 'wins', 'accuracy'] as const;
const WINDOWS = ['all', 'daily', 'weekly'] as const;

const tools: Tool[] = [
  {
    name: 'get_leaderboard',
    title: 'Lined leaderboard',
    description:
      'Top Lined players for one sort order and time window. Each row has the name, ' +
      'the score for that sort, and games played.',
    inputSchema: {
      type: 'object',
      properties: {
        sort: { type: 'string', enum: [...SORTS], description: 'What to rank by. Default kills.' },
        window: { type: 'string', enum: [...WINDOWS], description: 'all, daily or weekly. Default all.' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Rows to return. Default 10.' },
      },
      additionalProperties: false,
    },
    run: (args) => {
      const sort = SORTS.includes(args.sort as (typeof SORTS)[number]) ? (args.sort as (typeof SORTS)[number]) : 'kills';
      const window = WINDOWS.includes(args.window as (typeof WINDOWS)[number])
        ? (args.window as (typeof WINDOWS)[number])
        : 'all';
      const raw = Number(args.limit ?? 10);
      const limit = Number.isFinite(raw) ? Math.max(1, Math.min(50, Math.floor(raw))) : 10;
      return { sort, window, entries: getLeaderboard({ sort, limit, window }) };
    },
  },
  {
    name: 'get_recent_matches',
    title: 'Recent Lined matches',
    description: 'The most recent finished matches: when, on which map, and the score of each side.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'integer', minimum: 1, maximum: 20, description: 'Rows to return. Default 5.' } },
      additionalProperties: false,
    },
    run: (args) => {
      const raw = Number(args.limit ?? 5);
      const limit = Number.isFinite(raw) ? Math.max(1, Math.min(20, Math.floor(raw))) : 5;
      return { matches: getRecentMatches(limit) };
    },
  },
  {
    name: 'get_site_info',
    title: 'About Lined',
    description: 'What Lined is, where its documents live, and what an agent may do without an account.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    run: () => ({
      name: 'Lined',
      kind: 'browser railgun FPS',
      site: 'https://lineddots.win',
      documents: {
        api: 'https://lineddots.win/api.md',
        openapi: 'https://lineddots.win/openapi.json',
        apiCatalog: 'https://lineddots.win/.well-known/api-catalog',
        agentAuth: 'https://lineddots.win/auth.md',
        oauthMetadata: 'https://lineddots.win/.well-known/oauth-authorization-server',
        robots: 'https://lineddots.win/robots.txt',
      },
      readsWithoutAnAccount: ['pages as Markdown (Accept: text/markdown)', 'health', 'live count', 'leaderboard', 'replays'],
      accountRule:
        'Account creation needs a browser: a press-and-hold and a proof of work gate it. ' +
        'Lined has no OAuth server and no unattended agent registration.',
    }),
  },
];

const toolByName = new Map(tools.map((tool) => [tool.name, tool]));

function text(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

// ── Agent skills ─────────────────────────────────────────────────────────────

type Skill = { name: string; description: string; markdown: string };

const skills: Skill[] = [
  {
    name: 'lined-site-guide',
    description: 'How to read the Lined site and its public API as an agent, and what needs a person.',
    markdown: `# Lined site guide

Lined is a browser railgun FPS at <https://lineddots.win>. Read this before you crawl it.

## Read pages as Markdown

Send \`Accept: text/markdown\` to any page URL. The answer is Markdown with a
small frontmatter block, and the response carries \`x-markdown-tokens\` with a
token estimate. Without that header the answer stays HTML.

## Public reads

- \`GET https://lineddots.win/api/health\` — up, and whether the build is present.
- \`GET https://lineddots.win/api/live\` — players online now.
- \`GET https://lineddots.win/api/leaderboard?sort=kills&window=all&limit=10\`
- \`GET https://lineddots.win/api/replays/<id>\` — one shared replay.

None of them needs a cookie or a token.

## What needs a person

Account creation and sign-in sit behind a robot gate: a press-and-hold plus a
proof of work. A plain HTTP client cannot pass it. Do not try to automate
\`POST /api/auth/register\` — ask the person to sign in in a browser.

## Rules the site states

- \`https://lineddots.win/robots.txt\` allows search and disallows \`/admin\` and \`/api/\`,
  and its Content Signals say \`search=yes, ai-input=no, ai-train=no\`.
- \`https://lineddots.win/auth.md\` has the credential rules.

## Limits

\`/api\` allows 120 requests per 10 seconds per address. Cache what you read.
`,
  },
  {
    name: 'lined-leaderboard',
    description: 'Fetch and interpret Lined leaderboards through the public API or the MCP tool.',
    markdown: `# Lined leaderboard

## With HTTP

\`\`\`
GET https://lineddots.win/api/leaderboard?sort=kills&window=all&limit=10
\`\`\`

- \`sort\`: \`kills\`, \`wins\` or \`accuracy\`.
- \`window\`: \`all\`, \`week\` or \`month\`.
- \`limit\`: 1 to 100. Default 10.

The answer is \`{leaderboard, sort, window, count, you}\`. \`you\` is \`null\` for a
caller with no session.

## With MCP

\`POST https://lineddots.win/mcp\` with \`tools/call\`, tool \`get_leaderboard\`, and the
same three arguments. The result carries the same rows as text.

## Reading a row

- \`name\` is the player's in-game name; \`/u/<name>\` is their profile page.
- \`kills\`, \`wins\`, \`accuracy\` are career figures for the chosen window.
- Accuracy only ranks players above a minimum number of shots, so a low-shots
  player with a lucky streak does not top the list.

Say which sort and window you used; a bare "top player" is ambiguous.
`,
  },
];

const skillDigest = (markdown: string): string =>
  `sha256:${createHash('sha256').update(markdown, 'utf8').digest('hex')}`;

// ── JSON-RPC ─────────────────────────────────────────────────────────────────

type Rpc = { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> };

const ok = (id: unknown, result: unknown) => ({ jsonrpc: '2.0', id: id ?? null, result });
const rpcError = (id: unknown, code: number, message: string) => ({
  jsonrpc: '2.0',
  id: id ?? null,
  error: { code, message },
});

const calls = new RateLimiter(120, 60_000);

function guard(req: Request, res: Response): Rpc | undefined {
  if (!calls.allow(clientIp(req))) {
    res.status(429).json(rpcError(null, -32000, 'rate_limited'));
    return undefined;
  }
  const body = (req.body ?? {}) as Rpc;
  if (!body || typeof body !== 'object' || typeof body.method !== 'string') {
    res.status(400).json(rpcError(null, -32600, 'invalid request'));
    return undefined;
  }
  // A notification has no id and takes no answer.
  return body;
}

function send(res: Response, body: Rpc, result: unknown): void {
  if (body.id === undefined) {
    res.status(202).end();
    return;
  }
  res.json(ok(body.id, result));
}

// MCP: Streamable HTTP without sessions. Three read-only tools, no resources, no
// prompts, so a client calls tools/list and tools/call straight away.
const mcp = (req: Request, res: Response): void => {
  const body = guard(req, res);
  if (!body) return;
  switch (body.method) {
    case 'initialize':
      return send(res, body, {
        protocolVersion: '2025-06-18',
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
        instructions:
          'Read-only access to Lined: leaderboards, recent matches and a short site description. ' +
          'Nothing here writes. See https://lineddots.win/api.md.',
      });
    case 'notifications/initialized':
    case 'notifications/cancelled':
      res.status(202).end();
      return;
    case 'ping':
      return send(res, body, {});
    case 'tools/list':
      return send(res, body, {
        tools: tools.map(({ name, title, description, inputSchema }) => ({ name, title, description, inputSchema })),
      });
    case 'tools/call': {
      const params = (body.params ?? {}) as { name?: unknown; arguments?: unknown };
      const name = typeof params.name === 'string' ? params.name : '';
      const tool = toolByName.get(name);
      if (!tool) {
        res.json(rpcError(body.id, -32602, `unknown tool: ${name}`));
        return;
      }
      const args =
        params.arguments && typeof params.arguments === 'object' ? (params.arguments as Record<string, unknown>) : {};
      let result: unknown;
      try {
        result = tool.run(args);
      } catch (err) {
        res.json(rpcError(body.id, -32603, `tool failed: ${(err as Error)?.message ?? 'unknown'}`));
        return;
      }
      return send(res, body, { content: [{ type: 'text', text: text(result) }], isError: false });
    }
    default:
      res.json(rpcError(body.id, -32601, `method not found: ${body.method}`));
  }
};

// A2A: one method, message/send. The answer is a Message, not a Task: every reply
// is produced at once from a read-only query. Keywords pick the tool.
const a2a = (req: Request, res: Response): void => {
  const body = guard(req, res);
  if (!body) return;
  if (body.method !== 'message/send') {
    res.json(rpcError(body.id, -32601, `method not found: ${body.method}`));
    return;
  }
  const message = (body.params?.message ?? {}) as {
    parts?: { kind?: string; text?: string }[];
  };
  const asked = (message.parts ?? [])
    .map((part) => (part?.kind === 'text' && typeof part.text === 'string' ? part.text : ''))
    .join(' ')
    .toLowerCase();
  let answer: string;
  if (/\bleaderboard|top player|best player|rank/.test(asked)) {
    answer = text(toolByName.get('get_leaderboard')!.run({ limit: 10, sort: 'kills', window: 'all' }));
  } else if (/\bmatch|recent|game|result/.test(asked)) {
    answer = text(toolByName.get('get_recent_matches')!.run({ limit: 5 }));
  } else {
    answer = text(toolByName.get('get_site_info')!.run({}));
  }
  send(res, body, {
    kind: 'message',
    role: 'agent',
    messageId: `msg-${createHash('sha256').update(`${Date.now()}-${answer.length}`).digest('hex').slice(0, 16)}`,
    parts: [{ kind: 'text', text: answer }],
  });
};

// ── Documents ────────────────────────────────────────────────────────────────

const noStore = (res: Response): void => {
  res.setHeader('Cache-Control', 'public, max-age=600');
  res.setHeader('Access-Control-Allow-Origin', '*');
};

export const agentEndpointsRouter = Router();

agentEndpointsRouter.get('/.well-known/mcp/server-card.json', (req, res) => {
  noStore(res);
  res.json({
    serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
    transport: { type: 'streamable-http', endpoint: `${siteOrigin(req)}/mcp` },
    endpoint: `${siteOrigin(req)}/mcp`,
    capabilities: {
      tools: { listChanged: false },
      resources: false,
      prompts: false,
    },
    tools: tools.map(({ name, description }) => ({ name, description })),
  });
});

agentEndpointsRouter.get('/.well-known/agent-card.json', (req, res) => {
  const origin = siteOrigin(req);
  noStore(res);
  res.json({
    name: SERVER_NAME,
    version: SERVER_VERSION,
    description:
      'Lined is a browser railgun FPS. This agent answers read-only questions about the game: ' +
      'leaderboards, recent match results, and where the site publishes its documents.',
    url: `${origin}/a2a`,
    supportedInterfaces: [{ url: `${origin}/a2a`, transport: 'JSONRPC', protocolVersion: '0.2.6' }],
    protocolVersion: '0.2.6',
    preferredTransport: 'JSONRPC',
    capabilities: { streaming: false, pushNotifications: false, stateTransitionHistory: false },
    defaultInputModes: ['text/plain'],
    defaultOutputModes: ['text/plain', 'application/json'],
    skills: [
      {
        id: 'leaderboard',
        name: 'Leaderboard',
        description: 'Top Lined players by kills, wins or accuracy, over all time, daily or weekly.',
        tags: ['game', 'stats', 'leaderboard'],
        examples: ['Who is top on kills this week?'],
        inputModes: ['text/plain'],
        outputModes: ['text/plain', 'application/json'],
      },
      {
        id: 'recent-matches',
        name: 'Recent matches',
        description: 'The most recent finished Lined matches, their map and their score.',
        tags: ['game', 'matches'],
        examples: ['What matches finished recently?'],
        inputModes: ['text/plain'],
        outputModes: ['text/plain', 'application/json'],
      },
      {
        id: 'site-info',
        name: 'Site information',
        description: 'What Lined is, where its API documents live, and what an agent may read without an account.',
        tags: ['docs'],
        examples: ['How do I read Lined as an agent?'],
        inputModes: ['text/plain'],
        outputModes: ['text/plain', 'application/json'],
      },
    ],
  });
});

agentEndpointsRouter.get('/.well-known/agent-skills/index.json', (req, res) => {
  const origin = siteOrigin(req);
  noStore(res);
  res.json({
    $schema: 'https://schemas.agentskills.io/discovery/0.2.0/schema.json',
    skills: skills.map((skill) => ({
      name: skill.name,
      type: 'skill-md',
      description: skill.description,
      url: `${origin}/agent-skills/${skill.name}/SKILL.md`,
      digest: skillDigest(skill.markdown),
    })),
  });
});

agentEndpointsRouter.get('/agent-skills/:name/SKILL.md', (req, res) => {
  const skill = skills.find((entry) => entry.name === req.params.name);
  if (!skill) {
    res.status(404).type('text/plain').send('no such skill\n');
    return;
  }
  res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=600');
  res.send(skill.markdown);
});

agentEndpointsRouter.get('/.well-known/ai-catalog.json', (req, res) => {
  const origin = siteOrigin(req);
  const host = new URL(origin).host;
  noStore(res);
  res.json({
    specVersion: '1.0',
    host: { displayName: 'Lined', identifier: `did:web:${host}` },
    entries: [
      {
        identifier: `urn:air:${host}:server:lined-mcp`,
        displayName: 'Lined MCP server',
        description: 'Read-only MCP tools for Lined: leaderboard, recent matches and site information.',
        type: 'application/mcp-server-card+json',
        url: `${origin}/.well-known/mcp/server-card.json`,
        representativeQueries: [
          'who leads the Lined kill leaderboard',
          'which matches finished on Lined recently',
          'what can I ask the Lined game server',
        ],
      },
      {
        identifier: `urn:air:${host}:agent:lined`,
        displayName: 'Lined A2A agent',
        description: 'An A2A agent that answers questions about Lined stats and matches.',
        type: 'application/a2a-agent-card+json',
        url: `${origin}/.well-known/agent-card.json`,
        representativeQueries: [
          'who is the best Lined player this week',
          'show me the last Lined match result',
        ],
      },
      {
        identifier: `urn:air:${host}:auth:lined-oauth`,
        displayName: 'Lined OAuth authorization server',
        description:
          'Authorization-code + PKCE tokens, so an agent can read a Lined account that a person approved.',
        type: 'application/oauth-authorization-server+json',
        url: `${origin}/.well-known/oauth-authorization-server`,
        representativeQueries: ['how does an agent sign in to Lined', 'get an access token for the Lined API'],
      },
      {
        identifier: `urn:air:${host}:api:lined`,
        displayName: 'Lined HTTP API',
        description: 'The public HTTP API: health, live count, leaderboard, replays and the session calls.',
        type: 'application/vnd.oai.openapi+json',
        url: `${origin}/openapi.json`,
        representativeQueries: [
          'how many players are online on Lined',
          'get the Lined leaderboard as JSON',
          'download a shared Lined replay',
        ],
      },
      {
        identifier: `urn:air:${host}:catalog:api`,
        displayName: 'Lined API catalog',
        description: 'The RFC 9727 linkset: where the API description, its docs and its health check live.',
        type: 'application/linkset+json',
        url: `${origin}/.well-known/api-catalog`,
        representativeQueries: ['where is the Lined API documented', 'find the Lined OpenAPI description'],
      },
      {
        identifier: `urn:air:${host}:skills:lined`,
        displayName: 'Lined agent skills',
        description: 'Two short skills: reading the Lined site as an agent, and reading its leaderboards.',
        type: 'application/json',
        url: `${origin}/.well-known/agent-skills/index.json`,
        representativeQueries: [
          'how should an agent crawl the Lined site',
          'how do I read the Lined leaderboard',
        ],
      },
    ],
  });
});

// Web Bot Auth: the directory of public keys this site signs its own bot and
// agent requests with (draft-meunier-http-message-signatures-directory). One
// Ed25519 key per install, kept in the data directory so the key id in every
// signature stays the same across restarts. Nothing here signs a request by
// itself; a caller that sends one signs with the private half and names this URL
// in `Signature-Agent`, so a receiving site can fetch the key and check it.
type BotKey = { x: string; kid: string; created: number };
let botKey: BotKey | undefined;

function webBotAuthKey(): BotKey {
  if (botKey) return botKey;
  const dir = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(process.cwd(), 'data');
  const file = path.join(dir, 'webbotauth-key.pem');
  let pem: string | undefined;
  try {
    pem = fs.readFileSync(file, 'utf8');
  } catch {
    pem = undefined;
  }
  if (!pem) {
    const { privateKey } = generateKeyPairSync('ed25519');
    pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, pem, { mode: 0o600 });
    } catch (err) {
      console.warn(`[webbotauth] could not persist ${file}: ${(err as Error).message}`);
    }
  }
  const publicKey = createPublicKey(createPrivateKey(pem));
  const jwk = publicKey.export({ format: 'jwk' }) as { x?: string };
  const x = jwk.x ?? '';
  // RFC 7638 thumbprint of an Ed25519 key: the sha256 of {"crv","kty","x"} in
  // that order, base64url.
  const kid = createHash('sha256')
    .update(JSON.stringify({ crv: 'Ed25519', kty: 'OKP', x }))
    .digest('base64url');
  let created = Math.floor(Date.now() / 1000);
  try {
    created = Math.floor(fs.statSync(file).mtimeMs / 1000);
  } catch {
    // keep now
  }
  botKey = { x, kid, created };
  return botKey;
}

agentEndpointsRouter.get('/.well-known/http-message-signatures-directory', (_req, res) => {
  const key = webBotAuthKey();
  res.setHeader('Content-Type', 'application/http-message-signatures-directory+json; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.json({
    keys: [
      {
        kty: 'OKP',
        crv: 'Ed25519',
        x: key.x,
        kid: key.kid,
        use: 'sig',
        alg: 'Ed25519',
        nbf: key.created,
        exp: key.created + 365 * 24 * 60 * 60,
      },
    ],
  });
});

// Personal Agent Protocol (Poppy, draft 0.1). The organization domain must be the
// host of this document, so it is read from the request (a leading www drops).
// Nothing here claims a capability Lined does not have: the API is the OpenAPI
// document, the agent endpoints are the MCP and A2A routers above, and the issuer
// is the OAuth server that mints the token an agent needs.
agentEndpointsRouter.get('/.well-known/poppy.json', (req, res) => {
  const origin = siteOrigin(req);
  const host = new URL(origin).host.replace(/^www\./, '');
  noStore(res);
  res.json({
    protocol_version: '0.1',
    organization: { name: 'Lined', domain: host },
    apis: [
      {
        type: 'openapi',
        url: `${origin}/openapi.json`,
        description: 'The public HTTP API: health, live count, leaderboard, replays and the session calls.',
      },
    ],
    agent: {
      protocols: [
        { type: 'mcp', endpoint: `${origin}/mcp` },
        { type: 'a2a', endpoint: `${origin}/a2a` },
      ],
    },
    auth: {
      issuer: origin,
      direct: { scopes: ['lined.read'] },
    },
  });
});

// Both endpoints take JSON-RPC POSTs. A browser GET gets a pointer, not a 404.
function postOnly(method: string) {
  return (req: Request, res: Response) => {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      res.status(405).json({ jsonrpc: '2.0', id: null, error: { code: -32600, message: `POST a JSON-RPC ${method} request` } });
      return;
    }
    if (method === 'mcp') mcp(req, res);
    else a2a(req, res);
  };
}

agentEndpointsRouter.all('/mcp', postOnly('mcp'));
agentEndpointsRouter.all('/a2a', postOnly('a2a'));
