/**
 * 批量数据集评估任务API
 * 创建批量评估数据集质量的异步任务
 */

import { NextResponse } from 'next/server';
import { startTask } from '@/lib/services/tasks/index';
import { HttpError, withAuth } from '@/lib/auth/guard';
import { modelNames } from '@/lib/services/task-view';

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
    const newTask = await startTask({
      projectId,
      userId: user.id,
      taskType: 'dataset-evaluation',
      modelConfigId: model.id,
      modelInfo: JSON.stringify(modelNames(model)),
      language: String(language || 'zh-CN'),
      detail: '',
      totalCount: 0,
      note: ''
    });

    return NextResponse.json({
      success: true,
      message: '批量评估任务已创建',
      data: { taskId: newTask.id }
    });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    console.error('创建批量评估任务失败:', String(error));
    return NextResponse.json({ success: false, message: '创建任务失败' }, { status: 500 });
  }
});
