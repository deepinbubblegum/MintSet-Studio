import { NextResponse } from 'next/server';
import { batchGenerateGaPairs } from '@/lib/services/ga/ga-pairs';
import { getActiveModel } from '@/lib/services/models';
import { withAuth } from '@/lib/auth/guard';
import { getUploadFileInfoById } from '@/lib/db/upload-files'; // 导入单个文件查询函数

/**
 * 批量生成多个文件的 GA 对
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

      const { fileIds, language = '中文', appendMode = false } = body;

      if (!fileIds || !Array.isArray(fileIds) || fileIds.length === 0) {
        return NextResponse.json({ error: 'File IDs array is required' }, { status: 400 });
      }

      // 使用 getUploadFileInfoById 逐个验证文件
      const validFiles = [];
      const invalidFileIds = [];

      for (const fileId of fileIds) {
        try {
          const fileInfo = await getUploadFileInfoById(fileId);

          if (fileInfo && fileInfo.projectId === projectId) {
            validFiles.push(fileInfo);
          } else if (fileInfo) {
            invalidFileIds.push(fileId);
          } else {
            invalidFileIds.push(fileId);
          }
        } catch (error) {
          console.error(`验证文件 ${fileId} 时出错:`, String(error));
          invalidFileIds.push(fileId);
        }
      }

      if (validFiles.length === 0) {
        return NextResponse.json(
          {
            error: 'No valid files found',
            debug: {
              projectId,
              requestedIds: fileIds,
              invalidIds: invalidFileIds,
              message: 'None of the requested files belong to this project or exist in the database'
            }
          },
          { status: 404 }
        );
      }

      if (!(await getActiveModel(projectId, user.id))) {
        return NextResponse.json(
          { error: 'No active AI model configured. Please configure a model in settings first.' },
          { status: 400 }
        );
      }

      // 批量生成 GA 对
      const results = await batchGenerateGaPairs(
        projectId,
        validFiles,
        user.id,
        language,
        appendMode // 传递追加模式参数
      );

      // 统计结果
      const successCount = results.filter(r => r.success).length;
      const failureCount = results.filter(r => !r.success).length;

      return NextResponse.json({
        success: true,
        data: results,
        summary: {
          total: results.length,
          success: successCount,
          failure: failureCount,
          processed: validFiles.length,
          skipped: invalidFileIds.length
        },
        message: `Generated GA pairs for ${successCount} files, ${failureCount} failed, ${invalidFileIds.length} files not found`
      });
    } catch (error) {
      console.error('Error batch generating GA pairs:', String(error));
      return NextResponse.json({ error: String(error) || 'Failed to batch generate GA pairs' }, { status: 500 });
    }
  }
);
