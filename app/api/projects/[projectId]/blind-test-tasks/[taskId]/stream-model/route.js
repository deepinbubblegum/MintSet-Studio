import { NextResponse } from 'next/server';
import { db } from '@/lib/db/index';
import LLMClient from '@/lib/llm/core/index';
import { runInTask, TaskStoppedError } from '@/lib/services/task-context';
import { loadModel } from '@/lib/services/model-access';
import { HttpError, withAuth } from '@/lib/auth/guard';

/**
 * Stream answer for a specified model
 * Query param: model=A or model=B
 * POST, because every call costs money: other websites cannot send it with the cookie of a visitor
 */
export const POST = withAuth(
  { scope: 'project', ids: { params: { taskId: 'task' } } },
  async (request, { params, projectId, user }) => {
    const { searchParams } = new URL(request.url);
    const modelType = searchParams.get('model'); // 'A' or 'B'

    try {
      if (!modelType || !['A', 'B'].includes(modelType)) {
        return NextResponse.json({ error: 'Model type must be specified (A or B)' }, { status: 400 });
      }

      // Fetch task
      const task = await db.task.findUnique({
        where: { id: params.taskId, projectId }
      });

      if (!task || task.taskType !== 'blind-test') {
        return NextResponse.json({ error: 'Task not found' }, { status: 404 });
      }

      // Every answer uses the key of the person who started the test
      if (task.userId !== user.id) {
        return NextResponse.json(
          { error: 'Only the person who started this blind test can continue it' },
          { status: 403 }
        );
      }

      if (task.status !== 0) {
        return NextResponse.json({ error: 'Task has ended' }, { status: 400 });
      }

      // Parse task detail
      const detail = JSON.parse(task.detail || '{}');
      const modelInfo = JSON.parse(task.modelInfo || '{}');
      // Support both evalDatasetIds and questionIds
      const questionIds = detail.questionIds || detail.evalDatasetIds || [];
      const currentIndex = detail.currentIndex || 0;

      // Check if task is completed
      if (questionIds.length === 0 || currentIndex >= questionIds.length) {
        return NextResponse.json({ completed: true });
      }

      // Fetch current question
      const currentQuestionId = questionIds[currentIndex];
      const currentQuestion = await db.evalDatasets.findUnique({
        where: { id: currentQuestionId, projectId }
      });

      if (!currentQuestion) {
        return NextResponse.json({ error: 'Question not found' }, { status: 404 });
      }

      // Resolve model config based on modelType
      const modelConfigKey = modelType === 'A' ? 'modelA' : 'modelB';
      const modelConfigId = modelInfo[modelConfigKey]?.id;
      const modelConfig = await loadModel({ projectId, userId: user.id, modelConfigId });

      // Prepare messages
      const messages = [
        {
          role: 'system',
          content: "You are a helpful assistant. Provide detailed and accurate answers to the user's question."
        },
        { role: 'user', content: currentQuestion.question }
      ];

      // Create LLM client
      const client = new LLMClient(modelConfig);

      // Call streaming API and return response directly
      // The browser can go away before the answer begins
      const response = await runInTask(task.id, () => client.chatStreamAPI(messages, { abortSignal: request.signal }));

      return new Response(response.body, {
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive'
        }
      });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      // The same as after a stop in the middle of the answer: it ends
      if (error instanceof TaskStoppedError || request.signal.aborted) return new Response('');
      console.error(`Model ${modelType} streaming call failed:`, String(error));
      return NextResponse.json({ error: error.message }, { status: 500 });
    }
  }
);
