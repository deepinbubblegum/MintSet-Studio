/**
 * @param {string} text JSON that the app saved, or nothing
 * @returns {object} {} when it is no JSON
 */
export function parseObject(text) {
  try {
    return Object(JSON.parse(text));
  } catch {
    return {};
  }
}
