/**
 * Reads pages of the public internet. Their addresses come from strangers, so none may lead into the own network.
 */
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { pipeline } from 'node:stream';
import vm from 'node:vm';
import zlib from 'node:zlib';
import TurndownService from 'turndown';

/** After unpacking */
export const MAX_BYTES = 2_000_000;
const TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;
const TYPES = ['text/html', 'application/xhtml+xml', 'text/plain', 'application/json'];
/** Not like a browser: Wikipedia forbids that */
const USER_AGENT = 'DatasetAutopilot/1.0';
/** The name that a robots.txt can use for this app */
export const ROBOT_NAME = 'datasetautopilot';

const notPublic = new net.BlockList();
for (const [network, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3]
])
  notPublic.addSubnet(network, bits);
// Those inside 2000::/3 that stand for something else, such as an address of version 4
for (const [network, bits] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20]
])
  notPublic.addSubnet(network, bits, 'ipv6');
const internet6 = new net.BlockList();
internet6.addSubnet('2000::', 3, 'ipv6');

/** @param {string} address an IP address */
export function isPublicAddress(address) {
  const version = net.isIP(address);
  if (version === 4) return !notPublic.check(address);
  return version === 6 && internet6.check(address, 'ipv6') && !notPublic.check(address, 'ipv6');
}

const refuseHost = host => new Error(`${host} is not on the public internet`);

/** Checks the addresses that the connection then uses, so that a name cannot lead to another one in between */
function lookup(host, options, callback) {
  dns.lookup(host, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error);
    if (addresses.length === 0 || !addresses.every(({ address }) => isPublicAddress(address)))
      return callback(refuseHost(host));
    if (options.all) return callback(null, addresses);
    callback(null, addresses[0].address, addresses[0].family);
  });
}

function open(url, signal) {
  const host = url.hostname.replace(/^\[|\]$/g, '');
  // There is no lookup for a number
  if (net.isIP(host) && !isPublicAddress(host)) throw refuseHost(host);
  return new Promise((resolve, reject) => {
    const options = {
      lookup,
      signal,
      agent: false,
      headers: { 'user-agent': USER_AGENT, accept: 'text/html,text/plain;q=0.9', 'accept-encoding': 'gzip, br' }
    };
    (url.protocol === 'https:' ? https : http).request(url, options).on('response', resolve).on('error', reject).end();
  });
}

async function readBody(response) {
  const unpack = { gzip: zlib.createGunzip, br: zlib.createBrotliDecompress, deflate: zlib.createInflate }[
    response.headers['content-encoding']
  ];
  // Its errors arrive in the loop below
  const stream = unpack ? pipeline(response, unpack(), () => {}) : response;
  const parts = [];
  let size = 0;
  for await (const part of stream) {
    size += part.length;
    if (size > MAX_BYTES) throw new Error('The page is too large');
    parts.push(part);
  }
  return Buffer.concat(parts);
}

