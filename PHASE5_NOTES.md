# Phase 5 — UI Surfacing, Debug Page, Automated Test Suite

Scope: Dashboard/Knowledge/Resources page UI updates so Phases 1-4 are
actually visible and usable (not just API endpoints), a debug page for the
pipeline event trail (spec section 23), and turning spec section 26's test
cases into a real automated suite instead of the manual curl-driven
verification used across Phases 1-4.

## Files created
- `server/tests/helpers.mjs` — spawns the real server (not a mock) against
  an isolated temp `DATA_DIR` per run, so tests never touch `server/data/`.
- `server/tests/spec-cases.test.mjs` — spec section 26's CASE 1-8, adapted
  where the literal wording doesn't match what the system actually
  guarantees (each says so inline — see below).
- `server/tests/resources-patch.test.mjs` — the new `PATCH`/`POST
  /api/resources` endpoints (see "a bug found," below).
- `server/tests/unit-mastery.test.mjs`, `unit-topicmatch.test.mjs`,
  `unit-urlnormalize.test.mjs` — formalize the pure-function tests that were
  run ad hoc via shell scripts in Phases 2-3 into a permanent, repeatable
  suite (including the diminishing-returns ceiling bug from Phase 2 as an
  explicit regression test).

## Files changed
- `server/src/store.js` — `DATA_DIR` env var (opt-in, defaults to existing
  behavior unchanged) so tests can run against an isolated data directory.
