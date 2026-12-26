/**
 * 提示词设置相关工具函数
 */

import { promptLanguage } from '@/lib/llm/common/prompt-language';

/** The language of the prompts that are used with a language of the app, as custom prompts are saved with it */
export const settingsLanguage = language => {
  const code = promptLanguage(language);
  return code === 'zh' ? 'zh-CN' : code;
};

/**
 * 从提示词键名解析语言
 * @param {string} promptKey 提示词键名
 * @returns {string} 语言代码 ('zh-CN' 或 'en')
 */
export const getLanguageFromPromptKey = promptKey => {
  if (promptKey?.endsWith('_EN')) return 'en';
  if (promptKey?.endsWith('_TR')) return 'tr';
  if (promptKey?.endsWith('_TH')) return 'th';
  return 'zh-CN';
};

/**
 * 判断是否应该显示当前提示词（基于语言）
 * @param {string} promptKey 提示词键名
 * @param {string} currentLanguage 当前界面语言
 * @returns {boolean} 是否应该显示
 */
export const shouldShowPrompt = (promptKey, currentLanguage) => {
  const promptLang = getLanguageFromPromptKey(promptKey);
  return promptLang === currentLanguage;
};
