/**
 * 数据集评估核心服务
 * 从现有的评估接口中抽离核心逻辑，供单个评估和批量评估复用
 */

import { getDatasetsById, updateDatasetEvaluation } from '@/lib/db/datasets';
import { getChunkOfQuestion } from '@/lib/db/questions';
import LLMClient from '@/lib/llm/core/index';
import { getDatasetEvaluationPrompt } from '@/lib/llm/prompts/datasetEvaluation';
import { TaskStoppedError } from '@/lib/services/task-context';
import { extractJsonFromLLMOutput } from '@/lib/llm/common/util';

/**
 * 评估单个数据集
 * @param {string} projectId - 项目ID
 * @param {string} datasetId - 数据集ID
 * @param {object} model - 模型配置
 * @param {string} language - 语言
 * @param {boolean} onlyUnscored - 等待 AI 期间若已有人评分，则保留该评分
 * @returns {Promise<{success: boolean, data?: object, error?: string}>}
 */
export async function evaluateDataset(projectId, datasetId, model, language = 'zh-CN', onlyUnscored = false) {
  try {
    // 1. 获取数据集信息
    const dataset = await getDatasetsById(datasetId);
    if (!dataset) {
      throw new Error('数据集不存在');
    }

    if (dataset.projectId !== projectId) {
      throw new Error('数据集不属于指定项目');
    }

    // 2. 根据 questionId 获取原始文本块内容
    let chunkContent = dataset.chunkContent || '';

    // 如果数据集中没有 chunkContent，尝试通过 questionId 查找
    if (!chunkContent && dataset.questionId) {
      try {
        // 查找对应的问题，然后获取 chunk 内容
        const chunk = await getChunkOfQuestion(projectId, dataset.questionId);
        if (chunk) {
          // 检查是否是蒸馏内容
          if (chunk.name === 'Distilled Content') {
            chunkContent = 'Distilled Content - 没有原始文本参考';
          } else {
            chunkContent = chunk.content;
          }
        }
      } catch (error) {
        console.warn('无法获取原始文本块内容:', error.message);
        chunkContent = dataset.chunkContent || '';
      }
    }

    // 检查是否是蒸馏内容
    if (dataset.chunkName === 'Distilled Content' || chunkContent.includes('Distilled Content')) {
      chunkContent = 'Distilled Content - 没有原始文本参考';
    }

    // 3. 生成评估提示词
    const prompt = await getDatasetEvaluationPrompt(
      language,
      {
        chunkContent,
        question: dataset.question,
        answer: dataset.answer
      },
      projectId
    );

    // 4. 调用LLM进行评估
    const llmClient = new LLMClient(model);
    const { answer } = await llmClient.getResponseWithCOT(prompt);

    // 5. 解析评估结果
    let evaluationResult;
    try {
      evaluationResult = extractJsonFromLLMOutput(answer);

      if (!evaluationResult || typeof evaluationResult.score !== 'number' || !evaluationResult.evaluation) {
        throw new Error('评估结果格式错误');
      }

      // 验证评分范围
      if (evaluationResult.score < 0 || evaluationResult.score > 5) {
        evaluationResult.score = Math.max(0, Math.min(5, evaluationResult.score));
      }

      // 确保评分精确到 0.5
      evaluationResult.score = Math.round(evaluationResult.score * 2) / 2;
    } catch (error) {
      console.error('解析评估结果失败:', error);
      throw new Error('AI评估结果解析失败，请重试');
    }

    // 6. 更新数据集评估结果
    await updateDatasetEvaluation(datasetId, evaluationResult.score, evaluationResult.evaluation, onlyUnscored);

    return {
      success: true,
      data: {
        score: evaluationResult.score,
        aiEvaluation: evaluationResult.evaluation
      }
    };
  } catch (error) {
    if (error instanceof TaskStoppedError) throw error;
    console.error('数据集评估失败:', String(error));
    return {
      success: false,
      error: error.message
    };
  }
}
