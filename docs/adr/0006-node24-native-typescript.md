# ADR 0006: Node 24 with native TypeScript (no build step), Fastify, pnpm

- Status: accepted

## Context

The task has a 4-hour budget and a reviewer with 30 minutes and a clean Docker machine. The
fewer moving parts between source and running process, the better.

## Decision

- **Runtime:** Node 24 runs `.ts` files directly through type stripping. tsconfig has
  `erasableSyntaxOnly`, so no enums, namespaces or parameter properties, and relative imports
  use `.ts` extensions. `tsc` only typechecks.
- **Framework:** Fastify 5, chosen for JSON-schema validation and response schemas, `inject()`
  for tests, and its built-in pino logging.
- **Tooling:** pnpm with a pinned `packageManager` and frozen lockfiles. Tests use `node:test`.
- **Images:** `node:24-alpine`, which is multi-arch. Each Dockerfile has a `test` target, so
  tests also run with Docker only.

## Alternatives considered

- **tsc build / tsx / ts-node.** These add a build step or a loader, and the dist output can
  drift from the source.
- **Express.** It has no built-in schema validation or response serialization.
- **Jest/Vitest.** An extra dependency, while `node:test` is enough here.

## Consequences

- The code you read is exactly what runs. Images are small, and starting is just
  `node src/server.ts`.
- Some TypeScript features are unavailable (enums and the like). That is fine for this codebase.