function decode(bytes, contentType) {
  const start = bytes.subarray(0, 2048).toString('latin1');
  const name = (contentType.match(/charset=["']?([\w-]+)/i) ?? start.match(/<meta[^>]+charset=["']?([\w-]+)/i))?.[1];
  try {
    return new TextDecoder(name).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

/**
 * Reads a page or text of the public internet
 * @param {string} address
 * @param {object} [options]
 * @param {(url: URL) => Promise<boolean>} [options.isAllowed] asked for the address, and for each that it redirects to
 * @param {AbortSignal} [options.signal]
 * @param {number} [options.timeout] in ms, for everything together
 * @returns {Promise<{ url: string, type: string, text: string }>} url is where it was in the end. Throws when it cannot
 *   be read, with the status of the answer if there was one
 */
export async function fetchPublic(address, { isAllowed, signal, timeout = TIMEOUT_MS } = {}) {
  const signals = AbortSignal.any([AbortSignal.timeout(timeout), signal].filter(Boolean));
  let url = address;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    if (!URL.canParse(url)) throw new Error('This address is not allowed');
    url = new URL(url);
    url.hash = '';
    // An empty port is the usual one
    if (!['http:', 'https:'].includes(url.protocol) || url.port || url.username || url.password)
      throw new Error('This address is not allowed');
    if (isAllowed && !(await isAllowed(url))) throw new Error('The site does not want programs to read this page');

    const response = await open(url, signals);
    try {
      const { statusCode: status, headers } = response;
      if (status >= 300 && status < 400 && headers.location) {
        url = URL.canParse(headers.location, url) ? new URL(headers.location, url).href : '';
        continue;
      }
      if (status !== 200) {
        const details = { status, retryAfter: headers['retry-after'] };
        throw Object.assign(new Error(`The site answered ${status}`), details);
      }
      const contentType = headers['content-type'] ?? '';
      const type = contentType.split(';')[0].trim().toLowerCase();
      if (!TYPES.includes(type)) throw new Error(`This is ${type || 'of an unknown kind'}, not a page`);
      return { url: url.href, type, text: decode(await readBody(response), contentType) };
    } finally {
      response.destroy();
    }
  }
  throw new Error('There are too many redirects');
}

const NOISE = new Set(
  (
    'TITLE SCRIPT STYLE NOSCRIPT TEMPLATE NAV HEADER FOOTER ASIDE BUTTON INPUT SELECT TEXTAREA ' +
    'IMG PICTURE SVG IFRAME VIDEO AUDIO CANVAS OBJECT'
  ).split(' ')
);
const NOISE_ROLES = ['navigation', 'banner', 'contentinfo', 'complementary', 'search', 'dialog'];
/** A shorter main part than this is not where the text is */
const MIN_MAIN = 500;
/** Turning a page into text keeps the whole app waiting. This many letters, without scripts, take about half a second */
export const MAX_LETTERS = 500_000;
/** For pages that were made to take long */
const MAX_WORK_MS = 2000;

const oneLine = text => text.replace(/\s+/g, ' ').trim();

/** Whether a list only leads to other pages */
const isListOfLinks = node => {
  if (!['UL', 'OL'].includes(node.nodeName)) return false;
  const links = Array.from(node.getElementsByTagName('a'));
  const linked = links.reduce((sum, link) => sum + oneLine(link.textContent).length, 0);
  return links.length > 1 && linked > oneLine(node.textContent).length * 0.8;
};

/**
 * The text of a page as Markdown, without menus, pictures and the addresses of links
 * @param {string} html
 * @returns {{ title: string, text: string }} throws when the page is too large
 */
export function htmlToMarkdown(html) {
  // Only this can end work that does not wait for anything
  return vm.runInNewContext('convert()', { convert: () => convert(html) }, { timeout: MAX_WORK_MS });
}

function convert(page) {
  const html = page.replace(/<!--[\s\S]*?-->|<(script|style|svg|noscript)\b[\s\S]*?<\/\1\s*>/gi, '');
  if (html.length > MAX_LETTERS) throw new Error('The page is too large');
  let main = '';
  const service = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' });
  // It would put a backslash before each "_" and "1."
  service.escape = text => text;
  service.addRule('main', {
    filter: ['main', 'article'],
    replacement: content => {
      if (content.trim().length > main.length) main = content.trim();
      return `\n\n${content}\n\n`;
    }
  });
  service.addRule('link', { filter: 'a', replacement: content => content });
  service.addRule('cell', { filter: ['td', 'th'], replacement: content => ` ${oneLine(content)} |` });
  service.addRule('row', { filter: 'tr', replacement: content => `\n|${content}` });
  // The last rule comes first
  service.addRule('noise', {
    filter: node =>
      NOISE.has(node.nodeName.toUpperCase()) ||
      NOISE_ROLES.includes(node.getAttribute('role')) ||
      node.hasAttribute('hidden') ||
      node.getAttribute('aria-hidden') === 'true' ||
      isListOfLinks(node),
    replacement: () => ''
  });
  const all = service.turndown(html).trim();
  const title = html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] ?? '';
  return {
    title: oneLine(new TurndownService().turndown(`<p>${title}</p>`)),
    text: (main.length >= MIN_MAIN ? main : all)
      .replace(/[ \t]+$/gm, '')
      .replace(/^ *-$/gm, '')
      .replace(/\n{3,}/g, '\n\n')
  };
}
