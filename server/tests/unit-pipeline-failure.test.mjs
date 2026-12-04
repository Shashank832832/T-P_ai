// This closes a gap flagged in PHASE5_NOTES.md: pipeline.js's
// AI_ANALYSIS_FAILED / retry branch was built in Phase 1 but never actually
// exercised by any test in any phase, because ai.js's analyze() swallows
// its own Gemini errors internally and (for well-formed input) never
// throws — so the branch was, as far as any prior test could tell,
// unreachable. This test forces it open with a real module mock instead of
// hand-waving the finding away: analyze() is mocked to throw, and the ACTUAL
// pipeline.js code (not a reimplementation of it) is exercised end to end.
//
// Requires --experimental-test-module-mocks (set in package.json's `test`
// script). Each node --test file runs in its own process, so setting
// DATA_DIR/RETRY_DELAY_MS here doesn't affect other test files.
import { test, mock, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const dataDir = mkdtempSync(path.join(tmpdir(), 'study-agent-unit-pipeline-'));
process.env.DATA_DIR = dataDir;
process.env.RETRY_DELAY_MS = '20'; // real timers still fire in the background; keep them harmless-fast

mock.module('../src/ai.js', {
  namedExports: { analyze: async () => { throw new Error('forced analysis failure for test'); } }
});

const { withDb, uid } = await import('../src/store.js');
const { processActivity } = await import('../src/pipeline.js');

after(() => rmSync(dataDir, { recursive: true, force: true }));

test('AI_ANALYSIS_FAILED: when analyze() throws, the activity is not lost — it goes back to pending with retryCount incremented, not silently dropped or falsely marked completed', async () => {
  const activityId = uid('act');
  await withDb(db => {
    db.activities.push({ id: activityId, source: 'browser', title: 'Retry test', url: 'https://example.com/retry-test', durationMinutes: 10, status: 'pending', semanticAnalysisStatus: 'pending', retryCount: 0, topics: [], topicIds: [] });
  });

  await processActivity(activityId);

  const activity = await withDb(db => db.activities.find(a => a.id === activityId));
  assert.equal(activity.status, 'pending', 'must stay pending for a retry — not completed, not lost');
  assert.equal(activity.semanticAnalysisStatus, 'failed');
  assert.equal(activity.retryCount, 1);
  // The raw fields saved before analysis ever ran are still intact.
  assert.equal(activity.title, 'Retry test');
  assert.equal(activity.url, 'https://example.com/retry-test');
  assert.equal(activity.durationMinutes, 10);

  const events = await withDb(db => (db.eventLog || []).filter(e => e.activityId === activityId));
  assert.ok(events.some(e => e.stage === 'AI_ANALYSIS_FAILED'), 'the failure must be traceable in the pipeline event log');
});

test('after MAX_RETRIES consecutive failures, the activity gives up (marked "failed") instead of retrying forever', async () => {
  const activityId = uid('act');
  await withDb(db => {
    db.activities.push({ id: activityId, source: 'browser', title: 'Give-up test', url: 'https://example.com/give-up-test', durationMinutes: 5, status: 'pending', semanticAnalysisStatus: 'pending', retryCount: 0, topics: [], topicIds: [] });
  });

  // Drive processActivity directly rather than waiting on real scheduled
  // retries — this tests the counting/give-up logic deterministically.
  for (let i = 0; i < 6; i++) await processActivity(activityId);

  const activity = await withDb(db => db.activities.find(a => a.id === activityId));
  assert.equal(activity.status, 'failed');
  assert.ok(activity.retryCount >= 5);

  const events = await withDb(db => (db.eventLog || []).filter(e => e.activityId === activityId));
  assert.ok(events.some(e => e.stage === 'AI_ANALYSIS_GIVEN_UP'), 'giving up must also be traceable, not a silent dead end');
});
