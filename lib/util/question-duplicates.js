/**
 * Character n-gram similarity helpers for detecting duplicate or near-duplicate questions.
 * Works without external API calls and handles Thai text (which has no spaces between words).
 */

const STRIP_PUNCTUATION = /[\p{P}\p{S}]+/gu;
const COLLAPSE_SPACE = /\s+/g;

/**
 * Normalize question text before comparison.
 * Applies Unicode NFC normalization (important for Thai combining vowels/tone marks),
 * lowercases ASCII/Latin letters, strips punctuation/symbols, and collapses whitespace.
 * @param {string} text
 * @returns {string}
 */
export function normalizeQuestion(text) {
  if (typeof text !== 'string') return '';
  return text.normalize('NFC').toLowerCase().replace(STRIP_PUNCTUATION, ' ').replace(COLLAPSE_SPACE, ' ').trim();
}

/**
 * Build a set of character n-grams for a normalized string.
 * Removes spaces so Thai and other scripts with inconsistent spacing compare cleanly.
 * For very short strings (< n chars), returns the compact string itself.
 * @param {string} normalized
 * @param {number} [n=3]
 * @returns {Set<string>}
 */
export function buildNgrams(normalized, n = 3) {
  const compact = normalized.replaceAll(' ', '');
  const grams = new Set();
  if (!compact) return grams;
  if (compact.length <= n) {
    grams.add(compact);
    return grams;
  }
  for (let i = 0; i <= compact.length - n; i += 1) {
    grams.add(compact.slice(i, i + n));
  }
  return grams;
}

/**
 * Dice coefficient between two n-gram sets: 2 * |A ∩ B| / (|A| + |B|).
 * Returns a number in [0, 1].
 * @param {Set<string>} a
 * @param {Set<string>} b
 * @returns {number}
 */
export function diceSimilarity(a, b) {
  if (a.size === 0 || b.size === 0) return 0;
  // Iterate the smaller set for speed
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let overlap = 0;
  for (const gram of small) {
    if (large.has(gram)) overlap += 1;
  }
  return (2 * overlap) / (a.size + b.size);
}

/**
 * Choose which question in a duplicate group should be recommended to keep.
 * Priority: answered questions first, then most recently created, then deterministic id.
 * @param {Array<{ id: string, answered?: boolean, createAt?: string|Date }>} items
 * @returns {string}
 */
export function pickRecommendedKeepId(items) {
  const sorted = [...items].sort((a, b) => {
    const answeredDiff = Number(Boolean(b.answered)) - Number(Boolean(a.answered));
    if (answeredDiff !== 0) return answeredDiff;
    const timeA = a.createAt ? new Date(a.createAt).getTime() : 0;
    const timeB = b.createAt ? new Date(b.createAt).getTime() : 0;
    if (timeB !== timeA) return timeB - timeA;
    return String(a.id).localeCompare(String(b.id));
  });
  return sorted[0].id;
}

/**
 * Clamp a threshold query value into a safe range [0.5, 0.99].
 * @param {string|number|null|undefined} value
 * @param {number} [fallback=0.75]
 * @returns {number}
 */
export function parseThreshold(value, fallback = 0.75) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(0.99, Math.max(0.5, num));
}

/**
 * Group duplicate / near-duplicate questions using an inverted n-gram index and Union-Find.
 * @param {Array<{ id: string, question: string, label?: string, answered?: boolean, createAt?: string|Date, chunk?: { name?: string } | null }>} questions
 * @param {object} [options]
 * @param {number} [options.threshold=0.75]
 * @param {number} [options.ngramSize=3]
 * @returns {{ threshold: number, totalScanned: number, groupCount: number, duplicateCount: number, groups: Array<{ id: string, recommendedKeepId: string, maxSimilarity: number, items: Array }> }}
 */
