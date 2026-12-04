# Phase 2 — Knowledge Engine (topic normalization + deterministic mastery)

Scope: topic normalization/aliases, the real evidence-weighted mastery model
(per-difficulty weights, diminishing returns, decay), completionStatus driven
by that model, prerequisite graph queries, and rewiring `engine.js` onto the
new `KnowledgeState` entities so there's one mastery number, not two.

## Files created
- `server/src/mastery.js` — the evidence-weighted scoring model:
  `computeStateFromEvidence()` (evidence → theory/practice/application/mastery
  scores + completionStatus), `applyDecay()` (read-time staleness decay),
  `addEvidence()`/`updateKnowledgeState()` (moved here from `pipeline.js`,
  now the single source other modules import from).
- `server/src/topicMatch.js` — `resolveTopicName()`: exact/alias match →
  curated synonym dictionary → token(Jaccard) similarity → new topic.
- `server/src/graph.js` — `getPrerequisites`/`getDependents`/
  `getRelatedTopics`/`readyTopics`, each topic decorated with its current
  (decayed) KnowledgeState.

## Files changed
- `server/src/pipeline.js` — `ensureTopic()` now calls
  `topicMatch.resolveTopicName()` instead of exact-name matching, and attaches
  the surface variant as a new alias when it merges into an existing topic.
  `addEvidence`/`updateKnowledgeState` moved to `mastery.js` (re-exported here
  for compatibility). `TOPIC_MATCHED` log events now include `matchedVia`.
- `server/src/engine.js` — **rewired**: `computeTopicStates()` now reads
  `mastery`/`theoryScore`/`practiceScore`/`applicationScore`/
  `completionStatus`/`studyMinutes`/`practiceCount`/`lastStudied` from the
  persisted (decayed) `KnowledgeState` instead of recomputing its own formula
  from raw activities by topic name. `prereqStatus()` now also accepts
  `completionStatus` (not just a numeric mastery threshold) as evidence a
  prerequisite is ready. `recommend()`/`buildPlan()` needed no changes —
  they consume `topic.mastery`, which now comes from one place.
- `server/src/migrate.js` — now backfills an Evidence trail for legacy
  activities (that predate the evidence model) and for **all** completed
  sessions (which never wrote evidence at all, even in Phase 1 — see below),
  then recomputes every topic's KnowledgeState under the current model.
  Idempotent — safe to run on every boot, checked by `sourceId`.
- `server/src/index.js` — `GET /api/knowledge` now applies decay before
  returning. New endpoints (below). `POST /api/sessions/:id/complete` now
  writes evidence and updates KnowledgeState — this was a real gap: Phase 1
  shipped session tracking that recorded `actualMinutes` but never touched
  mastery at all (spec section 12 requires it).

## API endpoints added
- `GET /api/topics/:id/prerequisites`
- `GET /api/topics/:id/dependents`
- `GET /api/topics/:id/related`
- `GET /api/graph/ready?subjectId=` — topics whose prerequisites are
  satisfied and that aren't already `completed`
- `POST /api/evidence` type enum extended with `wrote_code`, `asked_question`

## A bug found and fixed during testing
The first version of the diminishing-returns logic multiplied each repeat of
a passive evidence type (watching, brief views, study sessions) by
`DECAY_RATE^occurrenceIndex` (geometric decay per repeat). Testing it
directly (not just reading it) surfaced a real problem: an infinite geometric
series has a fixed sum — `base / (1 - DECAY_RATE)` — so `theoryScore` hit a
**hard ceiling around 40-43 no matter how much study time was logged**. Ran
it with 3/5/10/20/40 study sessions to confirm: the score barely moved past
~43 even at 40 sessions. That's not "diminishing returns," that's a cap bug.

Fixed by replacing per-occurrence exponential decay with a saturating curve
applied once per track (`raw / (raw + K) * 100`) — same qualitative
shape (fast early gains, shrinking marginal value) but it actually approaches
100 as evidence grows instead of asymptoting at a fixed low number. Re-ran
the same 3/5/10/20/40-session test after the fix: scores now climb
35 → 47 → 64 → 78 → 88. Both the broken and fixed versions are visible in git
history / this note rather than silently swapped.

## Test results (all run live, several as direct unit tests of the pure
functions rather than through HTTP, specifically to isolate what was actually
being tested)

