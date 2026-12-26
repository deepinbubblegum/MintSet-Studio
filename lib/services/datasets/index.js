import { getChunkOfQuestion, getQuestionById, updateQuestion, getQuestionTemplateById } from '@/lib/db/questions';
import { createDataset, updateUnchangedDataset } from '@/lib/db/datasets';
import { getAnswerPrompt } from '@/lib/llm/prompts/answer';
import { getEnhancedAnswerPrompt } from '@/lib/llm/prompts/enhancedAnswer';
import { getOptimizeCotPrompt } from '@/lib/llm/prompts/optimizeCot';
import { getSynthesizeCotPrompt } from '@/lib/llm/prompts/synthesizeCot';
import { safeParseJSON } from '@/lib/llm/common/util';
import { getActiveGaPairsByFileId } from '@/lib/db/ga-pairs';
import { nanoid } from 'nanoid';
import LLMClient from '@/lib/llm/core/index';
import { TaskStoppedError } from '@/lib/services/task-context';
import logger from '@/lib/util/logger';

/**
 * 优化思维链
 * @param {string} originalQuestion - 原始问题
 * @param {string} answer - 答案
 * @param {string} originalCot - 原始思维链
 * @param {string} language - 语言
 * @param {object} llmClient - LLM客户端
 * @param {string} id - 数据集ID
 * @param {string} projectId - 项目ID
 */
async function optimizeCot(originalQuestion, answer, originalCot, language, llmClient, id, projectId) {
  try {
    const prompt = await getOptimizeCotPrompt(language, { originalQuestion, answer, originalCot }, projectId);
    const { answer: optimizedAnswer } = await llmClient.getResponseWithCOT(prompt);
    const saved = await updateUnchangedDataset(
      { id, cot: originalCot },
      { cot: optimizedAnswer.replace('优化后的思维链', '') }
    );
    logger.info(saved ? `成功优化思维链: ${originalQuestion}, ID: ${id}` : `Kept the edited reasoning, ID: ${id}`);
  } catch (error) {
    logger.error(`优化思维链失败: ${error.message}`);
    throw error;
  }
}

/**
 * 合成思维链（当模型未返回思维链时，根据问题、文本块和答案手动合成）
 * @param {string} question - 问题
 * @param {string} text - 参考文本块内容
 * @param {string} answer - 答案
 * @param {string} language - 语言
 * @param {object} llmClient - LLM客户端
 * @param {string} projectId - 项目ID
 * @returns {Promise<string>} 合成的思维链
 */
async function synthesizeCot(question, text, answer, language, llmClient, projectId) {
  try {
    const prompt = await getSynthesizeCotPrompt(language, { question, text, answer }, projectId);
    const synthesizedCot = await llmClient.getResponse(prompt);
    logger.info(`成功合成思维链: ${question}`);
    return synthesizedCot;
  } catch (error) {
    if (error instanceof TaskStoppedError) throw error;
    logger.error(`合成思维链失败: ${error.message}`);
    return '';
  }
}

/**
 * 为单个问题生成答案并创建数据集
 * @param {string} projectId - 项目ID
 * @param {string} questionId - 问题ID
 * @param {object} options - 选项
 * @param {string} options.model - 模型名称
 * @param {string} options.language - 语言(中文/en)
 * @param {boolean} [options.waitForCot] - for tasks: what is still running when a task ends is cancelled
 * @returns {Promise<Object>} 生成的数据集
 */
