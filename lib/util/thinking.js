/**
 * Separates the reasoning of a model, in <think> tags, from its answer.
 * @param {string} text the whole answer so far
 * @param {boolean} isComplete false while more text can follow; then the start of a tag at the end is left out
 * @returns {{ content: string, thinking: string, isThinking: boolean }}
 */
export function splitThinking(text, isComplete) {
  const parts = { content: '', thinking: '' };
  let isThinking = false;
  let rest = text;
  for (;;) {
    const tag = isThinking ? '</think>' : '<think>';
    const part = isThinking ? 'thinking' : 'content';
    const at = rest.indexOf(tag);
    if (at !== -1) {
      parts[part] += rest.slice(0, at);
      rest = rest.slice(at + tag.length);
      isThinking = !isThinking;
      continue;
    }
    let end = rest.length;
    if (!isComplete) {
      const isCut = length => rest.endsWith(tag.slice(0, length));
      let length = tag.length - 1;
      while (length > 0 && !isCut(length)) length--;
      end -= length;
    }
    parts[part] += rest.slice(0, end);
    return { ...parts, isThinking: isThinking && !isComplete };
  }
}
