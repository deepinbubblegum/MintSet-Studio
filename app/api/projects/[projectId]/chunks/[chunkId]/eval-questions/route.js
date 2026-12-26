import { NextResponse } from 'next/server';
import { generateEvalQuestionsForChunk } from '@/lib/services/eval';
import logger from '@/lib/util/logger';
import { withAuth } from '@/lib/auth/guard';

/**
 * 为指定文本块生成测评题目
 */
export const POST = withAuth(
  { scope: 'project', model: true, ids: { params: { chunkId: 'chunks' } } },
  async (request, { params, model }) => {
    try {
      const { projectId, chunkId } = params;

      // 验证参数
      if (!projectId || !chunkId) {
        return NextResponse.json({ error: 'Project ID and Chunk ID are required' }, { status: 400 });
      }

      // 获取请求体
      const { language = 'zh-CN' } = await request.json();

      // 调用服务层生成测评题目
      const result = await generateEvalQuestionsForChunk(projectId, chunkId, {
        model,
        language
      });

      return NextResponse.json(result);
    } catch (error) {
      logger.error('Error generating eval questions:', error);
      return NextResponse.json({ error: error.message || 'Failed to generate eval questions' }, { status: 500 });
    }
  }
);
