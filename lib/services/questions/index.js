import LLMClient from '@/lib/llm/core/index';
import { getQuestionPrompt } from '@/lib/llm/prompts/question';
import { getAddLabelPrompt } from '@/lib/llm/prompts/addLabel';
import { extractJsonFromLLMOutput } from '@/lib/llm/common/util';
import { getTaskConfig } from '@/lib/db/projects';
import { getTags } from '@/lib/db/tags';
import { getChunkById } from '@/lib/db/chunks';
import { saveQuestions } from '@/lib/db/questions';
import { getActiveGaPairsByFileId } from '@/lib/db/ga-pairs';
import logger from '@/lib/util/logger';

/** The list in an answer of the AI */
function readList(response) {
  const list = extractJsonFromLLMOutput(response);
  if (!Array.isArray(list)) throw new Error('The AI did not answer with a list of questions');
  return list;
}

/** The texts in a list of questions, whose items can be anything, because the AI wrote it */
function readQuestions(response) {
  const list = readList(response);
  const questions = list
    .map(item => (typeof item === 'string' ? item : item?.question))
    .filter(question => typeof question === 'string' && question.trim());
  if (questions.length === 0 && list.length > 0) throw new Error('The AI returned no usable questions');
  return questions;
}

/**
 * 随机移除问题中的问号
 * @param {Array} questions 问题列表
 * @param {Number} probability 移除概率(0-100)
 * @returns {Array} 处理后的问题列表
 */
function randomRemoveQuestionMark(questions, questionMaskRemovingProbability) {
  for (let i = 0; i < questions.length; i++) {
    // 去除问题结尾的空格
    let question = questions[i].trimEnd();

    if (Math.random() * 100 < questionMaskRemovingProbability && (question.endsWith('?') || question.endsWith('？'))) {
      question = question.slice(0, -1);
    }
    questions[i] = question;
  }
  return questions;
}

function extractLabels(data) {
  if (!Array.isArray(data)) {
    return [];
  }

  return data.map(item => {
    const result = {
      label: item.label
    };

    if (Array.isArray(item.child) && item.child.length > 0) {
      result.child = extractLabels(item.child);
    }

    return result;
  });
}

/** Asks for the questions of a text, and then for their labels */
async function askQuestions(llmClient, projectId, language, { text, number, activeGaPair, removingProbability }) {
  const prompt = await getQuestionPrompt(language, { text, number, activeGaPair }, projectId);
  const questions = randomRemoveQuestionMark(readQuestions(await llmClient.getResponse(prompt)), removingProbability);

  const tags = extractLabels(await getTags(projectId));
  const labelPrompt = await getAddLabelPrompt(
    language,
    { label: JSON.stringify(tags), question: JSON.stringify(questions) },
    projectId
  );
  const answer = extractJsonFromLLMOutput(await llmClient.getResponse(labelPrompt));

  // This answer can leave questions out, change them or be no list, so only the labels are taken from it
  const labelled = Array.isArray(answer) ? answer : [];
  return questions.map((question, i) => {
    const match =
      labelled.find(item => item?.question === question) ??
      (labelled.length === questions.length ? labelled[i] : undefined);
    return { question, label: typeof match?.label === 'string' ? match.label : '' };
  });
}

/**
 * 为指定文本块生成问题（支持GA增强）
 * @param {String} projectId 项目ID
 * @param {String} chunkId 文本块ID
 * @param {Object} options 选项
 * @param {String} options.model 模型名称
 * @param {String} options.language 语言(中文/en)
 * @param {Number} options.number 问题数量(可选)
 * @param {Boolean} options.enableGaExpansion 是否启用GA扩展生成
 * @returns {Promise<Object>} 生成结果
 */
export async function generateQuestionsForChunkWithGA(projectId, chunkId, options) {
  try {
    const { model, language = '中文', number } = options;

    if (!model) {
      throw new Error('模型名称不能为空');
    }

    // 并行获取文本块内容和项目配置
    const [chunk, taskConfig] = await Promise.all([getChunkById(chunkId), getTaskConfig(projectId)]);

    if (!chunk) {
      throw new Error('文本块不存在');
    }

    // 获取项目配置信息
    const { questionGenerationLength, questionMaskRemovingProbability = 60 } = taskConfig;

    // 检查是否有可用的GA pairs并且启用GA扩展
    let activeGaPairs = [];
    let useGaExpansion = false;

    if (chunk.fileId) {
      try {
        activeGaPairs = await getActiveGaPairsByFileId(projectId, chunk.fileId);
        useGaExpansion = activeGaPairs.length > 0;
        logger.info(`检查到 ${activeGaPairs.length} 个激活的GA pairs，${useGaExpansion ? '启用' : '不启用'}GA扩展生成`);
      } catch (error) {
        logger.warn(`获取GA pairs失败，使用标准生成: ${error.message}`);
        useGaExpansion = false;
      }
    }

    // 创建LLM客户端
    const llmClient = new LLMClient(model);

    // 计算基础问题数量
    const baseQuestionNumber = number || Math.max(1, Math.floor(chunk.content.length / questionGenerationLength));

    let allGeneratedQuestions = [];
    let totalExpectedQuestions = baseQuestionNumber;

    if (useGaExpansion) {
      // GA扩展模式：为每个GA pair生成基础数量的问题
      totalExpectedQuestions = baseQuestionNumber * activeGaPairs.length;
      logger.info(
        `GA扩展模式：将生成${baseQuestionNumber} 基础问题 × ${activeGaPairs.length} GA pairs = ${totalExpectedQuestions}个总问题`
      );

      // 为每个GA pair生成问题
      for (const gaPair of activeGaPairs) {
        const activeGaPair = {
          genre: `${gaPair.genreTitle}: ${gaPair.genreDesc}`,
          audience: `${gaPair.audienceTitle}: ${gaPair.audienceDesc}`,
          active: gaPair.isActive
        };

        const questions = await askQuestions(llmClient, projectId, language, {
          text: chunk.content,
          number: baseQuestionNumber,
          activeGaPair,
          removingProbability: questionMaskRemovingProbability
        });
        allGeneratedQuestions.push(
          ...questions.map(q => ({
            ...q,
            gaPairId: gaPair.id,
            gaPairInfo: `${gaPair.genreTitle}+${gaPair.audienceTitle}`
          }))
        );

        logger.info(`GA pair ${gaPair.genreTitle}+${gaPair.audienceTitle} 生成了 ${questions.length} 个问题`);
      }
    } else {
      // 标准模式：使用原有逻辑
      logger.info(`标准模式：生成 ${baseQuestionNumber} 个问题`);

      allGeneratedQuestions = await askQuestions(llmClient, projectId, language, {
        text: chunk.content,
        number: baseQuestionNumber,
        removingProbability: questionMaskRemovingProbability
      });
    }

    // All at once: a chunk that has questions is not tried again, so those of a pair that failed would stay missing
    await saveQuestions(
      projectId,
      allGeneratedQuestions.map(({ question, label, gaPairId }) => ({
        question,
        label,
        gaPairId: useGaExpansion ? gaPairId : undefined
      })),
      chunkId
    );

    // 返回生成的问题
    return {
      chunkId,
      questions: allGeneratedQuestions,
      total: allGeneratedQuestions.length,
      expectedTotal: totalExpectedQuestions,
      gaExpansionUsed: useGaExpansion,
      gaPairsCount: activeGaPairs.length
    };
  } catch (error) {
    logger.error('GA增强问题生成时出错:', error);
    throw error;
  }
}

export default {
  generateQuestionsForChunkWithGA
};
