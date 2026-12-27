import { NextResponse } from 'next/server';
import { getUploadFileInfoById, delUploadFileInfoById } from '@/lib/db/upload-files';
import { getProject } from '@/lib/db/projects';
import { getProjectTocByName } from '@/lib/file/text-splitter';
import { batchSaveTags } from '@/lib/db/tags';
import { getChunkByProjectId } from '@/lib/db/chunks';
import { publicReason } from '@/lib/services/tasks/public-reason';
import { handleDomainTree } from '@/lib/util/domain-tree';
import path from 'path';
import { promises as fs } from 'fs';
import { loadModel } from '@/lib/services/model-access';
import { HttpError, withAuth } from '@/lib/auth/guard';
import { projectFile } from '@/lib/util/project-file';

/**
 * 删除一个或多个文件，包括领域树修订
 */
export const POST = withAuth(
  { scope: 'project', ids: { body: { fileIds: 'uploadFiles' } } },
  async (request, { params, user }) => {
    try {
      const { projectId } = params;
      const body = await request.json();

      if (!projectId) {
        return NextResponse.json({ error: 'Project ID is required' }, { status: 400 });
      }

      const { fileIds, domainTreeAction = 'keep', modelConfigId, language = '中文' } = body;

      if (!fileIds || !Array.isArray(fileIds) || fileIds.length === 0) {
        return NextResponse.json({ error: 'File IDs array is required' }, { status: 400 });
      }

      console.log('开始处理批量删除文件请求');
      console.log('项目ID:', projectId);
      console.log('请求的文件IDs:', fileIds);
      console.log('领域树操作:', domainTreeAction);

      // 获取项目信息
      const project = await getProject(projectId);
      if (!project) {
        return NextResponse.json({ error: 'The project does not exist' }, { status: 404 });
      }

      // Before anything is deleted, so that the domain tree can follow
      const model = domainTreeAction !== 'keep' && (await loadModel({ projectId, userId: user.id, modelConfigId }));

      // 验证文件并删除
      const results = [];
      const deletedTocs = [];
      let deletedCount = 0;
      let failedCount = 0;

      for (const fileId of fileIds) {
        try {
          console.log(`正在验证文件: ${fileId}`);
          const fileInfo = await getUploadFileInfoById(fileId);

          if (!fileInfo) {
            console.log(`文件不存在: ${fileId}`);
            results.push({
              fileId,
              success: false,
              error: 'File not found'
            });
            failedCount++;
            continue;
          }

          if (fileInfo.projectId !== projectId) {
            console.log(`文件属于其他项目: ${fileInfo.projectId} != ${projectId}`);
            results.push({
              fileId,
              success: false,
              error: 'File belongs to another project'
            });
            failedCount++;
            continue;
          }

          // 删除文件及其相关的文本块、问题和数据集
          console.log(`删除文件: ${fileInfo.fileName}`);
          const { stats, fileName } = await delUploadFileInfoById(fileId);

          // 获取并保存删除的 TOC 信息
          const deleteToc = await getProjectTocByName(projectId, fileName);
          if (deleteToc) {
            deletedTocs.push(deleteToc);
          }

          // 删除 TOC 文件
          try {
            const baseName = path.basename(fileInfo.fileName, path.extname(fileInfo.fileName));
            const tocPath = await projectFile(projectId, 'toc', `${baseName}-toc.json`);
            await fs.unlink(tocPath);
            console.log(`成功删除 TOC 文件: ${tocPath}`);
          } catch (error) {
            console.error(`删除 TOC 文件失败:`, String(error));
          }

          results.push({
            fileId,
            fileName: fileInfo.fileName,
            success: true,
            stats
          });
          deletedCount++;

          console.log(`成功删除文件: ${fileInfo.fileName}`);
        } catch (error) {
          console.error(`删除文件 ${fileId} 时出错:`, error);
          results.push({
            fileId,
            success: false,
            error: error.message
          });
          failedCount++;
        }
      }

      console.log(`批量删除完成: 成功${deletedCount}个, 失败${failedCount}个`);

      // 如果选择了保持领域树不变，或没有删除任何文件，直接返回删除结果
      if (domainTreeAction === 'keep' || deletedCount === 0) {
        return NextResponse.json({
          success: true,
          deletedCount,
          failedCount,
          total: fileIds.length,
          results,
          domainTreeAction: 'keep',
          message: `Successfully deleted ${deletedCount} files, ${failedCount} failed`
        });
      }

      // The files are gone all the same
      let domainTreeError;
      // 处理领域树更新
      try {
        // 获取项目的所有文件
        const chunks = await getChunkByProjectId(projectId);

        // 如果不存在文本块，说明项目已经没有文件了
        if (chunks.length === 0) {
          // 清空领域树
          await batchSaveTags(projectId, []);
          return NextResponse.json({
            success: true,
            deletedCount,
            failedCount,
            total: fileIds.length,
            results,
            domainTreeAction,
            message: `Successfully deleted ${deletedCount} files, domain tree cleared`,
            domainTreeCleared: true
          });
        }

        // 调用领域树处理模块
        const tags = await handleDomainTree({
          projectId,
          action: domainTreeAction,
          model,
          language,
          deleteToc: deletedTocs.length > 0 ? deletedTocs : undefined,
          project
        });
        if (!Array.isArray(tags) || tags.length === 0) throw new Error('The AI returned no usable domain tree');

        console.log('领域树更新成功');
      } catch (error) {
        console.error('Error updating domain tree after batch deletion:', String(error));
        domainTreeError = await publicReason(error);
      }

      return NextResponse.json({
        success: true,
        deletedCount,
        failedCount,
        total: fileIds.length,
        results,
        domainTreeAction,
        domainTreeError,
        message: `Successfully deleted ${deletedCount} files, ${failedCount} failed`
      });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      console.error('Error batch deleting files:', String(error));
      return NextResponse.json({ error: String(error) || 'Failed to batch delete files' }, { status: 500 });
    }
  }
);
