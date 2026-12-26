/**
 * LLM API 统一调用工具类
 * 支持多种模型提供商：OpenAI、Ollama、智谱AI等
 * 支持普通输出和流式输出
 */
import { DEFAULT_MODEL_SETTINGS } from '@/constant/model';
import { splitReasoning } from '@/lib/llm/common/util';
import { logLlmUsage, createLatencyTimer, extractTokenUsage } from '@/lib/llm/usageLogger';
import { assertActive, currentSignal, TaskStoppedError } from '@/lib/services/task-context';
import { redactError } from '@/lib/util/redact';
import OllamaClient from './providers/ollama'; // 导入 OllamaClient
import OpenAIClient from './providers/openai'; // 导入 OpenAIClient
import ZhiPuClient from './providers/zhipu'; // 导入 ZhiPuClient
import OpenRouterClient from './providers/openrouter';
import AlibailianClient from './providers/alibailian'; // 导入 AlibailianClient
import MiniMaxClient from './providers/minimax'; // 导入 MiniMaxClient

function normalizeLlmText(value) {
  if (typeof value === 'string') {
    return value;
  }

  if (value === null || value === undefined) {
    return '';
  }

  if (Array.isArray(value)) {
    return value
      .map(item => normalizeLlmText(item))
      .filter(Boolean)
      .join('');
  }

  if (typeof value === 'object') {
    if (typeof value.text === 'string') {
      return value.text;
    }

    if (typeof value.content === 'string') {
      return value.content;
    }

    if (Array.isArray(value.content)) {
      return normalizeLlmText(value.content);
    }

    if (Array.isArray(value.parts)) {
      return normalizeLlmText(value.parts);
    }

    if (typeof value.reasoningText === 'string') {
      return value.reasoningText;
    }

    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }

  return String(value);
}

/** An answer without its end would be saved as if it were complete */
function assertComplete(llmRes) {
  if (llmRes?.finishReason === 'length')
    throw new Error('The answer was cut off at the maximum number of tokens. Raise it in the settings of the model');
  return llmRes;
}

/** Nothing at all would be saved as if it were an answer */
function assertNotEmpty(answer) {
  if (!answer.trim()) throw new Error('The AI gave an empty answer');
  return answer;
}

class LLMClient {
  /**
   * 创建 LLM 客户端实例
   * @param {Object} config - 配置信息
   * @param {string} config.id - 模型配置 ID，每次请求前后都会检查它是否仍然可用
   * @param {string} config.provider - 提供商名称，如 'openai', 'ollama', 'zhipu' 等
   * @param {string} config.endpoint - API 端点，如 'https://api.openai.com/v1/'
   * @param {string} config.apiKey - API 密钥（如果需要）
   * @param {string} config.model - 模型名称，如 'gpt-3.5-turbo', 'llama2' 等
   * @param {number} config.temperature - 温度参数
   * @param {string} [config.projectId] - 项目 ID（用于统计上报，可选）
   */
  constructor(config = {}) {
    // 保存 projectId 用于统计上报
    this.projectId = config.projectId || null;
    this.config = {
      id: config.id ?? '', // no id is refused like a deleted one
      provider: config.providerId || 'openai',
      endpoint: this._handleEndpoint(config.providerId, config.endpoint) || '',
      apiKey: config.apiKey || '',
      model: config.modelId || config.modelName,
      temperature: config.temperature ?? DEFAULT_MODEL_SETTINGS.temperature,
      maxTokens: config.maxTokens || DEFAULT_MODEL_SETTINGS.maxTokens,
      max_tokens: config.maxTokens || DEFAULT_MODEL_SETTINGS.maxTokens,
      topP: config.topP !== undefined ? config.topP : DEFAULT_MODEL_SETTINGS.topP,
      top_p: config.topP !== undefined ? config.topP : DEFAULT_MODEL_SETTINGS.topP
    };
    if (config.topK !== undefined && config.topK !== 0) {
      this.config.topK = config.topK;
    }

    this.client = this._createClient(this.config.provider, this.config);
  }

  /**
   * 兼容之前版本的用户配置
   */
  _handleEndpoint(provider, endpoint) {
    const providerId = String(provider || '').toLowerCase();
    let normalizedEndpoint = String(endpoint || '').trim();

    if (!normalizedEndpoint) {
      return '';
    }

    // 兼容误配的智谱 coding endpoint（会导致 chat/completions 返回 404）
    if (providerId === 'ollama') {
      if (normalizedEndpoint.endsWith('v1/') || normalizedEndpoint.endsWith('v1')) {
        return normalizedEndpoint.replace(/v1\/?$/, 'api');
      }
    }
    if (normalizedEndpoint.includes('/chat/completions')) {
      return normalizedEndpoint.replace('/chat/completions', '');
    }
    return normalizedEndpoint;
  }

  _createClient(provider, config) {
    const clientMap = {
      ollama: OllamaClient,
      openai: OpenAIClient,
      siliconflow: OpenAIClient,
      deepseek: OpenAIClient,
      zhipu: ZhiPuClient,
      openrouter: OpenRouterClient,
      alibailian: AlibailianClient,
      minimax: MiniMaxClient
    };
    const providerId = String(provider || '').toLowerCase();
    // custom provider 且 endpoint 指向智谱时，优先使用 zhipu 客户端
    if (providerId === 'custom' && String(config.endpoint || '').includes('open.bigmodel.cn')) {
      return new ZhiPuClient(config);
    }

    const ClientClass = clientMap[providerId] || OpenAIClient;
    return new ClientClass(config);
  }

