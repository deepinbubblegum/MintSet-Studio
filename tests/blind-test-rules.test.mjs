import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasAnswer, winnerOf } from '@/lib/util/blind-test';

test('a blind test has a winner only after its last question', () => {
  assert.equal(winnerOf(1, 2, 1), 'A');
  assert.equal(winnerOf(1, 0.5, 1.5), 'B');
  assert.equal(winnerOf(1, 1, 1), null);
  assert.equal(winnerOf(1, 0, 0), null);
  for (const status of [0, 2, 3]) assert.equal(winnerOf(status, 2, 1), null, `status ${status}`);
});

test('only a whole answer can be voted on', () => {
  const answer = { fullContent: 'Ten days', failed: false };
  assert.equal(hasAnswer(answer), true);
  assert.equal(hasAnswer({ ...answer, fullContent: '<think>only reasoning</think>' }), true);
  assert.equal(hasAnswer({ ...answer, failed: true }), false, 'broke off in the middle');
  for (const fullContent of ['', ' \n']) assert.equal(hasAnswer({ ...answer, fullContent }), false);
  assert.equal(hasAnswer(null), false);
});
