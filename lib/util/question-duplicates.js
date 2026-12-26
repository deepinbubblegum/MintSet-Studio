/**
 * Character n-gram similarity helpers for detecting duplicate or near-duplicate questions.
 * Works without external API calls and handles Thai text (which has no spaces between words).
 */

// Only marks that end or enclose text: "C++" is not "C", "x < 5" is not "x > 5", and "3.5" is not "35"
const ENCLOSING_MARKS = /["'“”‘’()[\]{}«»「」『』【】《》（）¿¡。，、？！；：…]+/g;
const END_MARKS = /[?!.,;:]+(?=\s|$)/g;

/**
 * The text of a question without what does not change its meaning: capitals, spacing and punctuation.
 * NFC, because a Thai or accented letter can be stored in two ways.
 * @param {string} text
 * @returns {string}
 */
export function normalizeQuestion(text) {
  if (typeof text !== 'string') return '';
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(ENCLOSING_MARKS, ' ')
    .replace(END_MARKS, ' ')
    .replace(/\s+/g, ' ')
    .trim();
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

/** Answered questions first, then the newest: the first one of a group is the one to keep */
const byWorthKeeping = (a, b) =>
  Number(Boolean(b.answered)) - Number(Boolean(a.answered)) ||
  new Date(b.createAt ?? 0) - new Date(a.createAt ?? 0) ||
  String(a.id).localeCompare(String(b.id));

/** Asking the same about every image, or with a template about every block, is on purpose */
const isComparable = (a, b) =>
  (a.imageId ?? null) === (b.imageId ?? null) && ((!a.templateId && !b.templateId) || a.chunkId === b.chunkId);

/**
 * Clamp a threshold query value into a safe range [0.5, 0.99].
 * @param {string|number|null|undefined} value
 * @param {number} [fallback=0.75]
 * @returns {number}
 */
export function parseThreshold(value, fallback = 0.75) {
  const num = Number.parseFloat(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(0.99, Math.max(0.5, num));
}

/**
 * Groups the questions that are alike. Every question of a group is like the one to keep, and not only like
 * another one of the group, because then questions about different things would end up together.
 * @param {Array<{ id: string, question: string, answered?: boolean, createAt?: string|Date, chunkId?: string, imageId?: string|null, templateId?: string|null }>} questions
 * @param {object} [options]
 * @param {number} [options.threshold=0.75]
 * @returns {Promise<{ threshold: number, totalScanned: number, groupCount: number, duplicateCount: number, groups: Array<{ id: string, maxSimilarity: number, items: Array }> }>}
 *   The first item of a group is the one to keep. `suggested` are those that can go without a closer look:
 *   the same text, and no answer that would be lost
 */
export async function findDuplicateGroups(questions, { threshold } = {}) {
  const minScore = parseThreshold(threshold);
  const entries = [...questions].sort(byWorthKeeping).map(question => {
    const text = normalizeQuestion(question.question);
    return { question, text, grams: buildNgrams(text) };
  });

  const uses = new Map();
  for (const { grams } of entries) for (const gram of grams) uses.set(gram, (uses.get(gram) ?? 0) + 1);

  // Two questions that are alike enough share so many n-grams that they also share one of the rarest of each,
  // so only these are looked up. That keeps the comparisons few without missing any
  const index = new Map();
  entries.forEach((entry, i) => {
    const { size } = entry.grams;
    const shared = Math.ceil((size * minScore) / (2 - minScore) - 1e-9);
    entry.rarest = [...entry.grams]
      .sort((a, b) => uses.get(a) - uses.get(b) || (a < b ? -1 : 1))
      .slice(0, size - shared + 1);
    for (const gram of entry.rarest) {
      if (!index.has(gram)) index.set(gram, []);
      index.get(gram).push(i);
    }
  });

  const grouped = new Set();
  const groups = [];
  let pause = Date.now() + 50;
  for (const [i, keep] of entries.entries()) {
    if (grouped.has(i)) continue;

    // A large project takes seconds, and the server has to answer other people meanwhile
    if (Date.now() > pause) {
      await new Promise(resolve => setImmediate(resolve));
      pause = Date.now() + 50;
    }

    const { size } = keep.grams;
    const candidates = new Set(keep.rarest.flatMap(gram => index.get(gram)));

    const items = [];
    for (const j of candidates) {
      if (j <= i || grouped.has(j)) continue;
      const { question, text, grams } = entries[j];
      if (!isComparable(keep.question, question)) continue;
      const same = text === keep.text;
      if (!same && (2 * Math.min(size, grams.size)) / (size + grams.size) < minScore) continue;
      const score = same ? 1 : diceSimilarity(keep.grams, grams);
      if (score < minScore) continue;
      grouped.add(j);
      // 100% is only for the same text
      const similarity = same ? 1 : Math.min(0.99, Number(score.toFixed(2)));
      items.push({ ...question, similarity, suggested: same && !question.answered });
    }
    if (items.length === 0) continue;

    items.sort((a, b) => b.similarity - a.similarity);
    groups.push({
      id: keep.question.id,
      maxSimilarity: items[0].similarity,
      items: [{ ...keep.question, similarity: 1, suggested: false }, ...items]
    });
  }
  groups.sort((a, b) => b.maxSimilarity - a.maxSimilarity || b.items.length - a.items.length);

  return {
    threshold: minScore,
    totalScanned: questions.length,
    groupCount: groups.length,
    duplicateCount: grouped.size,
    groups
  };
}
