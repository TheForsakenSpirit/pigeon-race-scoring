// Postgres connection pool + Drizzle instance.
//
// The pool is lazy: nothing connects until the first query, so the app (and /healthz) starts
// even when the database is not reachable yet.

import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { databaseConfig } from '../config.ts';
import type { DatabaseConfig } from '../config.ts';
import * as schema from './schema.ts';

export type Db = NodePgDatabase<typeof schema>;

export interface Database {
  db: Db;
  pool: pg.Pool;
  /** Ends the pool. Safe to call more than once. */
  close(): Promise<void>;
}

/**
 * Without a connection string, node-postgres takes host, port, user, password and database from
 * PGHOST, PGPORT, PGUSER, PGPASSWORD and PGDATABASE (see DatabaseConfig).
 */
export function createDatabase(config: DatabaseConfig): Database {
  const pool = new pg.Pool({ connectionString: config.connectionString, max: 10, connectionTimeoutMillis: 5_000 });
  // An idle client can fail (e.g. the database restarts). Without a listener that error would
  // crash the process; the pool drops the client and the next query gets a fresh one.
  pool.on('error', (err) => {
    console.error('postgres pool: idle client error', err);
  });
  const db = drizzle(pool, { schema });
  let closing: Promise<void> | undefined;
  return {
    db,
    pool,
    close: () => (closing ??= pool.end()),
  };
}

/** Reads the database settings (DATABASE_URL or PG*) or exits with a clear message. For the CLI entrypoints. */
export function requireDatabaseConfig(env: NodeJS.ProcessEnv = process.env): DatabaseConfig {
  const config = databaseConfig(env);
  if (!config) {
    console.error('no database configured: set DATABASE_URL, or PGHOST (with PGPORT, PGUSER, PGPASSWORD, PGDATABASE)');
    process.exit(2);
  }
  return config;
}