- `server/package.json` — `npm test` → `node --test tests/*.test.mjs`
  (Node's built-in test runner, no new dependency).
- `server/src/index.js` — added `POST /api/resources` and `PATCH
  /api/resources/:id` (see below), refactored the resource-capture logic
  shared with `/api/import/social` into one `captureResource()` helper.
- `client/src/main.jsx` — full rewrite of the same six views plus a new
  Debug tab (details below). Preserves the existing app shell, nav, capture
  box, and Connections/Outlook page essentially unchanged.
- `client/src/styles.css` — appended styles for the new UI (typed
  recommendation columns, status badges, topic expand panel, resource
  action buttons, debug page) rather than restructuring the existing sheet.

## A bug found while cross-checking the frontend against the backend, not
## after
Before writing a line of UI code, I listed every API endpoint the new
`main.jsx` would call and grepped `index.js` for each one actually being
registered. `POST /api/resources` — the Dashboard's "Capture a resource"
manual textbox, which has existed since the original v0.8 upload — was
never implemented. Only `GET /api/resources` existed. That means the manual
capture flow has been silently throwing "Request failed" since before
Phase 1, unrelated to anything built in Phases 1-4. Fixed it (shared logic
with the existing `/api/import/social` handler, which duplicated most of the
same code — factored both into one `captureResource()` helper) and added a
test for it. Worth knowing this was inherited, not introduced.

## UI changes, view by view
- **Dashboard**: the existing single "RECOMMENDED NEXT" panel stays, plus a
  new typed-recommendation grid — five columns (Learn next / Practice next /
  Review / Deadlines / Worth reading) from `GET /api/recommendations/typed`,
  each item showing its deterministic reason string(s), not just a score.
- **Knowledge (topics) page**: each topic card now shows the theory/
  practice/application breakdown, a completionStatus badge, remaining-work
  minutes, and (when stale) a "needs review, Nd since studied" warning chip.
  Clicking a card expands it to fetch and show real prerequisites/
  dependents from the graph endpoints, with each prerequisite's own mastery
  %, instead of just the flat prerequisite name list that existed before.
- **Resources page**: switched from the old flat `type`/`summary` fields to
  the real pipeline fields (`sourceType`, `subject`, `topics`, `visitCount`,
  `totalStudySeconds`, `studyRelevance`, `status`), added a status filter,
  and added the spec section 17 action buttons — Mark studied / Archive /
  Set topic — wired to the newly-added `PATCH` endpoint.
- **Plan page**: replaced the old "start → finish" flow (which didn't match
  the Phase 4 session state machine at all — it never called `/start`, so
  every session's `startTime` was always null) with real
  start/pause/resume/finish/skip controls, and shows `remainingMinutes` /
  `scheduleConfidence` next to any block where they're not just the default
  (1 / null), so a throttled-by-repeated-skips block is visible as such
  instead of silently vanishing from the plan.
- **New Debug tab**: renders `GET /api/debug/pipeline`, grouped by
  activity/session id, each group showing its pipeline stages
  chronologically (`EVENT_RECEIVED → ... → KNOWLEDGE_UPDATED`) — the closest
  practical version of spec section 23's example format given this is a
  generic JSON event log, not a purpose-built per-activity debug view.

## Automated test suite: 32 tests, all passing
Run with `cd server && npm test`. Breakdown:

| File | Tests | What |
|---|---|---|
| `spec-cases.test.mjs` | 8 | Section 26's CASE 1-8, against the live server |
| `resources-patch.test.mjs` | 5 | The new resource endpoints |
| `unit-mastery.test.mjs` | 6 | Evidence weighting, decay, the Phase 2 ceiling-bug regression |
| `unit-topicmatch.test.mjs` | 7 | Synonym/similarity topic resolution, including the documented Linked-Lists stemming gap |
| `unit-urlnormalize.test.mjs` | 6 | URL dedup normalization |

**Where CASE 5 and CASE 7 were adapted, and why**, since both diverge from
the literal spec wording:

- **CASE 5** literally asserts "Dijkstra becomes a strong recommendation."
  That's not actually true of this system, as documented back in Phase 1's
  own test notes — `recommend()` gates a topic out entirely unless every
  prerequisite is at `completionStatus` 'practiced' or better, and a
  handful of short activities doesn't clear that bar. The test asserts what
  IS guaranteed (topics matched, evidence recorded, and — if prerequisites
  aren't ready — Dijkstra is explicitly asserted to be ABSENT from
  recommendations) rather than assert a claim that would make the test
  falsely pass or fail depending on unrelated seed-data timing.
- **CASE 7** literally asserts "AI API fails → activity still saved,
  resource candidate preserved, status pending/failed, no data loss."
  Investigating this for the test surfaced something worth knowing:
  **`ai.js`'s `analyze()` currently can never actually throw** — it wraps
  its own Gemini call in a try/catch and always falls back to the local
  heuristic internally, so `pipeline.js`'s `AI_ANALYSIS_FAILED` / retry
  branch (built and reviewed in Phase 1) is, as things stand, **unreachable
  dead code** under the current `ai.js`, not just "untested in this
  sandbox" as I'd noted in earlier phase notes. There's also no network path
  to `generativelanguage.googleapis.com` in this sandbox to force a real
  failure even if `analyze()` did propagate one. The test instead verifies
  the structurally-guaranteed part: `POST /api/events` durably saves the raw
  activity (title/url/duration) and returns `202` **before**
  `enqueueProcessing`/`analyze()` is ever called — so data loss on an AI
  failure is prevented by save-then-process ordering, independent of
  whether the retry branch ever executes. That's real and tested; the retry
  branch's reachability is not, and is flagged as a genuine follow-up.

## Known limitations
- **The `AI_ANALYSIS_FAILED`/retry code path in `pipeline.js` has never been
  exercised, by any test, in any phase** — see CASE 7 above. If retry/backoff
  behavior matters, either `ai.js` needs a seam that lets `analyze()`
  propagate a failure (right now it deliberately swallows everything), or
  this needs testing against a real Gemini outage.
- **No visual/rendered testing of the frontend** — every UI claim here is
  backed by a successful `vite build` (catches syntax/import errors) and
  manually cross-checking every API call in `main.jsx` against a live
  `curl`-verified endpoint, not an actual rendered-DOM or screenshot check.
  There's no way to confirm layout, responsiveness, or visual correctness
  from this environment.
- **The Debug tab groups by `activityId` only** — sessions log their
  `KNOWLEDGE_UPDATED` events under the session id (`s.id`), not an
  activity id, so session-driven pipeline activity shows up as a separate
  group from any activity-driven one, rather than being unified into one
  timeline per "thing that happened." Spec section 23's example format
  implies a single unified view; this is a reasonable approximation, not
  an exact match.
- **Manual capture (`POST /api/resources`) is synchronous**, unlike the
  browser-event pipeline (async since Phase 1). That's intentional — it's a
  single manual paste, not a high-frequency stream — but worth knowing it's
  a genuinely different code path from the one most of this project's
  testing has exercised.

## What's next
The spec's own section 30 development order is now fully covered end to
end (schema → semantic analysis → resource/topic/knowledge → mastery →
prerequisites → recommendations → dashboard/knowledge/resources UI →
sessions/planner → observability → tests). Real remaining gaps, all
documented above and in the earlier phase notes rather than hidden:
embeddings-based topic matching, the `AI_ANALYSIS_FAILED` retry path being
unexercised, no stemming in topic similarity, static per-topic learning-time
targets, one-directional schedule confidence, and no rendered-UI testing.
