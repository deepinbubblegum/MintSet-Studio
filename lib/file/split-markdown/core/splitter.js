/**
 * Markdown文档分割模块
 */

/**
 * 分割超长段落
 * @param {Object} section - 段落对象
 * @param {number} maxSplitLength - 最大分割字数
 * @returns {Array} - 分割后的段落数组
 */
function splitLongSection(section, maxSplitLength) {
  const content = section.content;
  const paragraphs = content.split(/\n\n+/);
  const result = [];
  let currentChunk = '';

  for (const paragraph of paragraphs) {
    // 如果当前段落本身超过最大长度，可能需要进一步拆分
    if (paragraph.length > maxSplitLength) {
      // 如果当前块不为空，先加入结果
      if (currentChunk.length > 0) {
        result.push(currentChunk);
        currentChunk = '';
      }

      // 按句子分割，最后一个标点之后的文字也要保留，小数点（如 1.5）不是句子的结尾
      const sentenceSplit = paragraph.match(/(?:[^.!?。！？]|\.(?=\d))+(?:[.!?。！？]+|$)|[.!?。！？]+/g);

      // 处理分割后的句子
      for (const sentence of sentenceSplit) {
        if ((currentChunk + sentence).length <= maxSplitLength) {
          currentChunk += sentence;
          continue;
        }
        if (currentChunk.length > 0) result.push(currentChunk);
        // 如果单个句子超过最大长度，简单地按固定长度分割
        currentChunk = sentence;
        while (currentChunk.length > maxSplitLength) {
          result.push(currentChunk.slice(0, maxSplitLength));
          currentChunk = currentChunk.slice(maxSplitLength);
        }
      }
    } else if (currentChunk.length === 0) {
      currentChunk = paragraph;
    } else if ((currentChunk + '\n\n' + paragraph).length <= maxSplitLength) {
      // 如果添加当前段落不超过最大长度，则添加到当前块
      currentChunk += '\n\n' + paragraph;
    } else {
      // 如果添加当前段落超过最大长度，则将当前块加入结果，并重新开始一个新块
      result.push(currentChunk);
      currentChunk = paragraph;
    }
  }

  // 添加最后一个块（如果有）
  if (currentChunk.length > 0) {
    result.push(currentChunk);
  }

  return result;
}

/**
 * 处理段落，根据最小和最大分割字数进行分割
 * @param {Array} sections - 段落数组
 * @param {Array} outline - 目录大纲
 * @param {number} minSplitLength - 最小分割字数
 * @param {number} maxSplitLength - 最大分割字数
 * @returns {Array} - 处理后的段落数组
 */
function processSections(sections, outline, minSplitLength, maxSplitLength) {
  // 预处理：将相邻的小段落合并
  const preprocessedSections = [];
  let currentSection = null;

  for (const { content: text, ...section } of sections) {
    // The heading is part of the text from here on, so that no way through this function can lose it
    const content = `${section.heading ? `${'#'.repeat(section.level)} ${section.heading}\n` : ''}${text}`;
    const headings = section.heading
      ? [{ heading: section.heading, level: section.level, position: section.position }]
      : [];

    if (content.trim().length < minSplitLength && currentSection) {
      // 如果当前段落小于最小长度且有累积段落，尝试合并
      const mergedContent = `${currentSection.content}\n\n${content}`;

      if (mergedContent.length <= maxSplitLength) {
        // 如果合并后不超过最大长度，则合并
        currentSection.content = mergedContent;
        currentSection.headings.push(...headings);
        continue;
      }
    }

    // 如果无法合并，则开始新的段落
    if (currentSection) {
      preprocessedSections.push(currentSection);
    }
    currentSection = { ...section, content, headings };
  }

  // 添加最后一个段落
  if (currentSection) {
    preprocessedSections.push(currentSection);
  }

  const { generateEnhancedSummary } = require('./summary');
  const result = [];
  let accumulatedSection = null; // 用于累积小于最小分割字数的段落

  // 添加到结果中，超过最大长度时进一步分割
  const addToResult = section => {
    if (section.content.trim().length <= maxSplitLength) {
      result.push({ summary: generateEnhancedSummary(section, outline), content: section.content });
      return;
    }
    const subSections = splitLongSection(section, maxSplitLength);
    subSections.forEach((content, i) =>
      result.push({ summary: generateEnhancedSummary(section, outline, i + 1, subSections.length), content })
    );
  };

  for (const section of preprocessedSections) {
    // 累积过短的段落，直到达到最小长度
    if (section.content.trim().length < minSplitLength) {
      if (accumulatedSection) {
        accumulatedSection.content += `\n\n${section.content}`;
        accumulatedSection.headings.push(...section.headings);
      } else {
        accumulatedSection = section;
      }

      if (accumulatedSection.content.trim().length >= minSplitLength) {
        addToResult(accumulatedSection);
        accumulatedSection = null; // 重置累积段落
      }
      continue;
    }

    // 如果有累积的段落，先处理它
    if (accumulatedSection) {
      addToResult(accumulatedSection);
      accumulatedSection = null; // 重置累积段落
    }
    addToResult(section);
  }

  // 处理最后剩余的小段落
  if (accumulatedSection) {
    const lastResult = result.at(-1);
    const mergedContent = `${lastResult?.content}\n\n${accumulatedSection.content}`;

    if (lastResult && mergedContent.length <= maxSplitLength) {
      // 如果合并后不超过最大长度，则与最后一个结果合并
      result[result.length - 1] = {
        summary: generateEnhancedSummary(accumulatedSection, outline),
        content: mergedContent
      };
    } else {
      addToResult(accumulatedSection);
    }
  }

  return result;
}

module.exports = {
  splitLongSection,
  processSections
};
