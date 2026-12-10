# Breeze: pigeon race scoring

A service a pigeon club can use all season. Loft timers send events (arrivals, power cuts,
clock checks), owners report lost rings, and the club registers races. The service answers the
club's main dispute: **whose bird was fastest**, with the timers' failures and delays corrected
for.

- The brief is in [REQUIREMENTS.md](REQUIREMENTS.md) (a Markdown copy, in Ukrainian).
- Every gap in the brief and how it was filled is in [ASSUMPTIONS.md](ASSUMPTIONS.md); IDs like
  `A-CLK-4` are cited in code and test names.
- The decisions are in [docs/adr/](docs/adr/).
- The calculation with a worked example is in
  [docs/flow.svg](docs/flow.svg) (source: [docs/flow.excalidraw](docs/flow.excalidraw), open at
  excalidraw.com).

## Run it

You need only Docker.

```sh
docker compose up --build
```

This starts four services:

| Service | What it does |
|---|---|
| `db` | Postgres 17. Data is kept in the `pgdata` volume and survives `down`/`up`. |
| `migrate` | One-shot: applies the SQL migrations, then exits. |
| `app` | The API on <http://localhost:3000>. |
| `simulator` | Plays a season: a race every ~25 s, with the brief's failures injected. After each race it checks the API's results against its own ground truth. |

```sh
docker compose logs -f simulator   # one line per race, ending in MATCH or MISMATCH
docker compose down                # stop; data stays (add -v to wipe it)
```

If port 3000 is taken, use `APP_PORT=3300 docker compose up --build`. Everything has defaults;
[.env.example](.env.example) lists what can be changed.

### API

| Endpoint | Behaviour |
|---|---|
| `POST /events` | One JSON event per request (`race`, `arrival`, `power_on`, `clock_check`, `ring_replaced`). `202 {"status":"accepted"}`, also for duplicates. `400 {"error","details"}` only for unusable events. `403` for a cross-origin browser request (A-IN-7). |
| `GET /races/{race_id}/results` | `200 [{"ring":"UA-26-0001","speed_m_per_min":1234.56}]`, fastest first. `200 []` if no bird has finished yet. `404 {"error":"race_not_found","details":[]}` if the race was never registered. |
| `GET /healthz` | `200 {"status":"ok"}`. |

To try it quickly, load a demo race and read its results:

```sh
docker compose run --rm migrate node src/db/seed.ts
curl localhost:3000/races/demo-2026-06-01/results
# [{"ring":"UA-26-0001","speed_m_per_min":1000},{"ring":"UA-26-0003","speed_m_per_min":937.5},
#  {"ring":"UA-26-0002","speed_m_per_min":923.08}]
```

## Verify it

Everything runs in Docker:

```sh
./scripts/verify.sh
```

1. Builds and starts the stack.
2. **App:** typecheck, 147 unit tests, and 72 black-box e2e tests over HTTP against the running
   app.
3. **Simulator:** typecheck and 47 unit tests.
4. **Randomized check:** the simulator plays 10 races with doubled failure rates and exits
   non-zero on any mismatch, or if it compared no result at all. Verification is always on in
   this step, whatever `.env` says. Change it with `SIM_RACES` (a positive integer), `SIM_CHAOS`
   or `SIM_SEED`.

You can also run the steps one by one: `docker compose run --rm --build app-tests`,
`docker compose run --rm --build simulator-tests`, or
`docker compose run --rm -e SIM_RACES=5 simulator`.

## How the results are computed

![Required flow and a worked calculation example](docs/flow.svg)

Results are recalculated from all stored events on every `GET`
([ADR 0003](docs/adr/0003-store-raw-events-compute-on-read.md)). A late clock check or ring report
fixes the answer on the next read. For one race:

1. **Bird identity.** The entry ring plus every ring linked to it through `ring_replaced`, in
   either direction and through chains like A → B → C
   ([ADR 0005](docs/adr/0005-ring-identity-as-connected-components.md)). The output always shows
   the entry ring.
2. **Clock correction.** Each timer's events are split by `seq` into segments at each
   `power_on`. A segment's offset comes from a `clock_check` (`true_time - clock`). Before the
   first power cut the offset is 0. Arrivals in a later segment wait until it has a check
   ([ADR 0004](docs/adr/0004-clock-correction-by-seq-segments.md)).
3. **Finish.** The earliest corrected arrival of the bird strictly after `release_at`. This
   skips arrivals before release, repeat arrivals and birds that weren't entered.
4. **Speed.** `distances_m[entry.loft_id] * 60000 / flight_ms`, i.e. metres per flight minute.
   The distance belongs to the loft, so birds in one race fly different distances.
5. **Order.** Sorted by exact speed (fractions compared by cross-multiplication, so equal speeds
   really tie), then earlier finish, then ring (A-RES-5). The speed is rounded with
   `Math.round(x * 100) / 100` for display only (A-RES-4).

Data that looks wrong is logged by the app with the assumption ID, not returned. Examples: a
timer whose clock was off before any power cut (a "cheating" loft, `A-CLK-7`), ambiguous ring
links, an entry loft without a distance. See them with
`docker compose logs app | grep A-CLK-7`.

## Repository map

