import { NextResponse } from 'next/server';
import { getEvalQuestionById, updateEvalQuestion, deleteEvalQuestion } from '@/lib/db/evalDatasets';
import { db } from '@/lib/db/index';
import { findNeighbour } from '@/lib/db/neighbour';
import { withAuth } from '@/lib/auth/guard';
import { pickFields } from '@/lib/util/pick-fields';
import { checkEvalQuestion } from '@/lib/util/eval-question';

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
        const current = await getEvalQuestionById(evalId);
        const neighbour = current && (await findNeighbour(db.evalDatasets, { projectId }, current, operateType));
        return NextResponse.json(neighbour && { id: neighbour.id });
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

      // Only what this change breaks: a question that is wrong already has to be mended one field at a time
      const current = await getEvalQuestionById(evalId);
      const known = checkEvalQuestion(current, current.questionType);
      const errors = checkEvalQuestion({ ...current, ...updateData }, current.questionType).filter(
        error => !known.includes(error)
      );
      if (errors.length > 0) return NextResponse.json({ error: errors.join('; ') }, { status: 400 });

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
