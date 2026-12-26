import assert from 'node:assert/strict';
import { test } from 'node:test';
import { splitThinking } from '@/lib/util/thinking';

test('an answer keeps its end, with and without reasoning', () => {
  for (const [text, content, thinking] of [
    ['The answer is 42.', 'The answer is 42.', ''],
    ['สั้น', 'สั้น', ''],
    ['<think>Six times seven</think>The answer is 42.', 'The answer is 42.', 'Six times seven'],
    ['A<think>b</think>C<think>d</think>E', 'ACE', 'bd'],
    ['<think>stopped while thinking', '', 'stopped while thinking'],
    ['a </think> b', 'a </think> b', ''],
    ['if x <', 'if x <', ''],
    ['', '', '']
  ])
    assert.deepEqual(splitThinking(text, true), { content, thinking, isThinking: false }, text);
});

test('while an answer arrives, no part of a tag shows, wherever it is cut', () => {
  const text = 'A<think>b < c</think>D < e';
  for (let end = 0; end <= text.length; end++) {
    const { content, thinking } = splitThinking(text.slice(0, end), false);
    assert.ok('AD < e'.startsWith(content), content);
    assert.ok('b < c'.startsWith(thinking), thinking);
  }
  assert.deepEqual(splitThinking('A<think>b</thi', false), { content: 'A', thinking: 'b', isThinking: true });
  assert.deepEqual(splitThinking('A<think>b</think>D', false), { content: 'AD', thinking: 'b', isThinking: false });
});
