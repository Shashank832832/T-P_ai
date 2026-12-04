import { computeTopicStates, scoreTopic, prereqStatus } from './engine.js';
import { isReady } from './graph.js';

const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const DAY = 86400000;

// Spec section 10: distinguish recommendation TYPES instead of one generic
// list. Each builder below produces items of exactly one type, using the
// SAME deterministic scoring inputs as engine.js's recommend() (prerequisite
// readiness, weakness, deadline urgency, resource availability, staleness) —
// reused via scoreTopic()/prereqStatus rather than re-derived, so a topic's
// "why" doesn't disagree between the generic and typed views.
//
// Spec section 9 is explicit: "Do NOT let the LLM directly decide the final
// ranking... the LLM should explain WHY." Every ranking here is a plain
// number from scoreTopic()/local math — there is no LLM call anywhere in
// this file. The "reason" strings are built directly from the same inputs
// that produced the score, not generated separately (so they can't drift
// from what actually drove the ranking).

function topicTitle(topic) { return topic.name; }

function buildLearnNext(db, topics, limit) {
  return topics
    .map(t => scoreTopic(t, topics, db))
    .filter(t => t.missingPrerequisites.length === 0)
    .filter(t => ['not_started', 'learning'].includes(t.completionStatus))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(t => ({
      type: 'LEARN_NEXT',
      topicId: t.id, topicName: t.name, subjectId: t.subjectId,
      title: `Learn ${topicTitle(t)}`, score: t.score, reason: t.why,
      mastery: t.mastery, completionStatus: t.completionStatus
    }));
}

