// Also runs in the browser: no Node modules, no database

/**
 * @param {unknown} value
 * @returns {string|null} the stored form of the username, or null when it is not allowed
 */
export function normalizeUsername(value) {
  if (typeof value !== 'string') return null;
  const username = value.trim().toLowerCase();
  return /^[a-z0-9][a-z0-9._-]{2,31}$/.test(username) ? username : null;
}

/** 8 to 128 characters, spaces included. */
export function isValidPassword(value) {
  return typeof value === 'string' && value.length >= 8 && value.length <= 128;
}

/**
 * Where to go after logging in.
 * @param {unknown} value
 * @returns {string} value when it is a path inside this app, otherwise "/"
 */
export function safeRedirect(value) {
  // Browsers read "\" as "/" and drop tabs and newlines, either of which can turn a path into "//host"
  if (typeof value !== 'string' || !/^\/(?!\/)/.test(value) || /[\\\u0000-\u001f\u007f-\u009f]/.test(value)) return '/';
  const base = 'http://app.invalid';
  const url = new URL(value, base);
  // "/.//host" keeps the origin but its path normalizes to "//host"
  return url.origin === base && !url.pathname.startsWith('//') ? value : '/';
}