export function findDuplicateGroups(questions, { threshold = 0.75, ngramSize = 3 } = {}) {
  const safeThreshold = parseThreshold(threshold);
  const count = questions.length;
  if (count < 2) {
    return { threshold: safeThreshold, totalScanned: count, groupCount: 0, duplicateCount: 0, groups: [] };
  }

  const normalizedList = new Array(count);
  const ngramSets = new Array(count);
  const exactBuckets = new Map();
  const invertedIndex = new Map();

  for (let i = 0; i < count; i += 1) {
    const norm = normalizeQuestion(questions[i].question);
    normalizedList[i] = norm;
    const grams = buildNgrams(norm, ngramSize);
    ngramSets[i] = grams;

    if (!norm) continue;
    if (!exactBuckets.has(norm)) exactBuckets.set(norm, []);
    exactBuckets.get(norm).push(i);

    for (const gram of grams) {
      if (!invertedIndex.has(gram)) invertedIndex.set(gram, []);
      invertedIndex.get(gram).push(i);
    }
  }

  // Union-Find for transitive grouping (A ~ B and B ~ C => same group)
  const parent = Array.from({ length: count }, (_, i) => i);
  const find = x => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a, b) => {
    const rootA = find(a);
    const rootB = find(b);
    if (rootA !== rootB) parent[rootB] = rootA;
  };

  // Track best similarity score per item within its component
  const bestScore = new Array(count).fill(0);
  const markPair = (i, j, score) => {
    union(i, j);
    if (score > bestScore[i]) bestScore[i] = score;
    if (score > bestScore[j]) bestScore[j] = score;
  };

  // 1. Exact normalized duplicates always match with score 1.0
  for (const indices of exactBuckets.values()) {
    if (indices.length < 2) continue;
    for (let k = 1; k < indices.length; k += 1) {
      markPair(indices[0], indices[k], 1);
    }
  }

  // 2. Near-duplicate pairs via inverted index pruning
  const MAX_POSTING = 200; // skip ultra-common boilerplate n-grams when scanning very large projects
  for (let i = 0; i < count; i += 1) {
    const gramsA = ngramSets[i];
    if (gramsA.size === 0) continue;

    const candidates = new Set();
    for (const gram of gramsA) {
      const posting = invertedIndex.get(gram);
      if (!posting || posting.length > MAX_POSTING) continue;
      for (const j of posting) {
        if (j > i) candidates.add(j);
      }
    }

    for (const j of candidates) {
      if (normalizedList[i] === normalizedList[j]) continue;
      // Length bound: dice <= 2 * min / (a + b), skip impossible pairs early
      const gramsB = ngramSets[j];
      const minSize = Math.min(gramsA.size, gramsB.size);
      if ((2 * minSize) / (gramsA.size + gramsB.size) < safeThreshold) continue;

      const score = diceSimilarity(gramsA, gramsB);
      if (score >= safeThreshold) {
        markPair(i, j, score);
      }
    }
  }

  // 3. Collect components with >= 2 items
  const components = new Map();
  for (let i = 0; i < count; i += 1) {
    const root = find(i);
    if (!components.has(root)) components.set(root, []);
    components.get(root).push(i);
  }

  const groups = [];
  let duplicateCount = 0;

  for (const indices of components.values()) {
    if (indices.length < 2) continue;
    const rawItems = indices.map(idx => ({
      ...questions[idx],
      similarity: Number(bestScore[idx].toFixed(2))
    }));
    const recommendedKeepId = pickRecommendedKeepId(rawItems);
    // Put the recommended item first for clarity
    rawItems.sort((a, b) => {
      if (a.id === recommendedKeepId) return -1;
      if (b.id === recommendedKeepId) return 1;
      return b.similarity - a.similarity;
    });
    const maxSimilarity = rawItems.reduce((max, item) => Math.max(max, item.similarity), 0);
    duplicateCount += rawItems.length - 1;
    groups.push({
      id: recommendedKeepId,
      recommendedKeepId,
      maxSimilarity: Number(maxSimilarity.toFixed(2)),
      items: rawItems
    });
  }

  // Sort groups by highest similarity first, then largest group size
  groups.sort((a, b) => b.maxSimilarity - a.maxSimilarity || b.items.length - a.items.length);

  return {
    threshold: safeThreshold,
    totalScanned: count,
    groupCount: groups.length,
    duplicateCount,
    groups
  };
}
