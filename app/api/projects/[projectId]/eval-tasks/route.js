import { NextResponse } from 'next/server';
import { db } from '@/lib/db/index';
import { getOwnModelConfigs } from '@/lib/db/model-config';
import { processTask } from '@/lib/services/tasks';
import { publicParsedTask, publicTask } from '@/lib/services/task-view';
import { MODEL_NOT_READY } from '@/constant/model';
import { hasOwnKey } from '@/lib/services/model-access';
import { withAuth } from '@/lib/auth/guard';
import { pickFields } from '@/lib/util/pick-fields';

/** The score anchors of one type of question, as the prompt for the judge model uses them */
const anchorsOf = anchors =>
  Array.isArray(anchors) ? anchors.map(anchor => pickFields(anchor, ['range', 'description'])) : undefined;

/**
 * Get all evaluation tasks for a project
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
          taskType: 'model-evaluation'
        },
        orderBy: { createAt: 'desc' },
        skip,
        take: pageSize
      }),
      db.task.count({
        where: {
          projectId,
          taskType: 'model-evaluation'
        }
      })
    ]);

    return NextResponse.json({
      code: 0,
      data: {
        items: tasks.map(publicParsedTask),
        total,
        page,
        pageSize,
        totalPages: Math.ceil(total / pageSize)
      }
    });
  } catch (error) {
    console.error('Failed to fetch evaluation task list:', error);
    return NextResponse.json(
      { code: 500, error: 'Failed to fetch evaluation task list', message: error.message },
      { status: 500 }
    );
  }
});

/**
 * Create evaluation tasks
 * Supports selecting multiple models and creating one task per model
 */
export const POST = withAuth(
  { scope: 'project', ids: { body: { evalDatasetIds: 'evalDatasets' } } },
  async (request, { projectId, user }) => {
    try {
      const data = await request.json();

      const {
        models, // Models to evaluate: [{ modelId, providerId }]
        evalDatasetIds, // Evaluation question IDs
        judgeModelId, // Judge model ID (for subjective grading)
        judgeProviderId, // Judge provider ID
        language = 'zh-CN',
        customScoreAnchors = null // Custom score anchors for subjective grading
      } = data;

      // Validate required fields
      if (!Array.isArray(models) || models.length === 0) {
        return NextResponse.json({ code: 400, error: 'Please select at least one model to evaluate' }, { status: 400 });
      }

      if (!Array.isArray(evalDatasetIds) || evalDatasetIds.length === 0 || !evalDatasetIds.every(Boolean)) {
        return NextResponse.json({ code: 400, error: 'Please select questions to evaluate' }, { status: 400 });
      }

      // Check for subjective questions
      const evalDatasets = await db.evalDatasets.findMany({
        where: {
          id: { in: evalDatasetIds },
          projectId
        },
        select: { questionType: true }
      });

      const hasSubjectiveQuestions = evalDatasets.some(
        q => q.questionType === 'short_answer' || q.questionType === 'open_ended'
      );

      // If there are subjective questions, a judge model is required
      if (hasSubjectiveQuestions && (!judgeModelId || !judgeProviderId)) {
        return NextResponse.json(
          { code: 400, error: 'Short-answer or open-ended questions found. Please select a judge model for grading' },
          { status: 400 }
        );
      }

      // Judge model must not be the same as any test model
      if (judgeModelId && judgeProviderId) {
        const judgeModel = { modelId: judgeModelId, providerId: judgeProviderId };
        const isJudgeInTestModels = models.some(
          m => m.modelId === judgeModel.modelId && m.providerId === judgeModel.providerId
        );
        if (isJudgeInTestModels) {
          return NextResponse.json(
            { code: 400, error: 'Judge model cannot be the same as a test model' },
            { status: 400 }
          );
        }
      }

      // Everybody in the project may use the same models, but each with their own settings
      const ownModels = (await getOwnModelConfigs(projectId, user.id)).filter(hasOwnKey);
      const findOwn = (modelId, providerId) =>
        ownModels.find(m => m.modelId === modelId && m.providerId === providerId);
      const modelConfigs = models.map(m => findOwn(m.modelId, m.providerId));
      const judgeMissing = judgeModelId && judgeProviderId && !findOwn(judgeModelId, judgeProviderId);
      if (judgeMissing || !modelConfigs.every(Boolean)) {
        return NextResponse.json({ code: 400, error: MODEL_NOT_READY }, { status: 400 });
      }

      // Create one task per model
      const createdTasks = [];

      for (const { modelId, modelName, providerId, providerName } of modelConfigs) {
        // Keep providerId for lookup, add providerName for display
        const modelInfo = {
          modelId,
          modelName: modelName || modelId,
          providerId, // Provider ID (DB ID)
          providerName: providerName || providerId // Provider display name
        };

        // Build task detail
        const taskDetail = {
          evalDatasetIds,
          judgeModelId: judgeModelId || null,
          judgeProviderId: judgeProviderId || null,
          hasSubjectiveQuestions,
          // Store custom score anchors
          customScoreAnchors: customScoreAnchors && {
            short_answer: anchorsOf(customScoreAnchors.short_answer),
            open_ended: anchorsOf(customScoreAnchors.open_ended)
          }
        };

        // Create task
        const newTask = await db.task.create({
          data: {
            projectId,
            userId: user.id,
            taskType: 'model-evaluation',
            status: 0, // Processing
            modelInfo: JSON.stringify(modelInfo),
            language: String(language),
            detail: JSON.stringify(taskDetail),
            totalCount: evalDatasetIds.length,
            completedCount: 0,
            note: ''
          }
        });

        createdTasks.push(newTask);

        // Start task processing asynchronously
        processTask(newTask.id).catch(err => {
          console.error(`Failed to start evaluation task: ${newTask.id}`, err);
        });
      }

      return NextResponse.json({
        code: 0,
        data: createdTasks.map(publicTask),
        message: `Successfully created ${createdTasks.length} evaluation tasks`
      });
    } catch (error) {
      console.error('Failed to create evaluation task:', error);
      return NextResponse.json(
        { code: 500, error: 'Failed to create evaluation task', message: error.message },
        { status: 500 }
      );
    }
  }
);
