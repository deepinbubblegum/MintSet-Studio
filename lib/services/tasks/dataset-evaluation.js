/**
 * 数据集评估任务处理器
 * 处理批量数据集质量评估的异步任务
 */

import { processInParallel } from '@/lib/util/async';
import { updateTask } from './index';
import { errorSummary, publicReason } from './public-reason';
import { assertActive, TaskStoppedError } from '@/lib/services/task-context';
import { getDatasetsByPagination } from '@/lib/db/datasets';
import { evaluateDataset } from '@/lib/services/datasets/evaluation';
import { getTaskConfig } from '@/lib/db/projects';
import { TASK } from '@/constant';

/**
 * 处理数据集评估任务
 * @param {object} task - 任务对象
 */
export async function processDatasetEvaluationTask(task) {
  const { id: taskId, projectId, model, language } = task;

  try {
    console.log(`Starting dataset evaluation task: ${taskId}`);

    // 更新任务状态为处理中
    await updateTask(taskId, {
      status: TASK.STATUS.PROCESSING,
      startTime: new Date().toISOString()
    });

    // 1. 查找所有未评估的数据集（没有评分，也没有 AI 评估结论；AI 可能给出 0 分）
    console.log(`Searching unevaluated datasets in project ${projectId}...`);

    const unevaluatedDatasets = [];
    let page = 1;
    const pageSize = 2000;
    let hasMore = true;

    while (hasMore) {
      const response = await getDatasetsByPagination(projectId, page, pageSize, {
        // 不传递任何筛选条件，获取所有数据集
      });

      console.log(`Fetched page ${page}, total ${response.data?.length || 0} datasets`);

      if (response.data && response.data.length > 0) {
        // 在内存中筛选未评估的数据集
        const unscored = response.data.filter(dataset => !dataset.score && !dataset.aiEvaluation);
        unevaluatedDatasets.push(...unscored);

        page++;
        hasMore = response.data.length === pageSize;
      } else {
        hasMore = false;
      }
    }

    console.log(`Found ${unevaluatedDatasets.length} unevaluated datasets`);

    if (unevaluatedDatasets.length === 0) {
      await updateTask(taskId, {
        status: TASK.STATUS.COMPLETED,
        endTime: new Date().toISOString(),
        completedCount: 0,
        totalCount: 0,
        note: 'No datasets require evaluation'
      });
      return;
    }

    // 获取任务配置，包括并发限制
    const taskConfig = await getTaskConfig(projectId);
    const concurrencyLimit = taskConfig.concurrencyLimit || 5;

    // 更新任务总数
    const totalCount = unevaluatedDatasets.length;
    await updateTask(taskId, {
      totalCount,
      detail: `Datasets to evaluate: ${totalCount}`,
      note: ''
    });

    // 2. 批量处理每个数据集
    let successCount = 0;
    let errorCount = 0;
    const reasons = new Set();

    // 单个数据集处理函数
    const processDataset = async dataset => {
      try {
        await assertActive();

        // 调用数据集评估服务
        const result = await evaluateDataset(projectId, dataset.id, model, language, true);

        if (result.success) {
          console.log(
            `Dataset ${dataset.id} evaluated. Score: ${result.data.score}, progress: ${successCount + errorCount}/${totalCount}`
          );
          successCount++;
        } else {
          console.error(`Failed to evaluate dataset ${dataset.id}:`, result.error);
          errorCount++;
          reasons.add(await publicReason(result.error));
        }

        // 更新任务进度
        const progressNote = `Processed: ${successCount + errorCount}/${totalCount}, succeeded: ${successCount}, failed: ${errorCount}`;
        await updateTask(taskId, {
          completedCount: successCount + errorCount,
          detail: progressNote,
          note: progressNote
        });

        return { success: result.success, datasetId: dataset.id, ...result };
      } catch (error) {
        if (error instanceof TaskStoppedError) throw error;
        console.error(`Error processing dataset ${dataset.id}:`, String(error));
        errorCount++;
        reasons.add(await publicReason(error));

        // 更新任务进度
        const progressNote = `Processed: ${successCount + errorCount}/${totalCount}, succeeded: ${successCount}, failed: ${errorCount}`;
        await updateTask(taskId, {
          completedCount: successCount + errorCount,
          detail: progressNote,
          note: progressNote
        });

        return { success: false, datasetId: dataset.id, error: error.message };
      }
    };

    // 并行处理所有数据集，使用任务设置中的并发限制
    await processInParallel(unevaluatedDatasets, processDataset, concurrencyLimit, async (completed, total) => {});

    const evaluationResults = {
      success: successCount,
      failed: errorCount,
      results: [] // 简化结果存储
    };

    // 3. 更新任务完成状态
    // 如果任务没有被中断，根据处理结果更新状态
    const finalStatus = errorCount > 0 && successCount === 0 ? TASK.STATUS.FAILED : TASK.STATUS.COMPLETED;
    const endTime = new Date().toISOString();
    const note = `Processed: ${successCount + errorCount}/${totalCount}, succeeded: ${successCount}, failed: ${errorCount}${errorSummary(reasons)}`;

    await updateTask(taskId, {
      status: finalStatus,
      endTime,
      completedCount: successCount + errorCount,
      note,
      detail: `Total: ${totalCount}, succeeded: ${successCount}, failed: ${errorCount}`
    });

    console.log(`Dataset evaluation task completed: ${taskId}, ${note}`);
  } catch (error) {
    if (error instanceof TaskStoppedError) throw error;
    const reason = await publicReason(error);
    console.error(`Dataset evaluation task failed: ${taskId}`, String(error));

    // 更新任务为失败状态
    await updateTask(taskId, {
      status: TASK.STATUS.FAILED,
      endTime: new Date().toISOString(),
      note: `Processing failed: ${reason}`
    });

    throw error;
  }
}
