import { jsonrepair } from 'jsonrepair';

/** The JSON in what an AI wrote, repaired when needed, or undefined when there is none */
export function extractJsonFromLLMOutput(output) {
  if (output.trim().startsWith('<think')) {
    output = extractAnswer(output);
  }
  try {
    return JSON.parse(output);
  } catch {}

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

export function extractThinkChain(text) {
  const startTags = ['<think>', '<thinking>'];
  const endTags = ['</think>', '</thinking>'];
  let startIndex = -1;
  let endIndex = -1;
  let usedStartTag = '';
  let usedEndTag = '';

  for (let i = 0; i < startTags.length; i++) {
    const currentStartIndex = text.indexOf(startTags[i]);
    if (currentStartIndex !== -1) {
      startIndex = currentStartIndex;
      usedStartTag = startTags[i];
      usedEndTag = endTags[i];
      break;
    }
  }

  if (startIndex === -1) {
    return '';
  }

  endIndex = text.indexOf(usedEndTag, startIndex + usedStartTag.length);

  if (endIndex === -1) {
    return '';
  }

  return text.slice(startIndex + usedStartTag.length, endIndex).trim();
}

export function extractAnswer(text) {
  const startTags = ['<think>', '<thinking>'];
  const endTags = ['</think>', '</thinking>'];
  for (let i = 0; i < startTags.length; i++) {
    const start = startTags[i];
    const end = endTags[i];
    if (text.includes(start) && text.includes(end)) {
      const partsBefore = text.split(start);
      const partsAfter = partsBefore[1].split(end);
      return (partsBefore[0].trim() + ' ' + partsAfter[1].trim()).trim();
    }
  }
  return text;
}

export function removeLeadingNumber(label) {
  const numberPrefixRegex = /^\d+(?:\.\d+)*\s+/;
  return label.replace(numberPrefixRegex, '');
}
