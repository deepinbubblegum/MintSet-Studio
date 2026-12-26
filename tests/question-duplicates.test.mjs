import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildNgrams,
  diceSimilarity,
  findDuplicateGroups,
  normalizeQuestion,
  parseThreshold
} from '../lib/util/question-duplicates.js';

test('normalizeQuestion handles Thai NFC normalization, punctuation, and spacing', () => {
  assert.equal(normalizeQuestion('  What is  AI?! '), 'what is ai');
  assert.equal(normalizeQuestion('ระบบ AI ทำงานอย่างไร??'), 'ระบบ ai ทำงานอย่างไร');
  assert.equal(normalizeQuestion(''), '');
  assert.equal(normalizeQuestion(null), '');
});

test('buildNgrams and diceSimilarity work without word spaces (Thai)', () => {
  const a = buildNgrams(normalizeQuestion('การฝึกโมเดลภาษาขนาดใหญ่ทำอย่างไร'));
  const b = buildNgrams(normalizeQuestion('การฝึกโมเดลภาษาขนาดใหญ่ต้องทำอย่างไร'));
  const c = buildNgrams(normalizeQuestion('สูตรอาหารต้มยำกุ้งมีอะไรบ้าง'));
  assert.ok(diceSimilarity(a, b) > 0.8);
  assert.ok(diceSimilarity(a, c) < 0.2);
});

test('parseThreshold clamps values into [0.5, 0.99]', () => {
  for (const missing of [undefined, null, '']) assert.equal(parseThreshold(missing), 0.75);
  assert.equal(parseThreshold('abc'), 0.75);
  assert.equal(parseThreshold('0.1'), 0.5);
  assert.equal(parseThreshold('1.5'), 0.99);
  assert.equal(parseThreshold('0.8'), 0.8);
});

/** Which questions are grouped, the one to keep first; "!" marks those that are ticked for deletion */
const grouped = async (questions, options) =>
  (
    await findDuplicateGroups(
      questions.map((question, i) => ({ id: `q${i}`, ...(question.question ? question : { question }) })),
      options
    )
  ).groups.map(({ items }) => items.map(({ id, suggested }) => (suggested ? `${id}!` : id)));

test('an answered question is kept before a newer one', async () => {
  const question = 'What is AI?';
  const items = [
    { question, createAt: '2025-01-01T00:00:00Z' },
    { question, createAt: '2025-06-01T00:00:00Z' },
    { question, createAt: '2025-02-01T00:00:00Z', answered: true }
  ];
  assert.deepEqual(await grouped(items), [['q2', 'q1!', 'q0!']]);
});

test('every question of a group is like the one to keep', async () => {
  const chain = ['ab cd ef gh ij kl mn op', 'cd ef gh ij kl mn op qr', 'ef gh ij kl mn op qr st'];
  assert.deepEqual(await grouped(chain), [['q0', 'q1']]);
  assert.deepEqual(await grouped([chain[0], chain[2]]), []);
});

test('only the same text without an answer is ticked for deletion', async () => {
  const ticked = async (...questions) => (await grouped(questions, { threshold: 0.5 })).flat().join(' ');
  assert.equal(await ticked('What is AI?', 'what is  "AI"'), 'q0 q1!');
  assert.equal(await ticked(...['What is AI?', 'What is AI'].map(question => ({ question, answered: true }))), 'q0 q1');
  assert.equal(await ticked('รายได้ในปี 2019 เป็นเท่าไร', 'รายได้ในปี 2020 เป็นเท่าไร'), 'q0 q1');
  assert.equal(await ticked('ผู้ป่วยควรกินผลไม้ชนิดใด', 'ผู้ป่วยไม่ควรกินผลไม้ชนิดใด'), 'q0 q1');
  for (const [a, b] of [
    ['What is C?', 'What is C++?'],
    ['What is C++?', 'What is C#?'],
    ['Is x > 5 true?', 'Is x < 5 true?'],
    ['When is x != 5 true?', 'When is x = 5 true?'],
    ['Is it 3.5 metres long?', 'Is it 35 metres long?']
  ])
    assert.doesNotMatch(await ticked(a, b), /!/, `${a} ${b}`);
  const [group] = (await findDuplicateGroups(['a b c d', 'ab cd'].map((question, id) => ({ id, question })))).groups;
  assert.equal(group.maxSimilarity, 0.99, '100% is only for the same text');
});

