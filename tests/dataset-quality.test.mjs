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
      cot: 'Explain C++ succinctly.',
      score: 5,
      confirmed: true,
      questionLabel: 'Programming'
    },
    {
      id: 'd2',
      question: 'What is C#?',
      answer: 'C# is a modern object-oriented language developed by Microsoft on .NET.',
      answerType: 'text',
      cot: '',
      score: 4,
      confirmed: true,
      questionLabel: 'Programming'
    },
    {
      id: 'd3',
      question: 'Empty answer row',
      answer: '   ',
      answerType: 'text',
      cot: '',
      score: 0,
      confirmed: false,
      questionLabel: 'General'
    },
    {
      id: 'd4',
      question: 'Short row',
      answer: 'Too short',
      answerType: 'text',
      cot: '',
      score: 2,
      confirmed: false,
      questionLabel: 'General'
    },
    {
      id: 'd5',
      question: 'Bad JSON row',
      answer: '{not valid json',
      answerType: 'custom_format',
      cot: '',
      score: 0,
      confirmed: false,
      questionLabel: 'Structured'
    },
    {
      id: 'd6',
      question: 'Artifact\u200B row',
      answer: 'This answer is long enough to avoid the short answer warning cleanly.',
      answerType: 'text',
      cot: '',
      score: 0,
      confirmed: true,
      questionLabel: 'General'
    },
    {
      id: 'd7',
      question: 'what is c++',
      answer: 'C++ is a compiled, general-purpose programming language with strong performance.',
      answerType: 'text',
      cot: '',
      score: 0,
      confirmed: false,
      questionLabel: 'Programming'
    }
  ];

  const report = analyzeDatasets(rows, { minAnswerLength: 20 });
  assert.equal(report.summary.total, 7);
  assert.ok(report.summary.healthScore >= 0 && report.summary.healthScore <= 100);
  assert.equal(report.summary.issueCounts.empty_answer, 1);
  assert.equal(report.summary.issueCounts.short_answer, 2); // d4 + d5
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
    cot: i % 2 === 0 ? 'reasoning' : '',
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
