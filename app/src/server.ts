import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';
import { createDatabase } from './db/client.ts';

const config = loadConfig();
// The pool is lazy, so a database that is not up yet does not block startup or /healthz.
const database = config.database ? createDatabase(config.database) : undefined;
const app = buildApp({ config, db: database?.db });

if (database) {
  app.addHook('onClose', () => database.close());
}

let shuttingDown = false;

async function shutdown(signal: NodeJS.Signals): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info({ signal }, 'shutting down');
  try {
    await app.close();
    process.exit(0);
  } catch (err) {
    app.log.error(err, 'error during shutdown');
    process.exit(1);
  }
}

process.once('SIGTERM', (signal) => void shutdown(signal));
process.once('SIGINT', (signal) => void shutdown(signal));

if (!database) {
  app.log.warn(
    'no database configured (neither DATABASE_URL nor PGHOST is set); POST /events and GET /races/:race_id/results will answer 503',
  );
}

try {
  await app.listen({ host: config.host, port: config.port });
} catch (err) {
  app.log.error(err);
  process.exit(1);
}
