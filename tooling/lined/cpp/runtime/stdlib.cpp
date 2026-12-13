// Lined's standard library, in JavaScript.
//
// This is our code, not the engine's: `lined-js` keeps the pieces that are
// clearer in JavaScript here, and the file system, process and module loader in
// `lined_js.cpp`. It is evaluated once, before any user code.
extern const char* LINED_STDLIB_JS;

const char* LINED_STDLIB_JS = R"LINED_JS(
class URLSearchParams {
  constructor(init) {
    this._list = [];
    if (typeof init === 'string') {
      const text = init.startsWith('?') ? init.slice(1) : init;
      if (text) {
        for (const part of text.split('&')) {
          if (!part) continue;
          const eq = part.indexOf('=');
          const name = eq < 0 ? part : part.slice(0, eq);
          const value = eq < 0 ? '' : part.slice(eq + 1);
          const clean = (text) => decodeURIComponent(text.replace(/\+/g, ' '));
          this._list.push([clean(name), clean(value)]);
        }
      }
    } else if (Array.isArray(init)) {
      for (const pair of init) this.append(pair[0], pair[1]);
    } else if (init !== null && typeof init === 'object') {
      for (const key of Object.keys(init)) this.append(key, init[key]);
    }
  }
  append(name, value) { this._list.push([String(name), String(value)]); }
  get(name) { const hit = this._list.find(([key]) => key === name); return hit ? hit[1] : null; }
  getAll(name) { return this._list.filter(([key]) => key === name).map(([, value]) => value); }
  has(name) { return this._list.some(([key]) => key === name); }
  set(name, value) {
    const kept = this._list.filter(([key]) => key !== name);
    kept.push([String(name), String(value)]);
    this._list = kept;
  }
  delete(name) { this._list = this._list.filter(([key]) => key !== name); }
  forEach(callback, thisArg) {
    for (const [name, value] of this._list) callback.call(thisArg, value, name, this);
  }
  keys() { return this._list.map(([name]) => name)[Symbol.iterator](); }
  values() { return this._list.map(([, value]) => value)[Symbol.iterator](); }
  entries() { return this._list.map((pair) => [pair[0], pair[1]])[Symbol.iterator](); }
  [Symbol.iterator]() { return this.entries(); }
  get size() { return this._list.length; }
  toString() {
    const encode = (text) => encodeURIComponent(text).replace(/%20/g, '+');
    return this._list.map(([name, value]) => `${encode(name)}=${encode(value)}`).join('&');
  }
}

