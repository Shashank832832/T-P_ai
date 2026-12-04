import { readDb, writeDb, uid } from './store.js';
import { normalizeUrl } from './urlNormalize.js';
import { addEvidence, updateKnowledgeState } from './mastery.js';

// Idempotent upgrade of an existing db.json (created by the pre-Phase-1
// synchronous engine) to the new entity model: Subject, KnowledgeState,
// Evidence, id-based topic/resource linking, resource dedup fields,
// pipeline status fields. Runs once at server startup. Safe to run on a
// fresh/empty db too (seed() runs first and populates it).
export async function migrate() {
  const db = await readDb();
  let changed = false;

  db.subjects = db.subjects || [];
  db.knowledgeStates = db.knowledgeStates || [];
  db.evidence = db.evidence || [];
  db.eventLog = db.eventLog || [];

  const subjectNames = new Set();
  for (const r of db.resources || []) if (r.subject) subjectNames.add(r.subject);
  for (const a of db.activities || []) if (a.subject) subjectNames.add(a.subject);
  for (const name of subjectNames) {
    if (!db.subjects.find(s => s.name.toLowerCase() === name.toLowerCase())) {
      db.subjects.push({ id: uid('subj'), name, description: '' });
      changed = true;
    }
  }
  if (!db.subjects.length) {
    db.subjects.push({ id: uid('subj'), name: 'General', description: '' });
    changed = true;
  }
  const generalId = (db.subjects.find(s => s.name === 'General') || db.subjects[0]).id;

  for (const t of db.topics || []) {
    if (!t.subjectId) { t.subjectId = generalId; changed = true; }
    if (t.parentTopicId === undefined) { t.parentTopicId = null; changed = true; }
    if (!t.prerequisiteIds) {
      t.prerequisiteIds = (t.prerequisites || [])
        .map(name => db.topics.find(x => x.name === name)?.id)
        .filter(Boolean);
      changed = true;
    }
    if (!t.aliases) { t.aliases = []; changed = true; }
    if (t.description === undefined) { t.description = ''; changed = true; }
    if (t.difficulty === undefined) { t.difficulty = 'intermediate'; changed = true; }
    if (t.estimatedLearningMinutes === undefined) { t.estimatedLearningMinutes = 60; changed = true; }
  }

  for (const a of db.activities || []) {
    // Pre-Phase-1 activities were processed synchronously and inline, so
    // they're already "done" — just backfill the new status fields rather
    // than re-queuing thousands of historical events.
    if (!a.status) { a.status = 'completed'; changed = true; }
    if (!a.semanticAnalysisStatus) { a.semanticAnalysisStatus = 'completed'; changed = true; }
    if (!a.topicIds) {
      a.topicIds = (a.topics || []).map(name => db.topics.find(t => t.name === name)?.id).filter(Boolean);
      changed = true;
    }
    if (a.retryCount === undefined) { a.retryCount = 0; changed = true; }
  }

  for (const r of db.resources || []) {
    if (!r.normalizedUrl && r.url) { r.normalizedUrl = normalizeUrl(r.url); changed = true; }
    if (!r.visitCount) { r.visitCount = 1; changed = true; }
    if (r.totalStudySeconds === undefined) { r.totalStudySeconds = (r.totalStudyMinutes || 0) * 60; changed = true; }
    if (!r.topicIds) {
      r.topicIds = (r.topics || []).map(name => db.topics.find(t => t.name === name)?.id).filter(Boolean);
      changed = true;
    }
    if (!r.status) { r.status = 'unreviewed'; changed = true; }
    if (!r.subjectId) { r.subjectId = r.subject ? (db.subjects.find(s => s.name === r.subject)?.id || generalId) : generalId; changed = true; }
    if (!r.createdAt) { r.createdAt = r.receivedAt || new Date().toISOString(); changed = true; }
    if (!r.lastAccessedAt) { r.lastAccessedAt = r.lastSeenAt || r.createdAt; changed = true; }
  }

  // Backfill an Evidence trail for activities/sessions that predate the
  // evidence model (Phase 1 activities, and ALL sessions — session
  // completion didn't write evidence at all before Phase 2). Idempotent:
  // guarded by sourceId so re-running migrate() never double-counts.
  const hasEvidenceFrom = (sourceId, topicId, type) =>
    (db.evidence || []).some(e => e.sourceId === sourceId && e.topicId === topicId && e.type === type);

  for (const a of db.activities || []) {
    if (!a.topicIds || !a.topicIds.length) continue;
    const type = (a.durationMinutes || 0) >= 5 ? 'watched_resource' : 'brief_view';
    for (const topicId of a.topicIds) {
      if (!hasEvidenceFrom(a.id, topicId, 'watched_resource') && !hasEvidenceFrom(a.id, topicId, 'brief_view')) {
        addEvidence(db, topicId, type, a.durationMinutes || 0, a.id);
        changed = true;
      }
    }
  }

  for (const s of db.sessions || []) {
    if (!s.completed) continue;
    const topicIds = (s.topics || []).map(name => db.topics.find(t => t.name === name)?.id).filter(Boolean);
    if (!topicIds.length) continue;
    const minutes = Number(s.actualMinutes) || Number(s.plannedMinutes) || 0;
    for (const topicId of topicIds) {
      if (!hasEvidenceFrom(s.id, topicId, 'study_session')) { addEvidence(db, topicId, 'study_session', minutes, s.id); changed = true; }
      if (s.type === 'practice' && !hasEvidenceFrom(s.id, topicId, 'solved_medium')) { addEvidence(db, topicId, 'solved_medium', 0, s.id); changed = true; }
      if (s.type === 'review' && !hasEvidenceFrom(s.id, topicId, 'reviewed_topic')) { addEvidence(db, topicId, 'reviewed_topic', 0, s.id); changed = true; }
    }
  }

  // Recompute every topic's KnowledgeState under the current evidence-
  // weighted model (mastery.js) — including topics with zero evidence, so
  // every topic has a well-formed KnowledgeState row even if it's all zeros.
  for (const t of db.topics || []) {
    updateKnowledgeState(db, t.id);
    changed = true;
  }

  if (!db.user) {
    db.user = {
      id: 'local-user', name: 'Student', timezone: 'Asia/Kolkata',
      preferredStudyHours: db.settings?.studyHours || [],
      subjects: db.subjects.map(s => s.id), preferences: {}
    };
    changed = true;
  }

  if (changed) await writeDb(db);
  return db;
}
