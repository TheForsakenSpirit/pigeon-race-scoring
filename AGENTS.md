# Repository Guidelines

## Project Structure

Breeze scores pigeon races from timer events. The Fastify API lives in `app/src/`. Use `events/` for validation and ingestion, `results/` for scoring and result queries, and `db/` for the Drizzle schema and database access. SQL migrations and their metadata live in `app/drizzle/`. The independent timer simulator in `simulator/` sends events over HTTP and checks the resulting standings.

Consult `REQUIREMENTS.md` for the API contract and `ASSUMPTIONS.md` for scoring decisions. The scoring flow is illustrated in `docs/flow.excalidraw`.

## Build and Development

- From the repository root, run `docker compose up -d --build` to build the images, start PostgreSQL, apply migrations, and launch the API and simulator. The API defaults to `http://localhost:3000`.
- Use Node.js 24 and pnpm 10.33.2 for local development. Run `pnpm install --frozen-lockfile` in the package you are editing (`app/` or `simulator/`).
- From `app/`, run `pnpm dev` for watch mode. Set `DATABASE_URL` (or the `PGHOST`, `PGUSER`, `PGPASSWORD`, `PGDATABASE` variables) to a reachable PostgreSQL instance for database-backed routes.
- After editing `app/src/db/schema.ts`, run `pnpm db:generate` from `app/` and commit the generated migration and metadata together.

## Coding Style

Follow the existing TypeScript style with two-space indentation, single quotes, and semicolons. Use camelCase for functions and variables, PascalCase for types, and the documented snake_case fields in HTTP payloads. Include `.ts` extensions in relative imports and use `import type` for type-only dependencies. Run `pnpm typecheck` in each changed package.

## Testing

Both packages use Node’s built-in test runner. Name tests `*.test.ts`, place them in the package’s `test/` directory, and run `pnpm test` from the package root. For API behavior across requests, add a case to `app/e2e/`. Run `pnpm test:e2e` from `app/` against the running API. Use `uid()` from `e2e/helpers.ts` to isolate test data across runs against a persistent database.

Before committing, run `./scripts/verify.sh` from the repository root. It runs every check with Docker only: typecheck, unit and e2e tests, simulator tests, and a randomized simulator check that must end in `0 MISMATCH`.

## Commits and Pull Requests

Use a short imperative subject that names the affected behavior, such as `Add clock drift cases to results tests`. In the pull request, describe the behavior change and list the checks you ran. Reference the relevant assumption when changing scoring rules.
