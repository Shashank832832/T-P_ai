import { applyDecay } from './mastery.js';
import { remainingMinutesForTopic, scheduleConfidence } from './planner.js';

const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const DAY = 86400000;

function ksFor(db, topicId) {
  const raw = (db.knowledgeStates || []).find(k => k.topicId === topicId && k.userId === 'local-user');
  return raw ? applyDecay(raw) : null;
}

// Mastery, theory/practice/application scores and completionStatus now come
// from the persisted, evidence-weighted KnowledgeState (mastery.js) instead
// of being recomputed here from raw activities by topic *name*. This is the
// "one mastery number, not two" rewire from Phase 1's known limitation:
// previously this function had its own ad hoc formula that disagreed with
// db.knowledgeStates. resourceCount/openTaskCount/nearestDeadline are still
// computed here since they aren't part of KnowledgeState.
export function computeTopicStates(db) {
  const topics = db.topics || [];
  for (const topic of topics) {
    const ks = ksFor(db, topic.id);
    const resourceCount = (db.resources || []).filter(r =>
      (r.topics || []).includes(topic.name) || (r.topicIds || []).includes(topic.id)
    ).length;
    const tasks = (db.tasks || []).filter(t =>
      !t.completed && ((t.topics || []).includes(topic.name) || (t.topicIds || []).includes(topic.id))
    );
    const deadline = tasks.map(t => new Date(t.deadline).getTime()).filter(Number.isFinite).sort((a,b)=>a-b)[0] || null;

    topic.mastery = ks ? ks.masteryScore : (topic.mastery || 0);
    topic.theoryScore = ks ? ks.theoryScore : 0;
    topic.practiceScore = ks ? ks.practiceScore : 0;
    topic.applicationScore = ks ? ks.applicationScore : 0;
    topic.completionStatus = ks ? ks.completionStatus : 'not_started';
    topic.lastStudied = ks ? ks.lastStudiedAt : (topic.lastStudied || null);
    topic.resourceCount = resourceCount;
    topic.studyMinutes = ks ? ks.studyMinutes : 0;
    topic.practiceCount = ks ? ks.practiceCount : 0;
    topic.openTaskCount = tasks.length;
    topic.nearestDeadline = deadline ? new Date(deadline).toISOString() : null;
    topic.evidence = { studyMinutes: topic.studyMinutes, practice: topic.practiceCount, review: ks ? ks.reviewCount : 0, daysSinceStudied: ks?.daysSinceStudied ?? null };
    topic.remainingMinutes = remainingMinutesForTopic(topic);
  }
  return topics;
}

export function prereqStatus(topic, topics) {
  const byName = new Map(topics.map(t => [t.name, t]));
  const names = (topic.prerequisites && topic.prerequisites.length)
    ? topic.prerequisites
    : (topic.prerequisiteIds || []).map(id => topics.find(t => t.id === id)?.name).filter(Boolean);
  const READY_STATUSES = new Set(['practiced', 'mostly_complete', 'completed']);
  const missing = names.filter(p => {
    const t = byName.get(p);
    if (!t) return false;
    return (t.mastery || 0) < 55 && !READY_STATUSES.has(t.completionStatus);
  });
  return { ready: missing.length === 0, missing };
}

export function scoreTopic(topic, topics, db) {
  const now = Date.now();
  const openTasks = (db.tasks || []).filter(t => !t.completed && (t.topics || []).includes(topic.name));
  const deadlineMs = openTasks.map(t => new Date(t.deadline).getTime()).filter(Number.isFinite).sort((a,b)=>a-b)[0];
  const days = Number.isFinite(deadlineMs) ? Math.max(0.25, (deadlineMs - now) / DAY) : 14;
  const urgency = Number.isFinite(deadlineMs) ? clamp((7 - days) / 7) : 0.05;
  const weakness = 1 - (topic.mastery || 0) / 100;
  const p = prereqStatus(topic, topics);
  const resource = clamp((topic.resourceCount || 0) / 3);
  const staleness = topic.lastStudied ? clamp((Date.now() - new Date(topic.lastStudied).getTime()) / (14 * DAY)) : 0.55;
  const deadlineImpact = openTasks.length ? 0.12 : 0;
  const score = 0.35 * urgency + 0.30 * weakness + 0.15 * resource + 0.10 * staleness + deadlineImpact + (p.ready ? 0.10 : -0.20);
  const why = [];
  if (urgency > 0.45) why.push(`deadline in ${Math.ceil(days)} day${Math.ceil(days) === 1 ? '' : 's'}`);
  if (weakness > 0.55) why.push(`mastery is only ${topic.mastery}%`);
  if (resource > 0) why.push(`${topic.resourceCount} saved resource${topic.resourceCount === 1 ? '' : 's'} available`);
  if (staleness > 0.45) why.push(topic.lastStudied ? 'it has been a while since you studied it' : 'you have not studied it yet');
  if (p.ready && (topic.prerequisites || []).length) why.push('prerequisites are ready');
  if (!why.length) why.push('best available next step from your current learning state');
  return { ...topic, score: clamp(score, 0, 1), why, missingPrerequisites: p.missing };
}

