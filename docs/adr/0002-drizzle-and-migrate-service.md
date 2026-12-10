# ADR 0002: Drizzle ORM, committed SQL migrations and a one-shot `migrate` service

- Status: accepted
- Related: ADR 0001, ADR 0006

## Context

The schema has to exist before the first event arrives. The data also has to survive
`docker compose down`/`up`, and schema changes have to apply to an existing volume. There is no
reference data to seed: every row comes from events.

## Decision

- **Schema:** Drizzle ORM 0.45 with `pg`. The schema is in TypeScript (`app/src/db/schema.ts`).
- **Migrations:** `drizzle-kit generate` writes plain SQL into `app/drizzle/`, and the files are
  committed. `drizzle-kit push` is never used.
- **Applying them:** a one-shot compose service `migrate` runs `node src/db/migrate.ts`, Drizzle's
  migrator. It uses the app image, so the image is built once. The app starts only after the
  service completes successfully.
- **Seed:** not run automatically. The simulator provides demo data. `src/db/seed.ts` loads one
  demo race through the same ingest service as the API, so running it again is a no-op.

## Alternatives considered

- **`/docker-entrypoint-initdb.d/*.sql`.** It runs only on an empty volume, so later schema
  changes never apply to existing data. It also puts the schema in the database container
  instead of with the code that uses it.
- **The app migrates itself at startup.** That mixes migrating with serving, and makes app
  health depend on schema work.
- **Raw SQL plus a hand-written runner.** It is about 40 lines and works, but loses typed
  queries.

## Consequences

- The reviewer can read the schema as SQL (`app/drizzle/0000_init.sql`).
- A failed migration stops the stack before the app starts; the reason is in
  `docker compose logs migrate`.
- drizzle-kit is a dev dependency and is not in the runtime image.
