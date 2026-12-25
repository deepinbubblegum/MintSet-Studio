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

  // 整个回答只有选项字母，如 "b"、"A, C"、'["A","C"]'
  const bare = text.replace(/[^\p{L}\p{N}]/gu, '');
  const letters = new RegExp(`^[${range}]+$`, 'i').test(bare)
    ? bare.toUpperCase()
    : (text.match(new RegExp(`\\b[${range}]+\\b`, 'g')) || []).join('');
  return [...new Set(letters)].sort().join('');
}
