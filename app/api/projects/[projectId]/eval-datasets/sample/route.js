import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { buildEvalQuestionWhere } from '@/lib/db/evalDatasets';
import { withAuth } from '@/lib/auth/guard';

const HARD_LIMIT = 50000;

function shuffleArray(arr) {
  const result = [...arr];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

export const POST = withAuth(
  { scope: 'project', ids: { body: { chunkId: 'chunks' } } },
  async (request, { params }) => {
    try {
      const { projectId } = params;
      const body = await request.json();

      const { questionType = '', questionTypes = [], keyword = '', chunkId = '', tags = [], limit = 0 } = body || {};

      const where = buildEvalQuestionWhere(projectId, {
        questionType: questionType || undefined,
        questionTypes: Array.isArray(questionTypes) && questionTypes.length > 0 ? questionTypes : undefined,
        keyword: keyword || undefined,
        chunkId: chunkId || undefined,
        tags: Array.isArray(tags) && tags.length > 0 ? tags : undefined
      });

      const items = await db.evalDatasets.findMany({
        where,
        select: { id: true },
        orderBy: { createAt: 'desc' }
      });
      const total = items.length;
      const count = typeof limit === 'number' && limit > 0 ? Math.min(limit, HARD_LIMIT) : HARD_LIMIT;
      const ids = (count < total ? shuffleArray(items).slice(0, count) : items).map(item => item.id);

      return NextResponse.json({ code: 0, data: { total, selectedCount: ids.length, ids } });
    } catch (error) {
      console.error('Failed to sample eval datasets:', error);
      return NextResponse.json(
        { code: 500, error: 'Failed to sample eval datasets', message: error.message },
        { status: 500 }
      );
    }
  }
);
