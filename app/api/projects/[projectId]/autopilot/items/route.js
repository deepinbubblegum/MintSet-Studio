import { NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth/guard';
import { AUTOPILOT_VIEWS, getAutopilotItems } from '@/lib/db/datasets';
import { clampInt } from '@/lib/util/dataset-quality';

const PAGE_SIZE = 20;

/** The datasets with one kind of verdict, page by page */
export const GET = withAuth({ scope: 'project' }, async (request, { projectId }) => {
  const { searchParams } = new URL(request.url);
  const view = searchParams.get('view');
  if (!AUTOPILOT_VIEWS.includes(view)) return NextResponse.json({ error: 'Unknown view' }, { status: 400 });
  const page = clampInt(searchParams.get('page'), 1, 1, 1_000_000);
  const { items, total } = await getAutopilotItems(projectId, view, page, PAGE_SIZE);
  return NextResponse.json({ items, total, page, totalPages: Math.ceil(total / PAGE_SIZE) });
});
