# Phase 6 — Closing the AI-failure/retry gap (found real bugs by testing it)

Phase 5's notes flagged something specific as unfinished: pipeline.js's
`AI_ANALYSIS_FAILED`/retry branch was built in Phase 1 but never actually
exercised by any test, because `ai.js`'s `analyze()` swallows its own
errors and (for normal input) never throws. This phase closes that gap for
real — and in doing so, found and fixed two genuine concurrency bugs in
`processActivity()` that no amount of manual curl testing across Phases
1-5 had ever surfaced, because they only show up under real concurrent/
repeated invocation.

## What changed
- `server/src/pipeline.js` — `processActivity()` is now guarded two ways:
  1. **A terminal-state check** (`status === 'completed' || 'failed'` →
     no-op) so a stray retry timer firing after the activity already
     finished doesn't reprocess it.
  2. **An in-memory `inFlight` Set**, checked and set synchronously (no
     `await` between them, so it can't itself be raced) — this is the one
     that actually mattered. Serializing DB *writes* via `withDb` is not
     the same as serializing the *decision* to start processing: two
     concurrent calls for the same `activityId` can each pass the
     terminal-state check before either one commits its own write, because
     the check and the eventual write are separate `withDb` calls with
     other awaits in between. Classic time-of-check-time-of-use race.
  - `RETRY_DELAY_MS` is now overridable via env var (defaults to the same
    60s as before) and the retry timer is `.unref()`'d, so tests don't
    have to wait a real minute per retry and a dangling timer can't keep
    the process alive.
- `server/package.json` — `test` script now runs with
  `--experimental-test-module-mocks` (Node's built-in ESM module mocking,
  verified available in this Node version — no new dependency).
- `server/tests/unit-pipeline-failure.test.mjs` — new. Mocks `ai.js`'s
  `analyze()` to actually throw and drives the real, unmodified
  `pipeline.js` code through it.

## How the bugs were actually found
Not by reasoning about the code — by running the test and reading the
output. The first version of the retry-path test (with only the
terminal-state guard, no in-memory lock) produced this in its log:

```
retryCount: 1, 2, 3, 4, 5 -> AI_ANALYSIS_GIVEN_UP (retryCount: 5)
retryCount: 6 -> AI_ANALYSIS_GIVEN_UP (retryCount: 6)   <- should never happen
retryCount: 7 -> AI_ANALYSIS_GIVEN_UP (retryCount: 7)   <- should never happen
...
unhandled error processing ...: ENOENT: no such file or directory, mkdir '/tmp/...'
```

`retryCount` kept climbing past `MAX_RETRIES` and `AI_ANALYSIS_GIVEN_UP`
kept firing repeatedly — a background retry timer (scheduled by an earlier
failed attempt, with a real, if short, delay) was still landing after the
activity had already given up, reprocessing it again. The stray
`ENOENT` at the end is the test's own cleanup (`rmSync` on the temp
`DATA_DIR`) racing a background timer that fired *after* the test file's
`after()` hook had already deleted the directory — proof this was a live
dangling async operation, not a one-off fluke.

Fixed it, reran the same test 5 times in a row and inspected the raw
`retryCount` progression each time to confirm it now goes cleanly
1→2→3→4→5→`GIVEN_UP` with no overshoot and no stray `ENOENT`, rather than
just trusting that the test's pass/fail assertions (which only check final
state) weren't masking residual flakiness.

## Test results
- `npm test`: **34/34 passing** (32 from Phase 5 + 2 new in
  `unit-pipeline-failure.test.mjs`).
- Full manual regression against the real dev server (unmocked `ai.js`,
  real async pipeline) — normal event processing, all endpoints — still
  behaves identically to before this phase; the fix only changes behavior
  under the failure/retry path, which is otherwise unreachable in normal
  operation.

## Why this matters beyond just "one more passing test"
The `inFlight` race wasn't hypothetical or contrived by the test — the
exact same shape of race (a scheduled retry timer landing while another
invocation of `processActivity` is still in flight for the same
`activityId`) can happen in the real running server any time a slow
Gemini call times out right as a scheduled retry from an *earlier* failure
of the *same* activity also fires. It's a narrow window, but it was a real
latent correctness bug in production code that four prior phases of manual
curl-based testing never had a way to catch, because none of that testing
ever exercised concurrent processing of the same activity.

## Still unresolved (unchanged from Phase 5)
- Embeddings-based topic matching, no stemming in similarity matching,
  static per-topic learning-time targets, one-directional schedule
  confidence, no rendered-UI testing — all still as documented in
  `PHASE5_NOTES.md`.
- `ai.js`'s `analyze()` still never throws for real (only the *test*
  mock does) — so while the retry path is now proven correct under a
  forced failure, it's still never been exercised against an actual
  Gemini outage in this sandbox (no network path to
  `generativelanguage.googleapis.com` to test that).
