// Markdown for agents: a page asked for with `Accept: text/markdown` answers as
// Markdown instead of HTML, so an agent reads clean text and spends no tokens on
// markup. A browser sends no `text/markdown`, so it keeps getting HTML.
//
// Why at the origin: Cloudflare's Markdown for Agents converts at the edge, but
// that needs the zone setting (and a paid plan). The origin does it here, so it
// works on any host and in local development too. If the edge converter is on as
// well, it sees a `text/markdown` response and leaves it alone.
//
// The rules are the ones agents expect (llmstxt.org, Cloudflare Markdown for
// Agents):
//   - `Accept: text/markdown` (highest quality) → Markdown
//   - `Content-Type: text/markdown; charset=utf-8`
//   - `Vary: Accept`, so a cache keeps the two versions apart
//   - `x-markdown-tokens` with an estimated token count
//   - HTML stays the default for everything else

import type { Request, RequestHandler, Response } from 'express';

const ORIGIN_PLACEHOLDER = '\u0000origin\u0000';
const BLOCK = '\n\n';

// ── Accept negotiation ───────────────────────────────────────────────────────

// The quality the header gives one media type, or -1 when it does not name it.
function quality(accept: string, type: string): number {
  let best = -1;
  for (const part of accept.split(',')) {
    const [rawType, ...params] = part.trim().split(';');
    if (rawType.trim().toLowerCase() !== type) continue;
    let q = 1;
    for (const param of params) {
      const match = /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(param);
      if (match) q = Number(match[1]);
    }
    if (!Number.isFinite(q) || q < 0) q = 0;
    best = Math.max(best, q);
  }
  return best;
}

// True when the client asked for Markdown at least as much as for HTML. A
// browser's `text/html,application/xhtml+xml,...,*/*;q=0.8` is HTML. `curl`'s
// `*/*` is HTML. `Accept: text/markdown` and
// `text/markdown, text/html;q=0.9` are Markdown.
export function wantsMarkdown(req: Request): boolean {
  const accept = (req.headers.accept ?? '').toString();
  if (!accept) return false;
  const markdown = quality(accept, 'text/markdown');
  if (markdown <= 0) return false;
  const html = Math.max(quality(accept, 'text/html'), quality(accept, 'application/xhtml+xml'));
  return markdown >= (html > 0 ? html : 0);
}

