/**
 * How to reach Postgres. With a `connectionString` (DATABASE_URL), that URL; without one,
 * node-postgres reads the discrete PG* variables (PGHOST, PGPORT, PGUSER, PGPASSWORD,
 * PGDATABASE), which take any password literally, with no URL encoding.
 */
export interface DatabaseConfig {
  connectionString?: string;
}

export interface Config {
  host: string;
  port: number;
  /** Undefined when no database is configured: the DB routes then answer 503. */
  database: DatabaseConfig | undefined;
  logLevel: string;
}

/**
 * DATABASE_URL if set, else node-postgres's PG* variables if PGHOST is set (docker-compose
 * passes those), else no database. PGHOST is the marker because without it node-postgres
 * would silently fall back to localhost.
 */
export function databaseConfig(env: NodeJS.ProcessEnv = process.env): DatabaseConfig | undefined {
  if (env.DATABASE_URL) return { connectionString: env.DATABASE_URL };
  if (env.PGHOST) return {};
  return undefined;
}

function parsePort(value: string | undefined, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid PORT: ${value}`);
  }
  return port;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    host: env.HOST || '0.0.0.0',
    port: parsePort(env.PORT, 3000),
    database: databaseConfig(env),
    logLevel: env.LOG_LEVEL || 'info',
  };
}
