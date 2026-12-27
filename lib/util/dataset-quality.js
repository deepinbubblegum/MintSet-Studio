/**
 * Deterministic, zero-API-cost Dataset Quality & Health analyzer for MintSet Studio.
 * Designed to scale smoothly to 10,000+ rows in a single pass with strict symbol preservation.
 */

// Characters nobody sees, or a Thai vowel or tone mark without its consonant. The joiners \u200C and \u200D are left out:
// emoji, Persian and Hindi need them. A mark after ◌ or - is a text about that mark
const TEXT_ARTIFACT = /[\u200B\uFEFF\uFFFD]|(?<![\u0E01-\u0E4E\u25CC-])[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/;
export const withoutHiddenLetters = text => text.replace(/[\u200B\uFEFF]/g, '');
const COLLAPSE_SPACE = /\s+/g;
// Strip only outer/common sentence punctuation so code/math operators (C++, C#, x > 5) stay intact
const WRAPPING_PUNCTUATION = /^[\s.,;:!?。，；：！？"'“”‘’()[\]{}]+|[\s.,;:!?。，；：！？"'“”‘’()[\]{}]+$/g;

export const BLOCKING_ISSUES = ['empty_answer', 'invalid_json', 'text_artifact', 'exact_duplicate'];
export const ALL_ISSUE_CODES = [
  'empty_answer',
  'short_answer',
  'invalid_json',
  'text_artifact',
  'exact_duplicate',
  'conflicting_answer',
  'missing_cot',
  'low_score',
  'unconfirmed'
];

/**
 * Normalize text strictly for exact-duplicate checks while preserving code and math symbols.
 * @param {string} text
 * @returns {string}
 */
export function normalizeForExactMatch(text) {
  if (typeof text !== 'string') return '';
  return text.normalize('NFC').toLowerCase().replace(COLLAPSE_SPACE, ' ').replace(WRAPPING_PUNCTUATION, '').trim();
}

/**
 * @param {{ id: string, questionId: string, question: string, answer: string, isTemplate: boolean }[]} rows the ones to
 *   keep first; a template asks the same about many texts, so only the same question about the same one is a copy
 * @returns {Set<string>} the ids of those with the question and answer of an earlier one; an empty answer is no copy
 */
export function findExtraCopies(rows) {
  const seen = new Set();
  const extra = new Set();
  for (const { id, questionId, question, answer, isTemplate } of rows) {
    const texts = [question, answer].map(normalizeForExactMatch);
    if (!texts.every(Boolean)) continue;
    const key = [...texts, isTemplate ? questionId : ''].join('\u0000');
    if (seen.has(key)) extra.add(id);
    seen.add(key);
  }
  return extra;
}

/**
 * Detect invisible/corrupted characters or orphaned Thai combining marks.
 * @param {string} text
 * @returns {boolean}
 */
export const hasTextArtifact = text => typeof text === 'string' && TEXT_ARTIFACT.test(text);

/**
 * Validate JSON string for custom_format answers.
 * @param {string} text
 * @returns {boolean}
 */
export function isValidJsonText(text) {
  if (typeof text !== 'string' || !text.trim()) return false;
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Clamp numeric query param into [min, max].
 * @param {string|number|null|undefined} value
 * @param {number} fallback
 * @param {number} min
 * @param {number} max
 * @returns {number}
 */
export function clampInt(value, fallback, min, max) {
  const num = Number.parseInt(value, 10);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

/**
 * Preview helper for table rows.
 * @param {string} text
 * @param {number} [maxLen=140]
 * @returns {string}
 */
export function previewText(text, maxLen = 140) {
  const clean = String(text ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen)}…`;
}

/**
 * Analyze all datasets in a project deterministically in a single pass.
 * @param {Array<object>} rows datasets, with hasCot, and isTemplate when the question is asked about many chunks
 * @param {object} [options]
 * @param {number} [options.minAnswerLength=20]
 * @returns {object}
 */
export function analyzeDatasets(rows, { minAnswerLength = 20 } = {}) {
  const safeMinLength = clampInt(minAnswerLength, 20, 1, 200);
  const total = rows.length;

  const issueCounts = Object.fromEntries(ALL_ISSUE_CODES.map(code => [code, 0]));
  const scoreBuckets = { unscored: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  const labelCounts = new Map();
  const seenPairs = new Map(); // normalized (question + answer) -> first index
  const duplicateRowIndices = new Set();
  const answersByQuestion = new Map(); // normalized question -> its different answers
  const normalizedQuestions = [];

  // Pass 1: find exact normalized (question, answer) duplicates (keep earliest/first as baseline, mark extras)
  for (let i = 0; i < total; i += 1) {
    const row = rows[i];
    const normQ = normalizeForExactMatch(row.question);
    normalizedQuestions.push(normQ);
    const normA = normalizeForExactMatch(row.answer);
    if (!normQ) continue;
    // A template asks the same about every chunk, and an empty answer is an issue of its own
    if (normA && !row.isTemplate) {
      if (!answersByQuestion.has(normQ)) answersByQuestion.set(normQ, new Set());
      answersByQuestion.get(normQ).add(normA);
    }
    const key = `${normQ}\u0000${normA}`;
    if (seenPairs.has(key)) {
      duplicateRowIndices.add(i);
    } else {
      seenPairs.set(key, i);
    }
  }

  let readyCount = 0;
  let blockingAffectedCount = 0;
  const annotated = new Array(total);

  for (let i = 0; i < total; i += 1) {
    const row = rows[i];
    const answerText = typeof row.answer === 'string' ? row.answer.trim() : '';
    const questionText = typeof row.question === 'string' ? row.question : '';
    const score = Number(row.score || 0);
    const issues = [];

    if (!answerText) {
      issues.push('empty_answer');
    } else if ((row.answerType || 'text') === 'text' && answerText.length < safeMinLength) {
      // A label or a JSON answer is complete when it is short
      issues.push('short_answer');
    }

    if (row.answerType === 'custom_format' && answerText && !isValidJsonText(answerText)) {
      issues.push('invalid_json');
    }

    if (hasTextArtifact(questionText) || hasTextArtifact(answerText)) {
      issues.push('text_artifact');
    }

    if (duplicateRowIndices.has(i)) {
      issues.push('exact_duplicate');
    }

    if (answerText && !row.isTemplate && answersByQuestion.get(normalizedQuestions[i])?.size > 1) {
      issues.push('conflicting_answer');
    }

    if (!row.hasCot) {
      issues.push('missing_cot');
    }

    if (score > 0 && score < 3) {
      issues.push('low_score');
    }

    if (!row.confirmed) {
      issues.push('unconfirmed');
    }

    let hasBlocking = false;
    for (const code of issues) {
      issueCounts[code] += 1;
      if (BLOCKING_ISSUES.includes(code)) hasBlocking = true;
    }
    if (hasBlocking) blockingAffectedCount += 1;
    else readyCount += 1;

    // Score distribution
    if (!score || score <= 0) {
      scoreBuckets.unscored += 1;
    } else {
      const bucket = Math.min(5, Math.max(1, Math.floor(score)));
      scoreBuckets[bucket] += 1;
    }

    // Label distribution
    const label = String(row.questionLabel || '').trim();
    labelCounts.set(label, (labelCounts.get(label) || 0) + 1);

    annotated[i] = {
      id: row.id,
      questionPreview: previewText(questionText),
      answerPreview: previewText(answerText),
      questionLabel: label,
      score,
      confirmed: Boolean(row.confirmed),
      answerType: row.answerType || 'text',
      updateAt: row.updateAt,
      issues,
      hasBlocking
    };
  }

  // Health score (0–100), weighted strictly by ratio of affected rows
  let healthScore = 100;
  if (total > 0) {
    const blockingRatio = (issueCounts.empty_answer + issueCounts.invalid_json) / total;
    const dupRatio = issueCounts.exact_duplicate / total;
    const artifactRatio = issueCounts.text_artifact / total;
    const shortRatio = issueCounts.short_answer / total;
    const lowScoreRatio = issueCounts.low_score / total;

    const penalty =
      Math.min(1, blockingRatio) * 40 +
      Math.min(1, dupRatio) * 20 +
      Math.min(1, artifactRatio) * 15 +
      Math.min(1, shortRatio) * 15 +
      Math.min(1, lowScoreRatio) * 10;

    // Never better than the part that can be used
    healthScore = Math.round(Math.min(100 - penalty, (readyCount / total) * 100));
  }

  const scoreDistribution = [
    { label: 'unscored', count: scoreBuckets.unscored },
    { label: '1', count: scoreBuckets[1] },
    { label: '2', count: scoreBuckets[2] },
    { label: '3', count: scoreBuckets[3] },
    { label: '4', count: scoreBuckets[4] },
    { label: '5', count: scoreBuckets[5] }
  ];

  // Top 12 labels, or 11 and the rest. No label is '' and the rest is null, because a label can be named "other"
  const sortedLabels = Array.from(labelCounts.entries())
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  const labelDistribution =
    sortedLabels.length > 12
      ? [
          ...sortedLabels.slice(0, 11),
          {
            label: null,
            count: sortedLabels.slice(11).reduce((sum, item) => sum + item.count, 0)
          }
        ]
      : sortedLabels;

  return {
    summary: {
      total,
      healthScore,
      readyCount,
      blockingAffectedCount,
      minAnswerLength: safeMinLength,
      issueCounts
    },
    scoreDistribution,
    labelDistribution,
    annotated
  };
}