// Splits an absolute URL into its parts. Returns null when it is not absolute.
function __lined_parse_url(input) {
  const match = /^([a-zA-Z][a-zA-Z0-9+.-]*:)(\/\/)?([^/?#]*)?([^?#]*)(\?[^#]*)?(#.*)?$/.exec(input);
  if (!match) return null;
  const protocol = match[1].toLowerCase();
  const slashes = Boolean(match[2]);
  let authority = match[3] || '';
  const pathname = match[4] || '';
  const search = match[5] || '';
  const hash = match[6] || '';
  let username = '';
  let password = '';
  let host = authority;
  const at = authority.lastIndexOf('@');
  if (at >= 0) {
    const userinfo = authority.slice(0, at);
    host = authority.slice(at + 1);
    const colon = userinfo.indexOf(':');
    username = colon < 0 ? userinfo : userinfo.slice(0, colon);
    password = colon < 0 ? '' : userinfo.slice(colon + 1);
  }
  let port = '';
  const colon = host.lastIndexOf(':');
  if (colon >= 0 && host.indexOf(']') < colon) {
    port = host.slice(colon + 1);
    host = host.slice(0, colon);
  }
  return { protocol, slashes, username, password, host, port, pathname, search, hash };
}

function __lined_remove_dots(path) {
  const absolute = path.startsWith('/');
  const out = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  const joined = out.join('/');
  if (absolute) return '/' + joined;
  return joined;
}

class URL {
  constructor(input, base) {
    const text = String(input);
    const absolute = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(text);
    let parsed;
    if (absolute) {
      parsed = __lined_parse_url(text);
    } else if (base !== undefined) {
      const from = base instanceof URL ? base : new URL(base);
      const raw = __lined_parse_url(from.href);
      if (text.startsWith('//')) {
        parsed = __lined_parse_url(from.protocol + text);
      } else if (text.startsWith('/')) {
        parsed = { ...raw, pathname: __lined_remove_dots(text.split('?')[0].split('#')[0]),
                   search: '', hash: '' };
        const q = text.indexOf('?');
        const h = text.indexOf('#');
        if (q >= 0) parsed.search = h > q ? text.slice(q, h) : text.slice(q);
        if (h >= 0) parsed.hash = text.slice(h);
      } else {
        const basePath = raw.pathname.endsWith('/')
          ? raw.pathname
          : raw.pathname.slice(0, raw.pathname.lastIndexOf('/') + 1);
        const merged = __lined_remove_dots(basePath + text.split('?')[0].split('#')[0]);
        parsed = { ...raw, pathname: merged, search: '', hash: '' };
        const q = text.indexOf('?');
        const h = text.indexOf('#');
        if (q >= 0) parsed.search = h > q ? text.slice(q, h) : text.slice(q);
        if (h >= 0) parsed.hash = text.slice(h);
      }
    } else {
      throw new TypeError('Invalid URL');
    }
    if (!parsed) throw new TypeError('Invalid URL');
    this._protocol = parsed.protocol;
    this._slashes = parsed.slashes;
    this._username = parsed.username;
    this._password = parsed.password;
    this._host = parsed.host;
    this._port = parsed.port;
    this._pathname = parsed.pathname || (parsed.host ? '/' : '');
    this._search = parsed.search;
    this._hash = parsed.hash;
  }
  get protocol() { return this._protocol; }
  get username() { return this._username; }
  get password() { return this._password; }
  get host() { return this._port ? `${this._host}:${this._port}` : this._host; }
  get hostname() { return this._host; }
  get port() { return this._port; }
  get pathname() { return this._pathname; }
  get search() { return this._search; }
  get hash() { return this._hash; }
  get origin() { return this._slashes ? `${this._protocol}//${this.host}` : this._protocol; }
  get searchParams() { return new URLSearchParams(this._search); }
  set protocol(value) { this._protocol = String(value); }
  set hostname(value) { this._host = String(value); }
  set port(value) { this._port = String(value); }
  set pathname(value) { this._pathname = String(value).startsWith('/') ? String(value) : '/' + String(value); }
  set search(value) {
    const text = String(value);
    this._search = text && !text.startsWith('?') ? '?' + text : text;
  }
  set hash(value) {
    const text = String(value);
    this._hash = text && !text.startsWith('#') ? '#' + text : text;
  }
  get href() {
    const user = this._username
      ? this._username + (this._password ? ':' + this._password : '') + '@'
      : '';
    return `${this._protocol}${this._slashes ? '//' : ''}${user}${this.host}${this._pathname}${this._search}${this._hash}`;
  }
  set href(value) {
    const next = new URL(String(value));
    this._protocol = next._protocol;
    this._slashes = next._slashes;
    this._username = next._username;
    this._password = next._password;
    this._host = next._host;
    this._port = next._port;
    this._pathname = next._pathname;
    this._search = next._search;
    this._hash = next._hash;
  }
  toString() { return this.href; }
  toJSON() { return this.href; }
}

function __lined_url_text(value) {
  return typeof value === 'string' ? value : value && value.href ? String(value.href) : String(value);
}

// `file:///a/b%20c` to `/a/b c`. Percent escapes and unicode round-trip.
function fileURLToPath(value) {
  let href = __lined_url_text(value);
  if (!href.startsWith('file://')) throw new TypeError('The URL must be of scheme file');
  let rest = href.slice('file://'.length);
  const cut = rest.search(/[?#]/);
  if (cut >= 0) rest = rest.slice(0, cut);
  if (rest.startsWith('localhost/')) rest = rest.slice('localhost'.length);
  else if (rest === 'localhost') rest = '';
  let out = decodeURIComponent(rest);
  if (process.platform === 'win32') {
    if (/^\/[a-zA-Z]:/.test(out)) out = out.slice(1);
    out = out.replace(/\//g, '\\');
  }
  return out;
}

// `/a/b c` to `file:///a/b%20c`.
function pathToFileURL(value) {
  let path = String(value);
  if (process.platform === 'win32') path = '/' + path.replace(/\\/g, '/');
  if (!path.startsWith('/')) path = '/' + path;
  const encoded = path
    .split('/')
    .map((part) => encodeURIComponent(part).replace(/%2F/g, '/'))
    .join('/');
  return new URL('file://' + encoded);
}

function __lined_dirname_of(value) {
  const text = __lined_url_text(value);
  const file = text.startsWith('file://') ? fileURLToPath(text) : text;
  return globalThis.path.dirname(file);
}

function __lined_module_wrap(href) {
  // A URL or a plain path: both name the same directory for `createRequire`.
  return __lined_dirname_of(href);
}

function createRequire(from) {
  const dir = __lined_module_wrap(from);
  const require = (spec) => __lined_require(spec, dir);
  require.resolve = (spec) => __lined_resolve(spec, dir);
  require.cache = Object.create(null);
  return require;
}

// A directory entry, as `readdir(..., { withFileTypes: true })` returns it.
function __lined_dirent(name, kind) {
  return {
    name,
    isFile() { return kind === 'file'; },
    isDirectory() { return kind === 'dir'; },
    isSymbolicLink() { return kind === 'link'; },
  };
}

function __lined_stat(size, kind, mtimeMs, ctimeMs, atimeMs) {
  return {
    size,
    mtimeMs,
    ctimeMs,
    atimeMs,
    mtime: new Date(mtimeMs),
    ctime: new Date(ctimeMs),
    atime: new Date(atimeMs),
    isFile() { return kind === 'file'; },
    isDirectory() { return kind === 'dir'; },
    isSymbolicLink() { return kind === 'link'; },
  };
}

// ---------------------------------------------------------------------------
// util.inspect: the shape Node.js prints for a value.
// ---------------------------------------------------------------------------
function __lined_spaces(count) {
  return ' '.repeat(Math.max(0, count));
}

function __lined_quote_string(text) {
  const quote = text.includes("'") && !text.includes('"') ? '"' : "'";
  let out = quote;
  for (const character of text) {
    const code = character.charCodeAt(0);
    if (character === '\\') out += '\\\\';
    else if (character === quote) out += '\\' + quote;
    else if (character === '\n') out += '\\n';
    else if (character === '\r') out += '\\r';
    else if (character === '\t') out += '\\t';
    else if (character === '\b') out += '\\b';
    else if (character === '\f') out += '\\f';
    else if (character === '\v') out += '\\v';
    else if (code === 0) out += '\\x00';
    else if (code < 0x20) out += '\\x' + code.toString(16).padStart(2, '0');
    else out += character;
  }
  return out + quote;
}

function __lined_quote_key(name) {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) ? name : __lined_quote_string(name);
}

function __lined_number_text(value) {
  if (Object.is(value, -0)) return '-0';
  return String(value);
}

function __lined_function_text(value, depth, state, counts, indent, column) {
  const source = Function.prototype.toString.call(value);
  const name = value.name;
  const className = source.startsWith('class ') || source.startsWith('class{');
  const base = className
    ? name ? `[class ${name}]` : '[class (anonymous)]'
    : name ? `[Function: ${name}]` : '[Function (anonymous)]';
  const names = Object.keys(value);
  if (names.length === 0 || depth > 2) return base;
  const parts = names.map(
    (key) => `${__lined_quote_key(key)}: ${__lined_inspect_value(value[key], depth + 1, state, counts, indent + 2, indent + 2)}`,
  );
  return `${base} ${__lined_reduce(parts, '', '{', '}', indent)}`;
}

// Node.js joins the entries on one line only while they stay under the break
// length, and otherwise puts one entry on each line.
function __lined_reduce(parts, base, open, close, indent, groupWith) {
  const entries = parts.length;
  let output = parts;
  if (groupWith !== undefined && entries > 6) {
    output = __lined_group(output, groupWith, indent);
  }
  if (output.length === 0) return base ? `${base} ${open}${close}` : `${open}${close}`;
  if (output.length === entries) {
    let total = output.length + indent + open.length + base.length + 10;
    let fits = true;
    for (const part of output) {
      total += part.length;
      if (total > 80) {
        fits = false;
        break;
      }
    }
    const joined = output.join(', ');
    if (fits && !joined.includes('\n')) {
      return `${base ? `${base} ` : ''}${open} ${joined} ${close}`;
    }
  }
  const indentation = `\n${__lined_spaces(indent)}`;
  return `${base ? `${base} ` : ''}${open}${indentation}  ${output.join(`,${indentation}  `)}${indentation}${close}`;
}

// Node.js lays a long array of short entries out in columns.
function __lined_group(output, value, indent) {
  let totalLength = 0;
  let maxLength = 0;
  let outputLength = output.length;
  if (100 < output.length) {
    // The `... n more items` entry is not part of the columns.
    outputLength -= 1;
  }
  const separatorSpace = 2;
  const dataLen = [];
  for (let index = 0; index < outputLength; index += 1) {
    const length = output[index].length;
    dataLen[index] = length;
    totalLength += length + separatorSpace;
    if (maxLength < length) maxLength = length;
  }
  const actualMax = maxLength + separatorSpace;
  if (!(actualMax * 3 + indent < 80 && (totalLength / actualMax > 5 || maxLength <= 6))) {
    return output;
  }
  const approxCharHeights = 2.5;
  const averageBias = Math.sqrt(actualMax - totalLength / output.length);
  const biasedMax = Math.max(actualMax - 3 - averageBias, 1);
  const columns = Math.min(
    Math.round(Math.sqrt(approxCharHeights * biasedMax * outputLength) / biasedMax),
    Math.floor((80 - indent) / actualMax),
    12,
    15,
  );
  if (columns <= 1) return output;
  const rows = [];
  const maxLineLength = [];
  for (let index = 0; index < columns; index += 1) {
    let lineMaxLength = 0;
    for (let other = index; other < output.length; other += columns) {
      if (dataLen[other] > lineMaxLength) lineMaxLength = dataLen[other];
    }
    maxLineLength[index] = lineMaxLength + separatorSpace;
  }
  let numbersOnly = true;
  if (value !== undefined) {
    for (let index = 0; index < output.length; index += 1) {
      if (typeof value[index] !== 'number' && typeof value[index] !== 'bigint') {
        numbersOnly = false;
        break;
      }
    }
  }
  for (let index = 0; index < outputLength; index += columns) {
    const last = Math.min(index + columns, outputLength);
    let row = '';
    let at = index;
    for (; at < last - 1; at += 1) {
      // The whole `entry, ` group is padded: numbers move right, the rest left.
      const padding = maxLineLength[at - index] + output[at].length - dataLen[at];
      const cell = `${output[at]}, `;
      row += numbersOnly ? cell.padStart(padding, ' ') : cell.padEnd(padding, ' ');
    }
    if (numbersOnly) {
      const padding = maxLineLength[at - index] + output[at].length - dataLen[at] - separatorSpace;
      row += output[at].padStart(padding, ' ');
    } else {
      row += output[at];
    }
    rows.push(row);
  }
  if (100 < output.length) rows.push(output[outputLength]);
  return rows;
}

// Count how often each object appears, so a repeated one can be marked.
function __lined_count_refs(value, counts, depth) {
  if (value === null || typeof value !== 'object') return;
  counts.set(value, (counts.get(value) || 0) + 1);
  if (counts.get(value) > 1 || depth >= 5) return;
  if (Array.isArray(value)) {
    for (const item of value) __lined_count_refs(item, counts, depth + 1);
    return;
  }
  if (value instanceof Map) {
    for (const [key, item] of value) {
      __lined_count_refs(key, counts, depth + 1);
      __lined_count_refs(item, counts, depth + 1);
    }
    return;
  }
  if (value instanceof Set) {
    for (const item of value) __lined_count_refs(item, counts, depth + 1);
    return;
  }
  for (const key of Object.keys(value)) {
    let item;
    try {
      item = value[key];
    } catch {
      continue;
    }
    __lined_count_refs(item, counts, depth + 1);
  }
}

function __lined_object_text(value, depth, state, counts, indent, column) {
  const names = Object.keys(value);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  const parts = [];
  for (const name of names) {
    const descriptor = descriptors[name];
    let text;
    if (descriptor && (descriptor.get || descriptor.set)) {
      text = descriptor.get && descriptor.set ? '[Getter/Setter]' : descriptor.get ? '[Getter]' : '[Setter]';
    } else {
      text = __lined_inspect_value(value[name], depth + 1, state, counts, indent + 2, indent + 2);
    }
    parts.push(`${__lined_quote_key(name)}: ${text}`);
  }
  return __lined_reduce(parts, __lined_object_prefix(value).trimEnd(), '{', '}', indent);
}

function __lined_object_prefix(value) {
  const prototype = Object.getPrototypeOf(value);
  if (prototype === null) return '[Object: null prototype] ';
  const constructor = prototype.constructor;
  if (typeof constructor === 'function' && constructor.name && constructor.name !== 'Object') {
    return `${constructor.name} `;
  }
  return '';
}

function __lined_array_text(value, depth, state, counts, indent) {
  const parts = [];
  const length = Math.min(100, value.length);
  for (let index = 0; index < length; index += 1) {
    if (!(index in value)) {
      let empty = 0;
      while (index < length && !(index in value)) {
        empty += 1;
        index += 1;
      }
      index -= 1;
      parts.push(`<${empty} empty item${empty === 1 ? '' : 's'}>`);
      continue;
    }
    parts.push(__lined_inspect_value(value[index], depth + 1, state, counts, indent + 2));
  }
  const remaining = value.length - length;
  if (remaining > 0) {
    parts.push(`... ${remaining} more item${remaining === 1 ? '' : 's'}`);
  }
  return __lined_reduce(parts, '', '[', ']', indent, value);
}

// A stack frame the way Node.js writes it: `at fn (file:///path:line:col)`.
// The engine counts the prologue line, and points inside `new X` where Node.js
// points at `new`, so both are corrected here.
function __lined_frame(text, indent) {
  const spaces = __lined_spaces(indent + 4);
  const withName = /^at\s+(.*?)\s*\((.*):(\d+):(\d+)\)$/.exec(text);
  const bare = withName ? null : /^at\s+(.*):(\d+):(\d+)$/.exec(text);
  if (!withName && !bare) return `${spaces}${text}`;
  const name = withName ? withName[1] : '';
  const path = withName ? withName[2] : bare[1];
  const line = Number(withName ? withName[3] : bare[2]) - 1;
  let column = Number(withName ? withName[4] : bare[3]);
  if (path.startsWith('/')) {
    try {
      const source = globalThis.fs.readFileSync(path, 'utf8').split('\n')[line - 1] || '';
      if (source.slice(column - 5, column - 1) === 'new ') column -= 4;
    } catch {
      // A file that is gone keeps the column it has.
    }
  }
  const url = path.startsWith('/') ? `file://${path}` : path;
  if (!name || name === '<anonymous>') return `${spaces}at ${url}:${line}:${column}`;
  return `${spaces}at ${name} (${url}:${line}:${column})`;
}

// `Error: message`, then the frames, then the three frames Node.js adds for a
// module entry point.
function __lined_error_text(error, indent) {
  const head = `${error.name}: ${error.message}`;
  const stack = error.stack ? String(error.stack) : '';
  const frames = [];
  for (const line of stack.split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('at ')) frames.push(__lined_frame(trimmed, indent));
  }
  if (globalThis.__lined_module_entry === true) {
    const spaces = __lined_spaces(indent + 4);
    frames.push(`${spaces}at ModuleJob.run (node:internal/modules/esm/module_job:561:25)`);
    frames.push(`${spaces}at async node:internal/modules/esm/loader:647:26`);
    frames.push(`${spaces}at async asyncRunEntryPointWithESMLoader (node:internal/modules/run_main:101:5)`);
  }
  return frames.length === 0 ? head : `${head}\n${frames.join('\n')}`;
}

function __lined_inspect_value(value, depth, state, counts, indent, column) {
  if (value === null) return 'null';
  const kind = typeof value;
  if (kind === 'undefined') return 'undefined';
  if (kind === 'string') return __lined_quote_string(value);
  if (kind === 'number') return __lined_number_text(value);
  if (kind === 'bigint') return `${value}n`;
  if (kind === 'boolean') return String(value);
  if (kind === 'symbol') return String(value);
  if (kind === 'function') return __lined_function_text(value, depth, state, counts, indent, column);

  let prefix = '';
  if (state.refs.has(value)) return `[Circular *${state.refs.get(value)}]`;
  if ((counts.get(value) || 0) > 1) {
    const id = state.next;
    state.next += 1;
    state.refs.set(value, id);
    prefix = `<ref *${id}> `;
  }

  // Node.js shows a Buffer's bytes in hex, and stops at 50 bytes.
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(value)) {
    const limit = 50;
    let text = '<Buffer';
    for (let index = 0; index < value.length && index < limit; index += 1) {
      const byte = value[index];
      text += ' ' + __lined_hex_digits[byte >> 4] + __lined_hex_digits[byte & 0xf];
    }
    if (value.length > limit) text += ` ... ${value.length - limit} more bytes`;
    return prefix + text + '>';
  }
  if (value instanceof Date) return prefix + value.toISOString();
  if (value instanceof RegExp) return prefix + String(value);
  if (value instanceof Error) return prefix + __lined_error_text(value, indent);
  if (value instanceof Map) {
    if (depth > 2) return prefix + '[Map]';
    const parts = [];
    for (const [key, item] of value) {
      parts.push(
        `${__lined_inspect_value(key, depth + 1, state, counts, indent + 2, indent + 2)} => ${__lined_inspect_value(item, depth + 1, state, counts, indent + 2, indent + 2)}`,
      );
    }
    return prefix + `Map(${value.size}) ` + __lined_reduce(parts, '', '{', '}', indent);
  }
  if (value instanceof Set) {
    if (depth > 2) return prefix + '[Set]';
    const parts = [];
    for (const item of value) {
      parts.push(__lined_inspect_value(item, depth + 1, state, counts, indent + 2, indent + 2));
    }
    return prefix + `Set(${value.size}) ` + __lined_reduce(parts, '', '{', '}', indent);
  }
  if (Array.isArray(value)) {
    if (depth > 2) return prefix + '[Array]';
    return prefix + __lined_array_text(value, depth, state, counts, indent, column + prefix.length);
  }
  if (depth > 2) return prefix + '[Object]';
  return prefix + __lined_object_text(value, depth, state, counts, indent, column + prefix.length);
}

function __lined_inspect(value) {
  const counts = new Map();
  __lined_count_refs(value, counts, 0);
  return __lined_inspect_value(value, 0, { refs: new Map(), next: 1 }, counts, 0, 0);
}

// `console.log` prints a string as it is and inspects everything else.
// `column` is how much of the line is already there, for wrapping.
function __lined_show(value, column = 0) {
  if (typeof value === 'string') return value;
  const counts = new Map();
  __lined_count_refs(value, counts, 0);
  return __lined_inspect_value(value, 0, { refs: new Map(), next: 1 }, counts, 0, column);
}

globalThis.__lined_inspect = __lined_inspect;
globalThis.__lined_show = __lined_show;

// ---------------------------------------------------------------------------
// node:assert: the calls this repository's scripts use, and the deep compare
// behind them.
// ---------------------------------------------------------------------------
function __lined_assert_text(value) {
  if (typeof value === 'string') return `'${value}'`;
  if (typeof value === 'bigint') return `${value}n`;
  if (value === null || typeof value !== 'object') return String(value);
  if (Array.isArray(value)) return `[ ${value.map(__lined_inspect).join(', ')} ]`;
  if (value instanceof Date) return value.toISOString();
  return `{ ${Object.keys(value).map((key) => `${key}: ${__lined_inspect(value[key])}`).join(', ')} }`;
}
function __lined_deep_equal(actual, expected) {
  if (Object.is(actual, expected)) return true;
  if (typeof actual !== 'object' || typeof expected !== 'object' || actual === null || expected === null) {
    return false;
  }
  if (Array.isArray(actual) !== Array.isArray(expected)) return false;
  if (actual instanceof Date || expected instanceof Date) {
    return actual instanceof Date && expected instanceof Date && actual.getTime() === expected.getTime();
  }
  if (actual instanceof RegExp || expected instanceof RegExp) return String(actual) === String(expected);
  const actualKeys = Object.keys(actual).sort();
  const expectedKeys = Object.keys(expected).sort();
  if (actualKeys.length !== expectedKeys.length) return false;
  for (let index = 0; index < actualKeys.length; index += 1) {
    if (actualKeys[index] !== expectedKeys[index]) return false;
  }
  return actualKeys.every((key) => __lined_deep_equal(actual[key], expected[key]));
}

function __lined_assertion_error(message, actual, expected, operator) {
  const error = new Error(message);
  error.name = 'AssertionError';
  error.code = 'ERR_ASSERTION';
  error.actual = actual;
  error.expected = expected;
  error.operator = operator;
  return error;
}

function __lined_assert(value, message) {
  if (!value) {
    throw __lined_assertion_error(
      message === undefined ? `${__lined_assert_text(value)} == true` : String(message),
      value, true, '==',
    );
  }
}

__lined_assert.ok = __lined_assert;
__lined_assert.equal = (actual, expected, message) => {
  if (actual != expected) {
    throw __lined_assertion_error(
      message === undefined ? `${__lined_assert_text(actual)} == ${__lined_assert_text(expected)}` : String(message),
      actual, expected, '==',
    );
  }
};
__lined_assert.notEqual = (actual, expected, message) => {
  if (actual == expected) {
    throw __lined_assertion_error(
      message === undefined ? `${__lined_assert_text(actual)} != ${__lined_assert_text(expected)}` : String(message),
      actual, expected, '!=',
    );
  }
};
__lined_assert.strictEqual = (actual, expected, message) => {
  if (!Object.is(actual, expected)) {
    throw __lined_assertion_error(
      message === undefined
        ? `Expected values to be strictly equal:\n\n${__lined_assert_text(actual)} !== ${__lined_assert_text(expected)}\n`
        : String(message),
      actual, expected, 'strictEqual',
    );
  }
};
__lined_assert.notStrictEqual = (actual, expected, message) => {
  if (Object.is(actual, expected)) {
    throw __lined_assertion_error(
      message === undefined
        ? `Expected "actual" to be strictly unequal to:\n\n${__lined_assert_text(expected)}\n`
        : String(message),
      actual, expected, 'notStrictEqual',
    );
  }
};
__lined_assert.deepStrictEqual = (actual, expected, message) => {
  if (!__lined_deep_equal(actual, expected)) {
    throw __lined_assertion_error(
      message === undefined
        ? `Expected values to be strictly deep-equal:\n+ actual - expected\n\n+ ${__lined_assert_text(actual)}\n- ${__lined_assert_text(expected)}\n`
        : String(message),
      actual, expected, 'deepStrictEqual',
    );
  }
};
__lined_assert.notDeepStrictEqual = (actual, expected, message) => {
  if (__lined_deep_equal(actual, expected)) {
    throw __lined_assertion_error(
      message === undefined ? 'Expected "actual" not to be deep equal to "expected"' : String(message),
      actual, expected, 'notDeepStrictEqual',
    );
  }
};
__lined_assert.deepEqual = __lined_assert.deepStrictEqual;
__lined_assert.notDeepEqual = __lined_assert.notDeepStrictEqual;
__lined_assert.throws = (fn, expected, message) => {
  let threw = false;
  try {
    fn();
  } catch {
    threw = true;
  }
  if (!threw) {
    throw __lined_assertion_error(
      message === undefined ? 'Missing expected exception.' : String(message), undefined, expected, 'throws',
    );
  }
};
__lined_assert.doesNotThrow = (fn, message) => {
  try {
    fn();
  } catch (error) {
    throw __lined_assertion_error(
      message === undefined ? `Got unwanted exception.\n${String(error && error.message)}` : String(message),
      error, undefined, 'doesNotThrow',
    );
  }
};
__lined_assert.fail = (message) => {
  throw __lined_assertion_error(message === undefined ? 'Failed' : String(message), undefined, undefined, 'fail');
};
__lined_assert.ifError = (value) => {
  if (value !== null && value !== undefined) {
    throw value;
  }
};

// `node:assert/strict`: the same calls, all comparing strictly.
const __lined_assert_strict = (value, message) => __lined_assert(value, message);
for (const key of Object.keys(__lined_assert)) {
  __lined_assert_strict[key] = __lined_assert[key];
}
__lined_assert_strict.equal = __lined_assert.strictEqual;
__lined_assert_strict.notEqual = __lined_assert.notStrictEqual;
__lined_assert_strict.deepEqual = __lined_assert.deepStrictEqual;
__lined_assert_strict.notDeepEqual = __lined_assert.notDeepStrictEqual;
__lined_assert.strict = __lined_assert_strict;

globalThis.__lined_assert = __lined_assert;
globalThis.__lined_assert_strict = __lined_assert_strict;

globalThis.URL = URL;
globalThis.URLSearchParams = URLSearchParams;
globalThis.__lined_url = {
  URL,
  URLSearchParams,
  fileURLToPath,
  pathToFileURL,
};
globalThis.util.isDeepStrictEqual = (actual, expected) => __lined_deep_equal(actual, expected);

globalThis.__lined_module = {
  createRequire,
  builtinModules: ['fs', 'path', 'os', 'child_process', 'util', 'url', 'module', 'fs/promises'],
  isBuiltin: (name) => ['fs', 'path', 'os', 'child_process', 'util', 'url', 'module', 'fs/promises'].includes(name.replace(/^node:/, '')),
};
// ---------------------------------------------------------------------------
// `Buffer`: bytes, with Node.js's encodings
// ---------------------------------------------------------------------------
// A Buffer is a `Uint8Array` with Node.js's text encodings. `slice` is a view,
// as in Node.js, and `from` copies.
const __lined_hex_digits = '0123456789abcdef';
const __lined_base64_alphabet =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function __lined_utf8_bytes(text) {
  const out = [];
  for (let index = 0; index < text.length; index += 1) {
    let code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        index += 1;
      }
    }
    if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd;
    if (code < 0x80) {
      out.push(code);
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return out;
}

function __lined_utf8_text(bytes) {
  let out = '';
  let index = 0;
  while (index < bytes.length) {
    const first = bytes[index];
    let code = 0xfffd;
    let size = 1;
    if (first < 0x80) {
      code = first;
    } else if (first >= 0xc2 && first <= 0xdf && index + 1 < bytes.length) {
      code = ((first & 0x1f) << 6) | (bytes[index + 1] & 0x3f);
      size = 2;
    } else if (first >= 0xe0 && first <= 0xef && index + 2 < bytes.length) {
      code = ((first & 0x0f) << 12) | ((bytes[index + 1] & 0x3f) << 6) | (bytes[index + 2] & 0x3f);
      size = 3;
    } else if (first >= 0xf0 && first <= 0xf4 && index + 3 < bytes.length) {
      code =
        ((first & 0x07) << 18) |
        ((bytes[index + 1] & 0x3f) << 12) |
        ((bytes[index + 2] & 0x3f) << 6) |
        (bytes[index + 3] & 0x3f);
      size = 4;
    }
    if (code > 0x10ffff) code = 0xfffd;
    out += String.fromCodePoint(code);
    index += size;
  }
  return out;
}

function __lined_hex_bytes(text) {
  const clean = text.length % 2 === 0 ? text : text.slice(0, text.length - 1);
  const out = [];
  for (let index = 0; index < clean.length; index += 2) {
    out.push(parseInt(clean.slice(index, index + 2), 16) || 0);
  }
  return out;
}

function __lined_base64_bytes(text) {
  const clean = text.replace(/[^A-Za-z0-9+/]/g, '');
  const out = [];
  for (let index = 0; index < clean.length; index += 4) {
    const a = __lined_base64_alphabet.indexOf(clean[index]);
    const b = __lined_base64_alphabet.indexOf(clean[index + 1]);
    const c = __lined_base64_alphabet.indexOf(clean[index + 2]);
    const d = __lined_base64_alphabet.indexOf(clean[index + 3]);
    out.push((a << 2) | (b >> 4));
    if (c >= 0) out.push(((b & 0xf) << 4) | (c >> 2));
    if (d >= 0) out.push(((c & 0x3) << 6) | d);
  }
  return out;
}

function __lined_bytes_text(bytes, encoding) {
  const name = encoding === undefined ? 'utf8' : String(encoding).toLowerCase();
  if (name === 'utf8' || name === 'utf-8') return __lined_utf8_text(bytes);
  if (name === 'latin1' || name === 'binary') {
    let out = '';
    for (const byte of bytes) out += String.fromCharCode(byte);
    return out;
  }
  if (name === 'ascii') {
    let out = '';
    for (const byte of bytes) out += String.fromCharCode(byte & 0x7f);
    return out;
  }
  if (name === 'utf16le' || name === 'ucs2' || name === 'ucs-2') {
    let out = '';
    for (let index = 0; index + 1 < bytes.length; index += 2) {
      out += String.fromCharCode(bytes[index] | (bytes[index + 1] << 8));
    }
    return out;
  }
  if (name === 'hex') {
    let out = '';
    for (const byte of bytes) out += __lined_hex_digits[byte >> 4] + __lined_hex_digits[byte & 0xf];
    return out;
  }
  if (name === 'base64') {
    let out = '';
    let index = 0;
    while (index + 2 < bytes.length) {
      const value = (bytes[index] << 16) | (bytes[index + 1] << 8) | bytes[index + 2];
      out +=
        __lined_base64_alphabet[(value >> 18) & 0x3f] +
        __lined_base64_alphabet[(value >> 12) & 0x3f] +
        __lined_base64_alphabet[(value >> 6) & 0x3f] +
        __lined_base64_alphabet[value & 0x3f];
      index += 3;
    }
    if (bytes.length - index === 1) {
      const value = bytes[index] << 16;
      out += __lined_base64_alphabet[(value >> 18) & 0x3f] + __lined_base64_alphabet[(value >> 12) & 0x3f] + '==';
    } else if (bytes.length - index === 2) {
      const value = (bytes[index] << 16) | (bytes[index + 1] << 8);
      out +=
        __lined_base64_alphabet[(value >> 18) & 0x3f] +
        __lined_base64_alphabet[(value >> 12) & 0x3f] +
        __lined_base64_alphabet[(value >> 6) & 0x3f] +
        '=';
    }
    return out;
  }
  throw new TypeError(`Unknown encoding: ${encoding}`);
}

function __lined_encode_bytes(value, encoding) {
  const name = encoding === undefined ? 'utf8' : String(encoding).toLowerCase();
  const text = String(value);
  if (name === 'utf8' || name === 'utf-8') return __lined_utf8_bytes(text);
  if (name === 'latin1' || name === 'binary' || name === 'ascii') {
    const out = [];
    for (let index = 0; index < text.length; index += 1) out.push(text.charCodeAt(index) & 0xff);
    return out;
  }
  if (name === 'utf16le' || name === 'ucs2' || name === 'ucs-2') {
    const out = [];
    for (let index = 0; index < text.length; index += 1) {
      const code = text.charCodeAt(index);
      out.push(code & 0xff, code >> 8);
    }
    return out;
  }
  if (name === 'hex') return __lined_hex_bytes(text);
  if (name === 'base64') return __lined_base64_bytes(text);
  throw new TypeError(`Unknown encoding: ${encoding}`);
}

class Buffer extends Uint8Array {
  static from(value, encoding) {
    if (typeof value === 'string') {
      return new Buffer(__lined_encode_bytes(value, encoding));
    }
    if (value instanceof Uint8Array) {
      return new Buffer(Array.from(value));
    }
    if (value instanceof ArrayBuffer) {
      return new Buffer(new Uint8Array(value));
    }
    if (Array.isArray(value)) {
      return new Buffer(value);
    }
    if (value !== null && typeof value === 'object' && ArrayBuffer.isView(value)) {
      return new Buffer(Array.from(new Uint8Array(value.buffer)));
    }
    throw new TypeError('The first argument must be a string, a Buffer, an Array or an ArrayBuffer');
  }
  static alloc(size, fill) {
    const buffer = new Buffer(size);
    if (fill !== undefined) buffer.fill(fill);
    return buffer;
  }
  static allocUnsafe(size) {
    return new Buffer(size);
  }
  static concat(list, totalLength) {
    let length = 0;
    for (const item of list) length += item.length;
    const wanted = totalLength === undefined ? length : totalLength;
    const out = new Buffer(wanted);
    let offset = 0;
    for (const item of list) {
      for (let index = 0; index < item.length && offset < wanted; index += 1) {
        out[offset] = item[index];
        offset += 1;
      }
    }
    return out;
  }
  static isBuffer(value) {
    return value instanceof Buffer;
  }
  static byteLength(value, encoding) {
    if (typeof value === 'string') return __lined_encode_bytes(value, encoding).length;
    return value.length;
  }
  toString(encoding, start, end) {
    const from = start === undefined ? 0 : start;
    const to = end === undefined ? this.length : end;
    return __lined_bytes_text(this.subarray(from, to), encoding);
  }
  slice(start, end) {
    return this.subarray(start, end);
  }
  subarray(start, end) {
    return super.subarray(start, end);
  }
  equals(other) {
    if (this.length !== other.length) return false;
    for (let index = 0; index < this.length; index += 1) {
      if (this[index] !== other[index]) return false;
    }
    return true;
  }
  toJSON() {
    return { type: 'Buffer', data: Array.from(this) };
  }
}
globalThis.Buffer = Buffer;

// ---------------------------------------------------------------------------
// `node:crypto`
// ---------------------------------------------------------------------------
// A hash keeps the text it is given and hashes it once, at `digest`. The
// algorithms are the ones this repository uses: sha1, sha256 and sha512.
class __LinedHash {
  constructor(algorithm, key) {
    this._algorithm = String(algorithm).toLowerCase().replace(/-/g, '');
    this._key = key;
    this._data = '';
    this._done = false;
  }
  update(data) {
    if (this._done) throw new Error('digest() has already been called');
    this._data += String(data);
    return this;
  }
  digest(encoding) {
    this._done = true;
    const result = this._key === null
      ? __lined_hash(this._algorithm, this._data)
      : __lined_hmac(this._algorithm, this._key, this._data);
    const format = encoding === undefined ? 'hex' : String(encoding);
    if (format === 'hex') return result.hex;
    if (format === 'base64') return result.base64;
    throw new TypeError(`Unknown encoding: ${format}`);
  }
}

globalThis.__lined_crypto = {
  createHash(algorithm) {
    return new __LinedHash(algorithm, null);
  },
  createHmac(algorithm, key) {
    return new __LinedHash(algorithm, String(key));
  },
  randomUUID() {
    return __lined_random_uuid();
  },
  randomBytes(size) {
    return Buffer.from(__lined_random_bytes(size), 'hex');
  },
  timingSafeEqual(left, right) {
    if (left.length !== right.length) {
      const error = new RangeError('Input buffers must have the same byte length');
      error.code = 'ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH';
      throw error;
    }
    let difference = 0;
    for (let index = 0; index < left.length; index += 1) difference |= left[index] ^ right[index];
    return difference === 0;
  },
};

// ---------------------------------------------------------------------------
// `node:child_process`
// ---------------------------------------------------------------------------
// `spawn` starts a real program. The runtime polls its pipes and hands each
// chunk to these emitters, so `on('data')` and `await` both work.
class __LinedEmitter {
  constructor() {
    this._handlers = new Map();
  }
  on(name, handler) {
    const list = this._handlers.get(name) || [];
    list.push(handler);
    this._handlers.set(name, list);
    return this;
  }
  addListener(name, handler) {
    return this.on(name, handler);
  }
  once(name, handler) {
    const wrapper = (...args) => {
      this.off(name, wrapper);
      handler.apply(this, args);
    };
    wrapper._original = handler;
    return this.on(name, wrapper);
  }
  off(name, handler) {
    if (handler === undefined) {
      this._handlers.delete(name);
      return this;
    }
    const list = (this._handlers.get(name) || []).filter(
      (entry) => entry !== handler && entry._original !== handler,
    );
    this._handlers.set(name, list);
    return this;
  }
  removeListener(name, handler) {
    return this.off(name, handler);
  }
  removeAllListeners(name) {
    if (name === undefined) this._handlers.clear();
    else this._handlers.delete(name);
    return this;
  }
  listeners(name) {
    return this._handlers.get(name) || [];
  }
  emit(name, ...args) {
    const list = [...(this._handlers.get(name) || [])];
    for (const handler of list) handler.apply(this, args);
    return list.length > 0;
  }
}

class __LinedChildStream extends __LinedEmitter {
  constructor(child, name) {
    super();
    this._child = child;
    this._name = name;
  }
  setEncoding() {
    return this;
  }
  pause() {
    return this;
  }
  resume() {
    return this;
  }
  pipe(target) {
    this.on('data', (chunk) => target.write(chunk));
    return target;
  }
}

const __lined_children = new Map();

class __LinedChild extends __LinedEmitter {
  constructor(started, command, args) {
    super();
    if (started === null) {
      // A program that could not start: Node.js reports it as an `error`
      // event, after the caller has had a chance to attach a listener.
      this._id = -1;
      this.pid = undefined;
      this.spawnfile = command;
      this.spawnargs = [command, ...args];
      this.exitCode = null;
      this.signalCode = null;
      this.stdout = new __LinedChildStream(this, 'stdout');
      this.stderr = new __LinedChildStream(this, 'stderr');
      this.stdin = { write: () => false, end: () => this.stdin, on() { return this; } };
      return;
    }
    this._id = started.id;
    this.pid = started.pid;
    this.spawnfile = command;
    this.spawnargs = [command, ...args];
    this.exitCode = null;
    this.signalCode = null;
    this.stdout = new __LinedChildStream(this, 'stdout');
    this.stderr = new __LinedChildStream(this, 'stderr');
    const child = this;
    this.stdin = {
      write(text) {
        __lined_child_stdin(child._id, String(text), false);
        return true;
      },
      end(text) {
        __lined_child_stdin(child._id, text === undefined ? '' : String(text), true);
        return child.stdin;
      },
      on() {
        return this;
      },
      once() {
        return this;
      },
    };
    __lined_children.set(this._id, this);
  }
  kill(signal) {
    return __lined_child_kill(this._id, signal === undefined ? 'SIGTERM' : String(signal));
  }
  ref() {
    return this;
  }
  unref() {
    return this;
  }
}

globalThis.__lined_child_event = function (id, stream, text) {
  const child = __lined_children.get(id);
  if (!child) return;
  const target = stream === 'stderr' ? child.stderr : child.stdout;
  target.emit('data', text);
};

globalThis.__lined_child_exit = function (id, code, signal) {
  const child = __lined_children.get(id);
  if (!child) return;
  __lined_children.delete(id);
  child.exitCode = code;
  child.signalCode = signal;
  child.emit('exit', code, signal);
  child.emit('close', code, signal);
};

function __lined_env_pairs(env) {
  if (env === undefined || env === null) return null;
  return Object.keys(env).map((key) => `${key}=${env[key] === undefined ? '' : env[key]}`);
}

globalThis.child_process.spawn = function spawn(command, args, options) {
  const settings = options === undefined || options === null ? {} : options;
  const list = Array.isArray(args) ? args.map(String) : [];
  const cwd = settings.cwd === undefined || settings.cwd === null ? '' : String(settings.cwd);
  const stdio = settings.stdio === undefined ? ['ignore', 'pipe', 'pipe'] : settings.stdio;
  let started = null;
  let failure = null;
  try {
    started = __lined_spawn(
      String(command),
      list,
      cwd,
      __lined_env_pairs(settings.env),
      stdio,
      Boolean(settings.detached),
    );
  } catch (error) {
    failure = error;
  }
  const child = new __LinedChild(started, String(command), list);
  if (failure !== null) {
    Promise.resolve().then(() => {
      child.emit('error', failure);
      child.emit('close', failure.errno, null);
    });
  }
  return child;
};

globalThis.child_process.execFileSync = function execFileSync(command, args, options) {
  const settings = options === undefined || options === null ? {} : options;
  const list = Array.isArray(args) ? args.map(String) : [];
  const cwd = settings.cwd === undefined || settings.cwd === null ? '' : String(settings.cwd);
  return __lined_exec_file_sync(String(command), list, cwd, __lined_env_pairs(settings.env));
};

)LINED_JS";
