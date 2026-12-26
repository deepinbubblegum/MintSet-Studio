import { projectFile } from '@/lib/util/project-file';
import { redactError } from '@/lib/util/redact';
import { getTaskConfig } from '@/lib/db/projects';
import { withAiRelay } from '@/lib/services/ai-relay';
import { assertActive, currentSignal, TaskStoppedError } from '@/lib/services/task-context';
import convertPrompt from './prompt/pdfToMarkdown';
import convertPromptEn from './prompt/pdfToMarkdownEn';
import reTitlePrompt from './prompt/optimalTitle';
import reTitlePromptEn from './prompt/optimalTitleEn';
import { AsyncLocalStorage } from 'async_hooks';
import path from 'path';

export async function visionProcessing(projectId, fileName, options = {}) {
  try {
    const { updateTask, task, message, visionModel: model } = options;

    let taskCompletedCount = task.completedCount;

    console.log('executing vision conversion strategy......');

    // 获取项目路径
    const filePath = await projectFile(projectId, 'files', fileName);

    // 获取项目配置
    const taskConfig = await getTaskConfig(projectId);

    if (!model) {
      throw new Error('please check if pdf conversion vision model is configured');
    }

    if (model.type !== 'vision') {
      throw new Error(
        `${model.modelName}(${model.providerName}) this model is not a vision model, please check [model configuration]`
      );
    }

    if (!model.apiKey) {
      throw new Error(
        `${model.modelName}(${model.providerName}) this model has no api key configured, please check [model configuration]`
      );
    }

    // PDF conversion keeps the source language, so Thai reuses the English instructions
    const useEn = ['en', 'th'].includes(task.language);
    const convert = useEn ? convertPromptEn : convertPrompt;
    const reTitle = useEn ? reTitlePromptEn : reTitlePrompt;

    //创建临时文件夹分割不同任务产生的临时图片文件，防止同时读写一个文件夹，导致内容出错
    const config = {
      pdfPath: filePath,
      outputDir: path.dirname(filePath),
      model: model.modelId,
      useFullPage: true,
      verbose: false,
      concurrency: taskConfig.visionConcurrencyLimit,
      prompt: convert(),
      textPrompt: reTitle(),
      onProgress: async ({ current, total, taskStatus }) => {
        if (updateTask && task.id) {
          message.current.processedPage = current;
          message.setpInfo = `processing ${fileName} ${current}/${total} pages progress: ${(current / total) * 100}% `;
          await updateTask(task.id, {
            completedCount: taskCompletedCount + current,
            detail: JSON.stringify(message)
          });
        }
      }
    };

    console.log('vision strategy: starting pdf file processing');

    const { parsePdf } = await import('pdf2md-js');
    // The library asks the AI by itself, and writes to the log what goes wrong
    const relay = {
      endpoint: model.endpoint,
      apiKey: model.apiKey,
      check: AsyncLocalStorage.bind(() => assertActive(model.id)),
      signal: currentSignal()
    };
    // It writes the file after its last request, so a stop leaves none
    await withAiRelay(relay, ({ baseUrl, token }) => parsePdf(filePath, { ...config, baseUrl, apiKey: token }));

    //转换结束
    return { success: true };
  } catch (error) {
    if (error instanceof TaskStoppedError) throw error;
    const safeError = redactError(error, options.visionModel?.apiKey);
    console.error('vision strategy processing error:', safeError.message);
    throw safeError;
  }
}

export default {
  visionProcessing
};
