# ADR 0001: Postgres as the separate database service

- Status: accepted
- Related: Requirement 1, A-INF-1, A-IN-2

## Context

Requirement 1 says `docker compose up` must start the app, **the database as a separate service**
and the simulator. One club produces a few thousand events a season, so load does not drive the
choice. What matters is meeting the requirement honestly, idempotent ingest under retries, and
a setup a reviewer can run on a clean amd64 or arm64 machine.

## Decision

Use Postgres 17 (`postgres:17-alpine`), with a named volume and a `pg_isready` healthcheck. The
database port is not published; only the app talks to it, over the compose network.

## Alternatives considered

- **SQLite inside the app container.** It is the simplest option and would handle the load easily.
  But it is embedded, so there would be no database service. A container that only holds the
  volume would tick the box in name only.
- **SQLite servers (rqlite, libSQL `sqld`).** They are real separate services, but they are
  unusual dependencies, talk over HTTP instead of a normal driver, and make migration tooling
  harder.
- **MySQL/MariaDB.** It would work just as well; Postgres has better `jsonb` and recursive CTEs,
  and the team knows it better.

## Consequences

- Duplicate handling lives in the database: primary keys plus `INSERT ... ON CONFLICT DO NOTHING`
  (A-IN-2), with no locking logic in the app.
- `timestamptz(3)` stores the ISO 8601 UTC times at millisecond precision (A-IN-5).
- The startup order matters (db healthy → migrate → app), which compose expresses with
  `depends_on` conditions.
