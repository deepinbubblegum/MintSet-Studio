/**
 * Markdown目录提取模块
 */

const { extractOutline } = require('./parser');

/**
 * 提取Markdown文档的目录结构
 * @param {string} text - Markdown文本
 * @returns {Array} - 嵌套的目录结构
 */
function extractTableOfContents(text) {
  const result = [];
  const stack = [{ level: 0, children: result }];

  extractOutline(text).forEach(({ title, level, position }) => {
    const tocItem = { title, level, position, children: [], link: `#${generateAnchorId(title)}` };

    // 找到当前项的父级
    while (stack[stack.length - 1].level >= level) {
      stack.pop();
    }

    // 将当前项添加到父级的children中
    stack[stack.length - 1].children.push(tocItem);

    // 将当前项入栈
    stack.push(tocItem);
  });

  return result;
}

/**
 * 生成标题的锚点ID
 * @param {string} title - 标题文本
 * @returns {string} - 生成的锚点ID
 */
function generateAnchorId(title) {
  return title
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^\w\-]/g, '')
    .replace(/\-+/g, '-')
    .replace(/^\-+|\-+$/g, '');
}

/**
 * 将嵌套的目录结构转换为Markdown格式
 */
function tocToMarkdown(items, indent = 0) {
  let result = '';
  const indentStr = '  '.repeat(indent);

  // 添加数据验证
  if (!Array.isArray(items)) {
    console.warn('Warning: items is not an array in tocToMarkdown');
    return result;
  }

  items.forEach(item => {
    const titleText = item.link ? `[${item.title}](${item.link})` : item.title;

    result += `${indentStr}- ${titleText}\n`;

    if (item.children && item.children.length > 0) {
      result += tocToMarkdown(item.children, indent + 1);
    }
  });

  return result;
}

module.exports = {
  extractTableOfContents,
  tocToMarkdown
};
