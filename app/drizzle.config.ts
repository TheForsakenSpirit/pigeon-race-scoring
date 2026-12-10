// drizzle-kit configuration. Only `drizzle-kit generate` is used: migrations are committed SQL
// in ./drizzle and applied by `node src/db/migrate.ts`. Never use `drizzle-kit push`.

import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
  strict: true,
  verbose: true,
});
