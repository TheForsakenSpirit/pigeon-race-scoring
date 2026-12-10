# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

The conventions above (style, commits, `./scripts/verify.sh` before committing) apply. This file adds what AGENTS.md leaves out.

## Commands

The packages have no build step. Node 24 runs the `.ts` sources directly using native type stripping, and `tsc` only typechecks (`noEmit`, `erasableSyntaxOnly`). Avoid TypeScript features that need a transform, such as enums, namespaces, and parameter properties.

```sh
# Single test file / single test (from app/ or simulator/)
node --test test/compute.test.ts
node --test --test-name-pattern="A-CLK-4" test/compute.test.ts

# e2e against a running API (default BASE_URL=http://localhost:3000)
BASE_URL=http://localhost:3300 node --test e2e/clock.test.ts

# Docker-only equivalents (no host Node needed)
docker compose run --rm --build app-tests         # typecheck + unit + e2e against the `app` service
docker compose run --rm --build simulator-tests
docker compose run --rm -e SIM_RACES=5 -e SIM_TIME_SCALE=0 -e SIM_SEED=foo simulator   # reproducible randomized check

# Demo data, then inspect warnings tagged with assumption IDs
docker compose run --rm migrate node src/db/seed.ts
docker compose logs app | grep A-CLK-7
```

Compose does not publish the database port. To run `pnpm dev` on the host against the compose DB, uncomment the `ports` block on `db` in `docker-compose.yml`.

## Architecture

**Store raw events and compute on read (ADR 0003).** `POST /events` only validates and stores. Every `GET /races/{id}/results` reloads everything relevant and recomputes from scratch. A late `clock_check` or `ring_replaced` therefore needs no reprocessing. Do not add derived or cached result tables.

**Request path for events:** `events/schema.ts` (Ajv JSON schema, a discriminated union on `type`) → `events/routes.ts` → `events/ingest.ts`. Ingest normalizes numeric IDs to strings (A-IN-4a: `7` and `"7"` are the same ID) and inserts with `ON CONFLICT DO NOTHING`, so retries and duplicates are idempotent. The route returns 202 for stored, duplicate, and conflicting events alike. It returns 400 only for events it cannot use. The seed script uses the same ingest function.

**Request path for results:** `results/routes.ts` → `results/repository.ts` → `results/compute.ts`.
- `repository.ts` runs three reads in a single read-only REPEATABLE READ transaction:
  1. the race;
  2. every `power_on`/`clock_check` of the timers that recorded an arrival for this race, plus those arrivals, ordered by `(timer_id, seq)`;
  3. the connected components of ring links around the entered rings.
- `compute.ts` is **pure**: it has no DB, no Fastify, and no clock. It returns the results plus diagnostics, which the route logs. Most scoring logic and unit tests live here. The steps are clock segments by `seq` cut at `power_on` (ADR 0004), bird identity as connected components of rings (ADR 0005), the earliest corrected arrival strictly after `release_at`, and speed and ordering (A-RES-*).

**Dependency injection for tests:** `buildApp()` in `app.ts` accepts `db`, or the `ingest` and `loadRace` overrides. Unit tests call `buildApp({ loadRace })` with in-memory inputs and use `app.inject`, so they need no database. The database comes from `DATABASE_URL` if set, otherwise from node-postgres's `PG*` variables if `PGHOST` is set (compose passes `PGHOST`, `PGUSER`, `PGPASSWORD`, ... so the password needs no URL encoding). With neither, the app still starts: `/healthz` works, and the DB routes return 503.

**Fastify Ajv settings matter:** `app.ts` sets `coerceTypes: false` (A-IN-4 rejects `"1"` for `seq`), `removeAdditional: false` (the posted body is stored raw in `payload` for audit), and `discriminator: true`. The events plugin replaces all content-type parsers so that any body is parsed as JSON; to keep that from opening the endpoint to cross-site browser POSTs, it refuses a request whose `Origin` is not same-origin (A-IN-7).

**DB schema** (`db/schema.ts`): `timer_events` holds arrivals, `power_on`, and `clock_check` in one table with PK `(timer_id, seq)`. `races` keeps `entries` and `distances_m` as jsonb, and the first race posted wins. `ring_links` stores undirected edges. Migrations are generated SQL in `app/drizzle/`. The one-shot compose `migrate` service applies them before `app` starts.

**Simulator** (`simulator/`): this independent oracle has no runtime deps and **must never import from `app/`**. It re-implements the rules from REQUIREMENTS.md and ASSUMPTIONS.md, sends events over HTTP with injected failures (duplicates, reordering, silent timers, power cuts, late ring reports), and compares the API's results with its own ground truth (`src/expected.ts`). If you change a scoring rule, update both the app and the simulator's expected-results logic, as well as ASSUMPTIONS.md.

## Assumption IDs

ASSUMPTIONS.md gives every scoring and ingest decision an ID (`A-IN-*`, `A-CLK-*`, `A-RING-*`, `A-RACE-*`, `A-RES-*`). The same IDs appear in code comments, test names, and log messages. Cite the relevant ID when you change behavior. To find all code and tests for a rule, grep for its ID.

The e2e suite in `app/e2e/` was written from the spec before the implementation, and it is black-box: it uses HTTP only and never imports from `src/`. When a test and the implementation disagree, check REQUIREMENTS.md and ASSUMPTIONS.md before changing the test.
