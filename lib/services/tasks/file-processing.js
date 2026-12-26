/**
 * 文件处理任务
 */
import { splitProjectFile } from '@/lib/file/text-splitter';
import { handleDomainTree } from '@/lib/util/domain-tree';
import { processPdf, getFilePageCount } from '@/lib/file/file-process/pdf';
import { getProject } from '@/lib/db/projects';
import { db as prisma } from '@/lib/db/index';
import { TASK } from '@/constant';
import { updateTask } from './index';
import { errorSummary, publicReason } from './public-reason';
import { loadModel } from '@/lib/services/model-access';
import { assertActive, TaskStoppedError } from '@/lib/services/task-context';

/** The files of a task with their names, which are only looked up in the project of the task */
async function findFiles(projectId, ids) {
  const files = await prisma.uploadFiles.findMany({
    where: { projectId, id: { in: ids } },
    select: { id: true, fileName: true }
  });
  return ids.map(fileId => {
    const file = files.find(({ id }) => id === fileId);
    if (!file) throw new Error(`File not found: ${fileId}`);
    return { fileId, fileName: file.fileName };
  });
}

/**
 * 处理文件处理任务
 * @param {Object} task 任务对象
 */
export async function processFileProcessingTask(task) {
  const taskMessage = {
    current: {
      fileName: '',
      processedPage: 0,
      totalPage: 0
    },
    stepInfo: '',
    processedFiles: 0,
    totalFiles: 0,
    errorList: [],
    finishedList: []
  };
  try {
    console.log(`start processing file processing task: ${task.id}`);

    const params = JSON.parse(task.note);
    const { strategy = 'default', visionModelConfigId, domainTreeAction } = params;
    // Never from the note, which came from a browser
    const { projectId, userId } = task;
    if (strategy === 'vision') await assertActive(visionModelConfigId);
    const visionModel =
      strategy === 'vision' && (await loadModel({ projectId, userId, modelConfigId: visionModelConfigId }));
    const fileList = await findFiles(
      projectId,
      params.fileList.map(({ fileId }) => fileId)
    );

    // 记录文件总数
    taskMessage.totalFiles = fileList.length;

    // 计算转换总页数
    const totalPages = await getFilePageCount(projectId, fileList);

    // 更新任务信息
    taskMessage.stepInfo = `Total ${taskMessage.totalFiles} files to process, total ${totalPages} pages`;

    // 更新任务状态
    await updateTask(task.id, {
      status: TASK.STATUS.PROCESSING,
      totalCount: totalPages + 1, // 总页数 + 领域树处理
      detail: JSON.stringify(taskMessage),
      startTime: new Date()
    });

    //进行文本分割
    let fileResult = {
      totalChunks: 0,
      chunks: [],
      toc: ''
    };

    const project = await getProject(projectId);

    // 循环处理文件
    for (const file of fileList) {
      try {
        await assertActive();
        taskMessage.current.fileName = file.fileName;
        taskMessage.current.processedPage = 1; // 重置当前处理页数
        taskMessage.current.totalPage = file.pageCount || 1; // 设置当前文件总页数

        await updateTask(task.id, {
          status: TASK.STATUS.PROCESSING,
          totalCount: totalPages + 1, // 总页数 + 领域树处理
          detail: JSON.stringify(taskMessage),
          startTime: new Date()
        });

        if (file.fileName.endsWith('.pdf')) {
          const result = await processPdf(strategy, projectId, file.fileName, {
            updateTask: updateTask,
            task: task,
            visionModel,
            message: taskMessage
          });
          // The conversion takes long and its library asks the AI by itself
          await assertActive(visionModel?.id);
          //确认文件处理状态
          if (!result.success) {
            throw new Error(result.error || `File processing failed`);
          }
        }

        // 文本分割
        const { toc, chunks, totalChunks } = await splitProjectFile(projectId, file);
        fileResult.toc += toc;
        fileResult.chunks.push(...chunks);
        fileResult.totalChunks += totalChunks;
        console.log(projectId, file.fileName, `${file.fileName} Text split completed`);

        // 更新任务信息
        taskMessage.finishedList.push(file);
        taskMessage.processedFiles++;
        await updateTask(task.id, {
          completedCount: task.completedCount + file.pageCount, // 已处理页数
          detail: JSON.stringify(taskMessage), // 更新任务信息
          updateAt: new Date()
        });
        task.completedCount += file.pageCount; // 更新任务已完成页数
      } catch (error) {
        if (error instanceof TaskStoppedError) throw error;
        taskMessage.errorList.push(`Processing file ${file.fileName} failed: ${await publicReason(error)}`);
        // Not the whole error, because a failed request holds the settings of the model
        console.error(`Processing file ${file.fileName} failed:`, String(error));
        //将文件粒度的任务信息存储到任务详情中
        await updateTask(task.id, {
          detail: JSON.stringify(taskMessage)
        });
      }
    }

    if (taskMessage.processedFiles === 0) throw new Error('none of the files could be processed');

    console.log('domainTreeAction', domainTreeAction);
    const { processedFiles, totalFiles, errorList } = taskMessage;
    // Only the note is shown once the task has ended
    const failedFiles = errorList.length > 0 && {
      note: `Processed: ${totalFiles}/${totalFiles}, succeeded: ${processedFiles}, failed: ${errorList.length}${errorSummary(new Set(errorList))}`
    };
    try {
      await assertActive();
      // 调用领域树处理模块
      const tags = await handleDomainTree({
        projectId,
        newToc: fileResult.toc,
        model: task.model,
        language: task.language,
        action: domainTreeAction,
        fileList,
        project
      });
      if (!Array.isArray(tags)) throw new Error('the files were split, but the AI returned no usable domain tree');

      //整个转换任务=》文本分割=》领域树构造结束后 转换完成
      console.log(`File processing completed successfully`);
      // 更新任务进度
      taskMessage.stepInfo = `File processing completed successfully`;
      await updateTask(task.id, {
        completedCount: totalPages + 1,
        status: TASK.STATUS.COMPLETED,
        detail: JSON.stringify(taskMessage),
        ...failedFiles
      });
    } catch (error) {
      if (error instanceof TaskStoppedError) throw error;
      console.error(`processing failed:`, String(error));
      const reason = [...errorList, await publicReason(error)].join(' | ');
      taskMessage.stepInfo = `File processing failed: ${reason}`;
      // 更新任务状态为失败
      await updateTask(task.id, {
        status: TASK.STATUS.FAILED,
        completedCount: 0,
        detail: JSON.stringify(taskMessage),
        note: `Processing failed: ${reason}`,
        endTime: new Date()
      });
      return;
    }
    console.log(`task ${task.id} finished`);
  } catch (error) {
    if (error instanceof TaskStoppedError) throw error;
    console.error('pdf processing failed:', String(error));
    const reason = [...taskMessage.errorList, await publicReason(error)].join(' | ');
    taskMessage.stepInfo = `File processing failed: ${reason}`;
    await updateTask(task.id, {
      status: TASK.STATUS.FAILED,
      detail: JSON.stringify(taskMessage),
      note: `Processing failed: ${reason}`,
      endTime: new Date()
    });
  }
}

export default {
  processFileProcessingTask
};
