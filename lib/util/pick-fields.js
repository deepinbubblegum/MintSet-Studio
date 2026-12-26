/**
 * The part of a request body that may be saved. Everything else is dropped.
 * @param {unknown} body
 * @param {string[]} fields
 * @returns {object} only fields that the body itself has
 */
export function pickFields(body, fields) {
  const source = Object(body);
  return Object.fromEntries(fields.filter(field => Object.hasOwn(source, field)).map(field => [field, source[field]]));
}
