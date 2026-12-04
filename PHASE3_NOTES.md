# Phase 3 — Typed Recommendations + Resource-for-Topic

Scope: distinct recommendation types instead of one generic list
(spec section 10), a deterministic "what's next" scorer per type
(spec section 9), and resource recommendation once a topic is chosen
(spec section 11).

## Files created
- `server/src/recommendations.js` — `buildTypedRecommendations(db, limit)`
  returning `{ learnNext, practiceNext, reviewNext, deadlineTasks,
  readResource }`, and `recommendResourcesForTopic(db, topicId, limit)`.

## Files changed
- `server/src/engine.js` — exported `scoreTopic` and `prereqStatus` (were
  module-private) so `recommendations.js` reuses the exact same deterministic
  scoring instead of a second, possibly-diverging formula. Also added
  `daysSinceStudied` to `topic.evidence` (was silently `undefined` before —
  `recommendations.js`'s REVIEW_NEXT reason string needed it and I caught the
  gap while wiring it up, not after).
- `server/src/index.js` — new endpoints (below). `recommend()`/`/api/topics`/
  `/api/dashboard`/`/api/plan` are all untouched — the typed layer sits
  alongside the existing generic list, doesn't replace it.

## API endpoints added
- `GET /api/recommendations/typed?limit=` — the five typed lists
- `GET /api/topics/:id/resources?limit=` — ranked resources for one topic,
  always with the original URL; 404 on an unknown topic id

## No LLM call anywhere in this file
Spec section 9 is explicit that the LLM should never decide the ranking,
only explain it. There's no Gemini call in `recommendations.js` at all —
every score is `scoreTopic()`/local arithmetic, and every `reason` string is
built directly from the same numbers that produced the score (theory/practice
gap, days since studied, deadline proximity, resource relevance), not
generated separately. That also means the reasons can't drift from what
actually drove the ranking, and it works identically with or without
`GEMINI_API_KEY` configured.

## Test results (all run live against the actual pipeline)

| Case | Result |
|---|---|
| `LEARN_NEXT` on fresh seed data | ✅ ranked Normalization (deadline in 2 days, 7% mastery) above Fourier/Laplace (no deadline, 0% mastery) above BFS (already at 7%, no other signal) — matches the deterministic inputs |
| `PRACTICE_NEXT` | ✅ 5 real DFS lecture activities → theoryScore 62 / practiceScore 0 → correctly surfaced with reason `"theory is at 62% but practice is only 0%"` |
| `REVIEW_NEXT` | ✅ seeded Dynamic Programming with evidence dated 40 days back (on a topic with *no* other evidence, so `lastStudiedAt` wasn't pulled forward by unrelated recent activity) → `completionStatus: needs_review`, `decayFactor: 0.68`, surfaced with `"it has been 40 days since you last studied it"` |
| `DEADLINE_TASK` | ✅ seed's two open tasks ranked by urgency×priority, correct day counts |
| `READ_RESOURCE` | ✅ surfaces unreviewed resources linked to not-yet-studied topics; correctly empty once a topic's resources are all reviewed or the topic itself is past 'learning' |
| `GET /api/topics/:id/resources` | ✅ for Dijkstra: a practice-type LeetCode resource ranked above a video ranked above a low-relevance seed resource; original URLs preserved throughout; unknown topic id → 404 |
| Full regression (Phase 1 + 2 behaviors, all endpoint response codes, dashboard shape) | ✅ all still pass |

## A gap I found while testing, not after
While seeding the REVIEW_NEXT test scenario, my first attempt picked "BFS" —
which already had unrelated recent evidence from the seed data's own
activities. `lastStudiedAt` is (correctly) the *most recent* evidence
timestamp across all evidence for a topic, so injecting old evidence
alongside newer real evidence didn't make the topic look stale — it stayed
fresh, and REVIEW_NEXT correctly stayed empty. That's the code behaving
right, but it meant my first test scenario was invalid, not the feature.
Switched to a topic with zero pre-existing evidence and it worked as
expected. Not a bug — a reminder that decay is about the *most recent*
signal, not an isolated one, worth knowing if you go looking for stale
topics yourself.

## Known limitations
- **`READ_RESOURCE` scores lean heavily on `studyRelevance`, which seed data
  mostly leaves at 0.** That's a seed-data quality issue (pre-existing, not
  introduced this phase) — real browser-sourced resources get a real
  confidence score from `analyze()`, seed resources don't. Worth backfilling
  seed.js with realistic relevance values if the seed data is going to keep
  being used for demos.
- **`PRACTICE_NEXT`'s "practice resources already saved" count only checks
  `sourceType === 'practice'`** (LeetCode-style URLs, from the existing
  `ai.js` classifier's `resourceType` heuristic). A practice-worthy resource
  classified as `document` or `reference` won't be counted, even though it
  might contain practice problems.
- **No LLM-generated prose explanation**, even though spec section 9's
  example phrasing ("BFS and DFS are already well established...") reads
  like natural language. The `reason` arrays are deterministic template
  strings, not LLM output — deliberately, to keep them tied 1:1 to the score
  inputs and avoid the "LLM decides the ranking" failure mode. Turning
  `reason` into a nicer sentence via an optional Gemini call (given the
  reasons as input, not asked to invent new ones) would be a small, safe
  addition later, but wasn't built — no way to test it against the real API
  in this sandbox (no network access to
  `generativelanguage.googleapis.com`), and shipping untested LLM
  integration felt worse than not having it.
- **Resource-for-topic ranking doesn't account for a resource's actual
  duration** — there's no reliable per-resource length field (only
  accumulated `totalStudyMinutes`, which reflects how much time *you've*
  spent on it, not the resource's intrinsic length). Spec section 11
  explicitly wants duration as a ranking factor; it isn't one here.
- Typed recommendations and the original `recommend()` list can rank things
  slightly differently in edge cases (e.g. a topic that's `LEARN_NEXT`-
  eligible but also has a `DEADLINE_TASK` pulling it) since they're separate
  views over the same underlying scores rather than one unified ranked feed.
  That's an intentional trade-off from spec section 10 ("do not combine all
  of these into one generic recommendation") but means dashboard's generic
  list and a `/typed` consumer could show a topic in a different order.

## What's next (Phase 4)
Study session pause/resume/skip, and the adaptive planner feedback loop
(spec section 13) — recalculating remaining work when a session finishes
short of its planned time, and reducing schedule confidence on repeated
skips.
