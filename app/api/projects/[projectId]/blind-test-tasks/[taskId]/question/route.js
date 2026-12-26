import { NextResponse } from 'next/server';
import { db } from '@/lib/db/index';
import { findBlindTestQuestion } from '@/lib/services/blind-test';
import { withAuth } from '@/lib/auth/guard';

/**
 * Get current question info (including random swap info)
 */
export const GET = withAuth(
  { scope: 'project', ids: { params: { taskId: 'task' } } },
  async (request, { params, projectId }) => {
    try {
      // Fetch task
      const task = await db.task.findUnique({
        where: { id: params.taskId, projectId }
      });

      if (!task || task.taskType !== 'blind-test') {
        return NextResponse.json({ error: 'Task not found' }, { status: 404 });
      }

      const { index, total, question } = await findBlindTestQuestion(task);
      if (!question) {
        // The last questions can have been deleted, and then no vote ends the test
        await db.task.updateMany({ where: { id: task.id, status: 0 }, data: { status: 1, endTime: new Date() } });
        return NextResponse.json({ completed: true, currentIndex: index, totalQuestions: total });
      }

      // Randomly decide whether to swap (core blind-test behavior)
      const isSwapped = Math.random() > 0.5;

      return NextResponse.json({
        questionId: question.id,
        question: question.question,
        answer: question.correctAnswer || '',
        questionIndex: index + 1,
        totalQuestions: total,
        isSwapped
      });
    } catch (error) {
      console.error('Failed to fetch question info:', error);
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
  }
);
