# ADR 0003: Store raw events, compute results on every read

- Status: accepted
- Related: A-IN-6, A-RING-2, A-CLK-6

## Context

Events can be duplicated, arrive in any order, or arrive hours late. A `clock_check` may come after
the arrivals it corrects. A `ring_replaced` may be reported weeks after the race, or never. A
`race` event may even arrive after its arrivals. The brief never signals that a race is over.

## Decision

- **Ingest only validates and stores.** It deduplicates on natural keys and keeps the raw payload;
  it does no scoring.
- **`GET /races/{race_id}/results` recalculates from scratch** from everything stored at that
  moment.
- **The calculation is a pure function** (`app/src/results/compute.ts`) with no database or
  framework imports. A repository loads its inputs in one REPEATABLE READ snapshot.

## Alternatives considered

- **Compute at ingest and update incrementally.** Every late event would then have to find and
  patch the results it affects: clock offsets for a whole segment, ring links across races. That
  is complex and easy to get subtly wrong.
- **Compute once a race "closes".** There is no close signal, and late events would be lost.

## Consequences

- Late events fix results automatically on the next read. A result is never final; it is the best
  answer from the events stored so far.
- One race is hundreds of rows, so the cost per read is milliseconds. A cache could be added later,
  but it would have to be invalidated by every event touching the race's timers or rings.
- The pure function is easy to unit-test (`app/test/compute.test.ts`).
