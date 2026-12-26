/**
 * Deterministic, zero-API-cost Dataset Quality & Health analyzer for MintSet Studio.
 * Designed to scale smoothly to 10,000+ rows in a single pass with strict symbol preservation.
 */

const ZERO_WIDTH_OR_REPLACEMENT = /[\u200B-\u200D\uFEFF\uFFFD]/;
// Thai combining vowels/tone marks that must follow a base Thai consonant or vowel
const THAI_COMBINING = /[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/;
const THAI_BASE = /[\u0E01-\u0E2E\u0E2F\u0E30\u0E32\u0E33\u0E40-\u0E44\u0E46]/;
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
 * Detect invisible/corrupted characters or orphaned Thai combining marks.
 * @param {string} text
 * @returns {boolean}
 */
export function hasTextArtifact(text) {
  if (typeof text !== 'string' || text.length === 0) return false;
  if (ZERO_WIDTH_OR_REPLACEMENT.test(text)) return true;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (!THAI_COMBINING.test(ch)) continue;
    if (i === 0) return true;
    const prev = text[i - 1];
    // Allow combining mark after a Thai base character or another combining mark (e.g., ่ after ี)
    if (!THAI_BASE.test(prev) && !THAI_COMBINING.test(prev)) {
      return true;
    }
  }
  return false;
}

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
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen)}…`;
}

/**
 * Analyze all datasets in a project deterministically in a single pass.
 * @param {Array<object>} rows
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

  // Pass 1: find exact normalized (question, answer) duplicates (keep earliest/first as baseline, mark extras)
  for (let i = 0; i < total; i += 1) {
    const row = rows[i];
    const normQ = normalizeForExactMatch(row.question);
    const normA = normalizeForExactMatch(row.answer);
    if (!normQ) continue;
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
    const cotText = typeof row.cot === 'string' ? row.cot.trim() : '';
    const score = Number(row.score || 0);
    const issues = [];

    if (!answerText) {
      issues.push('empty_answer');
    } else if (answerText.length < safeMinLength) {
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

    if (!cotText) {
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
      const bucket = Math.min(5, Math.max(1, Math.round(score)));
      scoreBuckets[bucket] += 1;
    }

    // Label distribution
    const label = String(row.questionLabel || '').trim() || 'unlabeled';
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

    healthScore = Math.max(0, Math.min(100, Math.round(100 - penalty)));
  }

  const scoreDistribution = [
    { label: 'unscored', count: scoreBuckets.unscored },
    { label: '1', count: scoreBuckets[1] },
    { label: '2', count: scoreBuckets[2] },
    { label: '3', count: scoreBuckets[3] },
    { label: '4', count: scoreBuckets[4] },
    { label: '5', count: scoreBuckets[5] }
  ];

  // Top 12 labels + Other rollup
  const sortedLabels = Array.from(labelCounts.entries())
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));

  const labelDistribution =
    sortedLabels.length > 12
      ? [
          ...sortedLabels.slice(0, 11),
          {
            label: 'other',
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
