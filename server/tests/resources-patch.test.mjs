// Spec section 17's [Mark studied] / [Set topic] / [Archive] buttons need a
// real write path — added in Phase 5 (server/src/index.js's PATCH
// /api/resources/:id). This test exercises it directly.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, stopServer, post, patch, get, waitUntil } from './helpers.mjs';

before(startServer);
after(stopServer);

async function createResource() {
  const { body } = await post('/events', {
    source: 'browser', title: 'Patch-test resource', url: 'https://youtube.com/watch?v=patchtest1',
    headings: ['BFS'], text: 'BFS breadth first search explained.', durationMinutes: 10
  });
  const activity = await waitUntil(async () => {
    const { body: a } = await get(`/activities/${body.activityId}`);
    return a.status === 'completed' ? a : null;
  });
  assert.ok(activity.resourceId, 'expected a resource to be created for this test to be meaningful');
  return activity.resourceId;
}

test('PATCH /api/resources/:id can mark a resource studied', async () => {
  const id = await createResource();
  const { status, body } = await patch(`/resources/${id}`, { status: 'studied' });
  assert.equal(status, 200);
  assert.equal(body.status, 'studied');
});

test('PATCH /api/resources/:id can archive a resource', async () => {
  const id = await createResource();
  const { body } = await patch(`/resources/${id}`, { status: 'archived' });
  assert.equal(body.status, 'archived');
});

test('PATCH /api/resources/:id "set topic" attaches a real topic (creating it if needed) and is reflected in /api/topics', async () => {
  const id = await createResource();
  const { body } = await patch(`/resources/${id}`, { topicName: 'A Brand New Topic Never Seen Before' });
  assert.ok(body.topics.includes('A Brand New Topic Never Seen Before'));
  const { body: topics } = await get('/topics');
  assert.ok(topics.some(t => t.name === 'A Brand New Topic Never Seen Before'), 'setting a topic via PATCH should create it if it does not already exist');
});

test('POST /api/resources (manual capture — was missing entirely before Phase 5) creates a resource+activity synchronously', async () => {
  const { status, body } = await post('/resources', { source: 'manual', title: 'Manually captured DP notes', text: 'Dynamic programming memoization and tabulation explained.' });
  assert.equal(status, 200);
  assert.ok(body.id, 'should return the created resource');
  const { body: resources } = await get('/resources');
  assert.ok(resources.some(r => r.id === body.id));
});

test('PATCH on an unknown resource id returns 404', async () => {
  const { status } = await patch('/resources/does-not-exist', { status: 'archived' });
  assert.equal(status, 404);
});
