# Phase 1 — Data Model & Async Pipeline Foundation

Scope: entity separation, async event processing, URL dedup, evidence/knowledge
persistence, observability. This does **not** cover topic semantic normalization,
the full deterministic mastery formula, typed recommendations, or session
pause/resume — those are Phases 2–5 (see the plan from the start of this thread).

## Files changed
- `server/src/index.js` — `/api/events` now responds `202` immediately and hands
  off to the background pipeline instead of blocking on the Gemini call inline.
  Also moved `/api/tasks`, `/api/sessions*`, `/api/import/social` onto `withDb`
  so they can't race the pipeline worker.
- `server/src/store.js` — added `withDb()`, a serialized read-mutate-write
  queue so concurrent writers (HTTP requests + the background worker) never
  clobber each other. Added new default collections.
- `server/src/seed.js` — unchanged.

## Files created
- `server/src/pipeline.js` — the background worker: `enqueueProcessing`,
  `processActivity` (content → AI analysis → subject/topic resolution →
  resource dedup/create → evidence → KnowledgeState), retry-on-AI-failure,
  and `logEvent` for the pipeline stage trail.
- `server/src/migrate.js` — one-time, idempotent upgrade of an existing
  `db.json` to the new schema (Subject/KnowledgeState/Evidence entities,
  id-based topic/resource links, resource dedup fields). Runs at every
  startup; no-ops once already migrated.
- `server/src/urlNormalize.js` — strips tracking params, trailing slash,
  `www.`, and fragment so revisits with different query strings still dedupe
  to one resource.
- `PHASE1_NOTES.md` — this file.

## New entities (in `data/db.json`)
- `subjects[]` — `{id, name, description}`
- `knowledgeStates[]` — `{id, userId, topicId, masteryScore, theoryScore,
  practiceScore, applicationScore, studyMinutes, practiceCount,
  completionStatus, ...}`
- `evidence[]` — `{id, userId, topicId, type, minutes, sourceId, createdAt}`
- `eventLog[]` — capped at 500, one entry per pipeline stage
  (`EVENT_RECEIVED`, `CONTENT_EXTRACTED`, `AI_ANALYSIS_STARTED/COMPLETED/FAILED`,
  `TOPIC_MATCHED`, `RESOURCE_CREATED/UPDATED`, `KNOWLEDGE_UPDATED`)
- `topics[]` gained `subjectId`, `parentTopicId`, `prerequisiteIds`, `aliases`,
  `difficulty`, `estimatedLearningMinutes` (old `name`/`prerequisites`/`mastery`
  fields kept — `engine.js` still reads them, untouched this phase)
- `resources[]` gained `normalizedUrl`, `visitCount`, `subjectId`, `topicIds`,
  `status` (`unreviewed` / `unclassified`)
- `activities[]` gained `status` (`pending`/`processing`/`completed`/`failed`),
  `semanticAnalysisStatus`, `retryCount`, `topicIds`, `resourceId`

## Environment variables
No new ones. Same as before:
```
PORT=4000
GEMINI_API_KEY=        # optional — falls back to the local regex classifier
GEMINI_MODEL=gemini-3.7-flash
```

## Commands
```powershell
# backend
cd server
npm install
npm run dev

# frontend (unchanged)
cd client
npm install
npm run dev
```
Chrome extension: no changes made to `extension/`. Reload it at
`chrome://extensions` only if you want to be safe — it will keep working
either way since it only checks `response.ok`, never the response body shape.

## API endpoints added
- `GET /api/activities/:id` — poll a single activity's pipeline status
- `GET /api/subjects`
- `GET /api/knowledge` — KnowledgeState list, joined with topic name
- `POST /api/evidence` — record `{topicId, type, minutes?, sourceId?}`
  (`solved_easy|solved_medium|solved_hard|quiz_completed|study_session|
  reviewed_topic|completed_assignment`); this is how practice/quiz completion
  is meant to feed mastery, deterministically, not via an LLM asserting a number
- `GET /api/debug/pipeline?activityId=&limit=` — the event-log trail

`/api/events` behavior changed: was synchronous (returned `{activity, analysis,
resourceCreated}`), now returns `202 {activityId, status:'pending'}`
immediately; poll `GET /api/activities/:id` for the result.

## Test results (run against the live server, not just read)
All run manually via curl against `npm run dev`, using the actual pipeline —
not mocked. Server logs (`/tmp/server*.log`) confirm stage-by-stage tracing.

