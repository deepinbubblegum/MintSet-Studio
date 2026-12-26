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
import { publicReason } from './public-reason';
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
  'model-evaluation': processModelEvaluationTask
};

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

/**
 * 启动任务处理器
 * 轮询数据库中的待处理任务并执行
 */
export async function startTaskProcessor() {
  try {
    console.log('Starting task processor...');

    // 查找所有处理中的任务
    const pendingTasks = await prisma.task.findMany({
      where: { status: TASK.STATUS.PROCESSING }
    });

    if (pendingTasks.length > 0) {
      console.log(`Found ${pendingTasks.length} pending tasks`);

      // 处理所有待处理任务
      for (const task of pendingTasks) {
        console.log(`Processing task: ${task.id}`);
        processTask(task.id).catch(err => {
          console.error(`Task processing failed: ${task.id}`, err);
        });
      }
    } else {
      console.log('No pending tasks');
    }
  } catch (error) {
    console.error('Failed to start task processor', error);
  }
}
