import { randomBytes } from 'crypto';
import { once } from 'events';
import http from 'http';
import { buffer } from 'stream/consumers';
import axios from 'axios';
import { TaskStoppedError } from '@/lib/services/task-context';
import { redactText } from '@/lib/util/redact';

/**
 * Lets a library that asks the AI by itself do so without the key: it gets an address on this computer and a
 * token that ends with fn. Every request is checked, then sent on with the real key, only to the endpoint.
 * Throws TaskStoppedError when fn fails after a stop.
 * @param {object} options
 * @param {string} options.endpoint
 * @param {string} options.apiKey
 * @param {() => Promise<void>} options.check throws TaskStoppedError once the work may not go on. Bind it with
 *   AsyncLocalStorage.bind when it needs the context of a task: requests arrive outside of it
 * @param {AbortSignal} options.signal cancels the requests on their way
 * @param {(relay: { baseUrl: string, token: string }) => Promise<any>} fn
 */
export async function withAiRelay({ endpoint, apiKey, check, signal }, fn) {
  const { origin, pathname, search } = new URL(endpoint);
  const root = pathname.replace(/\/+$/, '');
  const token = randomBytes(32).toString('hex');
  const closed = new AbortController();
  let isStopped = false;

  const server = http.createServer(async (req, res) => {
    const reply = (status, text, type = 'application/json') =>
      res.writeHead(status, { 'content-type': type }).end(text);
    const refuse = (status, error) => reply(status, JSON.stringify({ error }));
    // A request can also name a whole address
    if (!req.url.startsWith('/')) return refuse(403, 'Not allowed');
    try {
      const url = new URL(origin + req.url);
      const headers = { ...req.headers };
      for (const name of ['host', 'connection', 'content-length', 'transfer-encoding']) delete headers[name];

      let isKnown = false;
      if (headers.authorization === `Bearer ${token}`) {
        headers.authorization = `Bearer ${apiKey}`;
        isKnown = true;
      }
      if (headers['x-api-key'] === token) {
        headers['x-api-key'] = apiKey;
        isKnown = true;
      }
      if (url.searchParams.get('key') === token) {
        url.search = url.search.replace(token, () => encodeURIComponent(apiKey));
        isKnown = true;
      }
      // URL has resolved every ".." by now
      if (!isKnown || (url.pathname !== root && !url.pathname.startsWith(`${root}/`)))
        return refuse(403, 'Not allowed');

      const data = await buffer(req);
      await check();
      const answer = await axios({
        method: req.method,
        url: url.href,
        headers,
        data,
        signal: AbortSignal.any([signal, closed.signal]),
        // The key goes to the endpoint and nowhere else
        maxRedirects: 0,
        proxy: false,
        maxBodyLength: Infinity,
        responseType: 'text',
        validateStatus: () => true
      });
      await check();
      // In one piece, because the key could be split between two. The library logs what it cannot read
      reply(answer.status, redactText(answer.data, apiKey), answer.headers['content-type']);
    } catch (error) {
      isStopped ||= signal.aborted || error instanceof TaskStoppedError;
      if (isStopped) refuse(409, 'The task has ended');
      else refuse(502, redactText(String(error?.message || error), apiKey));
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    return await fn({ baseUrl: `http://127.0.0.1:${server.address().port}${pathname}${search}`, token });
  } catch (error) {
    throw isStopped ? new TaskStoppedError() : error;
  } finally {
    closed.abort();
    server.close();
    server.closeAllConnections();
  }
}
