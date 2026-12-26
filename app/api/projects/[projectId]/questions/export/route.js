import { NextResponse } from 'next/server';
import { getQuestionsForExport } from '@/lib/db/questions';
import { withAuth } from '@/lib/auth/guard';

export const POST = withAuth(
  { scope: 'project', ids: { body: { selectedIds: 'questions' } } },
  async (request, { params }) => {
    try {
      const { selectedIds, filters } = await request.json();
      const { status, searchTerm, searchMatchMode, chunkName, sourceType } = filters ?? {};

      // 有选中的问题 ID 时按 ID 导出，否则导出符合筛选条件的全部问题（不限分页）
      const questions = await getQuestionsForExport(params.projectId, selectedIds, {
        answered: { answered: true, unanswered: false }[status],
        input: searchTerm,
        searchMatchMode,
        chunkName,
        sourceType
      });

      // 固定导出字段：问题内容、文本块名称、问题标签
      return NextResponse.json(
        questions.map(({ question, chunk, label }) => ({
          question,
          chunkName: chunk?.name || '',
          questionLabel: label || ''
        }))
      );
    } catch (error) {
      console.error('Failed to export questions:', error);
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
  }
);
