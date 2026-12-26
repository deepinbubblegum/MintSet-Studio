/**
 * 图片数据集生成任务处理器
 * 负责异步处理图片数据集生成任务，获取所有未生成答案的图片问题并批量处理
 */

import { db as prisma } from '@/lib/db/index';
import { processInParallel } from '@/lib/util/async';
import { updateTask } from './index';
import { publicReason } from './public-reason';
import { assertActive, TaskStoppedError } from '@/lib/services/task-context';
import { getTaskConfig } from '@/lib/db/projects';
import imageService from '@/lib/services/images';
import logger from '@/lib/util/logger';

/**
 * 处理图片数据集生成任务
 * 查询未生成答案的图片问题并批量处理
 * @param {Object} task 任务对象
 * @returns {Promise<void>}
 */
export async function processImageDatasetGenerationTask(task) {
  try {
    console.log(`Starting image dataset generation task: ${task.id}`);

    const modelInfo = task.model;

    const projectId = task.projectId;

    // 1. 查询未生成答案的图片问题
    console.log(`Starting image dataset generation for project ${projectId}`);
    const imageQuestionsWithoutAnswers = await prisma.questions.findMany({
      where: {
        projectId,
        answered: false,
        imageId: { not: null } // 只查询图片问题
      }
    });

    // 如果没有需要处理的问题，直接完成任务
    if (imageQuestionsWithoutAnswers.length === 0) {
      await updateTask(task.id, {
        status: 1,
        completedCount: 0,
        totalCount: 0,
        detail: 'No image questions to process',
        note: '',
        endTime: new Date()
      });
      return;
    }

    // 获取任务配置，包括并发限制
    const taskConfig = await getTaskConfig(projectId);
    const concurrencyLimit = taskConfig?.concurrencyLimit || 2;

    // 更新任务总数
    const totalCount = imageQuestionsWithoutAnswers.length;
    await updateTask(task.id, {
      totalCount,
      detail: `Image questions to process: ${totalCount}`,
      note: ''
    });

    // 2. 批量处理每个图片问题
    let successCount = 0;
    let errorCount = 0;
    const reasons = new Set();
    let totalDatasets = 0;

    // 单个图片问题处理函数
    const processImageQuestion = async question => {
      try {
        await assertActive();

        // 调用图片数据集生成服务
        await imageService.generateDatasetForImage(projectId, question.imageId, question, {
          model: modelInfo,
          language: task.language
        });

        // 增加成功计数
        successCount++;
        totalDatasets++;

        // 更新任务进度
        await updateTask(task.id, {
          completedCount: successCount + errorCount,
          detail: `Processed: ${successCount + errorCount}/${totalCount}, succeeded: ${successCount}, failed: ${errorCount}, datasets generated: ${totalDatasets}`
        });

        return { success: true, questionId: question.id };
      } catch (error) {
        if (error instanceof TaskStoppedError) throw error;
        console.error(`Error processing image question ${question.id}:`, String(error));
        errorCount++;
        const reason = await publicReason(error);
        reasons.add(reason);

        // 更新任务进度
        await updateTask(task.id, {
          completedCount: successCount + errorCount,
          detail: `Processed: ${successCount + errorCount}/${totalCount}, succeeded: ${successCount}, failed: ${errorCount}, datasets generated: ${totalDatasets}, latest error: ${reason}`
        });

        return { success: false, questionId: question.id, error: reason };
      }
    };

    // 并行处理所有图片问题
    await processInParallel(
      imageQuestionsWithoutAnswers,
      processImageQuestion,
      concurrencyLimit,
      async (completed, total) => {
        console.log(`Image dataset generation progress: ${completed}/${total}`);
      }
    );

    // 任务完成，更新状态
    const finalStatus = errorCount > 0 && successCount === 0 ? 2 : 1;
    const errorSummary = reasons.size ? `, errors: ${[...reasons].slice(0, 3).join(' | ')}` : '';
    const finalNote = `Processed: ${successCount + errorCount}/${totalCount}, succeeded: ${successCount}, failed: ${errorCount}, datasets generated: ${totalDatasets}${errorSummary}`;
    await updateTask(task.id, {
      status: finalStatus,
      completedCount: successCount + errorCount,
      detail: '',
      note: finalNote,
      endTime: new Date()
    });

    console.log(`Image dataset generation task completed: ${task.id}`);
  } catch (error) {
    if (error instanceof TaskStoppedError) throw error;
    const reason = await publicReason(error);
    console.error(`Image dataset generation task failed: ${task.id}`, String(error));
    await updateTask(task.id, {
      status: 2,
      detail: `Processing failed: ${reason}`,
      note: `Processing failed: ${reason}`
    });
  }
}
