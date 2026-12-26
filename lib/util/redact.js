/**
 * A text without the key, also where it is encoded for an address or for JSON.
 * @param {string} text
 * @param {string} [secret] the key or token that must not be seen
 */
export function redactText(text, secret) {
  const key = String(secret ?? '').trim();
  if (!key) return text;
  const forms = new Set([key, encodeURIComponent(key), JSON.stringify(key).slice(1, -1)]);
  return [...forms].reduce((result, form) => result.replaceAll(form, '***'), text);
}

/**
 * An error that can be logged, stored and shown: without the key, and without the request that it came from.
 * @param {unknown} error
 * @param {string} [secret] the key or token that the request was made with
 * @returns {Error}
 */
export function redactError(error, secret) {
  // Its message quotes a part of the answer, which can be a part of the key
  if (error?.name === 'SyntaxError') return new Error('The answer is not valid JSON');
  return new Error(redactText(String(error?.message || error), secret));
}