export async function generateDatasetForQuestion(projectId, questionId, options) {
  try {
    const { model, language = '中文', waitForCot = false } = options;

    // 验证参数
    if (!projectId || !questionId || !model) {
      throw new Error('缺少必要参数');
    }

    // 获取问题
    const question = await getQuestionById(questionId);
    const questionTemplate = (await getQuestionTemplateById(question.id)) || { answerType: 'text' };
    if (!question) {
      throw new Error('问题不存在');
    }

    // 获取文本块内容
    const chunk = await getChunkOfQuestion(projectId, question.id);
    if (!chunk) {
      throw new Error('文本块不存在');
    }
    const idDistill = ['Distilled Content', 'Image Chunk'].includes(chunk.name);

    const llmClient = new LLMClient(model);
    let activeGaPairs = [];
    let questionLinkedGaPair = null;
    let useEnhancedPrompt = false;

    if (chunk.fileId && !idDistill) {
      try {
        activeGaPairs = await getActiveGaPairsByFileId(projectId, chunk.fileId);
        if (question.gaPairId) {
          questionLinkedGaPair = activeGaPairs.find(ga => ga.id === question.gaPairId && ga.projectId === projectId);
          if (questionLinkedGaPair) {
            useEnhancedPrompt = true;
            logger.info(`问题关联GA pair: ${questionLinkedGaPair.genreTitle}+${questionLinkedGaPair.audienceTitle}`);
          }
        }

        logger.info(`${useEnhancedPrompt ? '使用' : '不使用'}增强提示词`);
      } catch (error) {
        logger.warn(`获取GA pairs失败，使用标准提示词: ${error.message}`);
        useEnhancedPrompt = false;
      }
    }

    let prompt;

    if (idDistill) {
      // 对于蒸馏内容，直接使用问题
      prompt = question.question;
    } else if (useEnhancedPrompt) {
      // 使用MGA增强提示词
      const primaryGaPair = {
        genre: `${questionLinkedGaPair.genreTitle}: ${questionLinkedGaPair.genreDesc}`,
        audience: `${questionLinkedGaPair.audienceTitle}: ${questionLinkedGaPair.audienceDesc}`,
        active: questionLinkedGaPair.isActive
      };
      logger.info(`使用问题关联的GA pair: ${primaryGaPair.genre} | ${primaryGaPair.audience}`);
      prompt = await getEnhancedAnswerPrompt(
        language,
        {
          text: chunk.content,
          question: question.question,
          activeGaPair: primaryGaPair,
          questionTemplate
        },
        projectId
      );

      logger.info(`使用MGA增强提示词生成答案`);
    } else {
      // 使用标准提示词
      prompt = await getAnswerPrompt(
        language,
        {
          text: chunk.content,
          question: question.question,
          questionTemplate
        },
        projectId
      );

      logger.info('使用标准提示词生成答案');
    }

    // 调用大模型生成答案
    let { answer, cot } = await llmClient.getResponseWithCOT(prompt);
    if (questionTemplate.answerType !== 'text') {
      const answerJson = safeParseJSON(answer);
      if (typeof answerJson !== 'string') {
        answer = JSON.stringify(answerJson, null, 2);
      }
    }
    // 当模型未返回思维链时，手动合成思维链（蒸馏内容除外）
    let cotSynthesized = false;
    if (!cot && !idDistill) {
      logger.info(`模型未返回思维链，尝试手动合成: ${question.question}`);
      cot = await synthesizeCot(question.question, chunk.content, answer, language, llmClient, projectId);
      cotSynthesized = !!cot;
    }

    const datasetId = nanoid(12);
    const datasets = {
      id: datasetId,
      projectId: projectId,
      question: question.question,
      answer: answer,
      model: model.modelName,
      cot: cot,
      questionLabel: question.label || '',
      answerType: questionTemplate.answerType || 'text'
    };

    datasets.chunkName = chunk.name;
    datasets.chunkContent = ''; // 不再保存原始文本块内容
    datasets.questionId = question.id;

    let dataset = await createDataset(datasets);
    if (dataset) {
      await updateQuestion({ id: questionId, answered: true });
    }
    if (cot && !idDistill && !cotSynthesized) {
      // 为了性能考虑，任务之外异步优化（手动合成的思维链不需要优化）
      const optimizing = optimizeCot(question.question, answer, cot, language, llmClient, datasetId, projectId).catch(
        error => {
          // The dataset is saved, and optimizeCot has logged the error
          if (waitForCot && error instanceof TaskStoppedError) throw error;
        }
      );
      if (waitForCot) await optimizing;
    }

    const logMessage = useEnhancedPrompt
      ? `成功生成MGA增强数据集: ${question.question}`
      : `成功生成标准数据集: ${question.question}`;
    logger.info(logMessage);

    return {
      success: true,
      dataset,
      mgaEnhanced: useEnhancedPrompt,
      activePairs: activeGaPairs.length
    };
  } catch (error) {
    logger.error(`生成数据集失败: ${error.message}`);
    throw error;
  }
}

export default {
  generateDatasetForQuestion,
  optimizeCot
};
