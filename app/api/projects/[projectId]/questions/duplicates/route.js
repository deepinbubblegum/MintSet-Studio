import { NextResponse } from 'next/server';
import { db } from '@/lib/db/index';
import { withOwnChunk } from '@/lib/db/questions';
import { withAuth } from '@/lib/auth/guard';
import { findDuplicateGroups, parseThreshold } from '@/lib/util/question-duplicates';

// Find duplicate or near-duplicate questions within a project without calling any LLM API
export const GET = withAuth({ scope: 'project' }, async (request, context) => {
  try {
    const { projectId } = await context.params;
    const { searchParams } = new URL(request.url);
    const threshold = parseThreshold(searchParams.get('threshold'));
    const includeImages = searchParams.get('includeImages') === 'true';

    const where = {
      projectId,
      ...(!includeImages && { imageId: null })
    };

    const rows = await db.questions.findMany({
      where,
      orderBy: { createAt: 'desc' },
      select: {
        id: true,
        projectId: true,
        question: true,
        label: true,
        answered: true,
        chunkId: true,
        imageId: true,
        templateId: true,
        createAt: true,
        chunk: {
          select: {
            projectId: true,
            name: true
          }
        }
      }
    });

    const questions = rows.map(withOwnChunk);
    const result = await findDuplicateGroups(questions, { threshold });
    return NextResponse.json(result);
  } catch (error) {
    console.error('Failed to find duplicate questions:', String(error));
    return NextResponse.json({ error: error.message || 'Failed to scan for duplicate questions' }, { status: 500 });
  }
});
