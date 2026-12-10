# Timer simulator

Plays a pigeon-racing season against the app, over HTTP only, with the same protocol a real
club and its loft timers would use (`POST /events`, one JSON event per request). It knows the
ground truth of everything it simulates, so after every race it also **checks the app**: it
works out what `GET /races/{race_id}/results` must return and logs `MATCH` or `MISMATCH`.

It is a separate package with no runtime dependencies (built-in `fetch`) and never imports code
from `app/`. `docker compose up` starts it as the `simulator` service.

```sh
docker compose up -d --build
docker compose logs -f simulator              # one line per race, MATCH/MISMATCH

# Randomized end-to-end check: N races, then exit 0 if every result matched, 1 otherwise.
docker compose run --rm -e SIM_RACES=5 simulator
docker compose run --rm -e SIM_RACES=30 -e SIM_TIME_SCALE=0 -e SIM_CHAOS=4 -e SIM_SEED=storm1 simulator   # fast + stressed

# Without Docker (app on localhost:3000):
cd simulator && pnpm install && pnpm check        # = SIM_RACES=5 node src/main.ts
pnpm test && pnpm typecheck
```

## What it simulates

**The club.** `SIM_LOFTS` lofts (default 5), each 60-180 km from the release point, each with one
timer and 3-6 birds (`SIM_BIRDS_MIN`/`SIM_BIRDS_MAX`). Rings look like
`UA-26-<RUNID>-0007`. Every bird has a base speed (1050-1350 m/min) and a reliability (90-99 %
chance of coming home); one bird per club keeps getting lost (60 %). With probability
`SIM_P_CHEAT_LOFT` one loft is a "cheating" loft (see below).

**The season.** A race every `SIM_RACE_INTERVAL_MS` (25 s) of real time; in simulated time the
races are a week apart, starting Sunday 2026-04-05, release around 06:00-07:30 UTC. A race window
runs from an hour before the release until 15 minutes after the last arrival, and plays at
`SIM_TIME_SCALE` simulated seconds per real second (1500: a ~6 h window takes ~15 s). Each race:

1. Between races some birds lose their ring and get a new one (`SIM_P_RING_LOSS`).
2. The club enters about 80 % of the birds (`SIM_ENTRY_RATE`), each under the ring it reads at
   basketing or, with `SIM_P_ENTRY_OLD_RING`, under the ring in the club book (which can be an old
   one), and posts the `race` event with every loft's distance.
3. Weather: one factor per race (0.7-1.2) scales every bird's speed; a headwind doubles losses.
4. Birds fly home: `distance / (speed × weather × ±4 % noise)`, whole seconds; some get lost and
   never arrive; loft-mates sometimes drop in the same second (ties).
5. Timers record everything that enters the loft, with their own clock: the finish, repeat
   arrivals, entered birds recorded before the release, birds not entered at all.
6. Clock trouble and delivery trouble, as below. Then the self-check.

### The protocol's facts, and how they are injected

| Fact (brief, "Факти") | Simulation | Knob (default) |
|---|---|---|
| The same event may arrive several times | Retry copy of an event, 5 s-10 min later | `SIM_P_DUPLICATE` (0.08 per event) |
| Events arrive in any order | Event delivered 1-90 min late, overtaking others | `SIM_P_REORDER` (0.25 per event) |
| A timer can stay silent for hours, then send everything | Timer silent for 1-6 h, then sends its backlog shuffled; a backlog that outlasts the race is sent at the start of the next one | `SIM_P_SILENT` (0.08 per timer per race) |
| `seq` increases per timer | Starts anywhere in 0-999, never resets, sometimes skips a few numbers | `SIM_P_SEQ_GAP` (0.05) |
| Timer records arrivals before the release, repeat arrivals, birds not entered | As said | `SIM_P_PRE_RELEASE` (0.1), `SIM_P_REPEAT_ARRIVAL` (0.2), `SIM_P_VISITOR` (0.3) |
| Power cut: clock resets, `power_on`; later the judge sends `clock_check` | 1-15 min outage (arrivals during it are not recorded), clock reset to `2000-01-01` or any date 2015-2035. The judge checks 10 min-5 h later; if that is after the race, before the next race; sometimes not even then | `SIM_P_POWER_CUT` (0.08 per timer per race), `SIM_P_CHECK_SKIP` (0.2) |
| — | Routine clock checks by the judge | `SIM_P_ROUTINE_CHECK` (0.15) |
| Ring lost, `ring_replaced` sent late or never | Owner reports during the next race, 1-3 races late, or never | `SIM_P_RING_REPORT_LATE` (0.5), `SIM_P_RING_REPORT_FORGET` (0.25) |
| `entries` has the ring the bird was entered with | The club may keep entering a bird under its old ring | `SIM_P_ENTRY_OLD_RING` (0.5) |
| Events in any order | The `race` event itself arrives after the release | `SIM_P_RACE_LATE` (0.1) |
| — | One loft's clock is off from the start of the season (cheating) | `SIM_P_CHEAT_LOFT` (0.5 per season), `SIM_P_CHEAT_REVEAL` (0.4 per race) |

