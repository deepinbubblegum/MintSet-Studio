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

  /**
   * 获取本地可用的模型列表
   * @returns {Promise<Array>} 返回模型列表
   */
  async getModels() {
    try {
      const response = await fetch(this.endpoint + '/tags');
      const data = await response.json();
      // 处理响应，提取模型名称
      if (data && data.models) {
        return data.models.map(model => ({
          name: model.name,
          modified_at: model.modified_at,
          size: model.size
        }));
      }
      return [];
    } catch (error) {
      console.error('Fetch error:', error);
    }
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

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`API请求失败: ${response.status} ${response.statusText}\n${errorText}`);
      }

      if (!response.body) {
        throw new Error('响应中没有可读取的数据流');
      }

      // 处理原始数据流，实现思维链的流式输出
      const reader = response.body.getReader();
      const encoder = new TextEncoder();
      const decoder = new TextDecoder();
      const { apiKey } = this;

      // 创建一个新的可读流
      const newStream = new ReadableStream({
        // The reader went away
        cancel: () => reader.cancel(),
        async start(controller) {
          let buffer = '';
          let isThinking = false; // 当前是否在输出思维链模式
          let pendingReasoning = null; // 等待输出的思维链

          // 输出文本内容
          const sendContent = text => {
            if (!text) return;

            // 如果正在输出思维链，需要先关闭思维链标签
            if (isThinking) {
              controller.enqueue(encoder.encode('</think>'));
              isThinking = false;
            }

            controller.enqueue(encoder.encode(text));
          };

          // 流式输出思维链
          const sendReasoning = text => {
            if (!text) return;

            // 如果还没有开始思维链输出，需要先添加思维链标签
            if (!isThinking) {
              controller.enqueue(encoder.encode('<think>'));
              isThinking = true;
            }

            controller.enqueue(encoder.encode(text));
          };

          try {
            while (true) {
              const { done, value } = await reader.read();

              if (done) {
                // 流结束时，如果还在思维链模式，关闭标签
                if (isThinking) {
                  controller.enqueue(encoder.encode('</think>'));
                }
                controller.close();
                break;
              }

              // 解析数据块
              const chunk = decoder.decode(value, { stream: true });
              buffer += chunk;

              // 处理数据行
              let boundary = buffer.indexOf('\n');
              while (boundary !== -1) {
                const line = buffer.substring(0, boundary).trim();
                buffer = buffer.substring(boundary + 1);

                if (line) {
                  try {
                    // 解析JSON数据
                    const jsonData = JSON.parse(line);
                    const deltaContent = jsonData.message?.content;
                    const deltaReasoning = jsonData.message?.thinking;

                    // 如果有思维链内容，则实时流式输出
                    if (deltaReasoning) {
                      sendReasoning(deltaReasoning);
                    }

                    // 如果有正文内容也实时输出
                    if (deltaContent !== undefined && deltaContent !== null) {
                      sendContent(deltaContent);
                    }
                  } catch (e) {
                    // 忽略 JSON 解析错误
                    console.error('解析响应数据出错:', redactError(e, apiKey).message);
                  }
                }

                boundary = buffer.indexOf('\n');
              }
            }
          } catch (error) {
            // After a stop the answer just ends: an error would reach the browser as a broken connection
            if (options.abortSignal?.aborted) return controller.close();
            const safeError = redactError(error, apiKey);
            console.error('处理数据流时出错:', safeError.message);
            // 如果出错时正在输出思维链，要关闭思维链标签
            if (isThinking) {
              try {
                controller.enqueue(encoder.encode('</think>'));
              } catch (e) {
                console.error('关闭思维链标签出错:', e);
              }
            }
            controller.error(safeError);
          }
        }
      });

      // 最终返回响应流
      return new Response(newStream, {
        headers: {
          'Content-Type': 'text/plain', // 纯文本格式
          'Cache-Control': 'no-cache',
          Connection: 'keep-alive'
        }
      });
    } catch (error) {
      throw redactError(error, this.apiKey);
    }
  }
}

export default OllamaClient;
