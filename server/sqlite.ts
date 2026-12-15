// The shared store connection. When DATABASE_URL is set the server uses
// PostgreSQL through a synchronous bridge (server/pg-bridge.ts); otherwise it
// keeps the single SQLite file (WAL) that local development and the standalone
// Docker image use.
//
// db.ts and the economy modules (economy.ts / market.ts / trades.ts) all import
// this module so there is a single handle and no import cycle between them.

import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { createPgDatabase } from './pg-bridge';

const dataDir = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(process.cwd(), 'data');
fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });

export const databasePath = process.env.DATABASE_PATH
  ? path.resolve(process.env.DATABASE_PATH)
  : path.join(dataDir, 'lined.sqlite');

// The shared database lives behind db.lineddots.win. Every app container runs a
// local cloudflared access TCP proxy at 127.0.0.1:5432 (see
// scripts/docker-entrypoint.sh). Older images do not have that entrypoint yet,
// so the server also starts the proxy itself when the port is not open. With no
// DATABASE_URL, build the connection from the hardcoded tunnel host using the
// shared POSTGRES_PASSWORD.
const TUNNEL_DB_HOSTNAME = 'db.lineddots.win';
const TUNNEL_LOCAL_PORT = 5432;
const TUNNEL_LOCAL_URL = `127.0.0.1:${TUNNEL_LOCAL_PORT}`;
const explicitDatabaseUrl = (process.env.DATABASE_URL ?? '').trim();
const tunnelPassword = process.env.POSTGRES_PASSWORD ?? '';
// The db image is stock postgres:17. Without POSTGRES_USER / POSTGRES_DB it
// creates the role and database `postgres`; compose sets both to `lined` and
// passes an explicit DATABASE_URL instead. Read the same names here so a
// deployment only needs POSTGRES_PASSWORD.
const tunnelUser = process.env.POSTGRES_USER?.trim() || 'postgres';
const tunnelDatabase = process.env.POSTGRES_DB?.trim() || 'postgres';
const tunnelDatabaseUrl = tunnelPassword
  ? `postgres://${encodeURIComponent(tunnelUser)}:${encodeURIComponent(tunnelPassword)}@${TUNNEL_LOCAL_URL}/${encodeURIComponent(tunnelDatabase)}`
  : '';
const databaseUrl = explicitDatabaseUrl || tunnelDatabaseUrl;
export const usingPostgres = !!databaseUrl;

function tunnelPortOpen(): boolean {
  const probe = spawnSync(
    process.execPath,
    [
      '-e',
      `const s=require('node:net').connect(${TUNNEL_LOCAL_PORT},'127.0.0.1');s.on('connect',()=>{s.end();process.exit(0)});s.on('error',()=>process.exit(1));setTimeout(()=>process.exit(1),500);`,
    ],
    { stdio: 'ignore', timeout: 1_500 },
  );
  return probe.status === 0;
}

function ensureDbTunnelProxy(): void {
  if (tunnelPortOpen()) return;
  console.log(
    `[db-tunnel] starting cloudflared access tcp for ${TUNNEL_DB_HOSTNAME} on ${TUNNEL_LOCAL_URL}`,
  );
  const child = spawn(
    'cloudflared',
    ['access', 'tcp', '--hostname', TUNNEL_DB_HOSTNAME, '--url', TUNNEL_LOCAL_URL],
    { stdio: ['ignore', 'inherit', 'inherit'] },
  );
  let spawnError = '';
  child.on('error', (err) => {
    spawnError = err.message;
    console.error('[db-tunnel] cloudflared failed to start:', err.message);
  });
  process.once('exit', () => {
    try {
      child.kill('SIGTERM');
    } catch {
      /* already gone */
    }
  });
  const stopAt = Date.now() + 15_000;
  while (Date.now() < stopAt) {
    if (tunnelPortOpen()) {
      console.log(`[db-tunnel] local proxy ready on ${TUNNEL_LOCAL_URL}`);
      return;
    }
    if (spawnError || child.exitCode !== null) break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
  }
  throw new Error(
    `could not start cloudflared access tcp for ${TUNNEL_DB_HOSTNAME}${spawnError ? `: ${spawnError}` : ''}`,
  );
}

function open(): Database.Database {
  if (usingPostgres) {
    if (!explicitDatabaseUrl) ensureDbTunnelProxy();
    console.log(
      explicitDatabaseUrl
        ? '[db] using PostgreSQL from DATABASE_URL'
        : '[db] using PostgreSQL through the db.lineddots.win tunnel',
    );
    return createPgDatabase(databaseUrl) as unknown as Database.Database;
  }
  // Production must use the shared database service. A missing database
  // setting used to fall back to a container-local SQLite file, so services
  // silently split accounts, sessions and progression across different stores.
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'POSTGRES_PASSWORD (or DATABASE_URL) is required in production; connect to the db.lineddots.win database',
    );
  }
  const sqlite = new Database(databasePath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('busy_timeout = 5000');
  // WAL + NORMAL: fsync only at checkpoint instead of on every commit. Still
  // crash-safe (only an OS/power loss in the small WAL window can lose the last
  // few transactions — acceptable for game stats), and it removes a synchronous
  // fsync from the shared event loop on every write. Match-end stat writes and
  // logins no longer risk stalling the 64Hz game tick on a slow (e.g.
  // network-backed) disk.
  sqlite.pragma('synchronous = NORMAL');
  return sqlite;
}

export const sqlite = open();

// Additive column migration. SQLite has no `ADD COLUMN IF NOT EXISTS` and there is
// no migration framework, so every add is guarded by a schema read. Two machines
// can boot on the same fresh store at the same moment (docs/MULTI-SERVER.md):
// both read the old schema and both run the ALTER. The loser gets "duplicate
// column" (Postgres: "already exists"), which is the state it wanted, so it
// carries on instead of failing to start.
export function addColumn(table: string, ddl: string): void {
  try {
    sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  } catch (err) {
    const message = String((err as Error)?.message ?? err);
    if (!/duplicate column|already exists/i.test(message)) throw err;
  }
}
