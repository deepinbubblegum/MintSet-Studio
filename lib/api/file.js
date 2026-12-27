import i18n from '@/lib/i18n';
import { request } from '@/lib/util/request';

/**
 * 上传文件
 * @param {string} projectId 项目ID
 * @param {string} fileContent 文件内容
 * @param {string} fileName 文件名
 * @param {function} t 国际化函数
 * @returns
 */
export async function uploadFile({ projectId, fileContent, fileName, t }) {
  return await request(`/api/projects/${projectId}/files`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'x-file-name': encodeURIComponent(fileName)
    },
    body: fileContent,
    errMsg: t('textSplit.uploadFailed')
  });
}

/**
 * 删除文件
 * @param {Object} fileToDelete 文件信息
 * @param {string} projectId 项目ID
 * @param {string} domainTreeActionType 域树处理方式
 * @param {string} modelConfigId 模型配置ID，修改领域树时使用
 * @returns
 */
export async function deleteFile({ fileToDelete, projectId, domainTreeActionType, modelConfigId }) {
  const answer = await request(`/api/projects/${projectId}/batch-delete-files`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      fileIds: [fileToDelete.fileId],
      domainTreeAction: domainTreeActionType || 'keep',
      modelConfigId,
      language: i18n.language
    })
  });
  if (answer.failedCount) throw new Error(answer.results[0].error);
  return answer;
}

/**
 * 获取文件列表
 * @param {string} projectId 项目ID
 * @param {number} page 页码
 * @param {number} size 每页大小
 * @param {string} fileName 搜索文件名（可选）
 */
export async function getFiles({ projectId, page, size, fileName }) {
  const params = new URLSearchParams({
    page: page.toString(),
    pageSize: size.toString()
  });

  if (fileName && fileName.trim()) {
    params.append('fileName', fileName.trim());
  }

  return await request(`/api/projects/${projectId}/files?${params}`);
}
