import { removeLeadingNumber } from '@/lib/llm/common/util';
import { withoutHiddenLetters } from '@/lib/util/dataset-quality';
import { parseObject } from '@/lib/util/parse-object';

/**
 * The answers that the autopilot corrected, each with the one before it, to train a preference (DPO)
 * @param {Array} datasets with aiReviewData
 * @param {{ includeCOT?: boolean }} options
 * @returns {Array<{ question: string, chosen: string, rejected: string }>}
 */
export function answerPairs(datasets, { includeCOT }) {
  return datasets.flatMap(({ question, answer, cot, aiReviewData }) => {
    const { original } = parseObject(aiReviewData);
    if (!original?.answer?.trim() || !answer?.trim()) return [];
    // On one side only, it would teach whether to think, and not which answer is better
    const withCot = includeCOT && cot && original.cot;
    const [chosen, rejected] = [{ answer, cot }, original].map(side =>
      withCot ? `<think>${side.cot}</think>\n${side.answer}` : side.answer
    );
    const [seen, seenBefore] = [chosen, rejected].map(text => withoutHiddenLetters(text).trim());
    return seen === seenBefore ? [] : [{ question, chosen, rejected }];
  });
}

/**
 * 将数据集格式化为导出格式，本地导出和 HuggingFace 上传共用
 * @param {Array} dataBatch 数据集列表
 * @param {Object} exportOptions 导出选项
 * @returns {Array} 格式化后的数据
 */
export const formatDataBatch = (dataBatch, exportOptions) => {
  const formatType = exportOptions.formatType || 'alpaca';

  if (formatType === 'alpaca') {
    if (exportOptions.alpacaFieldType === 'instruction') {
      return dataBatch.map(({ question, answer, cot }) => ({
        instruction: question,
        input: '',
        output: cot && exportOptions.includeCOT ? `<think>${cot}</think>\n${answer}` : answer,
        system: exportOptions.systemPrompt || ''
      }));
    } else {
      return dataBatch.map(({ question, answer, cot }) => ({
        instruction: exportOptions.customInstruction || '',
        input: question,
        output: cot && exportOptions.includeCOT ? `<think>${cot}</think>\n${answer}` : answer,
        system: exportOptions.systemPrompt || ''
      }));
    }
  } else if (formatType === 'sharegpt') {
    return dataBatch.map(({ question, answer, cot }) => {
      const messages = [];
      if (exportOptions.systemPrompt) {
        messages.push({ role: 'system', content: exportOptions.systemPrompt });
      }
      messages.push({
        role: 'user',
        content: question
      });
      messages.push({
        role: 'assistant',
        content: cot && exportOptions.includeCOT ? `<think>${cot}</think>\n${answer}` : answer
      });
      return { messages };
    });
  } else if (formatType === 'dpo') {
    // The conversational preference format of TRL
    const { systemPrompt } = exportOptions;
    const system = systemPrompt ? [{ role: 'system', content: systemPrompt }] : [];
    return answerPairs(dataBatch, exportOptions).map(({ question, chosen, rejected }) => ({
      prompt: [...system, { role: 'user', content: question }],
      chosen: [{ role: 'assistant', content: chosen }],
      rejected: [{ role: 'assistant', content: rejected }]
    }));
  } else if (formatType === 'multilingualthinking') {
    return dataBatch.map(({ question, answer, cot }) => ({
      reasoning_language: exportOptions.reasoningLanguage || 'English',
      developer: exportOptions.systemPrompt || '',
      user: question,
      analysis: exportOptions.includeCOT && cot ? cot : null,
      final: answer,
      messages: [
        {
          content: exportOptions.systemPrompt || '',
          role: 'system',
          thinking: null
        },
        {
          content: question,
          role: 'user',
          thinking: null
        },
        {
          content: answer,
          role: 'assistant',
          thinking: exportOptions.includeCOT && cot ? cot : null
        }
      ]
    }));
  } else if (formatType === 'custom') {
    const { questionField, answerField, cotField, includeLabels, includeChunk, questionOnly } =
      exportOptions.customFields;
    return dataBatch.map(({ question, answer, cot, questionLabel: labels, chunkContent }) => {
      const item = { [questionField]: question };
      if (!questionOnly) {
        item[answerField] = answer;
        if (cot && exportOptions.includeCOT && cotField) {
          item[cotField] = cot;
        }
      }
      if (includeLabels && labels && labels.length > 0) {
        item.label = removeLeadingNumber(labels);
      }
      if (includeChunk && chunkContent) {
        item.chunk = chunkContent;
      }
      return item;
    });
  }
  return dataBatch;
};
