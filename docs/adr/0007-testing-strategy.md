# ADR 0007: Testing with a spec-first e2e suite plus a ground-truth simulator

- Status: accepted
- Related: ASSUMPTIONS.md, simulator/README.md

## Context

The grader sends its own scenario with failures and compares results with known answers.
Correctness on edge cases (clock resets, late checks, ring chains, rounding, ordering) matters
more than feature count.

## Decision

Testing has three layers:

1. **e2e suite, written before the implementation** (`app/e2e/`, 60 tests). These are black-box
   HTTP tests that hold the expected behaviour as executable spec. Names cite assumption IDs,
   expected numbers are hand-computed literals, and every test uses unique ids, so the suite is
   safe to rerun against a persistent database.
2. **Unit tests for the pure calculation and validation** (`app/test/`, 140 tests), including the
   worked example from `docs/flow.excalidraw` (1272.73 m/min).
3. **Randomized end-to-end check by the simulator.** The simulator plays seeded seasons with
   injected failures. It computes the expected results independently, from ground truth and
   ASSUMPTIONS.md, without importing app code. It then compares them with
   `GET /races/{id}/results` and reports MATCH/MISMATCH. With `SIM_RACES=N` it exits non-zero on
   any mismatch.

`scripts/verify.sh` runs all of it with Docker only.

## Consequences

- The fixed suite pins the rules; the simulator explores combinations nobody wrote by hand. About
  1,000 randomized checks across 13 seeds matched. The simulator's oracle also exposed a wrong
  claim in A-CLK-4, which was corrected.
- The oracle is a second implementation of the rules. If both copies share a misreading of the
  brief, they agree on the wrong answer. ASSUMPTIONS.md is the single written source both are
  checked against.
