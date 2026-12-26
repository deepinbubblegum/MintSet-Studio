import { createOllama } from 'ollama-ai-provider';
import { redactError } from '@/lib/util/redact';
import BaseClient from './base.js';

/** Ollama takes images beside the text, as base64 without the start of a data URL */
function toOllamaMessage({ role, content }) {
  if (!Array.isArray(content)) return { role, content };
  const textOf = part => part.text ?? '';
  const images = content.filter(({ type }) => type === 'image_url');
  return {
    role,
    content: content.map(textOf).filter(Boolean).join('\n'),
    images: images.map(({ image_url }) => image_url.url.replace(/^data:[^,]*,/, ''))
  };
}

class OllamaClient extends BaseClient {
  constructor(config) {
    super(config);
    this.ollama = createOllama({
      baseURL: this.endpoint,
      apiKey: this.apiKey,
      fetch: this.fetch
    });
  }

  _getModel() {
    return this.ollama(this.model);
  }

  /** The SDK turns the reason "length" of Ollama into "other", so it is read from the answer itself */
  async chat(messages, options) {
    let isCutOff = false;
    const client = Object.create(this);
    client.ollama = createOllama({
      baseURL: this.endpoint,
      apiKey: this.apiKey,
      fetch: async (url, init) => {
        const response = await this.fetch(url, init);
        const answer = await response
          .clone()
          .json()
          .catch(() => null);
        isCutOff = answer?.done_reason === 'length';
        return response;
      }
    });
    const result = await super.chat.call(client, messages, options);
    if (isCutOff) result.finishReason = 'length';
    return result;
  }

  async chatStreamAPI(messages, options) {
    const model = this._getModel();
    const modelName = model?.modelId || model?.modelName || this.model;

    // 构建符合 Ollama API 的请求数据
    const payload = {
      model: modelName,
      messages: messages.map(toOllamaMessage),
      stream: true, // 开启流式输出
      options: {
        temperature: options.temperature ?? this.modelConfig.temperature,
        top_p: options.top_p || this.modelConfig.top_p,
        num_predict: options.max_tokens || this.modelConfig.max_tokens
      }
    };

    if (String(this.endpoint).endsWith('/api')) {
      this.endpoint = this.endpoint.slice(0, -4);
    }

    try {
      // 发起流式请求
      const response = await this.fetch(
        `${String(this.endpoint).endsWith('/') ? this.endpoint : `${this.endpoint}/`}api/chat`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(payload),
          signal: options.abortSignal
        }
      );

      return await this._streamAnswer(
        response,
        options.abortSignal,
        line => {
          const { message, error, done, prompt_eval_count, eval_count } = JSON.parse(line);
          return {
            reasoning: message?.thinking,
            content: message?.content,
            error,
            usage: done
              ? {
                  inputTokens: prompt_eval_count || 0,
                  outputTokens: eval_count || 0
                }
              : undefined
          };
        },
        options.onComplete
      );
    } catch (error) {
      throw redactError(error, this.apiKey);
    }
  }
}

export default OllamaClient;
