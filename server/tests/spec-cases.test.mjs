// Automated version of spec section 26's test cases, run against the real
// server (spawned as a child process, isolated data dir) rather than the
// manual curl-driven verification used across Phases 1-4. Cases are
// numbered to match the spec; a couple are adapted or narrowed where the
// literal spec wording doesn't match what's actually buildable/verifiable
// here — each says so inline rather than silently asserting something the
// system doesn't actually guarantee.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, stopServer, post, patch, get, waitUntil } from './helpers.mjs';

before(startServer);
after(stopServer);

async function postEvent(body) {
  const { status, body: res } = await post('/events', body);
  assert.equal(status, 202, 'POST /api/events should return 202 immediately, not block on analysis');
  assert.equal(res.status, 'pending');
  return res.activityId;
}
async function waitProcessed(activityId) {
  return waitUntil(async () => {
    const { body } = await get(`/activities/${activityId}`);
    return body.status === 'completed' || body.status === 'failed' ? body : null;
  });
}

test('CASE 1: Dijkstra lecture -> activity + resource created, topic matched, original URL (with tracking params) preserved', async () => {
  const url = 'https://www.youtube.com/watch?v=XB4MIexjvY0&utm_source=share&si=abc123';
  const activityId = await postEvent({
    source: 'browser', title: 'Dijkstra Algorithm Lecture', url,
    headings: ['Dijkstra Algorithm Explained'],
    text: 'This lecture explains Dijkstra shortest path algorithm using a priority queue and weighted graphs.',
    durationMinutes: 42
  });
  const activity = await waitProcessed(activityId);
  assert.equal(activity.status, 'completed');
  assert.ok(activity.topics.includes('Dijkstra'), `expected Dijkstra in topics, got ${JSON.stringify(activity.topics)}`);
  assert.ok(activity.resourceId, 'expected a resource to be created');

  const { body: resources } = await get('/resources');
  const resource = resources.find(r => r.id === activity.resourceId);
  assert.ok(resource, 'resource should be fetchable');
  assert.equal(resource.url, url, 'original URL (including tracking params) must be preserved verbatim');
});

test('CASE 2: same URL visited 5x -> one resource, visitCount 5, accumulated study time', async () => {
  const url = 'https://youtube.com/watch?v=bfsdfs-case2';
  let lastActivityId;
  for (let i = 0; i < 5; i++) {
    lastActivityId = await postEvent({
      source: 'browser', title: 'BFS and DFS Lecture', url,
      headings: ['Graph Traversal'], text: 'BFS and DFS graph traversal algorithms explained with examples.',
      durationMinutes: 10
    });
  }
  await waitProcessed(lastActivityId);
  const { body: resources } = await get('/resources');
  const matches = resources.filter(r => r.url === url);
  assert.equal(matches.length, 1, 'revisiting the same URL must not create duplicate resources');
  assert.equal(matches[0].visitCount, 5);
  assert.equal(matches[0].totalStudySeconds, 5 * 10 * 60);
});

test('CASE 3: shopping page -> activity saved, no resource created', async () => {
  const activityId = await postEvent({
    source: 'browser', title: 'Buy Wireless Headphones - Amazon', url: 'https://www.amazon.com/dp/B08XCASE3',
    headings: ['Wireless Headphones'], text: 'Add to cart. Free delivery. Price 2999. Customer reviews. Buy now.',
    durationMinutes: 3
  });
  const activity = await waitProcessed(activityId);
  assert.equal(activity.category, 'other');
  assert.equal(activity.resourceId, null);
});

test('CASE 4: Google Docs OS notes -> correct subject/topic, original Docs URL preserved', async () => {
  const url = 'https://docs.google.com/document/d/case4abc/edit';
  const activityId = await postEvent({
    source: 'browser', title: 'Deadlocks - Operating Systems Notes', url,
    headings: ['Deadlocks', 'Necessary Conditions', 'Deadlock Prevention'],
    text: 'Deadlock occurs in an operating system when processes wait indefinitely for resources held by each other. Necessary conditions: mutual exclusion, hold and wait, no preemption, circular wait.',
    durationMinutes: 25
  });
  const activity = await waitProcessed(activityId);
  assert.equal(activity.subject, 'Operating Systems');
  assert.ok(activity.topics.includes('Deadlocks'));
  const { body: resources } = await get('/resources');
  const resource = resources.find(r => r.id === activity.resourceId);
  assert.equal(resource.url, url);
});

