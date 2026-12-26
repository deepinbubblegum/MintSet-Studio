import { NextResponse } from 'next/server';
import { db } from '@/lib/db/index';
import { abortTasks, stopTasks } from '@/lib/services/task-context';
import { publicParsedTask, publicTask } from '@/lib/services/task-view';
import { withAuth } from '@/lib/auth/guard';

/**
 * Get blind-test task details
 * Results are fetched from EvalResults table
 */
export const GET = withAuth(
  { scope: 'project', ids: { params: { taskId: 'task' } } },
  async (request, { params, projectId, user }) => {
    try {
      const { taskId } = params;

      const task = await db.task.findFirst({
        where: {
          id: taskId,
          projectId,
          taskType: 'blind-test'
        }
      });

      if (!task) {
        return NextResponse.json({ code: 404, error: 'Task not found' }, { status: 404 });
      }

      const { detail, ...rest } = publicParsedTask(task);

      // Fetch all related evaluation questions
      const evalDatasetIds = detail.evalDatasetIds || [];
      const evalDatasets = await db.evalDatasets.findMany({
        where: {
          id: { in: evalDatasetIds },
          projectId
        },
        select: {
          id: true,
          question: true,
          questionType: true,
          correctAnswer: true,
          tags: true
        }
      });

      // Sort by evalDatasetIds order
      const orderedDatasets = evalDatasetIds.map(id => evalDatasets.find(d => d.id === id)).filter(Boolean);

      // Fetch results from EvalResults table
      const evalResults = await db.evalResults.findMany({
        where: { taskId, projectId },
        orderBy: { createAt: 'asc' }
      });

      // Parse results into the format expected by frontend
      const results = evalResults.map(r => {
        let modelAnswer = {};
        let judgeData = {};
        try {
          modelAnswer = JSON.parse(r.modelAnswer || '{}');
          judgeData = JSON.parse(r.judgeResponse || '{}');
        } catch (e) {
          // Ignore parse errors
        }
        return {
          questionId: r.evalDatasetId,
          vote: judgeData.vote,
          isSwapped: judgeData.isSwapped,
          modelAScore: judgeData.modelAScore || 0,
          modelBScore: judgeData.modelBScore || 0,
          leftAnswer: modelAnswer.leftAnswer || '',
          rightAnswer: modelAnswer.rightAnswer || '',
          timestamp: r.createAt
        };
      });

      return NextResponse.json({
        code: 0,
        data: {
          ...rest,
          // Only this person can go on with the test
          isMine: task.userId === user.id,
          detail: {
            ...detail,
            results // Include results from EvalResults table
          },
          evalDatasets: orderedDatasets
        }
      });
    } catch (error) {
      console.error('Failed to fetch blind-test task details:', error);
      return NextResponse.json(
        { code: 500, error: 'Failed to fetch blind-test task details', message: error.message },
        { status: 500 }
      );
    }
  }
);

/**
 * Update blind-test task (interrupt/stop)
 */
export const PUT = withAuth(
  { scope: 'project', ids: { params: { taskId: 'task' } } },
  async (request, { params, projectId }) => {
    try {
      const { taskId } = params;
      const { action } = await request.json();

      const task = await db.task.findFirst({
        where: {
          id: taskId,
          projectId,
          taskType: 'blind-test'
        }
      });

      if (!task) {
        return NextResponse.json({ code: 404, error: 'Task not found' }, { status: 404 });
      }

      if (action === 'interrupt') {
        const stopped = await stopTasks(db, { id: taskId });
        abortTasks(stopped);
        if (stopped.length === 0) {
          return NextResponse.json({ code: 400, error: 'Only running tasks can be interrupted' }, { status: 400 });
        }

        const updatedTask = await db.task.findUniqueOrThrow({ where: { id: taskId } });

        return NextResponse.json({
          code: 0,
          data: publicTask(updatedTask),
          message: 'Task interrupted'
        });
      }

      return NextResponse.json({ code: 400, error: 'Unknown action' }, { status: 400 });
    } catch (error) {
      console.error('Failed to update blind-test task:', error);
      return NextResponse.json(
        { code: 500, error: 'Failed to update blind-test task', message: error.message },
        { status: 500 }
      );
    }
  }
);

/**
 * Delete blind-test task and its results
 */
export const DELETE = withAuth(
  { scope: 'project', ids: { params: { taskId: 'task' } } },
  async (request, { params, projectId }) => {
    try {
      const { taskId } = params;

      const task = await db.task.findFirst({
        where: {
          id: taskId,
          projectId,
          taskType: 'blind-test'
        }
      });

      if (!task) {
        return NextResponse.json({ code: 404, error: 'Task not found' }, { status: 404 });
      }

      // Delete the task first: while it runs, a vote can save another result
      await db.task.delete({
        where: { id: taskId }
      });
      abortTasks([taskId]);

      // Delete evaluation results
      await db.evalResults.deleteMany({
        where: { taskId, projectId }
      });

      return NextResponse.json({
        code: 0,
        message: 'Task deleted'
      });
    } catch (error) {
      console.error('Failed to delete blind-test task:', error);
      return NextResponse.json(
        { code: 500, error: 'Failed to delete blind-test task', message: error.message },
        { status: 500 }
      );
    }
  }
);
