import { NextResponse } from 'next/server';
import { db } from '@/lib/db/index';
import { withAuth } from '@/lib/auth/guard';
import { ALL_ISSUE_CODES, analyzeDatasets, clampInt } from '@/lib/util/dataset-quality';

// Analyze dataset quality and health deterministically without calling any LLM API
export const GET = withAuth({ scope: 'project' }, async (request, context) => {
  try {
    const { projectId } = await context.params;
    const { searchParams } = new URL(request.url);
    const issueFilter = searchParams.get('issue') || 'any_issue';
    const page = clampInt(searchParams.get('page'), 1, 1, 10000);
    const pageSize = clampInt(searchParams.get('pageSize'), 20, 1, 100);
    const minAnswerLength = clampInt(searchParams.get('minAnswerLength'), 20, 1, 200);

    const rows = await db.datasets.findMany({
      where: { projectId },
      orderBy: { createAt: 'asc' },
      select: {
        id: true,
        question: true,
        answer: true,
        answerType: true,
        cot: true,
        score: true,
        confirmed: true,
        questionLabel: true,
        tags: true,
        createAt: true,
        updateAt: true
      }
    });

    const { summary, scoreDistribution, labelDistribution, annotated } = analyzeDatasets(rows, { minAnswerLength });

    const filtered = annotated.filter(item => {
      if (issueFilter === 'all') return true;
      if (issueFilter === 'any_issue') return item.issues.length > 0;
      if (issueFilter === 'blocking') return item.hasBlocking;
      if (issueFilter === 'ready') return !item.hasBlocking;
      if (ALL_ISSUE_CODES.includes(issueFilter)) return item.issues.includes(issueFilter);
      return true;
    });

    // Show rows with blocking issues first, then most issue count, then lowest score
    filtered.sort(
      (a, b) =>
        Number(b.hasBlocking) - Number(a.hasBlocking) ||
        b.issues.length - a.issues.length ||
        (a.score || 0) - (b.score || 0)
    );

    const totalFiltered = filtered.length;
    const totalPages = Math.max(1, Math.ceil(totalFiltered / pageSize));
    const safePage = Math.min(page, totalPages);
    const start = (safePage - 1) * pageSize;
    const items = filtered.slice(start, start + pageSize);

    return NextResponse.json({
      summary,
      scoreDistribution,
      labelDistribution,
      items,
      pagination: {
        page: safePage,
        pageSize,
        total: totalFiltered,
        totalPages
      }
    });
  } catch (error) {
    console.error('Failed to analyze dataset quality:', String(error));
    return NextResponse.json({ error: error.message || 'Failed to analyze dataset quality' }, { status: 500 });
  }
});
