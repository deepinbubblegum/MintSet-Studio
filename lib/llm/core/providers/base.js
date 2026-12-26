import { generateText } from 'ai';
import { assertActive } from '@/lib/services/task-context';
import { redactError } from '@/lib/util/redact';

export function isOfficialOpenAIEndpoint(endpoint = '') {
  const normalizedEndpoint = String(endpoint || '')
    .trim()
    .toLowerCase();

  if (!normalizedEndpoint) {
    return false;
  }

  try {
    const { hostname } = new URL(normalizedEndpoint);
    return hostname === 'api.openai.com' || hostname.endsWith('.openai.com');
  } catch {
    return normalizedEndpoint.includes('api.openai.com');
  }
}

/** Models of OpenAI that refuse every temperature but 1 and call the limit max_completion_tokens */
function hasFixedTemperature(endpoint, model) {
  return isOfficialOpenAIEndpoint(endpoint) && /^(gpt-5|o\d)/.test(String(model || ''));
}

function resolveModelId(model, fallbackModel) {
  if (typeof model === 'function') {
    return String(model.modelId || model.modelName || fallbackModel || '');
  }

  if (model && typeof model === 'object') {
    return String(model.modelId || model.modelName || fallbackModel || '');
  }

  return String(fallbackModel || '');
}

class BaseClient {
  constructor(config) {
    this.endpoint = config.endpoint || '';
    this.apiKey = config.apiKey || '';
    this.model = config.model || '';
    this.provider = config.provider || '';
    // For every request to the AI: the SDK repeats failed ones by itself
    this.fetch = async (url, init) => {
      await assertActive(config.id);
      return fetch(url, init);
    };
    this.modelConfig = {
      temperature: config.temperature ?? 0.7,
      top_p: config.top_p !== undefined ? config.top_p : config.topP !== undefined ? config.topP : 0.9,
      max_tokens: config.max_tokens || 8192
    };
  }

  /**
   * chat（普通输出）
   */
  async chat(messages, options) {
    const model = this._getModel();
    const maxTokens = options.max_tokens || this.modelConfig.max_tokens;
    const result = await generateText({
      model,
      messages: this._convertJson(messages),
      abortSignal: options.abortSignal,
      ...(hasFixedTemperature(this.endpoint, this.model)
        ? { providerOptions: { openai: { maxCompletionTokens: maxTokens } }, temperature: 1 }
        : {
            maxTokens,
            temperature: options.temperature ?? this.modelConfig.temperature,
            topP: options.topP !== undefined ? options.topP : options.top_p || this.modelConfig.top_p
          })
    });
    return result;
  }

  // 抽象方法
  _getModel() {
    throw new Error('_getModel 子类方法必须实现');
  }

  /**
   * chat（纯API流式输出）
   */
  async chatStreamAPI(messages, options) {
    const model = this._getModel();
    const modelName = resolveModelId(model, this.model);
    const maxTokens = options.max_tokens || this.modelConfig.max_tokens;
    const payload = {
      model: modelName,
      messages, // not those of the SDK, whose field for images no API knows
      ...(hasFixedTemperature(this.endpoint, this.model)
        ? { max_completion_tokens: maxTokens, temperature: 1 }
        : {
            max_tokens: maxTokens,
            // OpenAI itself does not know these
            ...(!isOfficialOpenAIEndpoint(this.endpoint) && { send_reasoning: true, reasoning: true }),
            temperature: options.temperature ?? this.modelConfig.temperature,
            top_p: options.topP !== undefined ? options.topP : options.top_p || this.modelConfig.top_p
          }),
      stream: true // 开启流式输出
    };

    try {
      // 发起流式请求
      const endpoint = String(this.endpoint || '').trim();
      const response = await this.fetch(`${endpoint.endsWith('/') ? endpoint : `${endpoint}/`}chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`
        },
        body: JSON.stringify(payload),
        signal: options.abortSignal
      });