| What | Result |
|---|---|
| Migration backfills evidence + recomputes on boot | ✅ fresh seed data got real `theoryScore`/`practiceScore`/`masteryScore` per topic, not placeholders |
| Topic normalization: "Dijkstra", "Dijkstra Algorithm Explained", "Dijkstra's Algorithm", "Single Source Shortest Path", "Shortest Path Algorithm", "SSSP", "Network Delay Time" | ✅ all resolve to the same topic (unit-tested `resolveTopicName` directly — see caveat below) |
| Topic normalization: "Breadth First Search", "BFS Traversal", "level order traversal" | ✅ all resolve to the existing "BFS" topic |
| Topic normalization: unrelated phrase | ✅ correctly creates a new topic, doesn't force a false match |
| Token-similarity fallback (topics not in the curated synonym dictionary) | ✅ "Convolution Theorem Explained" → matches "Convolution Theorem" (sim=1.0); ⚠️ "Doubly Linked List Operations" did **not** match "Linked Lists" (sim=0.2, below the 0.5 threshold) — see limitation below |
| Mastery: 5 lectures, 0 problems solved | ✅ theoryScore=49, practiceScore=0, masteryScore=17 — clearly not "mastered," matches spec's own example |
| Mastery: same 5 lectures + 4 solved problems | ✅ masteryScore jumps to 67 — practice counts more than passive viewing, per spec |
| completionStatus reaching 'completed' | ✅ only when theory≥70 AND practice≥70 (application≥60 if any application evidence exists at all) — verified via unit test with strong evidence across all three tracks |
| Decay (pure function) | ✅ a `KnowledgeState` last touched 45 days ago: masteryScore 85→51, completionStatus flips `completed`→`needs_review`; one last touched 5 days ago is untouched (within the 21-day review window) |
| Decay wired into `GET /api/knowledge` | code-reviewed + the same `applyDecay()` function is called there — **not demonstrated live end-to-end**, see limitation below |
| Prerequisite graph endpoints | ✅ `GET /api/topics/:id/prerequisites` for Dijkstra correctly returns `[BFS, DFS]`; `GET /api/graph/ready` correctly *excludes* BFS/DFS-dependent topics until their mastery clears the readiness bar |
| Session completion now writes evidence | ✅ completing a `type:"practice"` session for Dijkstra moved its masteryScore 0→29 in one call (previously: zero effect on any of Phase 1's knowledge model) |
| Full regression: all Phase 1 test cases (URL dedup, shopping-page exclusion, restart persistence, dashboard shape) | ✅ all still pass |

## Known limitations going into Phase 3
- **The topic-normalization live demo relies on the heuristic classifier's
  vocabulary, not the normalization logic itself.** `ai.js`'s regex-based
  fallback (used because there's no `GEMINI_API_KEY` in this environment)
  only ever emits topic names from its own small fixed list — so when I fed
  it "Single Source Shortest Path" as a title/body, it extracted **zero
  topics**, not "Single Source Shortest Path" as a string for `topicMatch` to
  normalize. `resolveTopicName()` itself is correct and directly unit-tested
  against exactly the spec's example phrases (table above) — but the
  end-to-end browser-event path only exercises it richly once Gemini (which
  returns free-form topic names) is configured. Worth re-running the
  end-to-end version once a real key is available.
## Update: the stemming gap (documented above, and in a failing test in
## `unit-topicmatch.test.mjs`) is now fixed
Added a small, deliberately conservative stemmer (strip trailing `s`/`es`/
`ies`/`ing`/`ed`, with length guards to avoid mangling short words) applied
to tokens before the Jaccard comparison. "Doubly Linked List Operations"
now correctly resolves to an existing "Linked Lists" topic (was a documented
failing case before). Added a negative-case regression test alongside it
("Signal Sampling Rate Basics" must NOT match "CPU Scheduling") to catch the
stemmer being too aggressive, in addition to keeping the existing
"Quantum Field Theory" / "Fully Unrelated Topic" negative tests passing.
Not a real Porter stemmer — still a documented, narrow heuristic — but it
closes the specific gap that was previously called out as unresolved.

- **Decay wasn't demonstrated live end-to-end**, only via direct unit test of
  `applyDecay()` plus code review of where it's called. Manually backdating a
  `KnowledgeState` in `db.json` to test it live doesn't work because
  `migrate()` recomputes every KnowledgeState from Evidence on every boot
  (by design, for idempotency) — it would just overwrite the manual edit.
  Real demonstration needs either 21+ real days of elapsed time or a
  temporary code path to fake `Date.now()`, neither of which happened here.
- **`practiceCount` and `successfulPracticeCount` are currently identical.**
  There's no "attempted but failed" evidence type yet — every recorded
  practice evidence is treated as a success. Spec's `evidence` field
  structure implies attempts vs successes should be distinguishable
  eventually; not built.
- **The synonym dictionary is a starter set** (~13 groups covering the DSA/
  DBMS/OS/Signals vocabulary already in `ai.js`), not exhaustive. Extending
  it is cheap (add entries to `SYNONYM_GROUPS` in `topicMatch.js`) but it's
  manual curation, not learned.
- **No embeddings-based matching** despite the spec inviting it ("using
  semantic similarity/embeddings when possible"). This sandbox has no network
  access to `generativelanguage.googleapis.com`, so there was no way to write
  *and test* an embedding-based similarity pass here — shipping untested
  network-dependent code felt worse than being explicit that it's not there.
  The token-similarity + synonym-dictionary path is a reasonable fallback and
  is what's actually running.

## What's next (Phase 3)
Typed recommendations (`LEARN_NEXT`/`PRACTICE_NEXT`/`REVIEW_NEXT`/
`DEADLINE_TASK`/`READ_RESOURCE`) replacing the single generic
`recommend()` list, resource-for-topic recommendation once a topic is
selected, and having the LLM explain *why* a deterministic score picked a
topic rather than the LLM picking the ranking itself.
