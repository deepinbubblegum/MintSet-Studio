import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  analyzeDatasets,
  hasTextArtifact,
  isValidJsonText,
  normalizeForExactMatch
} from '../lib/util/dataset-quality.js';

test('normalizeForExactMatch preserves meaningful code and math symbols', () => {
  assert.notEqual(normalizeForExactMatch('C++'), normalizeForExactMatch('C#'));
  assert.notEqual(normalizeForExactMatch('C++'), normalizeForExactMatch('C'));
  assert.notEqual(normalizeForExactMatch('x > 5'), normalizeForExactMatch('x < 5'));
  assert.equal(normalizeForExactMatch('  What is AI?  '), normalizeForExactMatch('what is ai'));
});

test('hasTextArtifact detects zero-width, replacement chars, and orphaned Thai marks', () => {
  assert.equal(hasTextArtifact('ข้อความภาษาไทยปกติ'), false);
  assert.equal(hasTextArtifact('กิ่งไม้'), false); // combining tone mark after combining vowel is valid
  assert.equal(hasTextArtifact('hello\u200Bworld'), true);
  assert.equal(hasTextArtifact('broken\uFFFDtext'), true);
  assert.equal(hasTextArtifact('\u0E48นำหน้า'), true); // orphaned tone mark at start
  assert.equal(hasTextArtifact('abc\u0E35def'), true); // Thai vowel after Latin letter
  // Emoji, Persian and Hindi need their joiners, and a text may be about a mark
  for (const text of ['👨\u200D👩\u200D👧', 'می\u200Cخواهم', 'क्\u200Dष', 'ไม้เอกคือ ◌่', 'สระ -ิ', 'น้ำ'])
    assert.equal(hasTextArtifact(text), false, text);
});

test('isValidJsonText validates custom_format JSON answers', () => {
  assert.equal(isValidJsonText('{"ok":true}'), true);
  assert.equal(isValidJsonText('[1,2,3]'), true);
  assert.equal(isValidJsonText('{bad json'), false);
  assert.equal(isValidJsonText('   '), false);
});

test('analyzeDatasets flags all issue categories accurately and keeps score in [0, 100]', () => {
  const rows = [
    {
      id: 'd1',
      question: 'What is C++?',
      answer: 'C++ is a compiled, general-purpose programming language with strong performance.',
      answerType: 'text',
      hasCot: true,
      score: 5,
      confirmed: true,
      questionLabel: 'Programming'
    },
    {
      id: 'd2',
      question: 'What is C#?',
      answer: 'C# is a modern object-oriented language developed by Microsoft on .NET.',
      answerType: 'text',
      hasCot: false,
      score: 4,
      confirmed: true,
      questionLabel: 'Programming'
    },
    {
      id: 'd3',
      question: 'Empty answer row',
      answer: '   ',
      answerType: 'text',
      hasCot: false,
      score: 0,
      confirmed: false,
      questionLabel: 'General'
    },
    {
      id: 'd4',
      question: 'Short row',
      answer: 'Too short',
      answerType: 'text',
      hasCot: false,
      score: 2,
      confirmed: false,
      questionLabel: 'General'
    },
    {
      id: 'd5',
      question: 'Bad JSON row',
      answer: '{not valid json',
      answerType: 'custom_format',
      hasCot: false,
      score: 0,
      confirmed: false,
      questionLabel: 'Structured'
    },
    {
      id: 'd6',
      question: 'Artifact\u200B row',
      answer: 'This answer is long enough to avoid the short answer warning cleanly.',
      answerType: 'text',
      hasCot: false,
      score: 0,
      confirmed: true,
      questionLabel: 'General'
    },
    {
      id: 'd7',
      question: 'what is c++',
      answer: 'C++ is a compiled, general-purpose programming language with strong performance.',
      answerType: 'text',
      hasCot: false,
      score: 0,
      confirmed: false,
      questionLabel: 'Programming'
    }
  ];

  const report = analyzeDatasets(rows, { minAnswerLength: 20 });
  assert.equal(report.summary.total, 7);
  assert.ok(report.summary.healthScore >= 0 && report.summary.healthScore <= 100);
  assert.equal(report.summary.issueCounts.empty_answer, 1);
  assert.equal(report.summary.issueCounts.short_answer, 1); // d4, not the JSON of d5
  assert.equal(report.summary.issueCounts.invalid_json, 1);
  assert.equal(report.summary.issueCounts.text_artifact, 1);
  assert.equal(report.summary.issueCounts.exact_duplicate, 1); // d7 duplicates d1, NOT d2
  assert.equal(report.summary.issueCounts.low_score, 1);
  assert.equal(report.summary.issueCounts.unconfirmed, 4);
  assert.equal(report.summary.issueCounts.missing_cot, 6);
  assert.equal(report.summary.readyCount, 3); // d1, d2, d4 (short_answer is warning, not blocking)
  assert.equal(report.summary.blockingAffectedCount, 4); // d3, d5, d6, d7
});

