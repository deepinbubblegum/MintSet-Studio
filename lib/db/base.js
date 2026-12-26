import fs from 'fs';
import path from 'path';

// 获取适合的数据存储目录
function getDbDirectory() {
  return path.join(process.cwd(), 'local-db');
}

let PROJECT_ROOT = '';

// 获取项目根目录
export async function getProjectRoot() {
  if (!PROJECT_ROOT) {
    PROJECT_ROOT = getDbDirectory();
  }
  return PROJECT_ROOT;
}

export async function getProjectPath(projectId) {
  // 项目 ID 由 nanoid 生成；拒绝 "."、".." 和路径分隔符，避免越出数据目录
  if (typeof projectId !== 'string' || !/^[\w-]+$/.test(projectId)) {
    throw new Error('Invalid project ID');
  }
  const projectRoot = await getProjectRoot();
  return path.join(projectRoot, projectId);
}

// 读取JSON文件
export async function readJsonFile(filePath) {
  try {
    await fs.promises.access(filePath);
    const data = await fs.promises.readFile(filePath, 'utf8');
    return JSON.parse(data);
  } catch (error) {
    return null;
  }
}

// 写入JSON文件
export async function writeJsonFile(filePath, data) {
  // 使用临时文件策略，避免写入中断导致文件损坏
  const tempFilePath = `${filePath}_${Date.now()}.tmp`;
  try {
    // 序列化为JSON字符串
    const jsonString = JSON.stringify(data, null, 2);
    // 先写入临时文件
    await fs.promises.writeFile(tempFilePath, jsonString, 'utf8');

    // 从临时文件读取内容并验证
    try {
      const writtenContent = await fs.promises.readFile(tempFilePath, 'utf8');
      JSON.parse(writtenContent); // 验证JSON是否有效
      // 验证通过后，原子性地重命名文件替换原文件
      await fs.promises.rename(tempFilePath, filePath);
    } catch (validationError) {
      // 验证失败，删除临时文件并抛出错误
      await fs.promises.unlink(tempFilePath).catch(() => {});
      throw new Error(`写入的JSON文件内容无效: ${validationError.message}`);
    }
    return data;
  } catch (error) {
    console.error(`写入JSON文件 ${filePath} 失败:`, error);
    throw error;
  } finally {
    // 确保临时文件被删除
    await fs.promises.unlink(tempFilePath).catch(() => {});
  }
}

// 确保目录存在
export async function ensureDir(dirPath) {
  try {
    await fs.promises.access(dirPath);
  } catch (error) {
    await fs.promises.mkdir(dirPath, { recursive: true });
  }
}
