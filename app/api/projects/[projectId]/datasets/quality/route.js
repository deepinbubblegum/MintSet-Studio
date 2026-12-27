import { NextResponse } from 'next/server';
import { db } from '@/lib/db/index';
import { withAuth } from '@/lib/auth/guard';
import { ALL_ISSUE_CODES, analyzeDatasets, clampInt } from '@/lib/util/dataset-quality';

// shortcut: only the last report is kept, keep one per project when several big projects are viewed at the same time
let last = {};

/** Reading and checking a big project takes a second, so a filter or a page uses the same report until the data changes */
async function getReport(projectId, minAnswerLength) {
  const templated = await db.questions.findMany({
    where: { projectId, templateId: { not: null } },
    select: { id: true }
  });
  const state = await db.datasets.aggregate({ where: { projectId }, _count: true, _max: { updateAt: true } });
  const key = JSON.stringify([projectId, minAnswerLength, state, templated.length]);
  if (last.key === key) return last.report;

  const datasets = await db.datasets.findMany({
    where: { projectId },
    orderBy: { createAt: 'asc' },
    select: {
      id: true,
      questionId: true,
      question: true,
      answer: true,
      answerType: true,
      score: true,
      confirmed: true,
      questionLabel: true,
      updateAt: true
    }
  });

  // Only whether there is a CoT: the texts can be long
  const withoutCot = await db.datasets.findMany({ where: { projectId, cot: '' }, select: { id: true } });
  const withoutCotIds = new Set(withoutCot.map(({ id }) => id));
  const templatedIds = new Set(templated.map(({ id }) => id));
  const rows = datasets.map(row => ({
    ...row,
    hasCot: !withoutCotIds.has(row.id),
    isTemplate: templatedIds.has(row.questionId)
  }));

  const report = analyzeDatasets(rows, { minAnswerLength });
  last = { key, report };
  return report;
}

// Analyze dataset quality and health deterministically without calling any LLM API
export const GET = withAuth({ scope: 'project' }, async (request, context) => {
  try {
    const { projectId } = await context.params;
    const { searchParams } = new URL(request.url);
    const issueFilter = searchParams.get('issue') || 'any_issue';
    const page = clampInt(searchParams.get('page'), 1, 1, 10000);
    const pageSize = clampInt(searchParams.get('pageSize'), 20, 1, 100);
    const minAnswerLength = clampInt(searchParams.get('minAnswerLength'), 20, 1, 200);

    const { summary, scoreDistribution, labelDistribution, annotated } = await getReport(projectId, minAnswerLength);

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
