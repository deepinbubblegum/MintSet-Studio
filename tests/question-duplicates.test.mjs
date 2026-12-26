import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildNgrams,
  diceSimilarity,
  findDuplicateGroups,
  normalizeQuestion,
  parseThreshold,
  pickRecommendedKeepId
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
  assert.equal(parseThreshold(undefined), 0.75);
  assert.equal(parseThreshold('abc'), 0.75);
  assert.equal(parseThreshold('0.1'), 0.5);
  assert.equal(parseThreshold('1.5'), 0.99);
  assert.equal(parseThreshold('0.8'), 0.8);
});

test('pickRecommendedKeepId prefers answered then newest', () => {
  const id = pickRecommendedKeepId([
    { id: 'old-unanswered', answered: false, createAt: '2025-01-01T00:00:00Z' },
    { id: 'new-unanswered', answered: false, createAt: '2025-06-01T00:00:00Z' },
    { id: 'old-answered', answered: true, createAt: '2025-02-01T00:00:00Z' }
  ]);
  assert.equal(id, 'old-answered');
});

test('findDuplicateGroups detects exact and near-duplicate Thai and English questions', () => {
  const result = findDuplicateGroups(
    [
      { id: 'q1', question: 'What is machine learning?', answered: false, createAt: '2026-01-01T00:00:00Z' },
      { id: 'q2', question: 'what is machine learning', answered: true, createAt: '2026-01-02T00:00:00Z' },
      { id: 'q3', question: 'ระบบ RAG ช่วยลดปัญหาอะไรของโมเดลภาษา', answered: false, createAt: '2026-01-01T00:00:00Z' },
      { id: 'q4', question: 'ระบบ RAG ช่วยลดปัญหาอะไรของโมเดลภาษาได้บ้าง', answered: false, createAt: '2026-01-03T00:00:00Z' },
      { id: 'q5', question: 'Completely unrelated question about cooking pasta.', answered: false }
    ],
    { threshold: 0.75 }
  );

  assert.equal(result.totalScanned, 5);
  assert.equal(result.groupCount, 2);
  assert.equal(result.duplicateCount, 2);

  const exactGroup = result.groups.find(g => g.items.some(i => i.id === 'q1'));
  assert.ok(exactGroup);
  assert.equal(exactGroup.recommendedKeepId, 'q2');
  assert.equal(exactGroup.maxSimilarity, 1);

  const thaiGroup = result.groups.find(g => g.items.some(i => i.id === 'q3'));
  assert.ok(thaiGroup);
  assert.equal(thaiGroup.recommendedKeepId, 'q4');
  assert.ok(thaiGroup.maxSimilarity >= 0.75);
});

test('findDuplicateGroups returns empty result when fewer than 2 questions', () => {
  assert.equal(findDuplicateGroups([]).groupCount, 0);
  assert.equal(findDuplicateGroups([{ id: 'only', question: 'Solo?' }]).groupCount, 0);
});