| Spec case | Result |
|---|---|
| 1 — Dijkstra lecture, new URL with tracking params | ✅ activity+resource created, topics=[Dijkstra, Graphs], original URL (with `?utm_source=...`) preserved on the resource, `normalizedUrl` stripped for dedup matching |
| 2 — same URL visited 5x | ✅ 1 resource, `visitCount: 5`, `totalStudySeconds: 3000` (5×10min) |
| 3 — shopping page (Amazon) | ✅ activity saved, `category: 'other'`, no resource created |
| 4 — Google Docs, OS deadlocks | ✅ `subject: 'Operating Systems'`, topics include `Deadlocks`, original Docs URL preserved |
| 5 — BFS/DFS/TopoSort watched, check Dijkstra recommendation | ⚠️ partial — topics matched correctly and evidence accumulated, but Dijkstra didn't surface as top recommendation because `engine.js`'s scorer (untouched this phase) requires prerequisite mastery ≥60% before a topic is even eligible, and BFS/DFS mastery from a few short activities didn't cross that bar. This is the *existing* scorer behaving as designed, not a Phase 1 bug — the recommendation engine itself is Phase 3 scope. |
| 6 — practice session raises mastery | ✅ via new `POST /api/evidence`: recording `solved_medium` + a `study_session` moved Dijkstra's `masteryScore` from 14 → 33, `completionStatus` stayed `learning` (correctly not "completed" off two data points) |
| 7 — AI failure, no data loss | ⚠️ not actually exercised — no `GEMINI_API_KEY` is configured in this environment, so `analyze()` always falls through to the local heuristic and never throws. The failure/retry path (`AI_ANALYSIS_FAILED` → retry in 60s → give up after 5 tries, activity never dropped) is implemented and reviewed but not proven under a real Gemini outage/timeout. Worth deliberately triggering (e.g. temporarily point `GEMINI_MODEL` at a bad value) once a key is configured. |
| 8 — dashboard auto-refreshes | not retested — frontend polling logic (5s interval) wasn't touched this phase; `GET /api/dashboard` still returns the same shape it did in v0.8 (verified) |
| unknown topicId on `/api/evidence` | ✅ rejected with 400, no orphaned evidence written |
| restart persistence | ✅ full entity counts (12 activities / 7 resources / 11 knowledgeStates / 66 log entries) survived a server kill + restart |

## Known limitations (going into Phase 2)
- **Topic matching is still exact-name/alias only.** "Dijkstra", "Single
  Source Shortest Path", and a LeetCode problem about the same algorithm will
  still create three separate topics unless the LLM happens to emit the exact
  same string. Semantic/embedding-based normalization is unbuilt.
- **Mastery formula is a placeholder**, not the full spec: no per-difficulty
  evidence weights, no diminishing returns on repeated passive watching, no
  decay for stale topics. It's a straight 50/50 blend of minutes-derived
  "theory" and count-derived "practice." Good enough to prove the evidence
  pipeline works end-to-end; not the real scoring model yet.
- `engine.js` (recommendations, planner, dashboard mastery) is **entirely
  untouched** this phase — it still computes its own mastery number from raw
  activities/sessions by topic *name*, independent of the new
  `KnowledgeState`/`Evidence` records. The two will diverge until Phase 2
  rewires `engine.js` onto the new entities. Right now you have two mastery
  numbers per topic that can disagree (`topic.mastery` from the old path,
  `knowledgeStates[].masteryScore` from the new one) — that's expected and
  temporary, not a bug, but worth knowing before you look at both side by side.
- No retry/backoff jitter — retries are a flat 60s delay, up to 5 tries.
- Outlook OAuth endpoints still use raw `readDb`/`writeDb` (not `withDb`) —
  low-risk since they're single-shot, low-frequency flows, but not yet
  brought under the same concurrency guarantee as everything else.
- No debug **page** yet — `GET /api/debug/pipeline` exists and was used for
  the tests above, but there's no UI for it (that's Phase 5).

## What's next (Phase 2)
Topic normalization/aliases with semantic matching, the real evidence-weighted
deterministic mastery model (per-difficulty weights, diminishing returns,
decay), `completionStatus` driven by that model, and prerequisite graph
queries (dependents/related/next-best) — then rewiring `engine.js` onto the
new `KnowledgeState` entities so there's one mastery number, not two.
