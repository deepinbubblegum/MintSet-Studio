import { jsonrepair } from 'jsonrepair';

/** The JSON in what an AI wrote, repaired when needed, or undefined when there is none */
export function extractJsonFromLLMOutput(output) {
  try {
    return JSON.parse(output);
  } catch {}
  output = splitReasoning(output).answer;

  const text = /```json\s*([\s\S]*?)```/.exec(output)?.[1] ?? output;
  // Without a bracket it is a sentence, such as a refusal, and jsonrepair would make a list of its parts
  const start = text.search(/[[{]/);
  if (start >= 0) {
    const end = Math.max(text.lastIndexOf(']'), text.lastIndexOf('}')) + 1;
    for (const read of [
      () => JSON.parse(text.slice(start, end)),
      () => JSON.parse(jsonrepair(text.slice(start))),
      () => JSON.parse(jsonrepair(text.slice(start, end)))
    ]) {
      try {
        return read();
      } catch {}
    }
  }
  console.error('模型未按标准格式输出:', output);
  return undefined;
}

/** The same, but gives the text back when there is no JSON in it */
export function safeParseJSON(output) {
  return extractJsonFromLLMOutput(output) ?? output;
}

/** The list of texts in what an AI wrote, without empty ones, repeated ones, and those in `known` */
export function extractTextList(output, known = []) {
  const items = extractJsonFromLLMOutput(output);
  const texts = Array.isArray(items) ? items.filter(item => typeof item === 'string').map(item => item.trim()) : [];
  if (!texts.some(Boolean) && items?.length !== 0) throw new Error('The AI did not answer with a list of texts');
  return [...new Set(texts)].filter(text => text && !known.includes(text));
}

/** Separates the reasoning at the start of an answer. Some models send only its closing tag */
export function splitReasoning(text) {
  const [all, opening, cot] = /^(<think(?:ing)?>)?([\s\S]*?)<\/think(?:ing)?>/.exec(text.trimStart()) ?? [];
  // Tags that begin in the middle are part of what the answer says
  if (all === undefined || (!opening && /<think(?:ing)?>/.test(cot))) return { answer: text, cot: '' };
  return { answer: text.trimStart().slice(all.length).trim(), cot: cot.trim() };
}

export function removeLeadingNumber(label) {
  const numberPrefixRegex = /^\d+(?:\.\d+)*\s+/;
  return label.replace(numberPrefixRegex, '');
}
