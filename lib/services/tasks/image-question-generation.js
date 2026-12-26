/**
 * 图片问题生成任务处理服务
 */

import { db as prisma } from '@/lib/db/index';
import { processInParallel } from '@/lib/util/async';
import { updateTask } from './index';
import { publicReason } from './public-reason';
import { assertActive, TaskStoppedError } from '@/lib/services/task-context';
import { getTaskConfig } from '@/lib/db/projects';
import imageService from '@/lib/services/images';

/**
 * 处理图片问题生成任务
 * @param {object} task - 任务对象
 * @returns {Promise<void>}
 */
export async function processImageQuestionGenerationTask(task) {
  try {
    console.log(`Starting image question generation task: ${task.id}`);

    const modelInfo = task.model;

    // 解析任务备注，获取问题数量配置
    let questionCount = 3; // 默认值
    if (task.note) {
      try {
        const noteData = JSON.parse(task.note);
        if (noteData.questionCount && noteData.questionCount >= 1 && noteData.questionCount <= 10) {
          questionCount = noteData.questionCount;
        }
      } catch (error) {
        console.warn('Failed to parse task note, using default question count:', String(error));
      }
    }

    console.log(`Each image will generate ${questionCount} questions`);

    // 获取项目配置
    const taskConfig = await getTaskConfig(task.projectId);
    const concurrencyLimit = taskConfig?.concurrencyLimit || 2;

    // 1. 先查询所有已有问题的图片ID（一次查询，高效）
    const imagesWithQuestions = await prisma.questions.findMany({
      where: {
        projectId: task.projectId,
        imageId: { not: null }
      },
      select: {
        imageId: true
      },
      distinct: ['imageId']
    });

    const imageIdsWithQuestions = new Set(imagesWithQuestions.map(q => q.imageId));

    // 2. 查询所有图片
    const allImages = await prisma.images.findMany({
      where: {
        projectId: task.projectId
      }
    });

    // 3. 过滤出没有问题的图片
    const imagesWithoutQuestions = allImages.filter(image => !imageIdsWithQuestions.has(image.id));

    if (imagesWithoutQuestions.length === 0) {
      console.log(`No images require question generation for project ${task.projectId}`);
      await updateTask(task.id, {
        status: 1,
        completedCount: 0,
        totalCount: 0,
        note: 'No images require question generation'
      });
      return;
    }

    // 更新任务总数
    const totalCount = imagesWithoutQuestions.length;
    await updateTask(task.id, {
      totalCount,
      detail: `Images to process: ${totalCount}`
    });

    // 3. 批量处理每个图片
    let successCount = 0;
    let errorCount = 0;
    const reasons = new Set();
    let totalQuestions = 0;

    // 单个图片处理函数
    const processImage = async image => {
      try {
        await assertActive();

        // 调用图片问题生成服务
        const data = await imageService.generateQuestionsForImage(task.projectId, image.id, {
          model: modelInfo,
          language: task.language,
          count: questionCount // 使用任务配置的问题数量
        });

        // 增加成功计数
        successCount++;
        totalQuestions += data.total || 0;

        // 更新任务进度
        await updateTask(task.id, {
          completedCount: successCount + errorCount,
          detail: `Processed: ${successCount + errorCount}/${totalCount}, succeeded: ${successCount}, failed: ${errorCount}, questions generated: ${totalQuestions}`
        });

        return { success: true, imageId: image.id, imageName: image.imageName, total: data.total || 0 };
      } catch (error) {
        if (error instanceof TaskStoppedError) throw error;
        console.error(`Error processing image ${image.imageName}:`, String(error));
        errorCount++;
        const reason = await publicReason(error);
        reasons.add(reason);

        // 更新任务进度
        await updateTask(task.id, {
          completedCount: successCount + errorCount,
          detail: `Processed: ${successCount + errorCount}/${totalCount}, succeeded: ${successCount}, failed: ${errorCount}, questions generated: ${totalQuestions}, latest error: ${reason}`
        });

        return { success: false, imageId: image.id, imageName: image.imageName, error: reason };
      }
    };

    // 并行处理所有图片，使用任务设置中的并发限制
    await processInParallel(imagesWithoutQuestions, processImage, concurrencyLimit, async (completed, total) => {
      console.log(`Image question generation progress: ${completed}/${total}`);
    });

    // 任务完成，更新状态
    const finalStatus = errorCount > 0 && successCount === 0 ? 2 : 1; // 如果全部失败，标记为失败；否则标记为完成
    const errorSummary = reasons.size ? `, errors: ${[...reasons].slice(0, 3).join(' | ')}` : '';
    const finalNote = `Processed: ${successCount + errorCount}/${totalCount}, succeeded: ${successCount}, failed: ${errorCount}, questions generated: ${totalQuestions}${errorSummary}`;
    await updateTask(task.id, {
      status: finalStatus,
      completedCount: successCount + errorCount,
      detail: '',
      note: finalNote,
      endTime: new Date()
    });

    console.log(`Image question generation task completed: ${task.id}`);
  } catch (error) {
    if (error instanceof TaskStoppedError) throw error;
    const reason = await publicReason(error);
    console.error(`Image question generation task failed: ${task.id}`, String(error));
    await updateTask(task.id, {
      status: 2,
      detail: `Processing failed: ${reason}`,
      note: `Processing failed: ${reason}`
    });
  }
}
