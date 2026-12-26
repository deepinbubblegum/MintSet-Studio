import { NextResponse } from 'next/server';
import { chunkPreview, getChunksByFileIds } from '@/lib/db/chunks';
import { withAuth } from '@/lib/auth/guard';

// 获取文本块内容
export const POST = withAuth(
  { scope: 'project', ids: { body: { array: 'uploadFiles' } } },
  async (request, { params }) => {
    try {
      const { projectId } = params;
      // 验证参数
      if (!projectId) {
        return NextResponse.json({ error: 'Project ID cannot be empty' }, { status: 400 });
      }
      const { array } = await request.json();
      // Migrated chunks without a file have an empty file id, in every project
      if (!Array.isArray(array) || !array.every(Boolean)) {
        return NextResponse.json({ error: 'File IDs array is required' }, { status: 400 });
      }
      // 获取文本块内容
      const chunks = await getChunksByFileIds(array);

      return NextResponse.json(chunks.map(chunkPreview));
    } catch (error) {
      console.error('Failed to get text block content:', String(error));
      return NextResponse.json({ error: String(error) || 'Failed to get text block content' }, { status: 500 });
    }
  }
);
