const http = require('http');
const path = require('path');
const fs = require('fs');
const { dialog } = require('electron');
const { closeServer, listen, startServer } = require('./launcher.cjs');

function formatError(error) {
  const parts = [];
  const name = error && error.name ? error.name : 'Error';
  const message = error && error.message ? error.message : String(error);

  parts.push(`${name}: ${message}`);

  if (error && error.stack) {
    parts.push(error.stack);
  }

  if (error && error.cause) {
    parts.push(`Cause: ${formatLogArg(error.cause)}`);
  }

  return parts.join('\n');
}

function formatLogArg(arg) {
  if (arg instanceof Error) {
    return formatError(arg);
  }

  if (typeof arg === 'object' && arg !== null) {
    try {
      return JSON.stringify(arg, null, 2);
    } catch (error) {
      return `[Unserializable Object: ${error.message}]`;
    }
  }

  return String(arg);
}

/**
 * The text for the log file, without this run's secrets: Electron itself prints the whole address,
 * setup token included, when a page fails to load.
 */
function formatLogMessage(args) {
  const { SETUP_TOKEN, INTERNAL_AUTH_SECRET } = process.env;
  return [SETUP_TOKEN, INTERNAL_AUTH_SECRET]
    .filter(Boolean)
    .reduce((text, secret) => text.replaceAll(secret, '[hidden]'), args.map(formatLogArg).join(' '));
}

/**
 * 检查端口是否被占用
 * @param {number} port 端口号
 * @returns {Promise<boolean>} 端口是否被占用
 */
async function checkPort(port) {
  const server = http.createServer();
  try {
    await listen(server, port);
  } catch (error) {
    return true; // 端口被占用
  }
  closeServer(server);
  return false; // 端口未被占用
}

let started = false;

/** Whether this app started the server that its window shows; otherwise that server has another database. */
const startedServer = () => started;

/**
 * Finds the Easy Dataset that already runs on the port, such as the dev server of `npm run electron-dev`.
 * When something else answers there, shows an error and closes the app.
 * @param {number} port
 * @param {Object} app Electron app 对象
 * @param {number} [timeout] milliseconds; a dev server may have to compile its answer first
 * @returns {Promise<string>} its address, or "" when there is none
 */
async function attachToServer(port, app, timeout = 30000) {
  const url = `http://localhost:${port}`;
  try {
    const response = await fetch(`${url}/api/auth/me`, { redirect: 'manual', signal: AbortSignal.timeout(timeout) });
    // Only Easy Dataset answers a visitor without a session in these words
    if (response.status === 401 && (await response.json()).error === 'Not logged in') return url;
  } catch {
    // No answer, or no JSON
  }
  dialog.showErrorBox(
    'Easy Dataset could not start',
    `Port ${port} does not lead to Easy Dataset. Another program, or an older version of Easy Dataset, may be using it. Close that program, then open Easy Dataset again.`
  );
  app.quit();
  return '';
}

/**
 * 启动 Next.js 服务
 * @param {number} port 端口号
 * @param {Object} app Electron app 对象
 * @returns {Promise<string>} 服务URL
 */
async function startNextServer(port, app) {
  console.log(`Easy Dataset 客户端启动中，当前版本: ${require('../util').getAppVersion()}`);

  // 设置日志文件路径
  const logDir = path.join(app.getPath('userData'), 'logs');
  if (!fs.existsSync(logDir)) {
    fs.mkdirSync(logDir, { recursive: true });
  }
  const logFile = path.join(logDir, `nextjs-${new Date().toISOString().replace(/:/g, '-')}.log`);
  const logStream = fs.createWriteStream(logFile, { flags: 'a' });

  // 重定向 console.log 和 console.error
  const originalConsoleLog = console.log;
  const originalConsoleError = console.error;

  console.log = function () {
    const args = Array.from(arguments);
    const logMessage = formatLogMessage(args);

    logStream.write(`[${new Date().toISOString()}] [LOG] ${logMessage}\n`);
    originalConsoleLog.apply(console, args);
  };

  console.error = function () {
    const args = Array.from(arguments);
    const logMessage = formatLogMessage(args);

    logStream.write(`[${new Date().toISOString()}] [ERROR] ${logMessage}\n`);
    originalConsoleError.apply(console, args);
  };

  // 检查端口是否被占用
  const isPortBusy = await checkPort(port);
  if (isPortBusy) {
    console.log(`端口 ${port} 已被占用，尝试直接连接...`);
    return attachToServer(port, app);
  }

  console.log(`启动 Next.js 服务，端口: ${port}`);

  try {
    let setupToken;
    // console.log goes to the log file, where the token must not be
    const server = await startServer({ dev: false, port, onSetupToken: token => (setupToken = token) });
    started = true;

    // 记录请求日志
    server.prependListener('request', req => console.log(`[Request] ${req.method} ${req.url}`));

    console.log('服务已启动，正在打开应用...');
    // Browsers do not send the part after "#"
    return `http://localhost:${port}${setupToken ? `/setup#token=${setupToken}` : ''}`;
  } catch (error) {
    console.error('启动服务失败:', error);
    dialog.showErrorBox('启动失败', `无法启动 Next.js 服务: ${error.message}`);
    app.quit();
    return '';
  }
}

module.exports = {
  attachToServer,
  checkPort,
  startNextServer,
  startedServer
};
