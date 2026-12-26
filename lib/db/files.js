/**
 * 文件操作辅助函数
 */
import { promises as fs } from 'fs';
import { projectFile } from '@/lib/util/project-file';
import { getUploadFileInfoById } from './upload-files';

/**
 * 获取项目文件内容
 * @param {string} projectId - 项目ID
 * @param {string} fileName - 文件名
 * @returns {Promise<string>} 文件内容
 */
export async function getProjectFileContent(projectId, fileName) {
  try {
    const filePath = await projectFile(projectId, 'files', fileName);

    // 读取文件内容
    const content = await fs.readFile(filePath, 'utf-8');
    return content;
  } catch (error) {
    console.error('获取项目文件内容失败:', error);
    return '';
  }
}

/**
 * 根据文件ID获取项目文件的文本内容（PDF 等文件转换后保存为同名 .md）
 * @param {string} projectId - 项目ID
 * @param {string} fileId - 文件ID
 * @returns {Promise<string>} 文件内容
 */
export async function getProjectFileContentById(projectId, fileId) {
  try {
    // 获取文件信息
    const fileInfo = await getUploadFileInfoById(fileId);
    if (!fileInfo) {
      throw new Error('文件不存在');
    }

    const filePath = await projectFile(projectId, 'files', fileInfo.fileName.replace(/\.[^/.]+$/, '.md'));

    // 读取文件内容
    const content = await fs.readFile(filePath, 'utf-8');
    return content;
  } catch (error) {
    console.error('根据ID获取项目文件内容失败:', error);
    return '';
  }
}
