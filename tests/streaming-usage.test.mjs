import assert from 'node:assert/strict';
import { test } from 'node:test';
import BaseClient from '../lib/llm/core/providers/base.js';
import OllamaClient from '../lib/llm/core/providers/ollama.js';

function sseResponse(lines) {
  const encoder = new TextEncoder();
  const body = new ReadableStream({
    start(controller) {
      for (const line of lines) {
        controller.enqueue(encoder.encode(`${line}\n`));
      }
      controller.close();
    }
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

class TestOpenAIClient extends BaseClient {
  constructor(config) {
    super(config);
    this.fetch = (...args) => globalThis.fetch(...args);
  }
  _getModel() {
    return { modelId: this.model };
  }
}

class TestOllamaClient extends OllamaClient {
  constructor(config) {
    super(config);
    this.fetch = (...args) => globalThis.fetch(...args);
  }
}

test('OpenAI SSE stream captures token usage and calls onComplete once', async t => {
  const seenPayloads = [];
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    seenPayloads.push(JSON.parse(init.body));
    return sseResponse([
      'data: {"choices":[{"delta":{"content":"Hello "}}]}',
      'data: {"choices":[{"delta":{"content":"world"}}]}',
      'data: {"choices":[],"usage":{"prompt_tokens":42,"completion_tokens":13}}',
      'data: [DONE]'
    ]);
  });

  const completions = [];
  const client = new TestOpenAIClient({
    id: 'm1',
    provider: 'openai',
    endpoint: 'https://api.example.com/v1',
    apiKey: 'secret-key-123',
    model: 'gpt-4o-mini'
  });

  const response = await client.chatStreamAPI([{ role: 'user', content: 'Hi' }], {
    onComplete: result => completions.push(result)
  });

  const text = await response.text();
  assert.equal(text, 'Hello world');
  assert.equal(seenPayloads.length, 1);
  assert.deepEqual(seenPayloads[0].stream_options, { include_usage: true });
  assert.deepEqual(completions, [{ status: 'SUCCESS', inputTokens: 42, outputTokens: 13, errorMessage: null }]);
});

test('OpenAI-compatible server rejecting stream_options retries once without it', async t => {
  let status;
  let seenPayloads;
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const body = JSON.parse(init.body);
    seenPayloads.push(body);
    if (body.stream_options) {
      return new Response('Unknown parameter: stream_options', { status });
    }
    return sseResponse(['data: {"choices":[{"delta":{"content":"OK"}}]}', 'data: [DONE]']);
  });

  for (status of [400, 422]) {
    seenPayloads = [];
    const completions = [];
    const client = new TestOpenAIClient({
      id: 'm2',
      provider: 'custom',
      endpoint: 'https://custom.example.com/v1',
      apiKey: 'secret-key-456',
      model: 'local-model'
    });

    const response = await client.chatStreamAPI([{ role: 'user', content: 'Hi' }], {
      onComplete: result => completions.push(result)
    });

    assert.equal(await response.text(), 'OK');
    assert.equal(seenPayloads.length, 2);
    assert.equal(seenPayloads[1].stream_options, undefined);
    assert.deepEqual(completions, [{ status: 'SUCCESS', inputTokens: 0, outputTokens: 0, errorMessage: null }]);
  }
});

test('a stream that its reader leaves is logged with what came until then', async t => {
  t.mock.method(globalThis, 'fetch', async () => {
    const lines = 'data: {"choices":[{"delta":{"content":"Hel"}}],"usage":{"prompt_tokens":5,"completion_tokens":1}}\n';
    // Never ends
    return new Response(
      new ReadableStream({ start: controller => controller.enqueue(new TextEncoder().encode(lines)) })
    );
  });
  const completions = [];
  const client = new TestOpenAIClient({ id: 'm', provider: 'openai', endpoint: 'https://a.example', model: 'm' });
  const response = await client.chatStreamAPI([{ role: 'user', content: 'Hi' }], {
    onComplete: result => completions.push(result)
  });
  const reader = response.body.getReader();
  await reader.read();
  await reader.cancel();
  assert.deepEqual(completions, [{ status: 'SUCCESS', inputTokens: 5, outputTokens: 1, errorMessage: null }]);
});

test('Ollama NDJSON stream captures prompt_eval_count and eval_count on done line', async t => {
  t.mock.method(globalThis, 'fetch', async () =>
    sseResponse([
      JSON.stringify({ message: { content: 'Sawasdee ' }, done: false }),
      JSON.stringify({ message: { content: 'krub' }, done: false }),
      JSON.stringify({ message: { content: '' }, done: true, prompt_eval_count: 19, eval_count: 7 })
    ])
  );

  const completions = [];
  const client = new TestOllamaClient({
    id: 'm3',
    provider: 'ollama',
    endpoint: 'http://localhost:11434/api',
    apiKey: '',
    model: 'llama3'
  });

  const response = await client.chatStreamAPI([{ role: 'user', content: 'Hi' }], {
    onComplete: result => completions.push(result)
  });

  assert.equal(await response.text(), 'Sawasdee krub');
  assert.deepEqual(completions, [{ status: 'SUCCESS', inputTokens: 19, outputTokens: 7, errorMessage: null }]);
});

test('stream failure reports FAILED with redacted error message', async t => {
  const apiKey = 'sk-super-secret-token-xyz';
  t.mock.method(globalThis, 'fetch', async () => sseResponse([`data: {"error":{"message":"Invalid key ${apiKey}"}}`]));

  const completions = [];
  const client = new TestOpenAIClient({
    id: 'm4',
    provider: 'openai',
    endpoint: 'https://api.example.com/v1',
    apiKey,
    model: 'gpt-4o-mini'
  });

  await assert.rejects(
    client.chatStreamAPI([{ role: 'user', content: 'Hi' }], {
      onComplete: result => completions.push(result)
    })
  );

  assert.equal(completions.length, 1);
  assert.equal(completions[0].status, 'FAILED');
  assert.ok(!completions[0].errorMessage.includes(apiKey));
});
