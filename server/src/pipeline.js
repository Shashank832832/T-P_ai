import { withDb, uid } from './store.js';
import { analyze } from './ai.js';
import { normalizeUrl } from './urlNormalize.js';
import { resolveTopicName } from './topicMatch.js';
import { addEvidence, updateKnowledgeState } from './mastery.js';

// In-process background queue. The HTTP handler for POST /api/events pushes
// an activityId here and responds immediately (spec section 19 — "do not
// block the browser event request waiting for a long LLM call").
const queue = [];
let draining = false;

export function enqueueProcessing(activityId) {
  queue.push(activityId);
  drain();
}

async function drain() {
  if (draining) return;
  draining = true;
  while (queue.length) {
    const id = queue.shift();
    try { await processActivity(id); }
    catch (e) { console.error('[pipeline] unhandled error processing', id, e); }
  }
  draining = false;
}

const MAX_RETRIES = 5;
// Overridable so tests don't have to wait 60s real time to exercise retries.
const RETRY_DELAY_MS = Number(process.env.RETRY_DELAY_MS) || 60_000;
export function scheduleRetry(activityId) {
  const t = setTimeout(() => enqueueProcessing(activityId), RETRY_DELAY_MS);
  t.unref?.(); // never let a pending retry alone keep the process alive
}

// --- Observability (spec section 22/23) -----------------------------------
export function logEvent(db, stage, activityId, meta) {
  db.eventLog = db.eventLog || [];
  db.eventLog.push({ id: uid('evt'), stage, activityId, meta: meta || {}, at: new Date().toISOString() });
  if (db.eventLog.length > 500) db.eventLog = db.eventLog.slice(-500);
  console.log(`[pipeline] ${stage}`, activityId, meta ? JSON.stringify(meta) : '');
}

// --- Entity resolution ------------------------------------------------------
function ensureSubject(db, name) {
  const subjectName = (name || 'General').trim() || 'General';
  db.subjects = db.subjects || [];
  let s = db.subjects.find(x => x.name.toLowerCase() === subjectName.toLowerCase());
  if (!s) { s = { id: uid('subj'), name: subjectName, description: '' }; db.subjects.push(s); }
  return s.id;
}

// Delegates identity resolution to topicMatch.resolveTopicName (exact/alias
// -> synonym dictionary -> token similarity -> new), then does the actual
// db write: create the topic, or attach the surface variant as a new alias
// on the topic it matched so future exact lookups get faster over time.
function ensureTopic(db, name, subjectId) {
  db.topics = db.topics || [];
  const clean = (name || '').trim();
  if (!clean) return null;

  const resolved = resolveTopicName(db, clean);
  if (resolved.matchedTopicId) {
    const t = db.topics.find(x => x.id === resolved.matchedTopicId);
    if (t) {
      if (!t.subjectId) t.subjectId = subjectId;
      if (resolved.newAlias) {
        t.aliases = t.aliases || [];
        if (!t.aliases.some(a => a.toLowerCase() === resolved.newAlias.toLowerCase()) && resolved.newAlias.toLowerCase() !== t.name.toLowerCase()) {
          t.aliases.push(resolved.newAlias);
        }
      }
      return t.id;
    }
  }
  const t = {
    id: uid('topic'), subjectId, name: resolved.name, description: '', parentTopicId: null,
    prerequisites: [], prerequisiteIds: [],
    aliases: resolved.newAlias && resolved.newAlias.toLowerCase() !== resolved.name.toLowerCase() ? [resolved.newAlias] : [],
    difficulty: 'intermediate', estimatedLearningMinutes: 60, mastery: 0, lastStudied: null, resourceCount: 0
  };
  db.topics.push(t);
  return t.id;
}

// --- Evidence + KnowledgeState writes are in mastery.js, imported above ----

// --- Main pipeline -----------------------------------------------------------
// In-memory guard against two concurrent processActivity() calls for the
// SAME activityId interleaving. Serializing db WRITES (withDb) is not
// enough by itself: the "am I already terminal?" check and the eventual
// write are separate withDb calls, so two truly-concurrent invocations can
// both pass the check before either commits — found via a real race
// between this file's own retry timers and directly-driven test calls
// (see tests/unit-pipeline-failure.test.mjs), not a hypothetical. This Set
// check-then-add is synchronous (no await between them) so it can't itself
// be interleaved.
const inFlight = new Set();

export async function processActivity(activityId) {
  if (inFlight.has(activityId)) return;
  inFlight.add(activityId);
  try {
    await processActivityInner(activityId);
  } finally {
    inFlight.delete(activityId);
  }
}

