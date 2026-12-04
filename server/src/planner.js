// Spec section 13's feedback loop. Both functions here are computed live
// from current session/evidence history, not persisted — consistent with
// how decay (mastery.js) and readiness (graph.js) already work: recomputed
// on every read rather than needing bookkeeping to stay in sync with
// whatever just happened.

// "Recalculate remaining work": a topic's target study time
// (estimatedLearningMinutes, set per-topic — defaults to 60) minus the real
// evidence-backed minutes actually logged (topic.studyMinutes, which only
// ever reflects ACTUAL session time, never plannedMinutes — see
// sessions/:id/complete). A session that delivered 20 of its planned 60
// minutes only reduces remainingMinutes by 20, so the topic naturally still
// looks unfinished and still ranks for another session next time the plan
// is (re)built — no special-case "session under-delivered" logic needed,
// it falls out of using real elapsed time as the only source of truth.
export function remainingMinutesForTopic(topic) {
  const target = topic.estimatedLearningMinutes || 60;
  const spent = topic.studyMinutes || 0;
  return Math.max(0, target - spent);
}

export function skipCounts(db) {
  const counts = new Map();
  for (const s of db.sessions || []) {
    if (s.status === 'skipped') {
      for (const id of (s.topicIds || [])) counts.set(id, (counts.get(id) || 0) + 1);
    }
  }
  return counts;
}

// Each skip knocks 25% off schedule confidence for that topic; at 3+ skips
// confidence bottoms out and the topic is excluded from new scheduling
// entirely rather than keep getting forced into a slot the user keeps
// skipping (spec: "reduce schedule confidence and reconsider the plan").
const SKIP_PENALTY_PER = 0.25;
const SKIP_EXCLUDE_THRESHOLD = 3;

export function scheduleConfidence(db, topicId) {
  const skips = skipCounts(db).get(topicId) || 0;
  return { confidence: Math.max(0, 1 - skips * SKIP_PENALTY_PER), skips, excluded: skips >= SKIP_EXCLUDE_THRESHOLD };
}