export function recommend(db) {
  const topics = computeTopicStates(db);
  return topics
    .map(t => scoreTopic(t, topics, db))
    .filter(t => t.missingPrerequisites.length === 0)
    .sort((a,b)=>b.score-a.score)
    .slice(0, 7);
}

function parseClock(value) {
  const [h,m] = String(value || '19:00').split(':').map(Number);
  return { h: Number.isFinite(h) ? h : 19, m: Number.isFinite(m) ? m : 0 };
}
function localDateWithTime(date, clock) {
  const d = new Date(date); const {h,m}=parseClock(clock); d.setHours(h,m,0,0); return d;
}
function availableWindow(date, settings) {
  const day = date.getDay();
  const cfg = (settings?.studyHours || []).find(x => Number(x.day) === day);
  if (!cfg) return null;
  return { start: localDateWithTime(date, cfg.start), end: localDateWithTime(date, cfg.end) };
}

export function buildPlan(db, days = 7) {
  const topics = computeTopicStates(db);
  const rec = recommend(db);
  const taskMap = new Map((db.tasks || []).filter(t => !t.completed).map(t => [t.id, t]));
  const candidates = [];
  for (const t of [...taskMap.values()].sort((a,b)=>new Date(a.deadline || '2999-01-01')-new Date(b.deadline || '2999-01-01'))) {
    const mins = Math.max(30, Number(t.estimatedMinutes) || 60);
    candidates.push({id:t.id, title:t.title, topics:t.topics || [], minutes:mins, score: t.priority === 'high' ? 0.9 : t.priority === 'medium' ? 0.65 : 0.4, deadline:t.deadline, kind:'task'});
  }
  for (const r of rec.slice(0, 5)) {
    const conf = scheduleConfidence(db, r.id);
    // "Reconsider the plan": a topic the user keeps skipping doesn't keep
    // getting forced into a new slot — let something else take it.
    if (conf.excluded) continue;
    const remaining = remainingMinutesForTopic(r);
    if (remaining <= 0) continue;
    const minutes = Math.min(90, Math.max(30, remaining));
    candidates.push({
      id: `rec_${r.id}`, title: `Learn ${r.name}`, topics: [r.name], topicId: r.id,
      minutes, score: r.score * conf.confidence, deadline: r.nearestDeadline, kind: 'recommendation',
      remainingMinutes: remaining, scheduleConfidence: conf.confidence, skips: conf.skips
    });
  }
  candidates.sort((a,b)=>b.score-a.score || new Date(a.deadline||'2999-01-01')-new Date(b.deadline||'2999-01-01'));

  const result=[];
  const scheduled = new Set();
  let cursor = new Date(); cursor.setHours(0,0,0,0);
  for (let offset=0; offset<days; offset++) {
    const date = new Date(cursor); date.setDate(cursor.getDate()+offset);
    const win = availableWindow(date, db.settings);
    if (!win) continue;
    let current = new Date(win.start);
    for (let guard=0; guard<12 && current < win.end; guard++) {
      const next = candidates.find(c => !scheduled.has(c.id) && (!c.deadline || new Date(c.deadline).getTime() >= current.getTime()-DAY));
      if (!next) break;
      const remaining = Math.floor((win.end-current)/60000);
      if (remaining < 30) break;
      const mins = Math.min(next.minutes, remaining);
      result.push({
        date:current.toISOString(), durationMinutes:mins, title:next.title, taskId:next.kind==='task'?next.id:null,
        topicId:next.topicId||null, topics:next.topics, kind:next.kind, deadline:next.deadline || null,
        remainingMinutes:next.remainingMinutes ?? null, scheduleConfidence:next.scheduleConfidence ?? 1, skips:next.skips ?? 0
      });
      current = new Date(current.getTime() + (mins + 15)*60000);
      scheduled.add(next.id);
    }
  }
  return result;
}

export function knowledgeGraph(db) {
  const topics = computeTopicStates(db);
  const nodes = topics.map(t => ({id:t.name, label:t.name, mastery:t.mastery, completionStatus:t.completionStatus, subject:t.subject || 'General'}));
  const edges=[];
  for (const t of topics) for (const p of (t.prerequisites || [])) edges.push({from:p,to:t.name});
  return {nodes, edges};
}
