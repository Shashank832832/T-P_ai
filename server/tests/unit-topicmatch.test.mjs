import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveTopicName } from '../src/topicMatch.js';

function mkDb() {
  return { topics: [{ id: 't_dijkstra', name: 'Dijkstra', aliases: [] }, { id: 't_bfs', name: 'BFS', aliases: [] }] };
}

test('exact name matches directly', () => {
  const r = resolveTopicName(mkDb(), 'Dijkstra');
  assert.equal(r.matchedTopicId, 't_dijkstra');
  assert.equal(r.matchedVia, 'exact_or_alias');
});

test('synonym dictionary collapses variant phrasings onto the same existing topic (spec section 5 example)', () => {
  const db = mkDb();
  const variants = ['Dijkstra Algorithm Explained', "Dijkstra's Algorithm", 'Single Source Shortest Path', 'Shortest Path Algorithm', 'SSSP', 'Network Delay Time'];
  for (const v of variants) {
    const r = resolveTopicName(db, v);
    assert.equal(r.matchedTopicId, 't_dijkstra', `"${v}" should resolve to the existing Dijkstra topic, got ${JSON.stringify(r)}`);
  }
});

test('synonym dictionary works for a second topic independently (no cross-contamination)', () => {
  const db = mkDb();
  for (const v of ['Breadth First Search', 'BFS Traversal', 'level order traversal']) {
    const r = resolveTopicName(db, v);
    assert.equal(r.matchedTopicId, 't_bfs', `"${v}" should resolve to BFS, got ${JSON.stringify(r)}`);
  }
});

test('an unrelated phrase creates a new topic rather than forcing a false match', () => {
  const r = resolveTopicName(mkDb(), 'Fully Unrelated Topic About Regex Engines');
  assert.equal(r.matchedTopicId, null);
  assert.equal(r.matchedVia, 'new');
});

test('token-similarity fallback matches close variants not in the synonym dictionary', () => {
  const db = { topics: [{ id: 't_conv', name: 'Convolution Theorem', aliases: [] }] };
  const r = resolveTopicName(db, 'Convolution Theorem Explained');
  assert.equal(r.matchedTopicId, 't_conv');
  assert.equal(r.matchedVia, 'similarity');
});

test('token-similarity fallback does NOT match a genuinely different topic', () => {
  const db = { topics: [{ id: 't_conv', name: 'Convolution Theorem', aliases: [] }] };
  const r = resolveTopicName(db, 'Quantum Field Theory');
  assert.equal(r.matchedTopicId, null);
});

test('stemming does not cause over-aggressive false merges between genuinely different topics', () => {
  const db = { topics: [{ id: 't_scheduling', name: 'CPU Scheduling', aliases: [] }] };
  // "Scheduling" and "Sampling" share no real tokens even after stemming —
  // this would be a bad false-merge if the stemmer were too aggressive.
  const r = resolveTopicName(db, 'Signal Sampling Rate Basics');
  assert.equal(r.matchedTopicId, null);
});


test('lightweight stemming now handles simple plural/verb variants that plain token overlap missed (was a documented gap, fixed here)', () => {
  const db = { topics: [{ id: 't_ll', name: 'Linked Lists', aliases: [] }] };
  const r = resolveTopicName(db, 'Doubly Linked List Operations');
  assert.equal(r.matchedTopicId, 't_ll', 'stemming should now collapse "Linked"/"Links"/"List"/"Lists" onto the same tokens');
});
