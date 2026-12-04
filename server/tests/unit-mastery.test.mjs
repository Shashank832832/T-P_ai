import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeStateFromEvidence, applyDecay } from '../src/mastery.js';

function mkEvidence(entries) {
  return entries.map((e, i) => ({ type: e.type, minutes: e.minutes || 0, createdAt: new Date(Date.now() - (entries.length - i) * 3600000).toISOString() }));
}

test('5 lectures watched, 0 problems solved -> moderate theory, zero practice, mastery clearly not "mastered"', () => {
  const ev = mkEvidence([{ type: 'study_session', minutes: 45 }, { type: 'study_session', minutes: 40 }, { type: 'study_session', minutes: 50 }, { type: 'study_session', minutes: 35 }, { type: 'study_session', minutes: 42 }]);
  const r = computeStateFromEvidence(ev);
  assert.equal(r.practiceScore, 0);
  assert.ok(r.theoryScore > 0 && r.theoryScore < 100, `theoryScore should be moderate, got ${r.theoryScore}`);
  assert.ok(r.masteryScore < 50, `masteryScore should not read as "mastered" off pure watching, got ${r.masteryScore}`);
});

test('adding solved problems on top of the same lectures raises mastery well above the watch-only case', () => {
  const watch = mkEvidence([{ type: 'study_session', minutes: 45 }, { type: 'study_session', minutes: 40 }, { type: 'study_session', minutes: 50 }, { type: 'study_session', minutes: 35 }, { type: 'study_session', minutes: 42 }]);
  const watchOnly = computeStateFromEvidence(watch);
  const withPractice = computeStateFromEvidence([...watch, ...mkEvidence([{ type: 'solved_medium' }, { type: 'solved_medium' }, { type: 'solved_hard' }, { type: 'solved_hard' }])]);
  assert.ok(withPractice.masteryScore > watchOnly.masteryScore + 20, 'practice should count for meaningfully more than passive watching');
  assert.equal(withPractice.practiceCount, 4);
});

test('theoryScore keeps climbing with more study time — no hard asymptotic ceiling (regression test for the Phase 2 diminishing-returns bug)', () => {
  const scores = [3, 5, 10, 20, 40].map(n => {
    const ev = Array.from({ length: n }, (_, i) => ({ type: 'study_session', minutes: 40, createdAt: new Date(Date.now() - (n - i) * 3600000).toISOString() }));
    return computeStateFromEvidence(ev).theoryScore;
  });
  for (let i = 1; i < scores.length; i++) assert.ok(scores[i] > scores[i - 1], `theoryScore must strictly increase with more study time: ${scores}`);
  assert.ok(scores.at(-1) > 80, `40 sessions should approach saturation near 100, got ${scores.at(-1)}`);
});

test('completed status requires real theory AND practice evidence, not just an opened resource', () => {
  const zero = computeStateFromEvidence([]);
  assert.equal(zero.completionStatus, 'not_started');
  const oneWatch = computeStateFromEvidence([{ type: 'watched_resource', minutes: 10, createdAt: new Date().toISOString() }]);
  assert.notEqual(oneWatch.completionStatus, 'completed');
});

test('decay: a KnowledgeState untouched for 45 days loses mastery and flips completed -> needs_review', () => {
  const stale = { masteryScore: 85, theoryScore: 80, practiceScore: 90, completionStatus: 'completed', lastStudiedAt: new Date(Date.now() - 45 * 86400000).toISOString(), lastReviewedAt: null };
  const decayed = applyDecay(stale);
  assert.ok(decayed.masteryScore < stale.masteryScore);
  assert.equal(decayed.completionStatus, 'needs_review');
});

test('decay: within the 21-day review window, nothing changes', () => {
  const fresh = { masteryScore: 85, theoryScore: 80, practiceScore: 90, completionStatus: 'completed', lastStudiedAt: new Date(Date.now() - 5 * 86400000).toISOString(), lastReviewedAt: null };
  const decayed = applyDecay(fresh);
  assert.equal(decayed.masteryScore, fresh.masteryScore);
  assert.equal(decayed.completionStatus, 'completed');
});
