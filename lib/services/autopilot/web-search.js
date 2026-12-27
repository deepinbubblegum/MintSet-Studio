/**
 * Finds pages with SearXNG or Wikipedia, and reads them
 */
import { setTimeout as sleep } from 'node:timers/promises';
import { fetchPublic, htmlToMarkdown, MAX_LETTERS, ROBOT_NAME } from '@/lib/util/web-page';

const SEARCH_TIMEOUT_MS = 30_000;
/** It starts a browser, and waits for the scripts of the page */
const CRAWL_TIMEOUT_MS = 90_000;
/** A shorter page has little to ask about, or needs a browser to show its text */
export const MIN_LETTERS = 500;
const WIKIPEDIA = /^([a-z][a-z-]*)\.(?:m\.)?wikipedia\.org$/;
/** Wikipedia lets a program without a contact ask about ten times in a minute, and then tells how long to wait */
const MAX_WAITS = 5;
const MAX_WAIT_SECONDS = 60;
/** What sites add to an address to see where a visitor comes from */
const TRACKING = /^(utm_\w+|fbclid|gclid)$/;

const wikiAddress = (language, title) =>
  `https://${language}.wikipedia.org/wiki/${encodeURIComponent(title.replaceAll(' ', '_'))}`;

/** The language and the title of an article of Wikipedia, or null */
function wikiArticle(address) {
  const { hostname, pathname } = new URL(address);
  const language = hostname.match(WIKIPEDIA)?.[1];
  if (!language || !pathname.startsWith('/wiki/')) return null;
  try {
    return { language, title: decodeURIComponent(pathname.slice('/wiki/'.length)).replaceAll('_', ' ') };
  } catch {
    return null;
  }
}

/** Asks a server that the person who runs this app set up. Everybody in a project sees the error: not its address */
async function askServer(name, url, { signal, timeout, ...options }) {
  let response;
  try {
    response = await fetch(url, { ...options, signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]) });
  } catch (error) {
    throw new Error(`${name} could not be reached (${error.cause?.code ?? error.name})`);
  }
  return response;
}

/** One spelling for each page, or '' for what is no page on the web */
function tidyAddress(address) {
  if (!URL.canParse(address)) return '';
  const url = new URL(address);
  if (!['http:', 'https:'].includes(url.protocol)) return '';
  url.hash = '';
  for (const name of [...url.searchParams.keys()]) if (TRACKING.test(name)) url.searchParams.delete(name);
  const article = wikiArticle(url.href);
  return article ? wikiAddress(article.language, article.title) : url.href;
}

/**
 * Asks the SearXNG of the project
 * @param {string} server its address, which may be in the own network
 * @param {{ text: string, language: string }} query
 * @param {string[]} sites
 * @param {AbortSignal} signal
 * @returns {Promise<string[]>} addresses. Throws when it cannot search, also when all search engines refuse it
 */
export async function searchSearxng(server, { text, language }, sites, signal) {
  const only = sites.map(site => `site:${site}`).join(' OR ');
  const q = only ? `${text} (${only})` : text;
  const response = await askServer(
    'SearXNG',
    `${server.replace(/\/+$/, '')}/search?${new URLSearchParams({ q, language, format: 'json' })}`,
    { signal, timeout: SEARCH_TIMEOUT_MS }
  );
  if (response.status === 403)
    throw new Error('SearXNG refused to answer in JSON. Add "json" to search.formats in its settings.yml');
  if (!response.ok) throw new Error(`SearXNG answered ${response.status}`);
  const { results = [], unresponsive_engines: silent = [] } = await response.json();
  if (results.length === 0 && silent.length > 0)
    throw new Error(`The search engines did not answer SearXNG: ${silent.map(engine => engine.join(' ')).join(', ')}`);
  return results.map(({ url }) => tidyAddress(url)).filter(Boolean);
}

async function askWikipedia(language, params, signal) {
  const query = new URLSearchParams({ action: 'query', format: 'json', formatversion: 2, ...params });
  for (let waits = 0; ; waits++) {
    try {
      const { text } = await fetchPublic(`https://${language}.wikipedia.org/w/api.php?${query}`, { signal });
      return JSON.parse(text).query ?? {};
    } catch (error) {
      if (error.status !== 429 || waits === MAX_WAITS) throw error;
      const seconds = Number(error.retryAfter ?? 10);
      await sleep(1000 * Math.min(seconds >= 0 ? seconds : 10, MAX_WAIT_SECONDS), null, { signal });
    }
  }
}

/** Asks Wikipedia in the language of the query. See searchSearxng */
export async function searchWikipedia({ text, language }, signal) {
  const { search = [] } = await askWikipedia(language, { list: 'search', srsearch: text, srlimit: 20 }, signal);
  return search.map(({ title }) => wikiAddress(language, title));
}

