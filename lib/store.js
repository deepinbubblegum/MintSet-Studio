import { atom } from 'jotai';

// Only in memory: other tabs may have another project open, and nothing about models stays in the browser
// 模型配置列表
export const modelConfigListAtom = atom([]);
export const selectedModelInfoAtom = atom(null);

/**
 * Removes the models that earlier versions left in this browser, some with their API keys.
 * @param {Storage} storage
 */
export function removeStoredModels(storage) {
  for (const name of ['modelConfigList', 'selectedModelInfo']) storage.removeItem(name);
}

if (typeof window !== 'undefined') {
  try {
    removeStoredModels(window.localStorage);
  } catch {
    // A browser that blocks storage has nothing stored
  }
}
