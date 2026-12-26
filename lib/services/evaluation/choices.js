/**
 * 提取模型选择的选项，去重并排序，如 "Answer: C, A" -> "AC"
 * 只识别独立的选项字母，不会把 "Answer" 中的字母当作选项
 */
export function extractChoices(answer, optionCount = 8, single = false) {
  const range = `A-${String.fromCharCode(64 + Math.min(optionCount, 26))}`;
  const text = String(answer || '').trim();

  // 单选题中 "B. Paris" 这类以选项开头的回答
  const leading = single && text.match(new RegExp(`^[\\s*(（]*([${range}])[\\s*]*[.)）:：、]`, 'i'));
  if (leading) return leading[1].toUpperCase();

  // "The answer is A and C. B is wrong": only what is named as the answer counts, not the letters of the reasons
  const letter = `[${range}]+\\b`;
  const stated = text.matchAll(
    new RegExp(
      `(?:[Aa]nswers?(?: is| are|[:：])|คำตอบ(?:ที่ถูกต้อง)?(?:คือ|[:：])(?:ข้อ)?|答案(?:是|为|[:：]))[\\s*:：(（]*` +
        `(${letter}(?:(?:[\\s*]*[,，、&][\\s*]*(?:and )?|\\s+and\\s+|\\s*และ\\s*|和)${letter})*)`,
      'g'
    )
  );
  const answers = new Set();
  for (const match of stated) {
    const open = /^[\s*]*(or\b|หรือ|或)/.test(text.slice(match.index + match[0].length));
    answers.add(open ? '' : [...new Set(match[1].match(new RegExp(letter, 'g')).join(''))].sort().join(''));
  }
  // "A or B", or two different answers, is no answer: all letters count below
  const [only] = answers;
  if (answers.size === 1 && only) return only;

  // 整个回答只有选项字母，如 "b"、"A, C"、'["A","C"]'
  const bare = text.replace(/[^\p{L}\p{N}]/gu, '');
  const letters = new RegExp(`^[${range}]+$`, 'i').test(bare)
    ? bare.toUpperCase()
    : (text.match(new RegExp(`\\b[${range}]+\\b`, 'g')) || []).join('');
  return [...new Set(letters)].sort().join('');
}
