/**
 * An error that can be logged, stored and shown: without the key, and without the request that it came from.
 * @param {unknown} error
 * @param {string} [secret] the key or token that the request was made with
 * @returns {Error}
 */
export function redactError(error, secret) {
  const key = String(secret ?? '').trim();
  // Its message quotes a part of the answer, which can be a part of the key
  if (error?.name === 'SyntaxError') return new Error('The answer is not valid JSON');
  let message = String(error?.message || error);
  if (key)
    for (const form of new Set([key, encodeURIComponent(key), JSON.stringify(key).slice(1, -1)]))
      message = message.replaceAll(form, '***');
  return new Error(message);
}
