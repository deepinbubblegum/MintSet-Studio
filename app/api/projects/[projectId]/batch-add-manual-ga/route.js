import { NextResponse } from 'next/server';
import { getUploadFileInfoById } from '@/lib/db/upload-files';
import { createGaPairs, getGaPairsByFileId } from '@/lib/db/ga-pairs';
import { withAuth } from '@/lib/auth/guard';

/**
 * 批量手动添加 GA 对到多个文件
 */
export const POST = withAuth(
  { scope: 'project', ids: { body: { fileIds: 'uploadFiles' } } },
  async (request, { params }) => {
    try {
      const { projectId } = params;
      const body = await request.json();

      if (!projectId) {
        return NextResponse.json({ error: 'Project ID is required' }, { status: 400 });
      }

      const { fileIds, gaPair, appendMode = false } = body;

      if (!fileIds || !Array.isArray(fileIds) || fileIds.length === 0) {
        return NextResponse.json({ error: 'File IDs array is required' }, { status: 400 });
      }

      if (!gaPair || !gaPair.genreTitle || !gaPair.audienceTitle) {
        return NextResponse.json({ error: 'GA pair with genreTitle and audienceTitle is required' }, { status: 400 });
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

      // 批量手动添加 GA 对
      const results = [];

      for (const file of validFiles) {
        try {
          // 检查是否已存在 GA 对
          const existingPairs = await getGaPairsByFileId(projectId, file.id);

          let pairNumber = 1;
          if (appendMode && existingPairs && existingPairs.length > 0) {
            // 追加模式：在现有 GA 对后面添加
            pairNumber = existingPairs.length + 1;
          } else if (!appendMode && existingPairs && existingPairs.length > 0) {
            // 非追加模式：如果已存在 GA 对则跳过
            results.push({
              fileId: file.id,
              fileName: file.fileName,
              success: true,
              skipped: true,
              message: 'GA pairs already exist'
            });
            continue;
          }

          // 创建 GA 对数据
          const gaPairData = [
            {
              projectId,
              fileId: file.id,
              pairNumber,
              genreTitle: gaPair.genreTitle.trim(),
              genreDesc: gaPair.genreDesc?.trim() || '',
              audienceTitle: gaPair.audienceTitle.trim(),
              audienceDesc: gaPair.audienceDesc?.trim() || '',
              isActive: true
            }
          ];

          // 保存 GA 对
          if (appendMode) {
            // 追加模式：只创建新的 GA 对
            await createGaPairs(gaPairData);
          } else {
            // 非追加模式：使用 saveGaPairs 替换现有的
            const { saveGaPairs } = await import('@/lib/db/ga-pairs');
            await saveGaPairs(projectId, file.id, [
              {
                genre: { title: gaPair.genreTitle.trim(), description: gaPair.genreDesc?.trim() || '' },
                audience: { title: gaPair.audienceTitle.trim(), description: gaPair.audienceDesc?.trim() || '' }
              }
            ]);
          }

          results.push({
            fileId: file.id,
            fileName: file.fileName,
            success: true,
            skipped: false,
            message: 'GA pair added successfully'
          });
        } catch (error) {
          console.error(`Failed to add a GA pair to file ${file.id}:`, String(error));
          results.push({
            fileId: file.id,
            fileName: file.fileName,
            success: false,
            skipped: false,
            error: error.message,
            message: `Failed: ${error.message}`
          });
        }
      }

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
        message: `Added GA pairs to ${successCount} files, ${failureCount} failed, ${invalidFileIds.length} files not found`
      });
    } catch (error) {
      console.error('Error batch adding manual GA pairs:', String(error));
      return NextResponse.json({ error: String(error) || 'Failed to batch add manual GA pairs' }, { status: 500 });
    }
  }
);
