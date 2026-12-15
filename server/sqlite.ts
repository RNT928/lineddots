// The shared store connection. When DATABASE_URL is set the server uses
// PostgreSQL through a synchronous bridge (server/pg-bridge.ts); otherwise it
// keeps the single SQLite file (WAL) that local development and the standalone
// Docker image use.
//
// db.ts and the economy modules (economy.ts / market.ts / trades.ts) all import
// this module so there is a single handle and no import cycle between them.

import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { createPgDatabase } from './pg-bridge';

const dataDir = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(process.cwd(), 'data');
fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });

export const databasePath = process.env.DATABASE_PATH
  ? path.resolve(process.env.DATABASE_PATH)
  : path.join(dataDir, 'lined.sqlite');

// The shared database lives behind db.lineddots.win. Every app image starts a
// local cloudflared access TCP proxy at 127.0.0.1:5432 (see
// scripts/docker-entrypoint.sh). With no DATABASE_URL, build the connection
// from that hardcoded tunnel host using the shared POSTGRES_PASSWORD.
const explicitDatabaseUrl = (process.env.DATABASE_URL ?? '').trim();
const tunnelPassword = process.env.POSTGRES_PASSWORD ?? '';
const tunnelDatabaseUrl = tunnelPassword
  ? `postgres://lined:${encodeURIComponent(tunnelPassword)}@127.0.0.1:5432/lined`
  : '';
const databaseUrl = explicitDatabaseUrl || tunnelDatabaseUrl;
export const usingPostgres = !!databaseUrl;

function open(): Database.Database {
  if (usingPostgres) {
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
