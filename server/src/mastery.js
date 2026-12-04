import { uid } from './store.js';

// --- Evidence weighting model (spec section 7) ------------------------------
// Every evidence type is bucketed into one of three tracks. Practice and
// application evidence count for more than passive theory evidence.
const TRACK = {
  brief_view: 'theory', watched_resource: 'theory', study_session: 'theory',
  reviewed_topic: 'theory', asked_question: 'theory',
  solved_easy: 'practice', solved_medium: 'practice', solved_hard: 'practice', quiz_completed: 'practice',
  wrote_code: 'application', completed_assignment: 'application'
};

const BASE_WEIGHT = {
  brief_view: 1, watched_resource: 4, reviewed_topic: 3, asked_question: 1,
  solved_easy: 3, solved_medium: 6, solved_hard: 10, quiz_completed: 8,
  wrote_code: 5, completed_assignment: 8
};

function weightFor(evidence) {
  return evidence.type === 'study_session'
    ? Math.min(90, evidence.minutes || 0) / 15
    : (BASE_WEIGHT[evidence.type] ?? 1);
}

// Diminishing returns on repeated passive evidence (spec: "repeated passive
// watching should have diminishing returns"), via a saturating curve
// (raw / (raw + K)) rather than per-occurrence exponential decay.
//
// An earlier version multiplied each successive same-type event by
// DECAY_RATE^occurrenceIndex. That's a broken way to model this: an infinite
// geometric series has a fixed sum (base / (1 - DECAY_RATE)), so no amount
// of additional study time could ever push theoryScore past roughly 40 —
// found this while testing the "5 lectures, 0 problems" case (theoryScore
// wouldn't move past ~43 even at 10+ long sessions) and it's wrong: more
// genuine study time should keep helping, just with shrinking marginal
// value, not hit a hard ceiling. The saturating curve below has the shape
// this needs — fast early gains, flattening but still approaching 100 as
// raw evidence keeps growing — without an artificial low cap.
const K = { theory: 15, practice: 10, application: 8 };
function saturate(raw, k) { return raw <= 0 ? 0 : Math.round(Math.min(100, (raw / (raw + k)) * 100)); }

function deriveCompletionStatus(theory, practice, application, hasApplicationTrack) {
  if (theory === 0 && practice === 0 && application === 0) return 'not_started';
  const appOk = hasApplicationTrack ? application >= 60 : true;
  // Spec section 8: completed requires real evidence across tracks, not
  // just "a resource was opened."
  if (theory >= 70 && practice >= 70 && appOk) return 'completed';
  if (theory >= 60 && practice >= 40) return 'mostly_complete';
  if (practice > 0 || theory >= 30) return 'practiced';
  return 'learning';
}

// Pure function: evidence records for one topic in, scores out. No db access,
// no mutation — makes it independently testable and reusable from migrate.js.
export function computeStateFromEvidence(evidenceList) {
  const raw = { theory: 0, practice: 0, application: 0 };
  let studyMinutes = 0, practiceCount = 0, applicationCount = 0;

  for (const e of evidenceList) {
    const track = TRACK[e.type];
    if (!track) continue;
    raw[track] += weightFor(e);
    if (e.type === 'study_session' || e.type === 'watched_resource' || e.type === 'brief_view') studyMinutes += e.minutes || 0;
    if (track === 'practice') practiceCount += 1;
    if (track === 'application') applicationCount += 1;
  }

  const theoryScore = saturate(raw.theory, K.theory);
  const practiceScore = saturate(raw.practice, K.practice);
  const applicationScore = saturate(raw.application, K.application);
  const hasApplicationTrack = applicationCount > 0;
  // Application evidence is rarely recorded by anything in the app yet
  // (no UI writes wrote_code/completed_assignment), so its weight folds
  // back into practice when absent rather than permanently capping mastery.
  const weights = hasApplicationTrack
    ? { theory: 0.30, practice: 0.45, application: 0.25 }
    : { theory: 0.35, practice: 0.65, application: 0 };
  const masteryScore = Math.round(theoryScore * weights.theory + practiceScore * weights.practice + applicationScore * weights.application);
  const completionStatus = deriveCompletionStatus(theoryScore, practiceScore, applicationScore, hasApplicationTrack);

  return { theoryScore, practiceScore, applicationScore, masteryScore, completionStatus, studyMinutes, practiceCount, successfulPracticeCount: practiceCount };
}

// --- Decay (spec section 8: "mastery may gradually decay / needs_review") --
// Applied at READ time only — the stored KnowledgeState always holds the
// evidence-based score as of the last recompute; decay is a display-time
// transform so an idle topic still shows as stale without needing a cron
// job or a write-on-every-GET.
const REVIEW_WINDOW_DAYS = 21;
const DECAY_FLOOR = 0.4;
const DECAY_SPAN_DAYS = 60;

export function applyDecay(ks, now = Date.now()) {
  const last = ks.lastReviewedAt || ks.lastStudiedAt;
  if (!last) return { ...ks };
  const days = (now - new Date(last).getTime()) / 86400000;
  if (days <= REVIEW_WINDOW_DAYS) return { ...ks };
  const factor = Math.max(DECAY_FLOOR, 1 - (days - REVIEW_WINDOW_DAYS) / DECAY_SPAN_DAYS);
  const decayed = {
    ...ks,
    masteryScore: Math.round(ks.masteryScore * factor),
    theoryScore: Math.round(ks.theoryScore * factor),
    practiceScore: Math.round(ks.practiceScore * factor),
    daysSinceStudied: Math.round(days),
    decayFactor: Math.round(factor * 100) / 100
  };
  if ((ks.completionStatus === 'completed' || ks.completionStatus === 'mostly_complete') && factor < 0.85) {
    decayed.completionStatus = 'needs_review';
  }
  return decayed;
}

// --- Evidence + KnowledgeState writes ---------------------------------------
export function addEvidence(db, topicId, type, minutes, sourceId) {
  db.evidence = db.evidence || [];
  db.evidence.push({
    id: uid('ev'), userId: 'local-user', topicId, type,
    minutes: minutes || 0, sourceId: sourceId || null, createdAt: new Date().toISOString()
  });
}

export function updateKnowledgeState(db, topicId) {
  db.knowledgeStates = db.knowledgeStates || [];
  let ks = db.knowledgeStates.find(k => k.topicId === topicId && k.userId === 'local-user');
  if (!ks) {
    ks = { id: uid('ks'), userId: 'local-user', topicId, reviewCount: 0, confidenceScore: 0, updatedAt: null, lastStudiedAt: null, lastReviewedAt: null };
    db.knowledgeStates.push(ks);
  }
  const evid = (db.evidence || []).filter(e => e.topicId === topicId);
  Object.assign(ks, computeStateFromEvidence(evid));

  const reviewEvents = evid.filter(e => e.type === 'reviewed_topic');
  ks.reviewCount = reviewEvents.length;
  ks.lastStudiedAt = evid.map(e => e.createdAt).sort().at(-1) || null;
  if (reviewEvents.length) ks.lastReviewedAt = reviewEvents.map(e => e.createdAt).sort().at(-1);
  ks.updatedAt = new Date().toISOString();

  const topic = (db.topics || []).find(t => t.id === topicId);
  if (topic) topic.knowledgeStateId = ks.id;
  return ks;
}
