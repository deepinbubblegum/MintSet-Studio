import axios from 'axios';

/**
 * Asks a provider which models it has
 * @param {object} options
 * @param {string} options.endpoint without /chat/completions
 * @param {string} options.providerId
 * @param {string} [options.apiKey] only one that belongs to this endpoint
 * @param {AbortSignal} [options.signal]
 * @returns {Promise<{ id: string, pricing?: { completion?: string } }[]>} throws the error of axios
 */
export async function fetchModelList({ endpoint, providerId, apiKey, signal }) {
  const isOllama = providerId === 'ollama';
  let url = endpoint.replace(/\/+$/, '');
  if (isOllama) {
    // Remove possible /v1 or other version suffix
    url = url.replace(/\/v\d+$/, '');
    // Append /api if missing
    if (!url.includes('/api')) url += '/api';
  }
  const headers = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
  const { data } = await axios.get(url + (isOllama ? '/tags' : '/models'), { headers, timeout: 30000, signal });
  // Ollama: { models: [{ name }] }, the others: { data: [{ id }] }
  const list = isOllama ? data.models?.map?.(item => ({ ...item, id: item.name })) : data.data;
  return Array.isArray(list) ? list : [];
}