test('CASE 5 (adapted): BFS/DFS/TopoSort watched -> topics matched and evidence accumulated; Dijkstra gating documented, not asserted as "top"', async () => {
  // The literal spec wording asserts Dijkstra becomes "a strong
  // recommendation." What's actually true of this system (found and
  // documented back in Phase 1's own test notes): engine.js's recommend()
  // gates a topic out entirely unless ALL its prerequisites are at
  // completionStatus 'practiced' or better — a handful of short activities
  // doesn't clear that bar. So this test asserts what's actually
  // guaranteed (topics matched, evidence recorded, prerequisite gating
  // behaves as designed) rather than a claim the system doesn't make.
  for (const [title, url] of [
    ['BFS Traversal Explained', 'https://youtube.com/watch?v=case5bfs'],
    ['DFS Traversal Explained', 'https://youtube.com/watch?v=case5dfs'],
    ['Topological Sort Explained', 'https://youtube.com/watch?v=case5topo']
  ]) {
    const id = await postEvent({ source: 'browser', title, url, headings: [title], text: `${title}. Used on graphs with dfs and bfs.`, durationMinutes: 15 });
    await waitProcessed(id);
  }
  const { body: topics } = await get('/topics');
  const dijkstra = topics.find(t => t.name === 'Dijkstra');
  assert.ok(dijkstra, 'Dijkstra topic should exist from seed data');
  const { body: prereqs } = await get(`/topics/${dijkstra.id}/prerequisites`);
  assert.ok(prereqs.length > 0, 'Dijkstra should have prerequisites from seed data');
  const { body: recs } = await get('/recommendations');
  const dijkstraRec = recs.find(r => r.name === 'Dijkstra');
  const allPrereqsReady = prereqs.every(p => p.knowledgeState && ['practiced', 'mostly_complete', 'completed'].includes(p.knowledgeState.completionStatus));
  if (!allPrereqsReady) assert.equal(dijkstraRec, undefined, 'Dijkstra must NOT be recommended while prerequisites are not yet ready');
});

test('CASE 6: completing a practice session increases practice count and mastery, and recommendations recalculate', async () => {
  const { body: topics } = await get('/topics');
  const dijkstra = topics.find(t => t.name === 'Dijkstra');
  const before = await get('/knowledge');
  const beforeState = before.body.find(k => k.topicId === dijkstra.id);
  const beforeMastery = beforeState ? beforeState.masteryScore : 0;
  const beforePractice = beforeState ? beforeState.practiceCount : 0;

  const { body: session } = await post('/sessions', { topics: ['Dijkstra'], type: 'practice', plannedMinutes: 30 });
  await post(`/sessions/${session.id}/start`);
  const { status, body: completed } = await post(`/sessions/${session.id}/complete`, { actualMinutes: 30 });
  assert.equal(status, 200);
  assert.equal(completed.status, 'completed');

  const after = await get('/knowledge');
  const afterState = after.body.find(k => k.topicId === dijkstra.id);
  assert.ok(afterState.practiceCount > beforePractice, 'practiceCount should increase after a practice session');
  assert.ok(afterState.masteryScore > beforeMastery, 'masteryScore should increase after a practice session');
});

test('CASE 7 (adapted): no data loss — the activity is durably saved BEFORE semantic analysis runs, independent of whether analysis succeeds', async () => {
  // ai.js's analyze() currently always resolves (it swallows Gemini errors
  // internally and falls back to the local heuristic), so there is no way
  // to force a real AI_ANALYSIS_FAILED in this sandbox without either a
  // live Gemini outage or editing ai.js's internals — see PHASE5_NOTES.md.
  // What IS independently true and testable: POST /api/events writes the
  // raw activity (title/url/durationMinutes) and returns 202 BEFORE
  // enqueueProcessing/analyze() is ever called, so an AI failure of any
  // kind structurally cannot lose the raw activity — only the semantic
  // fields on top of it.
  const url = 'https://example.com/case7-never-processed-check';
  const { status, body } = await post('/events', { source: 'browser', title: 'Case 7 raw-save check', url, durationMinutes: 12 });
  assert.equal(status, 202);
  // Fetch immediately — don't wait for processing — to prove the raw data
  // landed synchronously with the 202, not asynchronously alongside analysis.
  const { body: activity } = await get(`/activities/${body.activityId}`);
  assert.equal(activity.title, 'Case 7 raw-save check');
  assert.equal(activity.url, url);
  assert.equal(activity.durationMinutes, 12);
});

test('CASE 8 (adapted): the same activity is reflected consistently across dashboard/topics/knowledge once processed — no manual-refresh-only staleness', async () => {
  const activityId = await postEvent({
    source: 'browser', title: 'Normalization Deep Dive', url: 'https://youtube.com/watch?v=case8norm',
    headings: ['Normalization'], text: 'Database normalization 1NF 2NF 3NF explained.', durationMinutes: 18
  });
  await waitProcessed(activityId);
  const { body: dashboard } = await get('/dashboard');
  const { body: topics } = await get('/topics');
  const normTopic = topics.find(t => t.name === 'Normalization');
  const dashTopic = dashboard.topics.find(t => t.name === 'Normalization');
  assert.equal(normTopic.studyMinutes, dashTopic.studyMinutes, 'dashboard and /api/topics must agree — same KnowledgeState, not two computations');
});
