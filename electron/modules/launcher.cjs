const { randomBytes } = require('crypto');
const { once } = require('events');
const http = require('http');
const { isIP } = require('net');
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
 * @param {http.IncomingMessage} req
 */
function stampRequest(req) {
  const trusted = process.env.TRUST_PROXY === '1';
  const ip = trusted && plainIp(lastValue(req.headers['x-forwarded-for']));
  const proto = trusted && lastValue(req.headers['x-forwarded-proto'])?.toLowerCase();

  // The socket has no address once the client is gone
  req.headers['x-client-ip'] = isIP(ip) ? ip : (plainIp(req.socket.remoteAddress) ?? '');
  // This server only speaks plain HTTP
  req.headers['x-client-proto'] = proto === 'https' ? 'https' : 'http';
}

/**
 * Starts the app. Resolves once it is listening and ready, rejects if either fails.
 * @param {{ dev: boolean, port: number, hostname?: string, dir?: string }} options All interfaces without `hostname`
 * @returns {Promise<http.Server>}
 */
async function startServer({ dev, port, hostname, dir = path.join(__dirname, '../..') }) {
  // Listen first: on a busy port, loading Next would already have cleared the running app's .next
  const server = http.createServer().listen(port, hostname);
  await once(server, 'listening');
  // Port 0 means any free port
  port = server.address().port;

  prepareEnv({ port });
  process.env.NODE_ENV = dev ? 'development' : 'production';
  // As `next start` does; without it Next builds its own address from the caller's Host header
  process.env.__NEXT_PRIVATE_ORIGIN = `http://localhost:${port}`;

  try {
    const app = require('next')({ dev, dir, port, hostname });
    // Next would add its own upgrade listener on the first request and handle each socket twice
    app.didWebSocketSetup = true;
    const handle = app.getRequestHandler();
    const ready = app.prepare();

    // Callers that arrive before Next is ready wait for it
    server.on('request', (req, res) => {
      stampRequest(req);
      ready.then(
        () => handle(req, res),
        () => res.destroy()
      );
    });
    server.on('upgrade', (req, socket, head) => {
      stampRequest(req);
      // Node leaves an upgraded socket without an error listener
      socket.on('error', () => {});
      ready.then(
        () => app.upgradeHandler(req, socket, head),
        () => socket.destroy()
      );
    });

    await ready;
  } catch (error) {
    server.close();
    server.closeAllConnections();
    throw error;
  }
  return server;
}

module.exports = { prepareEnv, stampRequest, startServer };
