const fs = require('fs');
const path = require('path');

/**
 * 设置应用日志系统
 * @param {Object} app Electron app 对象
 * @returns {string} 日志文件路径
 */
function setupLogging(app) {
  const logDir = path.join(app.getPath('userData'), 'logs');
  if (!fs.existsSync(logDir)) {
    fs.mkdirSync(logDir, { recursive: true });
  }

  const logFilePath = path.join(logDir, `app-${new Date().toISOString().slice(0, 10)}.log`);

  // 创建自定义日志函数
  global.appLog = (message, level = 'info') => {
    const timestamp = new Date().toISOString();
    const logEntry = `[${timestamp}] [${level.toUpperCase()}] ${message}\n`;

    // 同时输出到控制台和日志文件
    console.log(message);
    fs.appendFileSync(logFilePath, logEntry);
  };

  // 捕获全局未处理异常并记录
  process.on('uncaughtException', error => {
    global.appLog(`未捕获的异常: ${error.stack || error}`, 'error');
  });

  return logFilePath;
}

/**
 * 清理日志文件
 * @param {Object} app Electron app 对象
 * @returns {Promise<void>}
 */
async function clearLogs(app) {
  const logsDir = path.join(app.getPath('userData'), 'logs');
  if (fs.existsSync(logsDir)) {
    // 读取目录下所有文件
    const files = await fs.promises.readdir(logsDir);
    // 删除所有文件
    for (const file of files) {
      const filePath = path.join(logsDir, file);
      await fs.promises.unlink(filePath);
      global.appLog(`已删除日志文件: ${filePath}`);
    }
  }
}

module.exports = {
  setupLogging,
  clearLogs
};
