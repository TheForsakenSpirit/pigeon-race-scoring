import Fastify from 'fastify';
import type { FastifyInstance, FastifyServerOptions } from 'fastify';
import type { Config } from './config.ts';

export interface BuildAppOptions {
  config?: Partial<Config>;
  logger?: FastifyServerOptions['logger'];
}

export function buildApp(options: BuildAppOptions = {}): FastifyInstance {
  const app = Fastify({
    logger: options.logger ?? { level: options.config?.logLevel ?? 'info' },
  });

  app.get('/healthz', async () => ({ status: 'ok' }));

  return app;
}
