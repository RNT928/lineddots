// PostgreSQL worker. The server's store is synchronous (better-sqlite3), so the
// async `pg` client cannot run on the main thread without rewriting every
// caller. This worker owns the connection; the main thread blocks on Atomics
// until a result is ready — the same event-loop cost SQLite already paid, but
// with a network round-trip instead of a local file read.
//
// Plain .mjs on purpose: worker threads do not inherit the linedx loader.

import { parentPort, workerData } from 'node:worker_threads';
import pg from 'pg';

const { Client, types } = pg;

// BIGINT/NUMERIC default to strings in node-postgres. Every value this app
// stores is within Number's safe range (counts, XP, credits, ms timestamps,
// ratings), and the synchronous API expects numbers, as SQLite returned.
types.setTypeParser(20, (v) => Number(v));
types.setTypeParser(1700, (v) => Number(v));

const HEADER = 4;
const state = new Int32Array(workerData.buffer, 0, HEADER);
const bytes = new Uint8Array(workerData.buffer, HEADER * 4);

const encoder = new TextEncoder();

let client = null;
let connecting = null;

async function connect() {
  if (client) return client;
  if (connecting) return connecting;
  const next = new Client({
    connectionString: workerData.connectionString,
    application_name: 'lined',
    connectionTimeoutMillis: 10_000,
    // The game loop is blocked while a query runs; a stuck statement must not
    // hold it forever. Callers can still raise this per-session if needed.
    statement_timeout: 20_000,
    query_timeout: 25_000,
    keepAlive: true,
  });
  // The tunnel and the server both close idle or broken connections. Forget
  // the client (and any cached connect promise) so the next query reconnects.
  const forget = () => {
    if (client === next) client = null;
  };
  next.on('error', (err) => {
    console.error('[pg] connection error', err.message);
    forget();
  });
  next.on('end', forget);
  const pending = (async () => {
    await next.connect();
    client = next;
    console.log('[db] connected to Postgres');
    return next;
  })();
  connecting = pending;
  try {
    return await pending;
  } finally {
    // Keep `connecting` only while the connect is in flight. A resolved promise
    // left here would hand out a dead client after the connection drops.
    if (connecting === pending) connecting = null;
  }
}

function encode(value) {
  return JSON.stringify(value, (_key, v) => {
    if (Buffer.isBuffer(v)) return { __buffer: v.toString('base64') };
    // JSON.stringify calls Buffer.toJSON() BEFORE the replacer, so a bytea
    // column arrives here as { type: 'Buffer', data: [...] } instead of a
    // Buffer. Without this branch binary reads (weekly-challenge replays) were
    // shipped over the bridge as a number array and then served as JSON.
    if (
      v &&
      typeof v === 'object' &&
      v.type === 'Buffer' &&
      Array.isArray(v.data)
    ) {
      return { __buffer: Buffer.from(v.data).toString('base64') };
    }
    if (typeof v === 'bigint') return Number(v);
    if (v instanceof Date) return v.getTime();
    return v;
  });
}

function reply(seq, payload, isError) {
  const json = encode(payload);
  let encoded;
  try {
    encoded = encoder.encode(json);
  } catch {
    encoded = null;
  }
  if (!encoded || encoded.byteLength > bytes.byteLength) {
    const fallback = encoder.encode(
      JSON.stringify({
        error: `Postgres response too large (${encoded?.byteLength ?? 0} bytes)`,
      }),
    );
    bytes.set(fallback);
    Atomics.store(state, 1, fallback.byteLength);
    Atomics.store(state, 2, 1);
  } else {
    bytes.set(encoded);
    Atomics.store(state, 1, encoded.byteLength);
    Atomics.store(state, 2, isError ? 1 : 0);
  }
  Atomics.store(state, 0, seq);
  Atomics.notify(state, 0);
}

parentPort.on('message', async (msg) => {
  if (!msg || typeof msg.seq !== 'number') return;
  const { seq, sql, values, mode } = msg;
  try {
    const db = await connect();
    let rows = [];
    let rowCount = 0;
    if (mode === 'exec') {
      await db.query(sql);
    } else {
      const result = await db.query({ text: sql, values: values ?? [] });
      if (Array.isArray(result)) {
        const last = result[result.length - 1];
        rows = last?.rows ?? [];
        rowCount = last?.rowCount ?? 0;
      } else {
        rows = result.rows ?? [];
        rowCount = result.rowCount ?? 0;
      }
    }
    reply(seq, { rows, rowCount }, false);
  } catch (err) {
    const e = err instanceof Error ? err : new Error(String(err));
    // A terminated connection is unusable; let the next query reconnect. A
    // SQLSTATE (5 characters) is a server-side query error and leaves the
    // connection usable; anything else (network error, closed client, clean
    // server shutdown 08xxx / 57Pxx) means the connection is gone.
    const code = typeof e.code === 'string' ? e.code : '';
    const sqlState = /^[0-9A-Z]{5}$/.test(code);
    const connectionGone =
      !sqlState || code.startsWith('08') || ['57P01', '57P02', '57P03'].includes(code);
    if (connectionGone) {
      console.error('[pg] connection lost:', e.message, code);
      try {
        await client?.end();
      } catch {
        /* already gone */
      }
      client = null;
      connecting = null;
    }
    reply(seq, { error: e.message, code: e.code ?? null }, true);
  }
});
