import { NextResponse } from 'next/server';
import fs from 'fs';
import { getUploadFileInfoById } from '@/lib/db/upload-files';
import { HttpError, withAuth } from '@/lib/auth/guard';
import { projectFile } from '@/lib/util/project-file';

// 获取文件内容
export const GET = withAuth(
  { scope: 'project', ids: { params: { fileId: 'uploadFiles' } } },
  async (request, { params }) => {
    try {
      const { projectId, fileId } = params;

      // 验证参数
      if (!projectId) {
        return NextResponse.json({ error: 'Project ID cannot be empty' }, { status: 400 });
      }

      // 获取项目根目录
      let fileInfo = await getUploadFileInfoById(fileId);
      if (!fileInfo) {
        return NextResponse.json({ error: 'file does not exist' }, { status: 400 });
      }

      // 获取文件路径
      const fileName = fileInfo.fileExt === '.md' ? fileInfo.fileName : fileInfo.fileName.replace(/\.[^/.]+$/, '.md');
      const filePath = await projectFile(projectId, 'files', fileName);
      //获取文件
      const buffer = fs.readFileSync(filePath);

      const text = buffer.toString('utf-8');

      return NextResponse.json({
        fileId: fileId,
        fileName: fileInfo.fileName,
        content: text
      });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      console.error('Failed to get text block content:', String(error));
      return NextResponse.json({ error: error.message || 'Failed to get text block content' }, { status: 500 });
    }
  }
);