async function processActivityInner(activityId) {
  // Idempotency guard: a stray retry timer can still fire after the
  // activity already reached a terminal state (e.g. it already gave up
  // after MAX_RETRIES). Without this, that stray call would silently
  // reprocess a 'failed' activity, incrementing retryCount past the limit
  // and re-logging AI_ANALYSIS_GIVEN_UP indefinitely.
  const alreadyTerminal = await withDb(db => {
    const act = db.activities.find(a => a.id === activityId);
    return !act || act.status === 'completed' || act.status === 'failed';
  });
  if (alreadyTerminal) return;

  await withDb(db => {
    const act = db.activities.find(a => a.id === activityId);
    if (!act) return;
    act.status = 'processing';
    logEvent(db, 'CONTENT_EXTRACTED', activityId, { url: act.url || null });
  });

  const snapshot = await withDb(db => db.activities.find(a => a.id === activityId));
  if (!snapshot) return;

  let analysis = null;
  await withDb(db => logEvent(db, 'AI_ANALYSIS_STARTED', activityId, {}));
  try {
    analysis = await analyze(snapshot);
  } catch (e) {
    analysis = null;
  }

  if (!analysis) {
    let retryCount = 0;
    await withDb(db => {
      const act = db.activities.find(a => a.id === activityId);
      if (!act) return;
      act.semanticAnalysisStatus = 'failed';
      act.retryCount = (act.retryCount || 0) + 1;
      retryCount = act.retryCount;
      // Data is never lost: activity/url/title/duration are already saved
      // (spec section 20). Only the semantic layer failed, so it stays
      // 'pending' for a retry instead of being marked complete or dropped.
      act.status = 'pending';
      logEvent(db, 'AI_ANALYSIS_FAILED', activityId, { retryCount });
    });
    if (retryCount < MAX_RETRIES) scheduleRetry(activityId);
    else await withDb(db => {
      const act = db.activities.find(a => a.id === activityId);
      if (act) { act.status = 'failed'; logEvent(db, 'AI_ANALYSIS_GIVEN_UP', activityId, { retryCount }); }
    });
    return;
  }

  await withDb(db => {
    const act = db.activities.find(a => a.id === activityId);
    if (!act) return;
    logEvent(db, 'AI_ANALYSIS_COMPLETED', activityId, { subject: analysis.subject, topics: analysis.topics });
    act.semanticAnalysisStatus = 'completed';
    act.category = analysis.category;
    act.subject = analysis.subject;
    act.analysis = analysis;

    const subjectId = ensureSubject(db, analysis.subject);
    const topicIds = [];
    for (const name of analysis.topics || []) {
      const before = (db.topics || []).length;
      const topicId = ensureTopic(db, name, subjectId);
      if (topicId) {
        const isNewTopic = (db.topics || []).length > before;
        topicIds.push(topicId);
        logEvent(db, 'TOPIC_MATCHED', activityId, { topic: name, topicId, created: isNewTopic });
      }
    }
    act.topics = analysis.topics || [];
    act.topicIds = topicIds;

    if (act.url) {
      const normalized = normalizeUrl(act.url);
      db.resources = db.resources || [];
      let resource = db.resources.find(r => r.normalizedUrl === normalized);
      const isCandidate = !!analysis.isResourceCandidate;
      // Uncertain-but-not-clearly-irrelevant pages get kept as
      // 'unclassified' rather than discarded (spec section 3).
      const isUncertain = !isCandidate && analysis.category !== 'other' && (Number(analysis.confidence) || 0) >= 0.3;

      if (resource) {
        resource.lastAccessedAt = new Date().toISOString();
        resource.visitCount = (resource.visitCount || 1) + 1;
        resource.totalStudySeconds = (resource.totalStudySeconds || 0) + (act.durationMinutes || 0) * 60;
        resource.totalStudyMinutes = (resource.totalStudyMinutes || 0) + (act.durationMinutes || 0);
        resource.topics = [...new Set([...(resource.topics || []), ...(analysis.topics || [])])];
        resource.topicIds = [...new Set([...(resource.topicIds || []), ...topicIds])];
        resource.analysis = analysis;
        if (resource.status === 'unclassified' && isCandidate) resource.status = 'unreviewed';
        act.resourceId = resource.id;
        logEvent(db, 'RESOURCE_UPDATED', activityId, { resourceId: resource.id, visitCount: resource.visitCount });
      } else if (isCandidate || isUncertain) {
        const resourceId = uid('res');
        db.resources.push({
          id: resourceId, title: act.title || act.url, url: act.url, normalizedUrl: normalized,
          source: 'browser', sourceType: analysis.resourceType || 'link',
          description: analysis.summary || '', extractedText: (act.text || '').slice(0, 4000),
          createdAt: new Date().toISOString(), lastAccessedAt: new Date().toISOString(),
          totalStudySeconds: (act.durationMinutes || 0) * 60, totalStudyMinutes: act.durationMinutes || 0,
          studyRelevance: Number(analysis.confidence) || 0, subject: analysis.subject, subjectId,
          topics: analysis.topics || [], topicIds, subtopics: analysis.subtopics || [],
          status: isCandidate ? 'unreviewed' : 'unclassified', visitCount: 1, metadata: {}
        });
        act.resourceId = resourceId;
        logEvent(db, 'RESOURCE_CREATED', activityId, { resourceId, status: isCandidate ? 'unreviewed' : 'unclassified' });
      }
      // Clearly non-study pages (category 'other', no topics, low
      // confidence) never create a resource at all — this is CASE 3.
    }

    for (const topicId of topicIds) {
      const minutes = act.durationMinutes || 0;
      addEvidence(db, topicId, minutes >= 5 ? 'watched_resource' : 'brief_view', minutes, activityId);
    }
    for (const topicId of topicIds) {
      updateKnowledgeState(db, topicId);
      logEvent(db, 'KNOWLEDGE_UPDATED', activityId, { topicId });
    }

    act.status = 'completed';
  });
}

// Re-exported for other modules that write evidence through this file's
// import path (kept for backwards compatibility — canonical source is mastery.js).
export { addEvidence, updateKnowledgeState, ensureSubject, ensureTopic };