function buildPracticeNext(db, topics, limit) {
  // Topics with real theory exposure but little/no practice — exactly the
  // "watched 5 lectures, solved 0 problems" situation spec section 7 warns
  // against silently calling "mastered." These are worth surfacing
  // separately from LEARN_NEXT because the action is different: solve
  // problems, don't watch another lecture.
  const candidates = topics.filter(t => (t.theoryScore || 0) >= 40 && (t.practiceScore || 0) < 40 && t.completionStatus !== 'completed');
  return candidates
    .map(t => {
      const gap = (t.theoryScore || 0) - (t.practiceScore || 0);
      const practiceResources = (db.resources || []).filter(r =>
        ((r.topicIds || []).includes(t.id) || (r.topics || []).includes(t.name)) && r.sourceType === 'practice'
      ).length;
      const score = clamp(0.55 * clamp(gap / 100) + 0.30 * clamp((t.theoryScore || 0) / 100) + 0.15 * clamp(practiceResources / 3));
      const reason = [`theory is at ${t.theoryScore}% but practice is only ${t.practiceScore}%`];
      if (practiceResources) reason.push(`${practiceResources} practice resource${practiceResources === 1 ? '' : 's'} already saved`);
      else reason.push('no saved practice resource yet for this topic');
      return {
        type: 'PRACTICE_NEXT', topicId: t.id, topicName: t.name, subjectId: t.subjectId,
        title: `Practice ${topicTitle(t)}`, score, reason,
        theoryScore: t.theoryScore, practiceScore: t.practiceScore
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

function buildReviewNext(db, topics, limit) {
  // completionStatus here already reflects decay (engine.js pulls it from
  // the decayed KnowledgeState) — 'needs_review' means it WAS
  // completed/mostly_complete but has gone stale.
  return topics
    .filter(t => t.completionStatus === 'needs_review')
    .map(t => {
      const days = t.evidence?.daysSinceStudied;
      const score = clamp(1 - (t.mastery || 0) / 100 + 0.2);
      const reason = [days ? `it has been ${days} days since you last studied it` : 'mastery has decayed since you last studied it'];
      return { type: 'REVIEW_NEXT', topicId: t.id, topicName: t.name, subjectId: t.subjectId, title: `Review ${topicTitle(t)}`, score, reason, mastery: t.mastery };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

function buildDeadlineTasks(db, limit) {
  const now = Date.now();
  return (db.tasks || [])
    .filter(t => !t.completed && t.deadline)
    .map(t => {
      const deadlineMs = new Date(t.deadline).getTime();
      const days = Number.isFinite(deadlineMs) ? Math.max(0, (deadlineMs - now) / DAY) : 999;
      const urgency = clamp((7 - days) / 7);
      const importance = t.priority === 'high' ? 0.9 : t.priority === 'medium' ? 0.6 : 0.35;
      const score = clamp(0.65 * urgency + 0.35 * importance);
      const reason = [`due ${Number.isFinite(deadlineMs) ? (days < 1 ? 'within a day' : `in ${Math.ceil(days)} days`) : 'soon'}`, `priority: ${t.priority || 'medium'}`];
      return {
        type: 'DEADLINE_TASK', taskId: t.id, topicNames: t.topics || [],
        title: t.title, score, reason, deadline: t.deadline
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

function buildReadResource(db, topics, limit) {
  const topicByName = new Map(topics.map(t => [t.name, t]));
  const topicById = new Map(topics.map(t => [t.id, t]));
  const weak = new Set(topics.filter(t => ['not_started', 'learning'].includes(t.completionStatus)).map(t => t.id));

  return (db.resources || [])
    .filter(r => r.status === 'unreviewed')
    .filter(r => (r.topicIds || []).some(id => weak.has(id)) || (r.topics || []).some(n => weak.has(topicByName.get(n)?.id)))
    .map(r => {
      const relevance = Number(r.studyRelevance) || 0;
      const freshBonus = (r.visitCount || 1) <= 1 ? 0.15 : 0;
      const score = clamp(0.7 * relevance + freshBonus);
      const linkedTopicNames = (r.topicIds || []).map(id => topicById.get(id)?.name).filter(Boolean);
      const reason = [`relevance ${Math.round(relevance * 100)}%`];
      if (linkedTopicNames.length) reason.push(`covers ${linkedTopicNames.join(', ')}, which ${linkedTopicNames.length === 1 ? 'is' : 'are'} not yet studied`);
      if ((r.visitCount || 1) <= 1) reason.push('not opened yet');
      return {
        type: 'READ_RESOURCE', resourceId: r.id, topicNames: linkedTopicNames,
        title: r.title, url: r.url, sourceType: r.sourceType, score, reason
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

// Spec section 9: one call, five distinct lists, all deterministic.
export function buildTypedRecommendations(db, limit = 5) {
  const topics = computeTopicStates(db);
  return {
    learnNext: buildLearnNext(db, topics, limit),
    practiceNext: buildPracticeNext(db, topics, limit),
    reviewNext: buildReviewNext(db, topics, limit),
    deadlineTasks: buildDeadlineTasks(db, limit),
    readResource: buildReadResource(db, topics, limit)
  };
}

// --- Resource recommendation for a chosen topic (spec section 11) ----------
// "Once a topic is selected, find the best resources the user already has."
// Ranked by relevance, whether it's already been consumed, and a light
// nudge toward practice-type resources once theory is already decent —
// still deterministic; always returns the original resource URL.
export function recommendResourcesForTopic(db, topicId, limit = 5) {
  const topic = (db.topics || []).find(t => t.id === topicId);
  if (!topic) return [];
  const states = computeTopicStates(db);
  const ts = states.find(t => t.id === topicId);
  const wantsPractice = ts && (ts.theoryScore || 0) >= 50 && (ts.practiceScore || 0) < 50;

  const pool = (db.resources || []).filter(r =>
    (r.topicIds || []).includes(topicId) || (r.topics || []).includes(topic.name)
  );

  return pool
    .map(r => {
      const relevance = Number(r.studyRelevance) || 0;
      const freshBonus = (r.visitCount || 1) <= 1 ? 0.15 : 0;
      const practiceBonus = wantsPractice && r.sourceType === 'practice' ? 0.15 : 0;
      const score = clamp(0.6 * relevance + freshBonus + practiceBonus);
      return {
        resourceId: r.id, title: r.title, url: r.url, sourceType: r.sourceType,
        studyRelevance: r.studyRelevance, visitCount: r.visitCount || 1, status: r.status,
        score
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}
