import http from 'http';
import https from 'https';
import axios from 'axios';
import AdmZip from 'adm-zip';
import { projectFile } from '@/lib/util/project-file';
import { getUserTokens } from '@/lib/services/model-access';
import { assertActive, currentSignal, TaskStoppedError } from '@/lib/services/task-context';
import { redactError } from '@/lib/util/redact';
import fs from 'fs';
import path from 'path';
import { pipeline } from 'stream';
import { setTimeout as sleep } from 'timers/promises';

// 常量定义
const MINERU_API_BASE = 'https://mineru.net/api/v4';
const POLL_INTERVAL = 3000; // 3秒
const MAX_WAIT = 60 * 60 * 1000; // 进度一小时没有变化则放弃，大文件只要有进展就继续等待
const MAX_SILENCE = 5 * 60 * 1000; // 连接五分钟没有任何数据则放弃
const PROCESSING_STATES = {
  DONE: 'done',
  FAILED: 'failed'
};

export async function minerUProcessing(projectId, fileName, options = {}) {
  console.log('executing pdf mineru conversion strategy......');
  let key;
  try {
    const { updateTask, task, message } = options;

    let taskCompletedCount = task.completedCount;

    const filePath = await projectFile(projectId, 'files', fileName);

    key = (await getUserTokens({ projectId, userId: task.userId })).minerUToken;
    if (!key) {
      throw new Error('token configuration not found, please check if mineru token is configured in task settings');
    }

    // 准备请求选项
    const requestOptions = JSON.stringify({
      enable_formula: true,
      layout_model: 'doclayout_yolo',
      enable_table: true,
      files: [{ name: fileName, is_ocr: true, data_id: 'abcd' }]
    });

    // 1. 获取文件上传地址
    await assertActive();
    console.log('mineru getting file upload url...');
    const urlResponse = await makeHttpRequest(`${MINERU_API_BASE}/file-urls/batch`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(requestOptions),
        Authorization: `Bearer ${key}`
      },
      body: requestOptions
    });

    if (urlResponse.code !== 0 || !urlResponse.data?.file_urls?.[0]) {
      throw new Error('failed to get file upload url: ' + JSON.stringify(urlResponse));
    }

    //上传文件后会自动执行任务
    let batchId = null;
    let uploadUrl = null;
    console.log('mineru executing file upload task...');
    if (urlResponse.code == 0) {
      //上传文件地址
      uploadUrl = urlResponse.data?.file_urls?.[0];
      //此次任务id
      batchId = urlResponse.data?.batch_id;
    }

    // 2. 上传文件
    await assertActive();
    await uploadFile(filePath, uploadUrl);
    console.log('mineru file upload completed!');

    // 3. 轮询查询转换状态
    console.log('mineru starting to check task progress...');
    let currentPage = 0;
    let totalPage = 0;
    let lastProgress;
    let changedAt;
    while (true) {
      try {
        await assertActive();
        //查询任务进度API
        const resultResponse = await makeHttpRequest(`${MINERU_API_BASE}/extract-results/batch/${batchId}`, {
          method: 'GET',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${key}`
          }
        });

        // 任务状态
        const currentState = resultResponse.data?.extract_result?.[0]?.state;
        const extract_progress = resultResponse.data?.extract_result?.[0]?.extract_progress;

        if (extract_progress) {
          // 任务进度
          currentPage = extract_progress.extracted_pages;
          // 总页数
          totalPage = extract_progress.total_pages;
        } else {
          currentPage = totalPage;
        }
        message.current.processedPage = currentPage;
        message.stepInfo = `processing ${fileName} ${currentPage}/${totalPage} pages progress: ${(currentPage / totalPage) * 100}%`;

        //更新任务状态
        await updateTask(task.id, {
          completedCount: currentPage + taskCompletedCount,
          detail: JSON.stringify(message)
        });

        console.log(`mineru ${fileName} current progress: ${currentPage}/${totalPage}, status: ${currentState}`);

        //解析成功结束回写状态定时器
        if (resultResponse.code === 0 && currentState === PROCESSING_STATES.DONE) {
          const zipUrl = resultResponse.data.extract_result[0].full_zip_url;
          const savePath = await projectFile(projectId, 'files', fileName.replace(/\.[^.]+$/, '.md'));
          await downloadAndExtractZip(zipUrl, savePath);
          break;
        }
        // 检查是否失败
        if (resultResponse.code !== 0 || currentState === PROCESSING_STATES.FAILED) {
          throw new Error(`task processing failed: ${JSON.stringify(resultResponse)}`);
        }

        const progress = `${currentState} ${currentPage}`;
        if (progress !== lastProgress) {
          lastProgress = progress;
          changedAt = Date.now();
        } else if (Date.now() - changedAt > MAX_WAIT) {
          throw new Error(`MinerU made no progress for an hour (state: ${currentState}, page: ${currentPage})`);
        }

        // 等待下次轮询
        await sleep(POLL_INTERVAL, undefined, { signal: currentSignal() });
      } catch (error) {
        throw error;
      }
    }
    console.log('mineru pdf conversion completed!');
    return { success: true };
  } catch (error) {
    if (currentSignal().aborted) throw new TaskStoppedError();
    const safeError = redactError(error, key);
    console.error('mineru api call error:', safeError.message);
    throw safeError;
  }
}

/**
 * 发送 HTTP 请求
 */
async function makeHttpRequest(url, options) {
  return new Promise((resolve, reject) => {
    const isHttps = url.startsWith('https');
    const client = isHttps ? https : http;

    const urlObj = new URL(url);
    const requestOptions = {
      hostname: urlObj.hostname,
      port: urlObj.port || (isHttps ? 443 : 80),
      path: `${urlObj.pathname}${urlObj.search}`,
      method: options.method,
      headers: options.headers,
      signal: currentSignal()
    };

    const req = client.request(requestOptions, res => {
      let data = '';

      res.on('data', chunk => {
        data += chunk;
      });

      // A connection that breaks in the middle of the answer has no end
      res.on('error', reject);
      res.on('end', () => {
        try {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve(JSON.parse(data));
          } else {
            reject(new Error(`request failed, status code: ${res.statusCode}, response: ${data}`));
          }
        } catch (error) {
          reject(new Error('failed to parse response'));
        }
      });
    });

    req.on('error', error => {
      reject(error);
    });
    req.setTimeout(MAX_SILENCE, () => req.destroy(new Error('MinerU does not answer')));

    if (options.body) {
      req.write(options.body);
    }

    req.end();
  });
}

/**
 * 上传文件至MinerU指定地址
 */
async function uploadFile(filePath, uploadUrl) {
  return new Promise((resolve, reject) => {
    const isHttps = uploadUrl.startsWith('https');
    const url = new URL(uploadUrl);
    const client = url.protocol === 'https:' ? https : http;
    const fileStream = fs.createReadStream(filePath);
    const options = {
      hostname: url.hostname,
      port: url.port || (isHttps ? 443 : 80),
      path: `${url.pathname}${url.search}`,
      method: 'PUT',
      signal: currentSignal()
    };

    const req = client.request(options, res => {
      let responseData = '';

      res.on('data', chunk => {
        responseData += chunk;
      });

      // A connection that breaks in the middle of the answer has no end
      res.on('error', reject);
      res.on('end', () => {
        if (res.statusCode === 200) {
          resolve(responseData);
        } else {
          reject(new Error(`Upload failed with status ${res.statusCode}: ${responseData}`));
        }
      });
    });

    // The pipeline is over once the file is sent, and the answer comes later
    req.on('error', reject);
    req.setTimeout(MAX_SILENCE, () => req.destroy(new Error('MinerU does not answer')));
    pipeline(fileStream, req, error => {
      if (error) reject(error);
    });
  });
}

/**
 * 获取任务执行完成后的压缩包，仅解压md文件
 */
async function downloadAndExtractZip(zipUrl, outputPath) {
  // 创建目标目录
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });

  // 下载 ZIP 文件到内存
  const { data: zipBuffer } = await axios.get(zipUrl, {
    responseType: 'arraybuffer',
    timeout: 5 * 60 * 1000,
    signal: currentSignal()
  });
  await assertActive();

  // 解压到目标目录
  const zip = new AdmZip(zipBuffer);
  const zipEntries = zip.getEntries();
  zipEntries.forEach(entry => {
    if (entry.entryName.toLowerCase().endsWith('.md')) {
      // 获取文件内容为 Buffer
      const content = zip.readFile(entry);
      // 尝试用 UTF-8 解码，如果失败则尝试其他编码
      const text = content.toString('utf8');
      // 写入文件，确保使用 UTF-8 编码
      fs.writeFileSync(outputPath, text, { encoding: 'utf8' });
      console.log(`extracted to directory: ${outputPath}`);
    }
  });
}

export default {
  minerUProcessing
};
