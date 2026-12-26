import { NextResponse } from 'next/server';
import LLMClient from '@/lib/llm/core/index';
import { withAuth } from '@/lib/auth/guard';

/**
 * Streaming chat endpoint.
 */
export const POST = withAuth({ scope: 'project', model: true }, async (request, { model }) => {
  try {
    const { messages } = await request.json();

    if (!messages) {
      return NextResponse.json({ error: 'Missing necessary parameters' }, { status: 400 });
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

    try {
      // Stream response from provider.
      const response = await llmClient.chatStreamAPI(formattedMessages.filter(f => f.role !== 'error'));
      // Return native streaming response.
      return response;
    } catch (error) {
      console.error('Failed to call LLM API:', String(error));
      return NextResponse.json(
        {
          error: `Failed to call ${model.modelId || model.modelName || 'unknown'} model: ${error.message}`
        },
        { status: 500 }
      );
    }
  } catch (error) {
    console.error('Failed to process stream chat request:', String(error));
    return NextResponse.json({ error: `Failed to process stream chat request: ${error.message}` }, { status: 500 });
  }
});
