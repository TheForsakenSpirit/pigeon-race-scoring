# ADR 0005: Bird identity as connected components of rings

- Status: accepted
- Related: A-RING-1 to A-RING-5, A-RES-1, A-RES-3

## Context

A bird can lose its ring and get a new one; the owner sends `ring_replaced` late or never. Entries
list the ring the bird was *entered* with, which can be an old one, while the timer reads the ring
the bird wears. Rings never change during a race, but over a season they can change several times
(A → B → C).

## Decision

- **Store each `ring_replaced` as an undirected link.** The time it was reported does not matter.
- **When scoring, a bird is every ring connected to its entry ring,** in any direction and through
  any number of steps. The repository loads exactly these components with a recursive CTE.
- **Results always show the entry ring.**
- **A component that contains more than one entered ring is ambiguous.** Each entry keeps only its
  own ring, and the conflict is logged.
- **A replacement that is never reported cannot be recovered.** That bird is absent from the
  results, and the unmatched ring is logged.

## Alternatives considered

- **Direct links only (A → B).** This drops birds whose ring changed twice since the club's
  register was updated. It saves a few lines and gives silently wrong results.
- **Guessing the owner of unknown rings** (for example by which timer saw them). This is possible
  for diagnostics, but too speculative to change official results.

## Consequences

- A replacement reported in December fixes the May race on the next read (ADR 0003).
- Cost grows with the race's rings, not with the whole season.
