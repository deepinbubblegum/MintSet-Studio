// Runs in the browser: no Node modules, no database

/**
 * What an answer means for the person who is using the page.
 * @param {{ status: number, url?: string }} answer
 * @param {{ href: string, origin: string, pathname: string, search: string }} location the page they are on
 * @returns {string|null} the login page's address when their session has ended, otherwise null
 */
export function loginTarget({ status, url }, { href, origin, pathname, search }) {
  if (status !== 401 || pathname === '/login' || pathname === '/setup') return null;
  const asked = new URL(url || '', href);
  // The login route's own 401 means a wrong password
  if (asked.origin !== origin || !asked.pathname.startsWith('/api/') || asked.pathname === '/api/auth/login')
    return null;
  return `/login?redirect=${encodeURIComponent(pathname + search)}`;
}

/**
 * Whether an answer can mean that the project on the screen is gone. A missing item in it gives a 404 too.
 * @returns {string|null} the project to ask for, or null
 */
function projectInDoubt({ status, url }, { href, origin, pathname }) {
  if (status !== 404) return null;
  const asked = new URL(url || '', href);
  const projectId = pathname.match(/^\/projects\/([^/]+)/)?.[1];
  const isInProject = `${asked.pathname}/`.startsWith(`/api/projects/${projectId}/`);
  return projectId && asked.origin === origin && isInProject ? projectId : null;
}

/**
 * Opens the login page once an answer to fetch or axios says that the session has ended. Callers
 * still get that answer, so nothing takes a refused save for a successful one.
 * @param {Window} window
 * @param {import('axios').AxiosInstance} axios
 * @param {(error: string) => string|undefined} [explain] the text to show in place of an error of the app
 * @param {() => void} [onProjectLost] called when the project on the screen was deleted or is no longer shared
 * @returns {() => void} stops watching
 */
export function watchSession(window, axios, explain = () => undefined, onProjectLost = () => {}) {
  const originalFetch = window.fetch;
  let askingFor = null;
  const checkProject = async answer => {
    const projectId = projectInDoubt(answer, window.location);
    if (!projectId || askingFor === projectId) return;
    askingFor = projectId;
    try {
      const project = await originalFetch.call(window, `/api/projects/${projectId}`);
      if (projectInDoubt(project, window.location) === projectId) onProjectLost();
    } catch {
      // Without an answer nothing is known; the next 404 asks again
    } finally {
      askingFor = null;
    }
  };

  let leaving = false;
  const check = answer => {
    checkProject(answer);
    const target = leaving ? null : loginTarget(answer, window.location);
    if (!target) return;
    leaving = true;
    window.location.replace(target);
  };

  const watchedFetch = async (...args) => {
    const response = await originalFetch.apply(window, args);
    check(response);
    if (response.status !== 400) return response;
    const body = await response
      .clone()
      .json()
      .catch(() => null);
    const text = explain(body?.error);
    if (!text) return response;
    return new Response(JSON.stringify({ ...body, error: text, message: text }), {
      status: 400,
      headers: { 'Content-Type': 'application/json' }
    });
  };
  window.fetch = watchedFetch;

  const interceptor = axios.interceptors.response.use(undefined, error => {
    if (error.response) check({ status: error.response.status, url: error.request?.responseURL });
    const text = explain(error.response?.data?.error);
    if (text) {
      error.message = text;
      Object.assign(error.response.data, { error: text, message: text });
    }
    return Promise.reject(error);
  });

  // The browser's "back" can bring up a page as it was, with the data of whoever was logged in then
  const onPageShow = event => {
    if (event.persisted) window.location.reload();
  };
  window.addEventListener('pageshow', onPageShow);

  return () => {
    if (window.fetch === watchedFetch) window.fetch = originalFetch;
    axios.interceptors.response.eject(interceptor);
    window.removeEventListener('pageshow', onPageShow);
  };
}

/**
 * @param {string} method
 * @param {string} url
 * @param {object} [body]
 * @returns {Promise<{ status: number, data: any }>} status 0 when no answer came, data null when it is not JSON
 */
export async function sendJson(method, url, body) {
  try {
    const response = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    return { status: response.status, data: await response.json().catch(() => null) };
  } catch {
    return { status: 0, data: null };
  }
}

/**
 * @param {'login'|'logout'|'password'|'setup'} action
 * @param {object} [body]
 * @returns {Promise<number>} the status of the answer, 0 when none came
 */
export const postAuth = async (action, body = {}) => (await sendJson('POST', `/api/auth/${action}`, body)).status;