test('the same question about other images, or of a template about other blocks, is no duplicate', async () => {
  const question = 'What is it about?';
  const pair = (a, b) => grouped([a, b].map(item => ({ question, chunkId: 'c', imageId: null, ...item })));
  assert.deepEqual(await pair({ imageId: 'i' }, { imageId: 'j' }), []);
  assert.deepEqual(await pair({ imageId: 'i' }, {}), []);
  assert.deepEqual(await pair({ imageId: 'i' }, { imageId: 'i' }), [['q0', 'q1!']]);
  assert.deepEqual(await pair({ templateId: 't' }, { templateId: 't', chunkId: 'd' }), []);
  assert.deepEqual(await pair({ templateId: 't' }, { templateId: 't' }), [['q0', 'q1!']]);
  assert.deepEqual(await pair({}, { chunkId: 'd' }), [['q0', 'q1!']]);
});

test('no pair is missed among many questions with the same words', async () => {
  let seed = 3;
  const random = count => (seed = (seed * 1103515245 + 12345) % 2147483648) % count;
  const words = 'model data train token layer agent query โรค เด็ก ไต ปอด'.split(' ');
  for (const threshold of [0.5, 0.75, 0.95]) {
    const questions = Array.from({ length: 300 }, () =>
      Array.from({ length: 2 + random(6) }, () => words[random(words.length)]).join(' ')
    );
    const { groups } = await findDuplicateGroups(
      questions.map((question, id) => ({ id, question })),
      { threshold }
    );
    const kept = new Set(questions.keys());
    for (const { items } of groups) for (const { id } of items.slice(1)) kept.delete(id);
    const texts = [...kept].map(id => normalizeQuestion(questions[id]));
    const grams = texts.map(text => buildNgrams(text));
    for (let i = 0; i < texts.length; i++)
      for (let j = 0; j < i; j++)
        assert.ok(diceSimilarity(grams[i], grams[j]) < threshold, `${texts[i]} | ${texts[j]}`);
  }
});

test('findDuplicateGroups detects exact and near-duplicate Thai and English questions', async () => {
  const result = await findDuplicateGroups(
    [
      { id: 'q1', question: 'What is machine learning?', answered: false, createAt: '2026-01-01T00:00:00Z' },
      { id: 'q2', question: 'what is machine learning', answered: true, createAt: '2026-01-02T00:00:00Z' },
      { id: 'q3', question: 'ระบบ RAG ช่วยลดปัญหาอะไรของโมเดลภาษา', answered: false, createAt: '2026-01-01T00:00:00Z' },
      {
        id: 'q4',
        question: 'ระบบ RAG ช่วยลดปัญหาอะไรของโมเดลภาษาได้บ้าง',
        answered: false,
        createAt: '2026-01-03T00:00:00Z'
      },
      { id: 'q5', question: 'Completely unrelated question about cooking pasta.', answered: false }
    ],
    { threshold: 0.75 }
  );

  assert.equal(result.totalScanned, 5);
  assert.equal(result.groupCount, 2);
  assert.equal(result.duplicateCount, 2);

  const exactGroup = result.groups.find(g => g.items.some(i => i.id === 'q1'));
  assert.ok(exactGroup);
  assert.equal(exactGroup.id, 'q2');
  assert.equal(exactGroup.maxSimilarity, 1);

  const thaiGroup = result.groups.find(g => g.items.some(i => i.id === 'q3'));
  assert.ok(thaiGroup);
  assert.equal(thaiGroup.id, 'q4');
  assert.ok(thaiGroup.maxSimilarity >= 0.75);
});

test('findDuplicateGroups returns empty result when fewer than 2 questions', async () => {
  assert.equal((await findDuplicateGroups([])).groupCount, 0);
  assert.equal((await findDuplicateGroups([{ id: 'only', question: 'Solo?' }])).groupCount, 0);
});
