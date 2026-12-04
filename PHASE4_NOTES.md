# Phase 4 — Study Session State Machine + Adaptive Planner Feedback Loop

Scope: pause/resume/skip for study sessions (spec section 12) and the
feedback loop that recalculates remaining work and lowers schedule
confidence on repeated skips (spec section 13).

## Files created
- `server/src/planner.js` — `remainingMinutesForTopic(topic)`,
  `skipCounts(db)`, `scheduleConfidence(db, topicId)`. All computed live
  from current evidence/session history, same pattern as decay (`mastery.js`)
  and readiness (`graph.js`) — nothing new to persist or keep in sync.

## Files changed
- `server/src/index.js` — sessions now have a real state machine:
  `planned → active ⇄ paused → completed` or `→ skipped`, via
  `POST /api/sessions/:id/{start,pause,resume,complete,skip}`. Elapsed time
  is tracked as `accumulatedMinutes` + `currentSegmentStart` (a running
  segment), so pause/resume doesn't double-count or lose time. Added
  `GET /api/sessions`.
- `server/src/engine.js` — `computeTopicStates()` now exposes
  `topic.remainingMinutes`. `buildPlan()`'s recommendation-based candidates
  are now sized to actual remaining work (not a flat 60 min) and excluded
  entirely once schedule confidence bottoms out from repeated skips; each
  scheduled block now carries `remainingMinutes`/`scheduleConfidence`/`skips`
  so a consumer can see *why* it's sized or excluded the way it is.

## API endpoints added
- `GET /api/sessions`
- `POST /api/sessions/:id/start`
- `POST /api/sessions/:id/pause`
- `POST /api/sessions/:id/resume`
- `POST /api/sessions/:id/skip`

`POST /api/sessions/:id/complete` unchanged in shape, but now always derives
`actualMinutes` from real elapsed time (or an explicit override) rather than
ever defaulting to `plannedMinutes` for a session that was actually started —
`plannedMinutes` is only ever a last-resort fallback for a session that was
created but never started at all.

## Test results (all run live)

| Case | Result |
|---|---|
| start → pause (after ~2s) → double-pause | ✅ pause correctly reads `400`; `accumulatedMinutes` reflects the real elapsed segment |
| resume → complete with no override | ✅ uses accumulated active time; double-complete → `400` |
| **Spec's exact worked example**: plan 60 min, complete only 20 | ✅ `remainingMinutes` 60→40 (not 60→0), and re-fetching `/api/plan` schedules a new **40-minute** block for the same topic, not another full 60 — the topic never looked "done" off a short session |
| Repeated skips (3x, cold, no time logged) | ✅ `scheduleConfidence` bottoms out, topic excluded from `LEARN_NEXT`-style auto-scheduling in the next `/api/plan` call |
| Deadline-task blocks vs auto-recommendation blocks | ✅ confirmed the skip-exclusion only applies to `kind:'recommendation'` blocks — a task tied to the same skipped topic (`"Prepare DSP revision"`, tied to Fourier Transform) still gets scheduled, since it's a concrete deadline commitment, not an auto-suggestion the planner is free to drop |
| Cold skip (skipped with <5 min elapsed) | ✅ writes zero evidence — `studyMinutes` stayed exactly 0, no "opened it = progress" credit |
| `pause` before `start`, `resume` after `complete`, action on nonexistent session | ✅ `400`/`400`/`404` respectively |
| Full regression (all prior-phase endpoints, response codes) | ✅ all still pass |

## A test mistake worth noting (not a bug)
My first attempt at the "under-delivered session → reschedule" test used
Dijkstra, which has `BFS`/`DFS` as prerequisites that weren't ready yet — so
Dijkstra never even enters `recommend()`'s candidate list (pre-existing
prerequisite gating from `engine.js`, unrelated to this phase), and the
reschedule never showed up. Second attempt reused BFS, which already had 55
of its 60-minute target studied from seed data, so the 20 extra minutes
pushed it *past* target and it correctly stopped being scheduled — also
correct behavior, just not what I was trying to demonstrate. Landed on
"Dynamic Programming" (no prerequisites, zero prior study) for a clean
before/after. Same lesson as Phase 3's REVIEW_NEXT test: know what state a
topic is already in before using it to demonstrate a specific code path.

## Known limitations
- **`estimatedLearningMinutes` (the "target" every topic's remaining-work
  calculation is measured against) is a static per-topic field, default 60,
  set once at topic creation and never adjusted.** A topic that turns out to
  need way more or less time than 60 minutes doesn't get its target
  corrected by actual experience — `remainingMinutes` will just hit 0 and
  stop being scheduled even if the user's mastery is still low, or keep
  showing remaining work long after they've effectively learned it. Spec
  doesn't specify how this target should be set or adapt; this is a
  reasonable placeholder, not a tuned value.
- **No explicit UI-facing distinction between a session abandoned with
  partial progress vs. immediately skipped.** Both go through the same
  `/skip` endpoint; the partial-credit-vs-not behavior is entirely driven by
  the 5-minute threshold on elapsed time, which is a judgment call, not
  something the spec specifies a number for.
- **Schedule confidence resets are one-directional** — there's no mechanism
  to *recover* confidence after skips (e.g., completing a topic successfully
  a few times after skipping it doesn't reduce its skip count). A topic
  skipped 3 times a month ago stays permanently excluded from
  auto-scheduling even if the user comes back and does great on it via a
  manually-created session. Worth a decay-style recovery mechanism, not
  built.
- **`buildPlan()` still only offers one candidate block per topic per
  planning call** (as before Phase 4) — the "schedule ANOTHER session"
  behavior from the spec's example is achieved by `remainingMinutes` staying
  >0 and the topic re-qualifying the *next* time `/api/plan` is called (e.g.
  the next day's replan), not by packing multiple blocks for the same topic
  into a single week's plan right now. This was a deliberate interpretation
  (documented in the code comments) rather than an oversight, but it's worth
  being explicit that a single `GET /api/plan?days=7` call won't show a topic
  twice in the same week even if its remaining work would technically need
  two sessions.

## What's next (Phase 5)
Dashboard/Knowledge/Resources page UI updates to actually surface all of
this (typed recommendations, prerequisite graph, resource-for-topic,
session pause/resume/skip controls, remaining-work sizing), the
`/api/debug/pipeline` observability endpoint gets an actual UI page, and the
spec's section-26 test-case suite gets written as real automated tests
rather than the manual curl-driven verification used across Phases 1-4.
