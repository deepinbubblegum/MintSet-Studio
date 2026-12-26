import { NextResponse } from 'next/server';
import LLMClient from '@/lib/llm/core/index';
import { withAuth } from '@/lib/auth/guard';

export const POST = withAuth({ scope: 'project', model: true }, async (request, { params, model }) => {
  try {
    const { projectId } = params;

    // Validate project ID.
    if (!projectId) {
      return NextResponse.json({ error: 'The project ID cannot be empty' }, { status: 400 });
    }

    // Read request payload.
    const { messages } = await request.json();

    if (!Array.isArray(messages) || messages.length === 0) {
      return NextResponse.json({ error: 'The message list cannot be empty' }, { status: 400 });
    }

    // Use custom LLM client.
    const llmClient = new LLMClient(model);

    // Normalize message payload for text + vision models.
    const formattedMessages = messages.map(msg => {
      // Plain text message.
      if (typeof msg.content === 'string') {
        return {
          role: msg.role,
          content: msg.content
        };
      }
      // Multimodal message (e.g. image parts).
      if (Array.isArray(msg.content)) {
        return {
          role: msg.role,
          content: msg.content
        };
      }
      // Fallback.
      return {
        role: msg.role,
        content: msg.content
      };
    });

    // Call LLM API.
    let response = '';
    try {
      // A person reads this answer, so one without its end is still of use
      const { answer, cot } = llmClient.extractAnswerAndCOT(
        await llmClient.chat(formattedMessages.filter(f => f.role !== 'error'))
      );
      response = `<think>${cot}</think>${answer}`;
    } catch (error) {
      console.error('Failed to call LLM API:', String(error));
      return NextResponse.json(
        {
          error: `Failed to call ${model.modelId || model.modelName || 'unknown'} model: ${error.message}`
        },
        { status: 500 }
      );
    }

    return NextResponse.json({ response });
  } catch (error) {
    console.error('Failed to process chat request:', String(error));
    return NextResponse.json({ error: `Failed to process chat request: ${error.message}` }, { status: 500 });
  }
});
