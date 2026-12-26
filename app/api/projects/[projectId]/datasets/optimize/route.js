import { NextResponse } from 'next/server';
import { getDatasetsById, updateUnchangedDataset } from '@/lib/db/datasets';
import { getChunkOfQuestion } from '@/lib/db/questions';
import LLMClient from '@/lib/llm/core/index';
import { getNewAnswerPrompt } from '@/lib/llm/prompts/newAnswer';
import { extractJsonFromLLMOutput } from '@/lib/llm/common/util';
import { withAuth } from '@/lib/auth/guard';

// 优化数据集答案
export const POST = withAuth(
  { scope: 'project', model: true, ids: { body: { datasetId: 'datasets' } } },
  async (request, { params, model }) => {
    try {
      const { projectId } = params;

      // 验证项目ID
      if (!projectId) {
        return NextResponse.json({ error: 'Project ID cannot be empty' }, { status: 400 });
      }

      // 获取请求体
      const { datasetId, advice, language } = await request.json();

      if (!datasetId) {
        return NextResponse.json({ error: 'Dataset ID cannot be empty' }, { status: 400 });
      }

      if (!advice) {
        return NextResponse.json({ error: 'Please provide optimization suggestions' }, { status: 400 });
      }

      // 获取数据集内容
      const dataset = await getDatasetsById(datasetId);
      if (!dataset) {
        return NextResponse.json({ error: 'Dataset does not exist' }, { status: 404 });
      }

      // 创建LLM客户端
      const llmClient = new LLMClient(model);

      const { question, answer, cot, chunkContent: storedChunkContent, questionId } = dataset;

      let chunkContent = storedChunkContent || '';

      if (!chunkContent && questionId) {
        try {
          chunkContent = (await getChunkOfQuestion(projectId, questionId))?.content || '';
        } catch (error) {
          console.error('Failed to load chunk content by questionId:', error);
        }
      }

      // 生成优化后的答案和思维链
      const prompt = await getNewAnswerPrompt(language, { question, answer, cot, advice, chunkContent }, projectId);

      const response = await llmClient.getResponse(prompt);

      // 从LLM输出中提取JSON格式的优化结果
      const optimizedResult = extractJsonFromLLMOutput(response);

      if (!optimizedResult || !optimizedResult.answer) {
        return NextResponse.json({ error: 'Failed to optimize answer, please try again' }, { status: 500 });
      }

      // 更新数据集
      // Only these: the rest may have changed while the AI was answering
      const saved = await updateUnchangedDataset(
        { id: datasetId, answer, cot },
        { answer: optimizedResult.answer, cot: cot ? optimizedResult.cot || cot : '' } // 如果没有提供思考过程，则不更新
      );
      if (!saved)
        return NextResponse.json(
          {
            error: 'The dataset was changed while the AI was working on it, and the change was kept. Please try again'
          },
          { status: 409 }
        );

      // 返回优化后的数据集
      return NextResponse.json({
        success: true,
        dataset: await getDatasetsById(datasetId)
      });
    } catch (error) {
      console.error('Failed to optimize answer:', String(error));
      return NextResponse.json({ error: error.message || 'Failed to optimize answer' }, { status: 500 });
    }
  }
);
