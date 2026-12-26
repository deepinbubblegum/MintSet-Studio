import { NextResponse } from 'next/server';
import { db as prisma } from '@/lib/db/index';
import { withAuth } from '@/lib/auth/guard';
import { publicTask } from '@/lib/services/task-view';

// 获取任务详情
export const GET = withAuth(
  { scope: 'project', ids: { params: { taskId: 'task' } } },
  async (request, { params, projectId }) => {
    try {
      // 查询任务详情
      const task = await prisma.task.findUnique({
        where: {
          id: params.taskId,
          projectId
        }
      });

      if (!task) {
        return NextResponse.json(
          {
            code: 404,
            error: '任务不存在'
          },
          { status: 404 }
        );
      }

      return NextResponse.json({
        code: 0,
        data: publicTask(task),
        message: '获取任务详情成功'
      });
    } catch (error) {
      console.error('获取任务详情失败:', String(error));
      return NextResponse.json(
        {
          code: 500,
          error: '获取任务详情失败',
          message: error.message
        },
        { status: 500 }
      );
    }
  }
);

// 中断正在运行的任务，不接受其他更新
export const PATCH = withAuth(
  { scope: 'project', ids: { params: { taskId: 'task' } } },
  async (request, { params, projectId }) => {
    try {
      const { status } = await request.json();
      if (status !== 3) {
        return NextResponse.json({ code: 400, error: 'A task can only be stopped (status 3)' }, { status: 400 });
      }

      const where = { id: params.taskId, projectId };
      const { count } = await prisma.task.updateMany({
        where: { ...where, status: 0 },
        data: { status, note: 'Task was interrupted', endTime: new Date() }
      });
      if (count === 0) {
        return NextResponse.json({ code: 400, error: 'Only running tasks can be stopped' }, { status: 400 });
      }

      const updatedTask = await prisma.task.findUniqueOrThrow({ where });
      return NextResponse.json({
        code: 0,
        data: publicTask(updatedTask),
        message: '更新任务状态成功'
      });
    } catch (error) {
      console.error('更新任务状态失败:', String(error));
      return NextResponse.json(
        {
          code: 500,
          error: '更新任务状态失败',
          message: error.message
        },
        { status: 500 }
      );
    }
  }
);

// 删除任务
export const DELETE = withAuth(
  { scope: 'project', ids: { params: { taskId: 'task' } } },
  async (request, { params, projectId }) => {
    try {
      // 删除任务
      await prisma.task.delete({
        where: {
          id: params.taskId,
          projectId
        }
      });

      return NextResponse.json({
        code: 0,
        message: '删除任务成功'
      });
    } catch (error) {
      console.error('删除任务失败:', String(error));
      return NextResponse.json(
        {
          code: 500,
          error: '删除任务失败',
          message: error.message
        },
        { status: 500 }
      );
    }
  }
);
