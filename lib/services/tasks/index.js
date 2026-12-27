/**
 * 任务服务层入口文件
 * 根据任务类型分配处理函数
 */

import { db as prisma } from '@/lib/db/index';
import { TASK } from '@/constant';
import { processQuestionGenerationTask } from './question-generation';
import { processFileProcessingTask } from './file-processing';
import { processAnswerGenerationTask } from './answer-generation';
import { processDataCleaningTask } from './data-cleaning';
import { processDatasetEvaluationTask } from './dataset-evaluation';
import { processMultiTurnGenerationTask } from './multi-turn-generation';
import { processDataDistillationTask } from './data-distillation';
import { processImageQuestionGenerationTask } from './image-question-generation';
import { processImageDatasetGenerationTask } from './image-dataset-generation';
import { processEvalGenerationTask } from './eval-generation';
import { processModelEvaluationTask } from './model-evaluation';
import { processAutopilotTask } from './autopilot';
import { publicReason } from './public-reason';
import { parseTaskChunkIds } from './chunk-ids';
import { HttpError } from '@/lib/auth/access';
import { loadModel } from '@/lib/services/model-access';
import { assertActive, runTask, TaskStoppedError } from '@/lib/services/task-context';
import './recovery';

const PROCESSORS = {
  'question-generation': processQuestionGenerationTask,
  'file-processing': processFileProcessingTask,
  'answer-generation': processAnswerGenerationTask,
  'data-cleaning': processDataCleaningTask,
  'dataset-evaluation': processDatasetEvaluationTask,
  'multi-turn-generation': processMultiTurnGenerationTask,
  'data-distillation': processDataDistillationTask,
  'image-question-generation': processImageQuestionGenerationTask,
  'image-dataset-generation': processImageDatasetGenerationTask,
  'eval-generation': processEvalGenerationTask,
  'model-evaluation': processModelEvaluationTask,
  autopilot: processAutopilotTask
};

// These look up at the start what is left to do, so a second one would do the same work and pay for it again
const TAKES_WHAT_IS_LEFT = [
  'question-generation',
  'answer-generation',
  'data-cleaning',
  'dataset-evaluation',
  'multi-turn-generation',
  'image-question-generation',
  'image-dataset-generation',
  'eval-generation',
  'data-distillation',
  'autopilot'
];

/**
 * Creates a task and starts it in the background
 * @param {object} data - the row, without its status
 * @returns {Promise<object>} the row. Throws 409 while the same work is being done, unless it is for selected blocks
 */
export async function startTask(data) {
  const { projectId, taskType, note } = data;
  const task = await prisma.$transaction(async tx => {
    if (TAKES_WHAT_IS_LEFT.includes(taskType) && parseTaskChunkIds(note).length === 0) {
      const running = await tx.task.count({ where: { projectId, taskType, status: TASK.STATUS.PROCESSING } });
      if (running > 0) throw new HttpError(409, 'A task of this type is already running in this project');
      const withFiles = { projectId, taskType: 'autopilot', status: TASK.STATUS.PROCESSING };
      if (
        ['question-generation', 'answer-generation'].includes(taskType) &&
        (await tx.task.count({ where: { ...withFiles, detail: { contains: '"fileIds":' } } })) > 0
      )
        throw new HttpError(409, 'The autopilot is making questions and answers in this project. Wait until it ends');
    }
    return tx.task.create({ data: { ...data, status: TASK.STATUS.PROCESSING, completedCount: 0 } });
  });
  processTask(task.id).catch(error => {
    console.error(`Task startup failed: ${task.id}`, String(error));
  });
  return task;
}

/**
 * 处理异步任务，所有任务的唯一入口
 * Processors get the row with its model, key included, as task.model. They throw TaskStoppedError on.
 * @param {string} taskId - 任务ID
 * @returns {Promise<void>}
 */
export async function processTask(taskId) {
  try {
    // 获取任务信息
    const task = await prisma.task.findUnique({ where: { id: taskId } });

    if (!task) {
      console.error(`Task not found: ${taskId}`);
      return;
    }

    // 如果任务已经结束，不再处理
    if (task.status !== TASK.STATUS.PROCESSING) {
      console.log(`Task already finished; skipping: ${taskId}`);
      return;
    }

    const processor = PROCESSORS[task.taskType];
    if (!processor) throw new Error(`Unknown task type: ${task.taskType}`);

    await runTask(task, async () => {
      // Access can have ended just before the row was made
      await assertActive();
      const { projectId, userId, modelConfigId } = task;
      // File tasks that keep the domain tree have no model
      const model = modelConfigId ? await loadModel({ projectId, userId, modelConfigId }) : null;
      await processor({ ...task, model });
    });
  } catch (error) {
    if (error instanceof TaskStoppedError) {
      console.log(`Task stopped: ${taskId}`);
      return;
    }
    console.error(`Failed to process task: ${taskId}`, String(error));
    await updateTask(taskId, { status: TASK.STATUS.FAILED, note: `Processing failed: ${await publicReason(error)}` });
  }
}

/**
 * 更新任务状态，仅限仍在处理中的任务：迟到的结果不能覆盖“已中断”
 * @param {string} taskId - 任务ID
 * @param {object} data - 更新数据
 * @returns {Promise<object|null>} - 更新后的任务，任务已结束时为 null
 */
export async function updateTask(taskId, data) {
  try {
    // 如果更新状态为完成或失败，且未提供结束时间，则自动添加
    if ((data.status === TASK.STATUS.COMPLETED || data.status === TASK.STATUS.FAILED) && !data.endTime) {
      data.endTime = new Date();
    }

    // 更新任务
    const [updatedTask] = await prisma.task.updateManyAndReturn({
      where: { id: taskId, status: TASK.STATUS.PROCESSING },
      data
    });

    return updatedTask ?? null;
  } catch (error) {
    console.error(`Failed to update task status: ${taskId}`, error);
    throw error;
  }
}
