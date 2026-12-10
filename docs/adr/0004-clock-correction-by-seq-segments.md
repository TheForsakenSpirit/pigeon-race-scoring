# ADR 0004: Clock correction by `seq` segments

- Status: accepted
- Related: A-CLK-1 to A-CLK-7, docs/flow.excalidraw (section 3)

## Context

A timer's clock runs at the correct rate. It shows the right time until the first power cut. A
power cut resets it to an arbitrary value, and the timer sends `power_on`. Later a judge compares
it with the true time and the timer sends `clock_check` (`clock`, `true_time`). After a reset,
clock values jump, so they cannot be used to order events.

## Decision

1. Order each timer's events by `seq`, never by `clock` (A-CLK-1).
2. Split them into segments at each `power_on`. Segment 0 has offset 0 (A-CLK-2).
3. Within a segment the offset is constant: `true_time - clock` from a `clock_check` (A-CLK-3).
4. An arrival uses the first check after it in its segment, otherwise the last one before it
   (A-CLK-4).
5. An arrival in a post-cut segment with no check yet is pending and excluded until a check
   arrives (A-CLK-6).
6. A check in segment 0 is applied like any other; a non-zero offset there is logged as a
   suspicious timer (A-CLK-7).

## Why "first check after"

The brief's word "звіряє" reads as "compares", and we assume the judge does not set the clock. In
that reading all checks in a segment agree, and any of them gives the same offset. Preferring the
check *after* the arrival also keeps the result right if the judge did set the clock, except for
arrivals after the last check in a segment. That remaining case is documented in A-CLK-4; the
simulator's self-check found the gap in an earlier wording.

## Consequences

- Every rule is local to one timer and one segment, and events can arrive in any order.
- The index that matters is the primary key `(timer_id, seq)`, which also deduplicates.
- A cheating or misconfigured loft (clock off from the start) is detected, not just corrected: it
  shows up as A-CLK-7 warnings in the app log.