  async _callClientMethod(method, messages, options) {
    await assertActive(this.config.id);
    const signal = currentSignal();
    // options.abortSignal belongs to one request, such as that of a browser which went away
    const abortSignal = AbortSignal.any([signal, options.abortSignal].filter(Boolean));

    const timer = createLatencyTimer();
    const isStreamMethod = method === 'chatStreamAPI';
    let response = null;
    let status = 'SUCCESS';
    let errorMessage = null;
    let streamLogged = false;

    const onComplete = isStreamMethod
      ? result => {
          if (streamLogged) return;
          streamLogged = true;
          if (!result?.status) return;
          logLlmUsage({
            projectId: this.projectId || 'unknown',
            provider: this.config.provider,
            model: this.config.model,
            inputTokens: result.inputTokens || 0,
            outputTokens: result.outputTokens || 0,
            latency: timer.getLatency(),
            status: result.status,
            errorMessage: result.errorMessage || null
          });
        }
      : undefined;

    try {
      response = await this.client[method](messages, { ...options, abortSignal, ...(onComplete && { onComplete }) });
    } catch (error) {
      // Neither a stop nor a browser that went away is a failure of the AI
      if (abortSignal.aborted) status = null;
      else status = 'FAILED';
      const safeError = signal.aborted ? new TaskStoppedError() : redactError(error, this.config.apiKey);
      errorMessage = safeError.message;
      if (status) console.error(`${this.config.provider} API 调用出错:`, errorMessage);
      throw safeError;
    } finally {
      // For streaming calls, log inside onComplete once the stream finishes so token usage is captured.
      // Only fall back to logging here if the stream failed before starting (streamLogged is still false).
      if (isStreamMethod) {
        if (!streamLogged && status === 'FAILED') {
          streamLogged = true;
          logLlmUsage({
            projectId: this.projectId || 'unknown',
            provider: this.config.provider,
            model: this.config.model,
            inputTokens: 0,
            outputTokens: 0,
            latency: timer.getLatency(),
            status,
            errorMessage
          });
        }
      } else {
        const { inputTokens, outputTokens } = response
          ? extractTokenUsage(response)
          : { inputTokens: 0, outputTokens: 0 };

        if (status)
          logLlmUsage({
            projectId: this.projectId || 'unknown',
            provider: this.config.provider,
            model: this.config.model,
            inputTokens,
            outputTokens,
            latency: timer.getLatency(),
            status,
            errorMessage
          });
      }
    }
    // Access can end while the AI answers, and then nobody may save the answer
    await assertActive(this.config.id);
    return response;
  }

  /**
   * 生成对话响应
   * @param {string|Array} prompt - 用户输入的提示词或对话历史
   * @param {Object} options - 可选参数
   * @returns {Promise<Object>} 返回模型响应
   */
  async chat(prompt, options = {}) {
    const messages = Array.isArray(prompt) ? prompt : [{ role: 'user', content: prompt }];
    options = {
      ...options,
      ...this.config
    };
    return this._callClientMethod('chat', messages, options);
  }

  /**
   * 纯API流式生成对话响应
   * @param {string|Array} prompt - 用户输入的提示词或对话历史
   * @param {Object} options - 可选参数
   * @returns {Response} 返回原生Response对象
   */
  async chatStreamAPI(prompt, options = {}) {
    const messages = Array.isArray(prompt) ? prompt : [{ role: 'user', content: prompt }];
    options = {
      ...options,
      ...this.config
    };
    return this._callClientMethod('chatStreamAPI', messages, options);
  }

  // 获取模型响应
  async getResponse(prompt, options = {}) {
    const llmRes = assertComplete(await this.chat(prompt, options));
    const text = normalizeLlmText(llmRes.text || llmRes.response?.messages || '');
    return assertNotEmpty(splitReasoning(text).answer);
  }

  // 提取答案和思维链
  extractAnswerAndCOT(llmRes) {
    let answer = normalizeLlmText(llmRes?.text || '');
    let cot = normalizeLlmText(llmRes?.reasoning || '');
    const message = llmRes?.response?.body?.choices?.[0]?.message;
    if (message?.reasoning_content) {
      cot = normalizeLlmText(message.reasoning_content);
      if (message.content) answer = normalizeLlmText(message.content);
    }
    // With the reasoning in a field of its own, a closing tag alone belongs to the answer
    if (!cot || answer.trimStart().startsWith('<think')) {
      const split = splitReasoning(answer);
      answer = split.answer;
      cot = split.cot || cot;
    }
    if (answer.startsWith('\n\n')) {
      answer = answer.slice(2);
    }
    if (cot.endsWith('\n\n')) {
      cot = cot.slice(0, -2);
    }
    return { answer, cot };
  }

  async getResponseWithCOT(prompt, options = {}) {
    const result = this.extractAnswerAndCOT(assertComplete(await this.chat(prompt, options)));
    assertNotEmpty(result.answer);
    return result;
  }

  /**
   * 视觉模型响应（处理图片和文本）
   * @param {string} prompt - 提示词/问题
   * @param {string} base64Image - base64 编码的图片数据
   * @param {string|Object} mimeTypeOrOptions - MIME 类型或可选参数对象
   * @param {Object} options - 可选参数（当第三个参数是 mimeType 时使用）
   * @returns {Promise<Object>} 返回模型响应
   */
  async getVisionResponse(prompt, base64Image, mimeType = 'image/jpeg') {
    // 构建包含图片的消息
    const messages = [
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: prompt
          },
          {
            type: 'image_url',
            image_url: {
              url: base64Image.startsWith('data:') ? base64Image : `data:${mimeType};base64,${base64Image}`
            }
          }
        ]
      }
    ];
    const result = this.extractAnswerAndCOT(assertComplete(await this._callClientMethod('chat', messages, {})));
    assertNotEmpty(result.answer);
    return result;
  }
}

export default LLMClient;