async function readArticle({ language, title }, signal) {
  const params = { prop: 'extracts', explaintext: 1, redirects: 1, titles: title };
  const page = (await askWikipedia(language, params, signal)).pages?.[0];
  const lines = (page?.extract ?? '')
    .replace(/^(={2,6}) (.+?) \1$/gm, (_, marks, heading) => `${'#'.repeat(marks.length)} ${heading}`)
    .split('\n');
  // The last parts are often lists that are left out here
  while (lines.length > 0 && /^(#.*)?\s*$/.test(lines.at(-1))) lines.pop();
  return { url: wikiAddress(language, page?.title ?? title), title: page?.title ?? title, text: lines.join('\n') };
}

/** Whether a path fits a pattern of a robots.txt, where * is anything and $ the end */
function fits(path, pattern) {
  const isWhole = pattern.endsWith('$');
  const [start, ...parts] = (isWhole ? pattern.slice(0, -1) : pattern).split('*');
  if (!path.startsWith(start)) return false;
  let at = start.length;
  const last = isWhole ? parts.pop() : undefined;
  for (const part of parts) {
    const index = path.indexOf(part, at);
    if (index < 0) return false;
    at = index + part.length;
  }
  if (!isWhole) return true;
  return last === undefined ? path.length === at : path.length - last.length >= at && path.endsWith(last);
}

/**
 * Whether a robots.txt lets this app read a path
 * @param {string} robots
 * @param {string} path with its query
 */
export function mayRead(robots, path) {
  const groups = new Map();
  let agents = [];
  let isNaming = false;
  for (const line of robots.split(/\r?\n/)) {
    const [, name, value] = line.match(/^\s*(user-agent|allow|disallow)\s*:([^#]*)/i) ?? [];
    if (!name) continue;
    const text = value.trim();
    if (name.toLowerCase() === 'user-agent') {
      if (!isNaming) agents = [];
      isNaming = true;
      agents.push(text.toLowerCase());
      if (!groups.has(agents.at(-1))) groups.set(agents.at(-1), []);
    } else {
      isNaming = false;
      if (text) for (const agent of agents) groups.get(agent).push({ isAllowed: /^a/i.test(name), pattern: text });
    }
  }
  const rules = (groups.get(ROBOT_NAME) ?? groups.get('*') ?? []).filter(({ pattern }) => fits(path, pattern));
  // The most exact one counts, and "allow" when there are two
  rules.sort((a, b) => b.pattern.length - a.pattern.length || b.isAllowed - a.isAllowed);
  return rules[0]?.isAllowed ?? true;
}

/** Asks Crawl4AI, which opens the page in a browser. Only for pages that fetchPublic could open: it checks their address */
async function crawl(url, signal) {
  const { CRAWL4AI_URL: server, CRAWL4AI_API_TOKEN: token } = process.env;
  const response = await askServer('Crawl4AI', `${server.replace(/\/+$/, '')}/md`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
    body: JSON.stringify({ url, f: 'fit' }),
    signal,
    timeout: CRAWL_TIMEOUT_MS
  });
  if (!response.ok) throw new Error(`Crawl4AI answered ${response.status}`);
  const { markdown } = await response.json();
  // Without pictures and the addresses of links, as in htmlToMarkdown
  return String(markdown ?? '')
    .slice(0, MAX_LETTERS)
    .replace(/!\[[^[\]]*\]\([^()]*\)/g, '')
    .replace(/\[([^[\]]*)\]\([^()]*\)/g, '$1')
    .trim();
}

/**
 * Reads pages, and asks each site only once for its robots.txt. Crawl4AI, if there is one, reads those without a text
 * @param {AbortSignal} signal
 * @param {(error: Error) => any} onCrawlError
 * @returns {(address: string) => Promise<{ url: string, title: string, text: string }>} throws when a page cannot be read
 */
export function makeReader(signal, onCrawlError) {
  const robots = new Map();
  const askRobots = async origin => {
    try {
      return (await fetchPublic(`${origin}/robots.txt`, { signal })).text;
    } catch (error) {
      // There is none. After any other failure the site has to be left alone
      if (error.status >= 400 && error.status < 500) return '';
      throw error;
    }
  };
  const isAllowed = async ({ origin, pathname, search }) => {
    if (!robots.has(origin)) robots.set(origin, await askRobots(origin));
    return mayRead(robots.get(origin), pathname + search);
  };
  return async address => {
    // Its texts are there to be asked for, without a page around them
    const article = wikiArticle(address);
    if (article) return readArticle(article, signal);
    const { url, type, text } = await fetchPublic(address, { signal, isAllowed });
    if (type === 'application/json') throw new Error('This is no page');
    const page = { url: tidyAddress(url), ...(type === 'text/plain' ? { title: '', text } : htmlToMarkdown(text)) };
    if (page.text.length >= MIN_LETTERS || type === 'text/plain' || !process.env.CRAWL4AI_URL) return page;
    try {
      return { ...page, text: await crawl(url, signal) };
    } catch (error) {
      await onCrawlError(error);
      return page;
    }
  };
}
