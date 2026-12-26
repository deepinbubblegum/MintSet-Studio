/**
 * 模型评估任务处理服务
 * 调用评估服务层完成单题评估
 */

import { db as prisma } from '@/lib/db/index';
import { TASK } from '@/constant';
import { updateTask } from './index';
import { publicReason } from './public-reason';
import { assertActive, TaskStoppedError } from '@/lib/services/task-context';
import { getTaskConfig } from '@/lib/db/projects';
import { processInParallel } from '@/lib/util/async';
import { loadModel } from '@/lib/services/model-access';
import { EVAL_STATUS, evaluateSingleQuestion } from '@/lib/services/evaluation';

/**
 * 处理模型评估任务
 * @param {Object} task - 任务对象
 */
export async function processModelEvaluationTask(task) {
  const { id: taskId, projectId, detail, model: testModelConfig, language } = task;

  try {
    console.log(`Model evaluation task started: ${taskId}, project: ${projectId}`);

    // 解析任务详情
    const taskDetail = typeof detail === 'string' ? JSON.parse(detail) : detail;

    const { evalDatasetIds, judgeModelConfigId, judgeModelId, judgeProviderId, customScoreAnchors } = taskDetail;
    const { modelId, providerId } = testModelConfig;

    console.log(
      `Using test model ${providerId}/${modelId}` +
        (judgeModelId && judgeProviderId ? `, judge model ${judgeProviderId}/${judgeModelId}` : '')
    );

    // 获取教师模型配置
    if (judgeModelConfigId) await assertActive(judgeModelConfigId);
    const judgeModelConfig = judgeModelConfigId
      ? await loadModel({ projectId, userId: task.userId, modelConfigId: judgeModelConfigId })
      : null;

    // 获取要评估的题目
    const evalDatasets = await prisma.evalDatasets.findMany({
      where: { id: { in: evalDatasetIds }, projectId }
    });

    if (evalDatasets.length === 0) {
      throw new Error('No eval datasets found for this task');
    }

    console.log(`Loaded ${evalDatasets.length} eval questions for task: ${taskId}`);

    await updateTask(taskId, { totalCount: evalDatasets.length });

    let completedCount = 0;
    let totalScore = 0;
    let gradedCount = 0;
    let lastError = '';

    const { concurrencyLimit } = await getTaskConfig(projectId);
    const evaluate = async evalDataset => {
      // 检查任务是否被中断
      await assertActive();

      try {
        // 获取该题型对应的自定义评分规则
        const scoreAnchorsForType = customScoreAnchors?.[evalDataset.questionType] || null;

        // 调用服务层进行单题评估
        const result = await evaluateSingleQuestion({
          evalDataset,
          testModelConfig,
          judgeModelConfig,
          projectId,
          language,
          customScoreAnchors: scoreAnchorsForType
        });

        // 保存评估结果
        await saveEvalResult(projectId, taskId, evalDataset.id, result);
        if (result.status === EVAL_STATUS.API_ERROR) {
          lastError = result.errorMessage;
        } else {
          totalScore += result.score;
          gradedCount++;
        }
      } catch (error) {
        if (error instanceof TaskStoppedError) throw error;
        console.error(`Failed to evaluate question: ${evalDataset.id}`, String(error));
        const reason = await publicReason(error);
        lastError = reason;
        await saveEvalResult(projectId, taskId, evalDataset.id, {
          modelAnswer: '',
          score: 0,
          isCorrect: false,
          judgeResponse: `Evaluation failed: ${reason}`,
          duration: 0,
          status: EVAL_STATUS.API_ERROR,
          errorMessage: reason
        });
      }

      completedCount++;
      if (completedCount % 10 === 0 || completedCount === evalDatasets.length) {
        console.log(
          `Model evaluation progress: ${completedCount}/${evalDatasets.length} questions completed for task ${taskId}`
        );
      }
      await updateTask(taskId, { completedCount });
    };
    await processInParallel(evalDatasets, evaluate, concurrencyLimit || 5);

    if (gradedCount === 0) throw new Error(`no question could be graded: ${lastError}`);

    // 计算最终得分并完成任务，没有得分的题目不计入
    const finalScore = (totalScore / gradedCount) * 100;
    const updatedDetail = {
      ...taskDetail,
      finalScore: parseFloat(finalScore.toFixed(2)),
      totalQuestions: evalDatasets.length,
      totalScore: parseFloat(totalScore.toFixed(4))
    };

    await updateTask(taskId, {
      status: TASK.STATUS.COMPLETED,
      detail: JSON.stringify(updatedDetail)
    });

    console.log(`Model evaluation task completed: ${taskId}, score: ${finalScore.toFixed(2)}%`);
  } catch (error) {
    if (error instanceof TaskStoppedError) throw error;
    console.error(`Model evaluation task failed: ${taskId}`, String(error));
    await updateTask(taskId, {
      status: TASK.STATUS.FAILED,
      note: `Evaluation failed: ${await publicReason(error)}`
    });
  }
}

/**
 * 保存评估结果
 */
async function saveEvalResult(projectId, taskId, evalDatasetId, result) {
  const { modelAnswer, score, isCorrect, judgeResponse, duration = 0, status = 0, errorMessage = '' } = result;

  await prisma.evalResults.upsert({
    where: { taskId_evalDatasetId: { taskId, evalDatasetId } },
    update: {
      modelAnswer,
      score,
      isCorrect,
      judgeResponse,
      duration,
      status,
      errorMessage
    },
    create: {
      projectId,
      taskId,
      evalDatasetId,
      modelAnswer,
      score,
      isCorrect,
      judgeResponse,
      duration,
      status,
      errorMessage
    }
  });
}