// ── HTML → Markdown ──────────────────────────────────────────────────────────

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  middot: '·',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  times: '×',
  copy: '©',
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, name: string) => {
    if (name.startsWith('#x') || name.startsWith('#X')) {
      const code = Number.parseInt(name.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    if (name.startsWith('#')) {
      const code = Number.parseInt(name.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

// `html` holds one table; cells keep their inline markup for the inline pass.
function tableToMarkdown(html: string): string {
  const rows = [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((row) =>
    [...(row[1] ?? '').matchAll(/<t[hd]\b[^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((cell) => inline(cell[1] ?? '')),
  );
  const width = Math.max(0, ...rows.map((cells) => cells.length));
  if (!rows.length || !width) return '';
  const line = (cells: string[]): string =>
    `| ${Array.from({ length: width }, (_, i) => (cells[i] ?? '').replace(/\|/g, '\\|')).join(' | ')} |`;
  // Only a <thead> row is a header. Without one, keep every row as data and let
  // the header stay empty: the table's first row is content, not a label.
  const hasHead = /<thead\b/i.test(html);
  const head = hasHead ? rows[0] ?? [] : [];
  const body = hasHead ? rows.slice(1) : rows;
  return [
    line(Array.from({ length: width }, (_, i) => head[i] ?? '')),
    `| ${Array.from({ length: width }, () => '---').join(' | ')} |`,
    ...body.map(line),
  ].join('\n');
}

// Links are absolute in the output: an agent has no page context to resolve
// `/play` against.
function absolutise(href: string): string {
  const value = href.trim();
  if (!value || value.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(value)) return value;
  if (value.startsWith('//')) return `https:${value}`;
  return `${ORIGIN_PLACEHOLDER}${value.startsWith('/') ? value : `/${value}`}`;
}

// Inline markup: links, emphasis, code, keyboard keys. Everything else is text.
function inline(html: string): string {
  let out = html;
  out = out.replace(/<a\b[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, label: string) => {
    const text = stripTags(label).trim();
    return text ? `[${text}](${absolutise(decodeEntities(href))})` : text;
  });
  out = out.replace(/<img\b[^>]*alt="([^"]*)"[^>]*src="([^"]*)"[^>]*>/gi, (_m, alt: string, src: string) => {
    const url = absolutise(decodeEntities(src));
    return `![${decodeEntities(alt)}](${url})`;
  });
  out = out.replace(/<kbd\b[^>]*>([\s\S]*?)<\/kbd>/gi, (_m, key: string) => `\`${stripTags(key).trim()}\``);
  out = out.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_m, code: string) => `\`${stripTags(code).trim()}\``);
  out = out.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t, text: string) => {
    const value = stripTags(text).trim();
    return value ? `**${value}**` : '';
  });
  out = out.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t, text: string) => {
    const value = stripTags(text).trim();
    return value ? `*${value}*` : '';
  });
  out = out.replace(/<br\s*\/?>/gi, ' ');
  return stripTags(out).replace(/\s+/g, ' ').trim();
}

function stripTags(html: string): string {
  return decodeEntities(html.replace(/<[^>]+>/g, ' '));
}

const BLOCK_TAGS = new Set([
  'p',
  'div',
  'section',
  'article',
  'main',
  'body',
  'aside',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'ul',
  'ol',
  'li',
  'table',
  'thead',
  'tbody',
  'tr',
  'details',
  'summary',
  'blockquote',
  'figure',
  'figcaption',
  'dl',
  'dt',
  'dd',
  'hr',
]);

// Convert the visible part of one page. `header`, `footer`, `nav` and `form` are
// chrome, not content, so they go; `noscript` stays, because on the app shell it
// holds the only real text.
type BlockKind = 'para' | 'heading' | 'list' | 'table';

function bodyMarkdown(html: string): string {
  const main = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html);
  let source = main ? main[1] : (/<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html)?.[1] ?? html);
  source = source
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|svg|template|iframe|form|header|footer|nav)\b[^>]*>[\s\S]*?<\/\1>/gi, '');

  // Tables and pre blocks become whole Markdown blocks: they are not paragraphs,
  // and their cells keep their own inline markup.
  const blocks: string[] = [];
  const hold = (markdown: string): string => `\n\n\u0000${blocks.push(markdown) - 1}\u0000\n\n`;
  source = source
    .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_m, code: string) =>
      hold(`\`\`\`\n${stripTags(code).replace(/\n{3,}/g, '\n\n').trim()}\n\`\`\``),
    )
    .replace(/<table\b[^>]*>([\s\S]*?)<\/table>/gi, (_m, table: string) => hold(tableToMarkdown(table)));

  const out: string[] = [];
  const lists: { ordered: boolean; index: number }[] = [];
  let pending = '';
  let quote = false;
  // Set by the block that is open and prefixes its own text: a heading, a list
  // item, a <summary>. Cleared by the flush that writes it.
  let prefix = '';
  let lastKind: BlockKind | null = null;

  // Blocks sit one blank line apart; list items follow each other directly.
  const push = (text: string, kind: BlockKind): void => {
    if (!text.trim()) return;
    if (out.length && !(kind === 'list' && lastKind === 'list')) out.push('');
    out.push(quote ? text.split('\n').map((line) => `> ${line}`).join('\n') : text);
    lastKind = kind;
  };

  const flush = (): void => {
    const raw = pending;
    pending = '';
    const text = inline(raw);
    if (!text) return;
    const kind: BlockKind = prefix.startsWith('#') ? 'heading' : prefix ? 'list' : 'para';
    const line = `${prefix}${text}`;
    prefix = '';
    push(line, kind);
  };

  const tokens = source.match(/<[^>]+>|[^<]+/g) ?? [];
  for (const token of tokens) {
    if (!token.startsWith('<')) {
      const held = /^\s*\u0000(\d+)\u0000\s*$/.exec(token);
      if (held) {
        flush();
        push(blocks[Number(held[1])] ?? '', 'table');
        continue;
      }
      pending += token;
      continue;
    }
    const closing = token.startsWith('</');
    const name = /^<\/?([a-zA-Z0-9]+)/.exec(token)?.[1]?.toLowerCase() ?? '';
    if (!BLOCK_TAGS.has(name) && name !== 'br' && name !== 'a') {
      // Inline tags stay in `pending` so the inline pass sees pairs.
      if (name === 'br') pending += ' ';
      else pending += token;
      continue;
    }
    if (name === 'a') {
      // A link is inline, but its text can span the token stream: keep the tag
      // and let the inline pass work on the collected text.
      pending += token;
      continue;
    }
    if (name === 'hr') {
      flush();
      push('---', 'table');
      continue;
    }
    if (name === 'li') {
      flush();
      if (closing) continue;
      const list = lists.at(-1);
      const marker = list?.ordered ? `${++list.index}.` : '-';
      prefix = `${'  '.repeat(Math.max(0, lists.length - 1))}${marker} `;
      continue;
    }
    if (/^h[1-6]$/.test(name)) {
      flush();
      if (!closing) prefix = `${'#'.repeat(Number(name[1]))} `;
      continue;
    }
    if (name === 'blockquote') {
      flush();
      quote = !closing;
      continue;
    }
    if (name === 'ul' || name === 'ol') {
      flush();
      if (closing) lists.pop();
      else lists.push({ ordered: name === 'ol', index: 0 });
      continue;
    }
    if (name === 'summary') {
      flush();
      if (!closing) prefix = '### ';
      continue;
    }
    if (name === 'table' || name === 'thead' || name === 'tbody' || name === 'tr') continue;
    // Any other block boundary: end the current paragraph.
    flush();
  }
  flush();

  return out
    .join('\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, BLOCK)
    .replace(/^\n+|\n+$/g, '');
}