test('analyzeDatasets handles empty list and 10,000 rows quickly', () => {
  const empty = analyzeDatasets([]);
  assert.equal(empty.summary.total, 0);
  assert.equal(empty.summary.healthScore, 100);

  const many = Array.from({ length: 10000 }, (_, i) => ({
    id: `d${i}`,
    question: `คำถามภาษาไทยข้อที่ ${i} เกี่ยวกับการสร้างชุดข้อมูล`,
    answer: `คำตอบสำหรับคำถามข้อที่ ${i} ที่มีความยาวเพียงพอสำหรับการฝึกโมเดลภาษา`,
    answerType: 'text',
    hasCot: i % 2 === 0,
    score: (i % 5) + 1,
    confirmed: i % 3 !== 0,
    questionLabel: `Label-${i % 8}`
  }));

  const t0 = performance.now();
  const report = analyzeDatasets(many);
  const elapsed = performance.now() - t0;
  assert.equal(report.summary.total, 10000);
  // 40% of rows have score 1 or 2 (low_score penalty = 0.4 * 10 = 4)
  assert.equal(report.summary.healthScore, 96);
  assert.ok(elapsed < 2000, `Expected <2000ms, got ${elapsed.toFixed(1)}ms`);
});

const row = (data, i) => ({
  id: `d${i}`,
  question: `question ${i}`,
  answer: `an answer that is long enough ${i}`,
  hasCot: true,
  confirmed: true,
  ...data
});

test('the health score is never better than the part that is ready', () => {
  const score = rows => analyzeDatasets(rows.map(row)).summary.healthScore;
  const empty = { answer: '' };
  assert.equal(score(Array(10).fill(empty)), 0);
  assert.equal(score([...Array(5).fill(empty), ...Array(5).fill({})]), 50);
  assert.equal(score(Array(10).fill({})), 100);
});

test('a label or a JSON answer may be short', () => {
  const answers = [
    { answerType: 'label', answer: '["positive"]' },
    { answerType: 'custom_format', answer: '{"a":1}' },
    { answerType: null, answer: 'short' }
  ];
  const { annotated } = analyzeDatasets(answers.map(row));
  assert.deepEqual(
    annotated.map(({ issues }) => issues),
    [[], [], ['short_answer']]
  );
});

test('different answers to one question are a warning, except from a template', () => {
  const question = 'What is it?';
  const conflicts = rows => analyzeDatasets(rows.map(row)).summary;
  const { issueCounts, readyCount } = conflicts([
    { question },
    { question: 'what is it' },
    { question, answer: '' },
    {}
  ]);
  assert.deepEqual([issueCounts.conflicting_answer, readyCount], [2, 3]);
  assert.equal(
    conflicts([
      { question, isTemplate: true },
      { question, isTemplate: true }
    ]).issueCounts.conflicting_answer,
    0
  );
});

test('a label named "other" is not the rest, and half a star never counts as a whole one', () => {
  const labels = ['other', 'other', '', ...Array.from({ length: 14 }, (_, i) => `T${i}`)];
  const report = analyzeDatasets(labels.map((questionLabel, i) => row({ questionLabel, score: 2.5 }, i)));
  const count = label => report.labelDistribution.filter(item => item.label === label).map(item => item.count);
  assert.deepEqual([count('other'), count(''), count(null)], [[2], [1], [5]]);
  assert.equal(report.labelDistribution.length, 12);
  assert.deepEqual(
    report.scoreDistribution.filter(item => item.count),
    [{ label: '2', count: 17 }]
  );
});
