import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import BaseClient, { isOfficialOpenAIEndpoint } from './base.js';

function getCompatibleProviderName(provider = '') {
  return (
    String(provider || 'openai-compatible')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, '-') || 'openai-compatible'
  );
}

class OpenAIClient extends BaseClient {
  constructor(config) {
    super(config);
    this.openai = isOfficialOpenAIEndpoint(this.endpoint)
      ? createOpenAI({
          baseURL: this.endpoint,
          apiKey: this.apiKey,
          fetch: this.fetch
        })
      : createOpenAICompatible({
          name: getCompatibleProviderName(this.provider),
          baseURL: this.endpoint,
          apiKey: this.apiKey,
          fetch: this.fetch
        });
  }

  _getModel() {
    return this.openai(this.model);
  }
}

export default OpenAIClient;
