import test from 'node:test';
import assert from 'node:assert/strict';
import { rankAnalyses } from '../src/ranking/rank.js';

function analysis(name, score, overrides = {}) {
  return {
    commenterId: name,
    name,
    score,
    tier: score >= 72 ? 'A' : score >= 55 ? 'B' : 'C',
    postsCount: 1,
    indicators: [],
    similarity: { semantic: 0.5, combined: 0.4, persona: 0.4, phrase: 0.4 },
    ...overrides
  };
}

test('ranking sorts by score and assigns stable ranks', () => {
  const ranked = rankAnalyses([
    analysis('Low', 20),
    analysis('High', 88),
    analysis('Mid', 60)
  ]);
  assert.deepEqual(ranked.results.map((item) => item.name), ['High', 'Mid', 'Low']);
  assert.deepEqual(ranked.results.map((item) => item.rank), [1, 2, 3]);
  assert.equal(ranked.summary.total, 3);
  assert.equal(ranked.summary.tierA, 1);
  assert.equal(ranked.summary.tierB, 1);
  assert.equal(ranked.summary.tierC, 1);
});

test('equal scores break ties on breadth of engagement', () => {
  const ranked = rankAnalyses([
    analysis('Single post', 70, { postsCount: 1 }),
    analysis('Three posts', 70, { postsCount: 3 })
  ]);
  assert.equal(ranked.results[0].name, 'Three posts');
});

test('empty input is handled', () => {
  const ranked = rankAnalyses([]);
  assert.deepEqual(ranked.results, []);
  assert.equal(ranked.summary.total, 0);
  assert.equal(ranked.summary.avgScore, 0);
});
