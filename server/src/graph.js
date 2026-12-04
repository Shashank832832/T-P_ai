import { applyDecay } from './mastery.js';

// Spec section 6: "The graph should support prerequisite lookup, dependent
// topics, related topics, and recommended next topics." This module is the
// read-side graph API; it does not decide recommendation *scoring* (that's
// engine.js's recommend(), Phase 3 scope) — it answers structural questions
// about the prerequisite graph plus each topic's current (decayed)
// knowledge state.

function ksFor(db, topicId) {
  const raw = (db.knowledgeStates || []).find(k => k.topicId === topicId && k.userId === 'local-user');
  return raw ? applyDecay(raw) : null;
}

function withState(db, topic) {
  return { ...topic, knowledgeState: ksFor(db, topic.id) };
}

export function getPrerequisites(db, topicId) {
  const topic = (db.topics || []).find(t => t.id === topicId);
  if (!topic) return [];
  return (topic.prerequisiteIds || [])
    .map(id => (db.topics || []).find(t => t.id === id))
    .filter(Boolean)
    .map(t => withState(db, t));
}

export function getDependents(db, topicId) {
  return (db.topics || [])
    .filter(t => (t.prerequisiteIds || []).includes(topicId))
    .map(t => withState(db, t));
}

export function getRelatedTopics(db, topicId) {
  const topic = (db.topics || []).find(t => t.id === topicId);
  if (!topic) return [];
  const related = (db.topics || []).filter(t =>
    t.id !== topicId && (
      (t.subjectId === topic.subjectId && t.parentTopicId && t.parentTopicId === topic.parentTopicId) ||
      (topic.prerequisiteIds || []).includes(t.id) ||
      (t.prerequisiteIds || []).includes(topic.id)
    )
  );
  return related.map(t => withState(db, t));
}

// A topic is "ready" when every one of its prerequisites has real evidence
// behind it (completionStatus at least 'practiced') and a reasonable
// mastery floor — not just "not zero." Topics with no prerequisites are
// always ready.
const READY_STATUSES = new Set(['practiced', 'mostly_complete', 'completed']);
const READY_MASTERY_FLOOR = 55;

export function isReady(db, topicId) {
  const prereqs = getPrerequisites(db, topicId);
  if (!prereqs.length) return true;
  return prereqs.every(p => {
    const ks = p.knowledgeState;
    return !!ks && READY_STATUSES.has(ks.completionStatus) && (ks.masteryScore || 0) >= READY_MASTERY_FLOOR;
  });
}

export function readyTopics(db, subjectId) {
  return (db.topics || [])
    .filter(t => !subjectId || t.subjectId === subjectId)
    .filter(t => isReady(db, t.id))
    .map(t => withState(db, t))
    .filter(t => !t.knowledgeState || t.knowledgeState.completionStatus !== 'completed');
}
