// Runs in the browser and on the server

/** Ollama runs on the own computer and has no keys */
export const needsKey = model => String(model?.providerId ?? '').toLowerCase() !== 'ollama';

/** @param {string} [endpoint] as typed @returns {string} without the last part, which every provider adds itself */
export const normalizeEndpoint = endpoint =>
  String(endpoint ?? '')
    .trim()
    .replace('/chat/completions', '');

/**
 * Whether a model can be used, as the server describes it: with hasKey in place of the key.
 * @param {object} [model]
 * @returns {boolean}
 */
export const isModelReady = model =>
  Boolean((model?.modelId || model?.modelName) && model.endpoint && (model.hasKey || !needsKey(model)));

/**
 * The default model of this person, from an answer of GET model-config.
 * @param {{ data: object[], defaultModelConfigId?: string }} answer
 * @returns {object|null} null also when it was deleted or has no key, so that the screens ask for a choice
 */
export const readyDefault = ({ data, defaultModelConfigId }) =>
  data.find(model => model.id === defaultModelConfigId && isModelReady(model)) ?? null;