      return await this._streamAnswer(response, options.abortSignal, line => {
        if (!line.startsWith('data:') || line.includes('[DONE]')) return undefined;
        const { choices, error } = JSON.parse(line.slice(5));
        const delta = choices?.[0]?.delta;
        return { reasoning: delta?.reasoning_content, content: delta?.content, error };
      });
    } catch (error) {
      throw redactError(error, this.apiKey);
    }
  }

  /**
   * The answer of an AI as a stream of text, with its reasoning between <think> tags
   * Waits for the first text, so that an answer that fails before it can still be told from one that worked
   * @param {(line: string) => { reasoning?: string, content?: string, error?: string | { message?: string } } | undefined} readLine what a line adds
   */
  async _streamAnswer(response, signal, readLine) {
    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`API请求失败: ${response.status} ${response.statusText}\n${errorText}`);
    }
    if (!response.body) throw new Error('响应中没有可读取的数据流');

    const reader = response.body.getReader();
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    const { apiKey } = this;
    let firstText;
    const started = new Promise((resolve, reject) => (firstText = { resolve, reject }));

    const stream = new ReadableStream({
      // The reader went away
      cancel: () => reader.cancel(),
      async start(controller) {
        let isThinking = false;
        let hasText = false;
        const send = (text, thinking) => {
          if (!text) return;
          const tag = thinking === isThinking ? '' : thinking ? '<think>' : '</think>';
          isThinking = thinking;
          controller.enqueue(encoder.encode(tag + text));
          hasText = true;
          firstText.resolve();
        };
        const sendLine = line => {
          let part;
          try {
            part = line.trim() && readLine(line.trim());
          } catch {
            // Not JSON, such as a comment that keeps the connection open
          }
          if (part?.error) throw new Error(part.error.message || JSON.stringify(part.error));
          send(part?.reasoning, true);
          send(part?.content, false);
        };

        try {
          let buffer = '';
          while (true) {
            const { done, value } = await reader.read();
            buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
            const lines = buffer.split('\n');
            // The last line may still be incomplete
            buffer = done ? '' : lines.pop();
            lines.forEach(sendLine);
            if (done) break;
          }
          if (!hasText) throw new Error('The AI returned an empty answer');
          if (isThinking) controller.enqueue(encoder.encode('</think>'));
          controller.close();
        } catch (error) {
          // The reader went away
          if (error.code === 'ERR_INVALID_STATE') return;
          // After a stop the answer just ends: an error would reach the browser as a broken connection
          if (signal?.aborted) {
            firstText.resolve();
            return controller.close();
          }
          const safeError = redactError(error, apiKey);
          console.error('处理数据流时出错:', safeError.message);
          reader.cancel().catch(() => {});
          controller.error(safeError);
          firstText.reject(safeError);
        }
      }
    });

    await started;
    return new Response(stream, {
      headers: {
        'Content-Type': 'text/plain', // 纯文本格式
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      }
    });
  }

  _convertJson(data) {
    return data.map(item => {
      // 只处理 role 为 "user" 的项
      if (item.role !== 'user') return item;

      const newItem = {
        role: 'user',
        content: '',
        experimental_attachments: [],
        parts: []
      };

      // 情况1：content 是字符串
      if (typeof item.content === 'string') {
        newItem.content = item.content;
        newItem.parts.push({
          type: 'text',
          text: item.content
        });
      }
      // 情况2：content 是数组
      else if (Array.isArray(item.content)) {
        item.content.forEach(contentItem => {
          if (contentItem.type === 'text') {
            // 文本内容
            newItem.content = contentItem.text;
            newItem.parts.push({
              type: 'text',
              text: contentItem.text
            });
          } else if (contentItem.type === 'image_url') {
            // 图片内容
            const imageUrl = contentItem.image_url.url;

            // 提取文件名（如果没有则使用默认名）
            let fileName = 'image.jpg';
            if (imageUrl.startsWith('data:')) {
              // 如果是 base64 数据，尝试从 content type 获取扩展名
              const match = imageUrl.match(/^data:image\/(\w+);base64/);
              if (match) {
                fileName = `image.${match[1]}`;
              }
            }

            newItem.experimental_attachments.push({
              url: imageUrl,
              name: fileName,
              contentType: imageUrl.startsWith('data:') ? imageUrl.split(';')[0].replace('data:', '') : 'image/jpeg' // 默认为 jpeg
            });
          }
        });
      }

      return newItem;
    });
  }
}

export default BaseClient;
