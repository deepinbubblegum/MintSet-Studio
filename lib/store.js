import { atomWithStorage } from 'jotai/utils';

const MODEL_LIST = 'modelConfigList';
const SELECTED_MODEL = 'selectedModelInfo';

// 模型配置列表
export const modelConfigListAtom = atomWithStorage(MODEL_LIST, []);
export const selectedModelInfoAtom = atomWithStorage(SELECTED_MODEL, null);

/**
 * Takes the API keys out of the models that this browser remembers.
 * @param {Storage} storage
 */
export function removeStoredKeys(storage) {
  for (const name of [MODEL_LIST, SELECTED_MODEL]) {
    const stored = storage.getItem(name);
    if (!stored) continue;
    try {
      storage.setItem(
        name,
        JSON.stringify(JSON.parse(stored), (key, value) => (key === 'apiKey' ? undefined : value))
      );
    } catch {
      storage.removeItem(name);
    }
  }
}

/** Forgets the models of the person who logs out. */
export function forgetModels() {
  for (const name of [MODEL_LIST, SELECTED_MODEL]) localStorage.removeItem(name);
}

// On load, before the atoms read their values
if (typeof window !== 'undefined') {
  try {
    removeStoredKeys(window.localStorage);
  } catch {
    // A browser that blocks storage has nothing stored
  }
}
