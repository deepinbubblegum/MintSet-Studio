/**
 * The language of the prompts for a language of the app; one without prompts of its own gets the English ones
 * @param {string} [language] such as 'pt-BR', or '中文', which is also what no language means
 * @returns {'zh'|'en'|'tr'|'th'}
 */
export function promptLanguage(language) {
  const code = String(language || 'zh').split('-')[0];
  if (code === '中文') return 'zh';
  return ['zh', 'tr', 'th'].includes(code) ? code : 'en';
}
