import { NextResponse } from 'next/server';
import { getEvalQuestionById, updateEvalQuestion, deleteEvalQuestion } from '@/lib/db/evalDatasets';
import { db } from '@/lib/db/index';
import { withAuth } from '@/lib/auth/guard';
import { pickFields } from '@/lib/util/pick-fields';

/**
 * Get evaluation dataset details by ID
 * Supports operateType=prev|next to navigate neighbors
 */
export const GET = withAuth(
  { scope: 'project', ids: { params: { evalId: 'evalDatasets' } } },
  async (request, { params }) => {
    try {
      const { projectId, evalId } = params;
      const { searchParams } = new URL(request.url);
      const operateType = searchParams.get('operateType');

      // Navigation request (prev/next)
      if (operateType) {
        const current = await db.evalDatasets.findUnique({
          where: { id: evalId },
          select: { createAt: true }
        });

        if (!current) {
          return NextResponse.json(null);
        }

        let neighbor = null;

        if (operateType === 'prev') {
          // Get previous item (newer createAt when list is sorted desc)
          neighbor = await db.evalDatasets.findFirst({
            where: {
              projectId,
              createAt: { gt: current.createAt }
            },
            orderBy: { createAt: 'asc' },
            select: { id: true }
          });
        } else if (operateType === 'next') {
          // Get next item (older createAt)
          neighbor = await db.evalDatasets.findFirst({
            where: {
              projectId,
              createAt: { lt: current.createAt }
            },
            orderBy: { createAt: 'desc' },
            select: { id: true }
          });
        }

        return NextResponse.json(neighbor || null);
      }

      // Regular detail request
      const evalQuestion = await getEvalQuestionById(evalId);

      if (!evalQuestion) {
        return NextResponse.json({ error: 'Eval question not found' }, { status: 404 });
      }

      return NextResponse.json(evalQuestion);
    } catch (error) {
      console.error('Failed to get eval question:', error);
      return NextResponse.json({ error: error.message || 'Failed to get eval question' }, { status: 500 });
    }
  }
);

/**
 * Update evaluation dataset
 */
export const PUT = withAuth(
  { scope: 'project', ids: { params: { evalId: 'evalDatasets' } } },
  async (request, { params }) => {
    try {
      const { evalId } = params;
      const data = await request.json();

      // Only allow specific fields
      const updateData = pickFields(data, ['question', 'options', 'correctAnswer', 'tags', 'note']);

      const updated = await updateEvalQuestion(evalId, updateData);

      return NextResponse.json(updated);
    } catch (error) {
      console.error('Failed to update eval question:', error);
      return NextResponse.json({ error: error.message || 'Failed to update eval question' }, { status: 500 });
    }
  }
);

/**
 * Delete evaluation dataset
 */
export const DELETE = withAuth(
  { scope: 'project', ids: { params: { evalId: 'evalDatasets' } } },
  async (request, { params }) => {
    try {
      const { evalId } = params;

      await deleteEvalQuestion(evalId);

      return NextResponse.json({ success: true });
    } catch (error) {
      console.error('Failed to delete eval question:', error);
      return NextResponse.json({ error: error.message || 'Failed to delete eval question' }, { status: 500 });
    }
  }
);
