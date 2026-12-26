const { randomBytes } = require('crypto');
const { once } = require('events');
const http = require('http');
const net = require('net');
const path = require('path');

/**
 * Sets the values that middleware and routes read from the environment. Must run before Next is
 * loaded. Values from outside are replaced, so nobody can choose the secrets.
 * @param {{ port: number }} options
 */
function prepareEnv({ port }) {
  process.env.PORT = String(port);
  process.env.INTERNAL_AUTH_SECRET = randomBytes(32).toString('hex');
  process.env.SETUP_TOKEN = randomBytes(32).toString('hex');
}

const lastValue = header => header?.split(',').pop().trim();
const plainIp = address => address?.replace(/^::ffff:(?=\d+\.)/i, '');

/**
 * Writes the caller's real address and protocol to `x-client-ip` and `x-client-proto`, over
 * whatever the caller sent. Only the last proxy's entry is trusted, and only with TRUST_PROXY=1.
 * Also drops the one header that lets a caller skip middleware.
 * @param {http.IncomingMessage} req
 */
function stampRequest(req) {
  const trusted = process.env.TRUST_PROXY === '1';
  const ip = trusted && plainIp(lastValue(req.headers['x-forwarded-for']));
  const proto = trusted && lastValue(req.headers['x-forwarded-proto'])?.toLowerCase();

  // The socket has no address once the client is gone
  req.headers['x-client-ip'] = net.isIP(ip) ? ip : (plainIp(req.socket.remoteAddress) ?? '');
  // This server only speaks plain HTTP
  req.headers['x-client-proto'] = proto === 'https' ? 'https' : 'http';
  // Next runs no middleware when this holds the build's preview id, which every copy of a release shares
  delete req.headers['x-prerender-revalidate'];
}

/**
 * Whether 127.0.0.1 leads to this very server. Windows lets another program hold that address
 * while this one listens on the same port, and the app sends its internal secret there.
 */
function ownsLoopback(server) {
  return new Promise(resolve => {
    const acceptedPorts = new Set();
    const probe = net.connect(server.address().port, '127.0.0.1');
    const finish = owned => {
      clearTimeout(timer);
      server.off('connection', onConnection);
      probe.destroy();
      resolve(owned);
    };
    // Only the server that accepted the probe sees its local port, so nothing has to be sent
    const check = () => {
      if (acceptedPorts.has(probe.localPort)) finish(true);
    };
    const onConnection = socket => {
      if (plainIp(socket.remoteAddress) === '127.0.0.1') acceptedPorts.add(socket.remotePort);
      check();
    };
    const timer = setTimeout(finish, 2000, false);
    server.on('connection', onConnection);
    probe.on('connect', check);
    probe.on('error', () => finish(false));
  });
}

function closeServer(server) {
  server.close();
  server.closeAllConnections();
}

/**
 * Listens on the port and makes sure that 127.0.0.1 belongs to this server too.
 * @param {http.Server} server
 * @param {number} port
 * @param {string} [hostname] All interfaces without it
 */
async function listen(server, port, hostname) {
  server.listen(port, hostname);
  await once(server, 'listening');
  if (await ownsLoopback(server)) return;
  const address = `127.0.0.1:${server.address().port}`;
  closeServer(server);
  throw Object.assign(new Error(`Port in use: ${address} does not lead to this server`), { code: 'EADDRINUSE' });
}

/**
 * Runs once the app answers: creates the first admin from the environment or hands out the setup
 * token, but only while no account exists. Throws when the environment's admin is refused.
 */
async function openAccounts(port, onSetupToken) {
  const post = (path, body) =>
    fetch(`http://127.0.0.1:${port}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-internal-secret': process.env.INTERNAL_AUTH_SECRET },
      body: JSON.stringify(body),
      redirect: 'manual'
    });

  const check = await post('/api/internal/auth-check', { path: '/', starting: true });
  if (!check.ok) throw new Error(`Could not read the accounts: the app answered ${check.status}`);
  if ((await check.json()).status !== 'setup') return;

  const { ADMIN_USERNAME: username, ADMIN_PASSWORD: password, SETUP_TOKEN: token } = process.env;
  if (!username && !password) {
    onSetupToken(token);
    return;
  }
  const created = await post('/api/auth/setup', { token, username, password });
  if (created.ok) return;
  const { error } = await created.json().catch(() => ({}));
  throw new Error(`ADMIN_USERNAME and ADMIN_PASSWORD were refused: ${error ?? created.status}`);
}

function printSetupToken(token) {
  console.log(`There is no account yet. Open the app and enter this setup token: ${token}`);
}

// The stack only: other fields of an error may hold request headers
function logFailure(req, error) {
  console.error(`Failed to handle ${req.method} ${req.url}: ${error?.stack ?? error}`);
}

/**
 * Starts the app. Resolves once it is listening and ready, rejects if that or the first admin's creation fails.
 * @param {{ dev: boolean, port: number, hostname?: string, dir?: string, onSetupToken?: (token: string) => void }} options
 *   All interfaces without `hostname`. `onSetupToken` is called while no account exists; it prints by default
 * @returns {Promise<http.Server>}
 */
async function startServer({
  dev,
  port,
  hostname,
  dir = path.join(__dirname, '../..'),
  onSetupToken = printSetupToken
}) {
  const server = http.createServer();
  let app;
  let handle;
  let settle;
  const ready = new Promise((resolve, reject) => (settle = { resolve, reject }));
  // The caller gets this error from startServer
  ready.catch(() => {});

  // Callers that arrive before Next is ready wait for it
  server.on('request', async (req, res) => {
    stampRequest(req);
    try {
      await ready;
      await handle(req, res);
    } catch (error) {
      logFailure(req, error);
      if (res.headersSent) return res.destroy();
      res.statusCode = 500;
      res.end('Internal Server Error');
    }
  });
  // Next's handler can be made to connect to other addresses, without a login (CVE-2026-44578). Without a listener,
  // Node treats an upgrade like any other request, and only hot reload needs one
  if (dev)
    server.on('upgrade', async (req, socket, head) => {
      // Node leaves an upgraded socket without an error listener
      socket.on('error', () => {});
      if (!req.url.startsWith('/_next/webpack-hmr')) return socket.end();
      stampRequest(req);
      try {
        await ready;
        await app.upgradeHandler(req, socket, head);
      } catch (error) {
        logFailure(req, error);
        socket.destroy();
      }
    });

  try {
    // Listen first: on a busy port, loading Next would already have cleared the running app's .next
    await listen(server, port, hostname);
    // Port 0 means any free port
    port = server.address().port;

    prepareEnv({ port });
    process.env.NODE_ENV = dev ? 'development' : 'production';
    // As `next start` does; without it Next builds its own address from the caller's Host header
    process.env.__NEXT_PRIVATE_ORIGIN = `http://localhost:${port}`;

    app = require('next')({ dev, dir, port, hostname });
    // Next would add its own upgrade listener on the first request, also in production
    app.didWebSocketSetup = true;
    handle = app.getRequestHandler();
    await app.prepare();
    // Not a public method: a Next upgrade may rename it
    if (dev && typeof app.upgradeHandler !== 'function') throw new Error('This Next version has no upgradeHandler');
    settle.resolve();
    await openAccounts(port, onSetupToken);
  } catch (error) {
    settle.reject(error);
    closeServer(server);
    throw error;
  }
  return server;
}

module.exports = { closeServer, listen, prepareEnv, stampRequest, startServer };
