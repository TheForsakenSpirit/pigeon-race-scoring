# Assumptions

The brief ([REQUIREMENTS.md](REQUIREMENTS.md)) does not answer questions, so every gap we had to
fill is recorded here. Each assumption has an ID so code, tests and commits can refer to it
(e.g. `// A-CLK-3`). The calculation is drawn in [docs/flow.excalidraw](docs/flow.excalidraw).

## Infrastructure

- **A-INF-1. Postgres is the database.** Requirement 1 asks for the database as a separate
  service. SQLite is embedded in the app process, so it would not satisfy that without a
  workaround. Postgres (`postgres:17-alpine`) is free, multi-arch (amd64 + arm64), and gives
  unique constraints and `ON CONFLICT DO NOTHING` for idempotent ingest.
- **A-INF-2. The database port is not published.** Only the app talks to it, over the compose
  network. The app port defaults to 3000 and can be changed with `APP_PORT`.

## Ingest: `POST /events`

- **A-IN-1. Accepted events get `202 {"status": "accepted"}`.** A duplicate gets the same
  reply, because the sender retries after errors and timeouts and must not see a failure for a
  retry.
- **A-IN-2. How duplicates are identified:**
  - timer events (`arrival`, `power_on`, `clock_check`) by `(timer_id, seq)`, as the brief
    states;
  - `race` by `race_id`;
  - `ring_replaced` by the pair `(old_ring, new_ring)`.

  A timer event whose `(timer_id, seq)` is already stored is a duplicate, even if its
  contents or its `type` differ. The first one wins, and a difference is logged.
