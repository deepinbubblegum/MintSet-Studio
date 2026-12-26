import { NextResponse } from 'next/server';
import { db } from '@/lib/db/index';
import { getEvalResultsByTaskId, getEvalResultsStats } from '@/lib/db/evalResults';
import { abortTasks, stopTasks } from '@/lib/services/task-context';
import { publicParsedTask } from '@/lib/services/task-view';
import { withAuth } from '@/lib/auth/guard';

/**
 * Get evaluation task details and results
 */
export const GET = withAuth(
  { scope: 'project', ids: { params: { taskId: 'task' } } },
  async (request, { params, projectId }) => {
    try {
      const { taskId } = params;

      // Fetch task details
      const task = await db.task.findUnique({
        where: { id: taskId, projectId }
      });

      if (!task) {
        return NextResponse.json({ error: 'Task not found' }, { status: 404 });
      }

      // Parse query params
      const { searchParams } = new URL(request.url);
      const page = parseInt(searchParams.get('page') || '1');
      const pageSize = parseInt(searchParams.get('pageSize') || '10');
      const type = searchParams.get('type') || null;
      const isCorrectStr = searchParams.get('isCorrect');
      const isCorrect = isCorrectStr === 'true' ? true : isCorrectStr === 'false' ? false : null;

      // Fetch results (supports pagination and filters)
      const { items: results, total } = await getEvalResultsByTaskId(projectId, taskId, {
        page,
        pageSize,
        type,
        isCorrect
      });

      // Fetch stats
      const stats = await getEvalResultsStats(projectId, taskId);

      return NextResponse.json({
        code: 0,
        data: {
          task: publicParsedTask(task),
          results,
          total,
          page,
          pageSize,
          stats
        }
      });
    } catch (error) {
      console.error('Failed to fetch evaluation task details:', error);
      return NextResponse.json(
        { code: 500, error: 'Failed to fetch evaluation task details', message: error.message },
        { status: 500 }
      );
    }
  }
);

/**
 * Delete evaluation task
 */
export const DELETE = withAuth(
  { scope: 'project', ids: { params: { taskId: 'task' } } },
  async (request, { params, projectId }) => {
    try {
      const { taskId } = params;

      // Delete the task first: while it runs, it can save another result
      await db.task.delete({
        where: { id: taskId, projectId }
      });
      abortTasks([taskId]);

      // Delete evaluation results
      await db.evalResults.deleteMany({
        where: { taskId, projectId }
      });

      return NextResponse.json({
        code: 0,
        message: 'Deleted'
      });
    } catch (error) {
      console.error('Failed to delete evaluation task:', error);
      return NextResponse.json(
        { code: 500, error: 'Failed to delete evaluation task', message: error.message },
        { status: 500 }
      );
    }
  }
);

/**
 * Interrupt evaluation task
 */
export const PUT = withAuth(
  { scope: 'project', ids: { params: { taskId: 'task' } } },
  async (request, { params, projectId }) => {
    try {
      const { action } = await request.json();

      if (action === 'interrupt') {
        const where = { id: params.taskId, projectId, taskType: 'model-evaluation' };
        if ((await db.task.count({ where })) === 0) {
          return NextResponse.json({ code: 404, error: 'Task not found' }, { status: 404 });
        }

        // Interrupt task, unless it ended in the meantime
        const stopped = await stopTasks(db, where);
        abortTasks(stopped);
        if (stopped.length === 0) {
          return NextResponse.json({ code: 400, error: 'Only running tasks can be interrupted' }, { status: 400 });
        }

        return NextResponse.json({
          code: 0,
          message: 'Task interrupted'
        });
      }

      return NextResponse.json({ error: 'Unknown action' }, { status: 400 });
    } catch (error) {
      console.error('Failed to operate evaluation task:', error);
      return NextResponse.json({ code: 500, error: 'Operation failed', message: error.message }, { status: 500 });
    }
  }
);