`SIM_CHAOS` (default 1) multiplies the failure probabilities (capped at 0.95), e.g.
`SIM_CHAOS=4` for a stress run. Normal club life (routine checks, entry rate, flocking, old-ring
entries, cheat reveal) and the "forgot to report" probability are not scaled.

### Delivery and retries

One event per `POST /events`, sent sequentially in the planned order. A network error, timeout
(`SIM_REQUEST_TIMEOUT_MS`, 5 s) or 5xx is retried with exponential backoff (250 ms up to 10 s,
forever), so the simulator survives app restarts. A 4xx is never retried: the app found the
event unusable, which is a bug in the simulator; it is logged as `REJECTED` and counts as a
failure of the run.

### Ids are unique per run

The database outlives the simulator, and the app drops a timer event whose `(timer_id, seq)` it
has seen before. So every start picks a fresh run id (base36 time + random, e.g. `rgm9u7274`,
not derived from the seed) and prefixes every `race_id`, `timer_id`, `loft_id` and ring with
it. Two runs never share an id, even with the same `SIM_SEED`. `SIM_RUN_ID` overrides it (only
for debugging; reusing one against the same database makes the app drop the new events).

### Deterministic

`SIM_SEED` (default: random, printed in the first log line) seeds the PRNG (sfc32). The same
seed and settings give the same season and the same POSTs in the same order; only the run id
in the ids differs. To replay a failure: `SIM_SEED=<seed from the log>` with the same knobs.

## The self-check

After all of a race's events are sent, the simulator computes the expected results and compares
them with `GET /races/{race_id}/results`. The oracle (`src/expected.ts`) is written from the
brief and [ASSUMPTIONS.md](../ASSUMPTIONS.md), not from the app's code, and starts from the
**true** times the simulator knows rather than reconstructing them from clocks:

- only events the app has accepted (2xx) count;
- an arrival in a segment after a `power_on` counts once a `clock_check` of that segment is
  accepted, and is pending (left out) until then (A-CLK-6);
- the cheating loft's arrivals count at the clock's (wrong) time until a `clock_check` in
  segment 0 is accepted (A-CLK-2, A-CLK-7);
- a bird entered under an old ring counts only through accepted `ring_replaced` links (A-RING-*);
- finish = earliest arrival strictly after the release; speed `distance * 60000 / flight_ms`
  rounded with `Math.round(speed * 100) / 100`; sorted by exact speed (BigInt
  cross-multiplication), earlier finish, ring.

Late events (a check after the race, a backlog, a late `ring_replaced`, a cheating loft being
caught) change earlier races. After every race the simulator recomputes earlier races and
checks again each one whose expected result changed (`re-check ... after late events`). An
endless run (`SIM_RACES=0`) re-checks only the last 30 races and forgets what the app accepted
for older ones, so its memory stays bounded; with `SIM_VERIFY=0` it keeps no oracle state at
all. With
`SIM_RACES=N`, the season is closed at the end: silent timers flush, the judge checks every
clock that still needs it, owners send the late reports they did not forget, and every race is
checked one last time. Exit code: 0 if everything matched, nothing was rejected and (with
`SIM_VERIFY=1`) at least one result was checked; 1 if not; 2 for a configuration error.

Why the oracle can work from true times: the simulator keeps, for every timer, what the app has
received a **seq prefix** at the moment of each check. A silent timer holds back everything
from the moment it went silent; everything else is sent before the check. So the app never sees
an arrival without the `power_on` before it, and its segments are the simulator's segments. The
tests check this invariant.