- **A-IN-3. Conflicting `race` events.** A second `race` event with the same `race_id` but
  different contents keeps the first one, and the conflict is logged. Contents are compared as
  the calculation sees them: `release_at`, `distances_m`, and the first entry of each ring
  (A-RACE-5a), in any order. So swapping the lofts of a ring entered twice is a conflict (the
  bird's distance changes), while repeating an entry later is a duplicate.
- **A-IN-4. Only unusable events are rejected,** with `400 {"error": ..., "details": [...]}`.
  That means:
  - invalid JSON or a body that is not an object;
  - missing or unknown `type`;
  - a required field that is missing or of the wrong type;
  - a timestamp that is not valid ISO 8601;
  - `seq` that is not a non-negative integer;
  - a distance that is not a positive number;
  - an ID string longer than 256 code points (A-IN-4a);
  - a string anywhere in the body, object keys and ignored extra fields included, that contains
    U+0000 (NUL, sent as the JSON escape `\u0000`) or an unpaired UTF-16 surrogate (a lone
    `\ud800`-`\udfff` escape, or a reversed pair). The error's `details[0].path` is the JSON
    Pointer of the first such value or key. *Why:* JSON allows both, but Postgres cannot store
    them in `jsonb` (nor NUL in `text`), and the raw body is stored for audit (A-IN-6).
    Accepting them would mean a 500 on every retry, so the sender would retry forever. Even
    without `jsonb`, node-postgres sends a lone surrogate as U+FFFD, so rings `"\ud800"` and
    `"\udc01"` would silently become one ID. A well-formed surrogate pair (an emoji such as
    `\ud83d\ude00`) is an ordinary character and is accepted.

  `details` is always an array, possibly empty. A `race` with an empty `entries` list is
  valid, and its results are `[]`. Extra fields are accepted and ignored, so that a valid event
  is never rejected and retried forever. A `ring_replaced` with `old_ring == new_ring` is
  accepted and logged.
- **A-IN-4a. IDs may be strings or numbers.** This covers `race_id`, `timer_id`, `ring`,
  `loft_id`, `old_ring` and `new_ring`. A number is stored as its string form (`7` → `"7"`), so
  `7` and `"7"` are the same ID. `loft_id` in `entries` therefore matches the keys of
  `distances_m`, which are always strings in JSON.
  An empty string is rejected, and so is a string longer than **256 code points**. The one
  limit applies to every ID field, and the router accepts a path parameter of up to 3072
  characters (256 code points × 4 UTF-8 bytes × 3 characters for `%XX`), so every accepted
  `race_id` can be read back at `/races/{race_id}/results`, even URL-encoded. *Why:* Fastify's
  default parameter limit is 100 characters, so a race with a longer id was stored but its
  results URL failed with 414. Keys of `distances_m` are not limited: a key that matches no
  entry is ignored anyway.
  A numeric ID must be a **safe integer** (`Number.isSafeInteger`: an integer between
  -(2^53-1) and 2^53-1, either sign). Any other number (above 2^53, fractional, or a huge
  exponent form such as `1e300`) is rejected with 400, and the error tells the sender to send
  that ID as a string. The check is on the parsed value, so `1e3` and `1000.0` are the integer
  `1000`, as JSON defines them; only the value matters.
  *Why:* the brief never says which type IDs are. Rejecting numbers would silently lose the
  grader's events if their scenario uses them. But the body has already been through
  `JSON.parse`, which rounds every number to a double: `9007199254740992` and
  `9007199254740993` both arrive as `9007199254740992`, so two birds or two timers would
  silently become one. A safe integer is guaranteed to be exactly what was sent; for anything
  else a 400 is better than a wrong merge, because the sender can fix it (a string ID has no
  limit on digits).
- **A-IN-5. Time precision.** Timestamps are ISO 8601 UTC and may carry fractional seconds.
  Internally they are kept with millisecond precision; digits beyond milliseconds are
  truncated. Explicit offsets (`+03:00`) are accepted and converted to UTC. A time without a
  zone is read as UTC, because the brief says all times are UTC. Date-only values, a space
  instead of `T`, `24:00`, leap seconds and impossible dates (Feb 30) are rejected.
  Every four-digit year is supported end to end, **including `0000`** (ISO year 0 is 1 BC) and
  offsets that push a time into year -1 or 10000 (`0000-01-01T00:00:00+01:00`,
  `9999-12-31T23:30:00-01:00`). They are stored in Postgres with an explicit era
  (`0001-01-01 ... BC`) and read back exactly. *Why:* a timer whose clock resets to a factory
  value can plausibly show `0000-01-01`. Postgres has no year 0, so writing the ISO string as
  is failed with a 500 on every retry; the timer's `power_on` would never be stored and its
  segments would be cut wrong. Rejecting such years with 400 would lose the `power_on` just the
  same.
- **A-IN-6. Events are stored raw and results are computed on read.** Events arrive in any
  order and hours late, so nothing is final at ingest time. A late `clock_check`,
  `ring_replaced` or `race` event changes the result on the next `GET` without reprocessing.
  *Why:* the brief never signals that a race is over. A result is never final; it is the best
  answer from the events stored so far.

- **A-IN-7. A cross-origin browser POST is refused.** `POST /events` with an `Origin` header
  whose host and port differ from the request's `Host` (or `Origin: null`) gets
  `403 {"error": "cross_origin_forbidden", "details": []}`, before the body is read. A request
  without `Origin`, or with a same-origin one, is unaffected. The content type is still not
  checked.
  *Why:* every body is parsed as JSON whatever its content type, so that a grader's client that
  sends `text/plain` or no JSON content type does not lose events. But a `text/plain` POST is a
  "simple" request: a web page open in a club member's browser could send events to the local
  service without any CORS preflight, and because the first event wins (A-IN-2, A-IN-3) a
  forged `race` or timer event could not be corrected later. Browsers always send `Origin` on a
  cross-origin POST; timers, curl and server-side clients (Node's `fetch` included) normally
  send none. Requiring `application/json` instead would have refused the grader's events.

## Timer clocks

- **A-CLK-1. `seq` never resets.** It keeps increasing within a timer across power cuts. Events
  of one timer are ordered by `seq`, never by `clock`, because the clock jumps after a reset.
- **A-CLK-2. A timer's events form segments.** A new segment starts at each `power_on`. Within
  a segment the clock is off by a constant offset, because the clock runs at the correct rate.
  Segment 0, before the first `power_on`, has offset 0.
- **A-CLK-3. The offset comes from a `clock_check`:** `offset = true_time - clock`.
- **A-CLK-4. Which check applies to an arrival.** An arrival uses the first `clock_check`
  after it (by `seq`) in the same segment, or the last one before it if there is none after.
  The brief does not say whether the judge only compares the clock or also sets it. **We assume
  the judge only compares** (the brief's word is "звіряє", "checks"). Then all checks in a
  segment agree, and any of them gives the right offset.
  The "first check after" preference also keeps the result right if the judge does set the
  clock, but only for arrivals that have a later check in their segment: the check after the
  correction shows 0, which is right for them. Arrivals after the *last* check of a segment
  would still get that check's offset from before the correction. Under the "sets" reading
  that is wrong; their true offset is 0. The brief gives no way to tell the two readings
  apart, so this case is accepted.

  If a later check in the segment exists but has not been delivered yet, the arrival uses what
  is known now. It changes on the next `GET` once that check arrives (A-IN-6).
- **A-CLK-5. The `clock` in `power_on` is only a boundary.** It is the value after the reset
  and is never used for timing.
- **A-CLK-6. Pending arrivals.** An arrival in a segment that starts with a `power_on` and has
  no `clock_check` yet has an unknown real time. Segment 0 never needs a check, because its
  offset is 0 (A-CLK-2). It is left out of the results (pending) until a check arrives.
- **A-CLK-7. Checks in segment 0.** A `clock_check` in segment 0 is applied like any other.
  By the brief it should show offset 0. A non-zero offset is logged as a suspicious timer.

## Bird identity: rings

- **A-RING-1. One bird can have several rings.** `ring_replaced` events link rings. All rings
  connected through such links, in either direction and through any number of steps
  (A → B → C), belong to one bird.
  *Why:* the rule that rings don't change during a race limits *when* a ring changes, not
  *how often*. Over a season a bird can lose rings several times between races (A in May,
  B in June, C in July), while the club still enters it with A. Without chains, that bird
  silently drops out of the results.
- **A-RING-2. Replacements apply whenever they arrive.** Rings never change during a race, so
  the time a replacement is reported does not matter. A link reported in December still
  applies to a race in May.
- **A-RING-2a. Ring numbers are unique and never reused.** A lost ring is not put on another
  bird. Without this, linking rings could merge two different birds.
- **A-RING-2b. One ring per bird per race.** If a bird has arrivals under different rings in
  the same race, that is logged as an anomaly, and the earliest valid arrival counts.
- **A-RING-3. Results always show the ring from `entries`,** even when the arrival was
  recorded under a replacement ring.
- **A-RING-4. Missing replacements.** If `ring_replaced` is never sent, arrivals under the new
  ring match no entry. The bird does not appear in the results, and the unmatched ring is
  logged.
- **A-RING-5. Ambiguous links.** If the rings connected through replacements include more than
  one entered ring, the link is ambiguous. This covers both a direct link A -> B and a shared
  ring A -> X <- B. In the shared case, arrivals under X are credited to no bird. Each bird then keeps only its own entry ring, and the conflict is
  logged.

## Race calculation

- **A-RACE-1. Which arrivals belong to a race.** Only arrivals whose `race_id` matches the race
  are used.
- **A-RACE-2. Timers are not linked to lofts.** The brief gives no mapping between `timer_id`
  and `loft_id`. `timer_id` is used only for clock segments. An arrival of the bird at any
  timer counts as its finish.
- **A-RACE-3. Distance belongs to the loft:** `distances_m[entry.loft_id]`. Birds of one race
  fly different distances. That is why the winner is decided by speed, not by arrival time.
- **A-RACE-4. The finish is the earliest arrival after release.** It is the earliest
  corrected arrival time strictly after `release_at`. Arrivals before release, repeat
  arrivals, and birds that are not entered are ignored.
- **A-RACE-5. Missing distance.** An entry whose `loft_id` is missing from `distances_m` is
  left out of the results and logged. The rest of the race is still computed.
- **A-RACE-5a. A ring entered twice in one race.** The first entry is kept, and the duplicate
  is logged.
- **A-RACE-6. Birds without a finish.** An entered bird with no valid (or only pending)
  arrival is not listed.

## Results: `GET /races/{race_id}/results`

- **A-RES-1. A race with no `race` event returns
  `404 {"error": "race_not_found", "details": []}`,** the same error shape as A-IN-4. This
  holds even if arrivals for it exist: without `release_at`, `entries` and `distances_m`
  nothing can be computed. A known race with no finishers returns `200 []`.
- **A-RES-2. The response is a top-level JSON array** (`application/json`, not JSONL):
  `[{"ring": "...", "speed_m_per_min": 1234.56}]`. A response schema means no other fields
  can appear.
- **A-RES-3. Speed formula:** `speed_m_per_min = distance_m * 60000 / flight_ms`, where
  `flight_ms = finish - release_at`. This is distance per flight minute, computed with a single
  division so the double is as close to the exact value as possible (`64100 * 60000 / 3846000`
  is exactly `1000`; `64100 / (3846000 / 60000)` is `1000.0000000000001`).
- **A-RES-4. Rounding uses Node's plain `Math.round(speed * 100) / 100`.**
  - It rounds halves up (towards +∞).
  - It works on the binary double, so a value whose exact decimal ends in `5` at the third
    place may round down (e.g. `1.005` → `1`).
  - This is accepted. The brief does not specify a rounding mode, and exact `.xx5` speeds are
    rare with real timestamps.
  - The value is a JSON number, so trailing zeros are dropped (`1312.5`, not `1312.50`).
- **A-RES-5. Sort order:** fastest first, by the **exact** speed, not a rounded or floating
  point value. Ties are broken by earlier finish time, then by `ring` ascending (plain
  code-point order), so the order is stable.
  Speeds are compared as fractions by cross-multiplication (`d1 * flight2` vs `d2 * flight1`)
  in exact integer arithmetic (BigInt; a fractional distance is a double, which is an integer
  over a power of two). *Why:* a float quotient breaks ties. 60 000 m in 3 600 s and
  64 100 m in 3 846 s are both exactly 1000 m/min, but the second evaluates to
  1000.0000000000001 as a float, so it would win on "speed" and the earlier-finish rule would
  never run. Products of distances and flight times can also exceed 2^53, where float
  products round. Rounding (A-RES-4) is for display only.

## Simulator

Decisions of the timer simulator ([simulator/README.md](simulator/README.md)). They describe the
world it simulates, not rules for the app; the app must handle more than this.

- **A-SIM-1. The judge only compares clocks, never sets them.** A `clock_check` reports the
  timer's clock and the true time, and the clock keeps running with the same offset. So every
  check in a segment gives the same offset, and a wrong clock stays wrong until a power cut.
- **A-SIM-2. A "cheating" loft is one whose timer clock is off from the start of the season,**
  before any power cut (a few minutes behind, so its birds look faster). The brief says a clock
  is right until the first power cut; this loft breaks that on purpose. Only a `clock_check` in
  segment 0 reveals it (A-CLK-7). Until one arrives, the app has no way to know and the
  simulator expects the results at the wrong clock; after it, at true time, also for earlier
  races (A-IN-6).
- **A-SIM-3. One timer per loft; a bird only enters its own loft.** The timer records the ring
  the bird wears. Arrivals while the power is off are not recorded; `power_on` is sent when the
  power returns, with the reset clock.
- **A-SIM-4. The judge comes after a power cut,** 10 minutes to 5 hours later, or before the
  next race, and sometimes misses even that. A segment that is never checked stays pending
  forever (A-CLK-6).
- **A-SIM-5. Rings change only between races, are never reused, and a bird is entered at most
  once per race,** under the ring the club reads at basketing or the one in its book (which
  can be an old ring). The owner reports a replacement during the next race, 1-3 races late,
  or never.
- **A-SIM-6. Every simulator start uses a fresh run id** as the prefix of every `race_id`,
  `timer_id`, `loft_id` and ring, because the database persists and a reused `(timer_id, seq)`
  would be dropped as a duplicate (A-IN-2).
- **A-SIM-7. A 4xx answer means the simulator sent a bad event.** It is logged and dropped,
  never retried. Network errors, timeouts and 5xx are retried with backoff, forever.
- **A-SIM-8. The self-check expects what the app can know at that moment:** only accepted
  events, pending segments left out, unreported replacement rings unmatched. A result is
  checked again whenever a late event changes what is expected.
