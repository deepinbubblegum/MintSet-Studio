/**
 * 批量数据集评估任务API
 * 创建批量评估数据集质量的异步任务
 */

import { NextResponse } from 'next/server';
import { db } from '@/lib/db/index';
import { processTask } from '@/lib/services/tasks/index';
import { withAuth } from '@/lib/auth/guard';
import { taskModel } from '@/lib/services/model-access';

/**
 * 创建批量数据集评估任务
 */
export const POST = withAuth({ scope: 'project', model: true }, async (request, { params, user, model }) => {
  try {
    const { projectId } = params;
    const { language = 'zh-CN' } = await request.json();

    if (!projectId) {
      return NextResponse.json({ success: false, message: '项目ID不能为空' }, { status: 400 });
    }

    // 创建批量评估任务
    const newTask = await db.task.create({
      data: {
        projectId,
        userId: user.id,
        taskType: 'dataset-evaluation',
        status: 0, // 初始状态: 处理中
        modelInfo: JSON.stringify(taskModel(model)),
        language: String(language || 'zh-CN'),
        detail: '',
        totalCount: 0,
        note: '准备开始批量评估数据集质量...',
        completedCount: 0
      }
    });

    // 异步处理任务
    processTask(newTask.id).catch(err => {
      console.error(`批量评估任务启动失败: ${newTask.id}`, String(err));
    });

    return NextResponse.json({
      success: true,
      message: '批量评估任务已创建',
      data: { taskId: newTask.id }
    });
  } catch (error) {
    // Not its text, which can show the key
    console.error('创建批量评估任务失败:', error.code ?? error.name);
    return NextResponse.json({ success: false, message: '创建任务失败' }, { status: 500 });
  }
});