function meta(html: string, pattern: RegExp): string {
  return decodeEntities(pattern.exec(html)?.[1] ?? '').trim();
}

function yamlValue(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

// The full Markdown document: YAML frontmatter, the page body, then any JSON-LD
// the page carried as one fenced block (what Cloudflare's converter emits too).
export function htmlToMarkdown(html: string, origin: string, url: string): string {
  const title = meta(html, /<title\b[^>]*>([\s\S]*?)<\/title>/i);
  const description = meta(html, /<meta\s+name="description"\s+content="([^"]*)"/i);
  const front: string[] = [];
  if (title) front.push(`title: ${yamlValue(stripTags(title))}`);
  if (description) front.push(`description: ${yamlValue(description)}`);
  if (url) front.push(`url: ${yamlValue(url)}`);

  const jsonLd = [...html.matchAll(/<script\b[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((match) => (match[1] ?? '').trim())
    .filter(Boolean);

  const body = bodyMarkdown(html).replaceAll(ORIGIN_PLACEHOLDER, origin);
  const parts: string[] = [];
  if (front.length) parts.push(`---\n${front.join('\n')}\n---`);
  if (body) parts.push(body);
  if (jsonLd.length) parts.push(`\`\`\`json\n${jsonLd.join('\n')}\n\`\`\``);
  return `${parts.join(BLOCK)}\n`;
}

// About four characters per token is the usual English estimate; the header only
// has to be in the right range.
export function estimateTokens(markdown: string): number {
  return Math.max(1, Math.ceil(markdown.length / 4));
}

// ── Middleware ───────────────────────────────────────────────────────────────

// Paths that are files, not pages: a browser or a build tool asks for these, and
// their bytes are never converted.
const ASSET_PATH_RE = /\.[a-z0-9]{1,5}$/i;

// Wrap `res.send` for page routes: an HTML body becomes Markdown when the client
// asked for it, and every page response says `Vary: Accept` so a shared cache
// stores the two versions apart.
export const markdownNegotiation: RequestHandler = (req, res, next) => {
  const pathname = req.path || '/';
  if (ASSET_PATH_RE.test(pathname)) {
    next();
    return;
  }
  res.append('Vary', 'Accept');
  if (!wantsMarkdown(req)) {
    next();
    return;
  }
  const send = res.send.bind(res) as Response['send'];
  res.send = ((body?: unknown) => {
    const isHtml =
      typeof body === 'string' &&
      /<(?:!doctype|html|main|article|body|div|p|h1)\b/i.test(body.slice(0, 2048));
    if (!isHtml) return send(body as never);
    const type = String(res.getHeader('Content-Type') ?? '');
    if (type && !type.includes('html')) return send(body as never);
    const origin = `${req.protocol}://${req.get('host') ?? ''}`;
    const markdown = htmlToMarkdown(body as string, origin, `${origin}${pathname}`);
    res.setHeader('Content-Type', 'text/markdown; charset=utf-8');
    res.setHeader('x-markdown-tokens', String(estimateTokens(markdown)));
    res.removeHeader('Content-Length');
    return send(markdown);
  }) as Response['send'];
  next();
};
