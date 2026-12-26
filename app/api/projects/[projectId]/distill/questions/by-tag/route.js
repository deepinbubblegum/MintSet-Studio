import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getDistillChunk } from '@/lib/db/chunks';
import { withAuth } from '@/lib/auth/guard';

/**
 * 根据标签ID获取问题列表
 */
export const GET = withAuth({ scope: 'project', ids: { query: { tagId: 'tags' } } }, async (request, { params }) => {
  try {
    const { projectId } = params;
    const { searchParams } = new URL(request.url);
    const tagId = searchParams.get('tagId');

    // 验证参数
    if (!projectId) {
      return NextResponse.json({ error: '项目ID不能为空' }, { status: 400 });
    }

    if (!tagId) {
      return NextResponse.json({ error: '标签ID不能为空' }, { status: 400 });
    }

    // 获取标签信息
    const tag = await db.tags.findUnique({
      where: { id: tagId }
    });

    if (!tag) {
      return NextResponse.json({ error: '标签不存在' }, { status: 404 });
    }

    // 获取或创建蒸馏文本块
    const distillChunk = await getDistillChunk(projectId);
    const questions = await db.questions.findMany({
      where: {
        projectId,
        label: tag.label,
        chunkId: distillChunk.id
      }
    });

    return NextResponse.json(questions);
  } catch (error) {
    console.error('[distill/questions/by-tag] 获取问题失败:', String(error));
    return NextResponse.json({ error: error.message || '获取问题失败' }, { status: 500 });
  }
});