```
app/                 API: Node 24 + Fastify 5, TypeScript run natively (no build step)
  src/events/        POST /events: JSON schemas, strict timestamps, idempotent ingest
  src/results/       GET results: compute.ts (pure calculation), repository.ts, routes.ts
  src/db/            Drizzle schema, migrate.ts (one-shot), seed.ts
  drizzle/           committed SQL migrations
  test/              unit tests (node:test)
  e2e/               black-box HTTP suite, written before the implementation
simulator/           timer simulator + ground-truth self-check (no runtime deps, own README)
docs/adr/            architecture decision records
docs/flow.excalidraw required flow + worked calculation example (source)
docs/flow.svg        the same diagram rendered for GitHub (scripts/excalidraw_to_svg.py)
scripts/verify.sh    all checks, Docker only
ASSUMPTIONS.md       every decision the brief left open
AGENTS.md            instructions for any coding agent (generated with Codex)
CLAUDE.md            Claude Code instructions: imports AGENTS.md, adds architecture notes
```

## Decisions

| ADR | Decision |
|---|---|
| [0001](docs/adr/0001-postgres-as-separate-database.md) | Postgres as the separate database service (SQLite rejected: it would not be a separate service) |
| [0002](docs/adr/0002-drizzle-and-migrate-service.md) | Drizzle ORM; committed SQL migrations applied by a one-shot `migrate` service |
| [0003](docs/adr/0003-store-raw-events-compute-on-read.md) | Store raw events, compute results on read, so late events need no reprocessing |
| [0004](docs/adr/0004-clock-correction-by-seq-segments.md) | Clock correction by `seq` segments, using the first check after the arrival |
| [0005](docs/adr/0005-ring-identity-as-connected-components.md) | A bird is a connected component of rings, so chains work |
| [0006](docs/adr/0006-node24-native-typescript.md) | Node 24 native TypeScript, Fastify, pnpm, no build step |
| [0007](docs/adr/0007-testing-strategy.md) | Spec-first e2e suite plus a randomized ground-truth simulator |

## How AI agents were used

The work was done in Claude Code. One orchestrating session talked with me and handed out
bounded tasks to sub-agents. The commit history shows the steps; it is not squashed.

1. **Understanding the brief.** The agent converted the brief to Markdown and drew the flow.
   I then talked the model through with it: how `power_on` / `clock_check` combine, why
   `timer_id` cannot be mapped to `loft_id`, why ring chains matter, rounding, 404 vs `[]`. Every
   answer went into ASSUMPTIONS.md with an ID. Some of the agent's first answers were wrong and
   were corrected in that discussion. For example, it first invented a `timer_id = loft_id`
   mapping that the brief never gives.
2. **Spec before code.** A sub-agent wrote the 60-test e2e suite from REQUIREMENTS.md and
   ASSUMPTIONS.md alone. It checked the suite against a throwaway in-memory server and broke
   rules on purpose to see each target test fail. Its open questions were resolved in
   ASSUMPTIONS.md before any implementation.
3. **Implementation in sequence,** one sub-agent per step, each with explicit contracts and file
   boundaries: skeleton + compose → data layer and ingest → `migrate` service → results
   calculation → simulator. Each was told to report problems with the spec instead of quietly
   changing tests.
4. **Verification by the orchestrator, not just the sub-agents' reports.** After every step the
   tests were rerun against the real Docker stack before committing. Inconsistencies the agents
   reported (for example two different 404 body shapes) were settled in ASSUMPTIONS.md, and the
   tests were aligned.
5. **An independent oracle.** The simulator re-implements the rules from the documents, not from
   the app's code. Its randomized checks found no app bugs. They did find a wrong claim in the
   orchestrating agent's A-CLK-4 reasoning, which is now corrected and documented.

### Instructions for agents

Two instruction files are committed, so the next agent (or reviewer) starts with the same
context:

- **[AGENTS.md](AGENTS.md)** is the tool-neutral guide that Codex and other agents read. It was
  generated with Codex from the finished repository, then extended with the rule to run
  `./scripts/verify.sh` before committing. It covers project structure, commands, code style,
  tests and commit conventions.
- **[CLAUDE.md](CLAUDE.md)** is for Claude Code. It was generated in a separate, parallel Claude
  Code session. It imports AGENTS.md (`@AGENTS.md`) instead of repeating it, and adds what an
  agent needs before changing code:
  - the request paths for events and results;
  - why `compute.ts` must stay pure and why results must not be cached (ADR 0003);
  - the Ajv settings that the validation rules depend on;
  - the rule that the simulator never imports from `app/`, so a scoring change must update the
    app, the simulator's oracle and ASSUMPTIONS.md together;
  - how to find everything for a rule by grepping its assumption ID.

Generating both files from the finished code, rather than writing them up front, keeps them
describing what the repository actually does. `scripts/verify.sh` is the check every step had to
pass, and both files point to it.

## Limitations and what is not done

- **Only the main dispute is closed.** The service answers "whose bird is fastest". The others in
  the brief (a cheating loft, reliability, weather) are not exposed as API endpoints. The data is
  there, and the cheating loft is already detected in the logs (A-CLK-7).
- **If the judge sets the clock** instead of only comparing, an arrival after the last check of a
  segment keeps that check's pre-correction offset (A-CLK-4). The brief gives no way to tell
  these cases apart.
- **A ring replacement that is never reported cannot be recovered.** The bird is absent from the
  results (A-RING-4).
- **No authentication and no UI.** Neither is in scope for the brief.
- **ID length.** IDs are limited to 256 code points (A-IN-4a); a longer one is rejected with
  400. Every accepted `race_id` is routable at `/races/{race_id}/results`.