## Configuration

All optional; an empty value means the default. In compose the main ones are passed through
from the shell or `.env` (see `.env.example`); the rest can be set with `docker compose run -e`.

| Variable | Default | Meaning |
|---|---|---|
| `BASE_URL` | `http://localhost:3000` (compose: `http://app:3000`) | The app |
| `SIM_SEED` | random | PRNG seed |
| `SIM_RACES` | `0` | Stop after N races and exit with the verdict; `0` = forever |
| `SIM_VERIFY` | `1` | Check results after each race |
| `SIM_RACE_INTERVAL_MS` | `25000` | Real time between race starts |
| `SIM_TIME_SCALE` | `1500` | Simulated seconds per real second; `0` = no waiting at all |
| `SIM_CHAOS` | `1` | Multiplier for the failure probabilities |
| `SIM_LOFTS` | `5` | Lofts (one timer each) |
| `SIM_BIRDS_MIN` / `SIM_BIRDS_MAX` | `3` / `6` | Birds per loft; setting one moves the other's default along (`SIM_BIRDS_MIN=10` alone: 10-10); max < min is a config error (exit 2) |
| `SIM_ENTRY_RATE` | `0.8` | Share of birds entered per race |
| `SIM_P_*` | see table above | Individual probabilities, override `SIM_CHAOS` |
| `SIM_LOG_EVENTS` | `0` | Log every POST |
| `SIM_REQUEST_TIMEOUT_MS` | `5000` | HTTP timeout per request |
| `SIM_RUN_ID` | fresh per start | Id prefix (debugging only) |

## Reading the log

```
simulator run=rgm9u7274 seed=alpha -> http://app:3000 | races: 5, every 25s, time x1500, verify on
club: 5 lofts, 22 birds [loft1 153.8km/5, loft2 132.4km/6, loft3 99.0km/3, loft4 161.0km/5, loft5 163.0km/3]
race 2/5 rgm9u7274-race002 2026-04-12 06:20Z tailwind x1.10 | 18 entered, 15 home, 3 lost | 31 POSTs (27 events, 4 dup, 7 late) | power cut timer2; 1 clock checks | rings: 1 lost, 0 reported | MATCH 11 rows, top UA-26-RGM9U7274-0017 1569.1 m/min
race 3/5 rgm9u7274-race003 2026-04-19 06:35Z calm x0.94 | 18 entered, 16 home, 2 lost | 23 POSTs (22 events, 1 dup, 5 late) | 1 clock checks | rings: 2 lost, 1 reported | MATCH 16 rows, top UA-26-RGM9U7274-0010 1320.33 m/min
  re-check rgm9u7274-race002 after late events (was 11 rows): MATCH 15 rows, top UA-26-RGM9U7274-0017 1569.1 m/min
...
done: 5 races, 12 result checks, 0 MISMATCH, 0 events rejected -> OK
```

When a cheating loft exists, the `club:` line names it (`... | rxxxx-loft4 timer clock is off by
-2m27s from the start`), and a race line says `judge caught loft4` once its clock is checked.

"15 home, 11 rows" in race 2: four birds came home but are not in the results yet (the power
cut's clock not checked yet, a replacement ring not reported, or arrivals held in a silent
timer's backlog). During race 3 the late events arrived, and race 2 was checked again with 15
rows. A `MISMATCH` is followed by the differences (`missing`, `extra`, `speed`, `order`).

## Layout

| File | |
|---|---|
| `src/main.ts` | Entry point, signals, exit code |
| `src/config.ts` | Environment variables and defaults |
| `src/season.ts` | The club and the season: what happens, what the timers record, when it is sent (pure, seeded) |
| `src/expected.ts` | The oracle: expected results from the truth and what the app has accepted |
| `src/runner.ts` | Real-time pacing, sending, checking, logging |
| `src/client.ts` | HTTP with retries |
| `src/prng.ts`, `src/time.ts`, `src/events.ts` | PRNG, time formatting, protocol types |
| `test/` | PRNG determinism, the oracle on a hand-computed race, season invariants (valid events, seq order, unique ids, seq-prefix delivery) |
