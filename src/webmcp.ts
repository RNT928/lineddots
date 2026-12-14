// WebMCP: let a browser agent call a few read-only Lined actions.
//
// The page registers each tool with `document.modelContext.registerTool()`, an
// API that only a browser with WebMCP support provides. Everywhere else this
// module does nothing beyond one feature check, so it costs a normal visitor
// nothing and cannot break a browser that has never heard of it.
//
// Tools are read-only on purpose: a tool that spends credits, joins a match or
// posts to chat would act as the player, and an agent should ask the player to
// do those things in the page.

import { apiFetch, playerOrigin } from './backend';

type ToolResult = { content: { type: 'text'; text: string }[] };

type WebMcpTool = {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  execute: (input: Record<string, unknown>) => Promise<ToolResult>;
};

type ModelContext = {
  registerTool: (tool: WebMcpTool, options?: { signal?: AbortSignal }) => Promise<unknown>;
};

const text = (value: unknown): ToolResult => ({
  content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
});

const SORTS = ['kills', 'wins', 'accuracy'];
const WINDOWS = ['all', 'daily', 'weekly'];

const tools: WebMcpTool[] = [
  {
    name: 'lined_live_count',
    description:
      'How many players are on Lined right now: everyone online, how many are waiting in the lobby, and how many are in a match.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => {
      const response = await apiFetch('/api/live');
      if (!response.ok) return text({ error: `live count failed: ${response.status}` });
      return text(await response.json());
    },
  },
  {
    name: 'lined_leaderboard',
    description:
      'The Lined leaderboard. Rank by kills, wins or accuracy, over all time, today or this week.',
    inputSchema: {
      type: 'object',
      properties: {
        sort: { type: 'string', enum: SORTS, description: 'What to rank by. Default kills.' },
        window: { type: 'string', enum: WINDOWS, description: 'all, daily or weekly. Default all.' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Rows. Default 10.' },
      },
      additionalProperties: false,
    },
    execute: async (input) => {
      const sort = SORTS.includes(String(input.sort)) ? String(input.sort) : 'kills';
      const window = WINDOWS.includes(String(input.window)) ? String(input.window) : 'all';
      const limit = Math.max(1, Math.min(50, Math.floor(Number(input.limit) || 10)));
      const query = `?sort=${sort}&window=${window}&limit=${limit}`;
      const response = await fetch(`${playerOrigin}/api/leaderboard${query}`, {
        headers: { accept: 'application/json' },
      });
      if (!response.ok) return text({ error: `leaderboard failed: ${response.status}` });
      return text(await response.json());
    },
  },
  {
    name: 'lined_documents',
    description:
      'Where Lined publishes its agent documents: the API page, the OpenAPI file, the API catalog, the auth rules and the agent skills.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    execute: async () => {
      const origin = window.location.origin;
      return text({
        api: `${origin}/api.md`,
        openapi: `${origin}/openapi.json`,
        apiCatalog: `${origin}/.well-known/api-catalog`,
        agentAuth: `${origin}/auth.md`,
        agentSkills: `${origin}/.well-known/agent-skills/index.json`,
        mcpCard: `${origin}/.well-known/mcp/server-card.json`,
        mcp: `${origin}/mcp`,
        robots: `${origin}/robots.txt`,
      });
    },
  },
];

// Register once per page. The controller lets the page drop the tools if it is
// torn down (a full reload does that anyway, but a SPA route change may not).
let controller: AbortController | undefined;

export function installWebMcpTools(): void {
  if (typeof document === 'undefined') return;
  const modelContext = (document as Document & { modelContext?: ModelContext }).modelContext;
  if (!modelContext || typeof modelContext.registerTool !== 'function') return;
  if (controller) return;
  controller = new AbortController();
  for (const tool of tools) {
    // A failed registration is not an error worth showing: the page works
    // without tools, and the next load tries again.
    void Promise.resolve(modelContext.registerTool(tool, { signal: controller.signal })).catch(() => {});
  }
}

export function uninstallWebMcpTools(): void {
  controller?.abort();
  controller = undefined;
}
