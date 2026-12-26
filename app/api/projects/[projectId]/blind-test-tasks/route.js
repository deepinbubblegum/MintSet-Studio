import { NextResponse } from 'next/server';
import { db } from '@/lib/db/index';
import { getOwnModelConfigs } from '@/lib/db/model-config';
import { publicParsedTask } from '@/lib/services/task-view';
import { withAuth } from '@/lib/auth/guard';

/**
 * Get all blind-test tasks for a project
 */
export const GET = withAuth({ scope: 'project' }, async (request, { projectId }) => {
  try {
    const { searchParams } = new URL(request.url);
    const page = parseInt(searchParams.get('page') || '1');
    const pageSize = parseInt(searchParams.get('pageSize') || '20');

    const skip = (page - 1) * pageSize;

    // Fetch task list and total count
    const [tasks, total] = await Promise.all([
      db.task.findMany({
        where: {
          projectId,
          taskType: 'blind-test'
        },
        orderBy: { createAt: 'desc' },
        skip,
        take: pageSize
      }),
      db.task.count({
        where: {
          projectId,
          taskType: 'blind-test'
        }
      })
    ]);

    // Fetch evaluation results for all tasks to calculate scores
    const taskIds = tasks.map(t => t.id);
    const allEvalResults = await db.evalResults.findMany({
      where: { projectId, taskId: { in: taskIds } },
      select: {
        taskId: true,
        judgeResponse: true
      }
    });

    // Group results by taskId and calculate scores
    const taskScores = {};
    for (const result of allEvalResults) {
      if (!taskScores[result.taskId]) {
        taskScores[result.taskId] = { modelAScore: 0, modelBScore: 0 };
      }
      try {
        const judge = JSON.parse(result.judgeResponse || '{}');
        taskScores[result.taskId].modelAScore += judge.modelAScore || 0;
        taskScores[result.taskId].modelBScore += judge.modelBScore || 0;
      } catch (e) {
        // Ignore parse errors
      }
    }

    // Parse task detail fields and attach scores
    const tasksWithDetails = tasks.map(task => {
      const { detail, ...rest } = publicParsedTask(task);

      // Attach calculated scores as results array
      const scores = taskScores[task.id] || { modelAScore: 0, modelBScore: 0 };
      const results = [
        {
          modelAScore: scores.modelAScore,
          modelBScore: scores.modelBScore
        }
      ];

      return {
        ...rest,
        detail: {
          ...detail,
          results // Attach results for display in task card
        }
      };
    });

    return NextResponse.json({
      code: 0,
      data: {
        items: tasksWithDetails,
        total,
        page,
        pageSize,
        totalPages: Math.ceil(total / pageSize)
      }
    });
  } catch (error) {
    console.error('Failed to fetch blind-test task list:', error);
    return NextResponse.json(
      { code: 500, error: 'Failed to fetch blind-test task list', message: error.message },
      { status: 500 }
    );
  }
});

/**
 * Create a blind-test task
 */
export const POST = withAuth(
  {
    scope: 'project',
    ids: {
      body: { 'modelA.id': 'modelConfig', 'modelB.id': 'modelConfig', evalDatasetIds: 'evalDatasets' }
    }
  },
  async (request, { projectId, user }) => {
    try {
      const data = await request.json();

      const { modelA, modelB, evalDatasetIds, language = 'zh-CN' } = data;

      if (!modelA?.id) {
        return NextResponse.json({ code: 400, error: 'Please select model A' }, { status: 400 });
      }

      if (!modelB?.id) {
        return NextResponse.json({ code: 400, error: 'Please select model B' }, { status: 400 });
      }

      const ownModels = await getOwnModelConfigs(projectId, user.id);
      const [modelConfigA, modelConfigB] = [modelA, modelB].map(({ id }) => ownModels.find(m => m.id === id));

      if (modelConfigA.modelId === modelConfigB.modelId && modelConfigA.providerId === modelConfigB.providerId) {
        return NextResponse.json({ code: 400, error: 'The two models must be different' }, { status: 400 });
      }

      if (!Array.isArray(evalDatasetIds) || evalDatasetIds.length === 0 || !evalDatasetIds.every(Boolean)) {
        return NextResponse.json({ code: 400, error: 'Please select questions to evaluate' }, { status: 400 });
      }

      const evalDatasets = await db.evalDatasets.findMany({
        where: {
          id: { in: evalDatasetIds },
          projectId
        },
        select: { id: true, questionType: true }
      });

      const invalidQuestions = evalDatasets.filter(
        q => q.questionType !== 'short_answer' && q.questionType !== 'open_ended'
      );

      if (invalidQuestions.length > 0) {
        return NextResponse.json(
          {
            code: 400,
            error: 'Blind-test tasks only support short-answer and open-ended questions'
          },
          { status: 400 }
        );
      }

      // Build model info (two models)
      const infoOf = ({ id, modelId, modelName, providerId, providerName }) => ({
        id,
        modelId,
        modelName: modelName || modelId,
        providerId,
        providerName: providerName || providerId
      });
      const modelInfo = { modelA: infoOf(modelConfigA), modelB: infoOf(modelConfigB) };

      // Build task detail (only store evalDatasetIds and currentIndex)
      const taskDetail = {
        evalDatasetIds,
        currentIndex: 0 // Current question index
      };

      // Create task
      const newTask = await db.task.create({
        data: {
          projectId,
          userId: user.id,
          taskType: 'blind-test',
          status: 0, // Running
          modelInfo: JSON.stringify(modelInfo),
          language: String(language),
          detail: JSON.stringify(taskDetail),
          totalCount: evalDatasetIds.length,
          completedCount: 0,
          note: ''
        }
      });

      return NextResponse.json({
        code: 0,
        data: publicParsedTask(newTask),
        message: 'Blind-test task created'
      });
    } catch (error) {
      console.error('Failed to create blind-test task:', error);
      return NextResponse.json(
        { code: 500, error: 'Failed to create blind-test task', message: error.message },
        { status: 500 }
      );
    }
  }
);
