import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newestOnly } from '@/lib/util/newest-only';

test('an older answer never replaces a newer one, in whatever order they come', async () => {
  for (const order of [
    [0, 1],
    [1, 0]
  ]) {
    const waiting = [];
    const used = [];
    const load = newestOnly(
      () => new Promise(resolve => waiting.push(resolve)),
      answer => used.push(answer)
    );
    const calls = [load(), load()];
    for (const i of order) {
      waiting[i](`answer ${i}`);
      await calls[i];
    }
    assert.deepEqual(used, ['answer 1']);
  }
});

test('one call after another uses every answer', async () => {
  const used = [];
  let count = 0;
  const load = newestOnly(
    async () => ++count,
    answer => used.push(answer)
  );
  await load();
  await load();
  assert.deepEqual(used, [1, 2]);
});
