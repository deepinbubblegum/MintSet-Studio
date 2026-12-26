import { NextResponse } from 'next/server';
import { createInitModelConfig, getOwnModelConfigs, saveModelConfig } from '@/lib/db/model-config';
import { DEFAULT_MODEL_SETTINGS, MODEL_PROVIDERS } from '@/constant/model';
import { getProjectFor } from '@/lib/db/projects';
import { pickFields } from '@/lib/util/pick-fields';
import { sortProvidersByPriority } from '@/lib/util/providerLogo';
import { withAuth } from '@/lib/auth/guard';

function normalizeModelEndpoint(endpoint = '') {
  let normalizedEndpoint = String(endpoint).trim();
  if (!normalizedEndpoint) {
    return '';
  }
  if (normalizedEndpoint.includes('/chat/completions')) {
    normalizedEndpoint = normalizedEndpoint.replace('/chat/completions', '');
  }
  return normalizedEndpoint;
}

// 获取模型配置列表
export const GET = withAuth({ scope: 'project' }, async (request, { params, user }) => {
  try {
    const { projectId } = params;
    // 验证项目 ID
    if (!projectId) {
      return NextResponse.json({ error: 'The project ID cannot be empty' }, { status: 400 });
    }
    let modelConfigList = await getOwnModelConfigs(projectId, user.id);
    if (!modelConfigList || modelConfigList.length === 0) {
      let insertModelConfigList = [];
      const sortedProviders = sortProvidersByPriority(MODEL_PROVIDERS, item => item.id);
      sortedProviders.forEach(item => {
        let data = {
          projectId: projectId,
          userId: user.id,
          providerId: item.id,
          providerName: item.name,
          endpoint: item.defaultEndpoint,
          apiKey: '',
          modelId: '',
          modelName: '',
          type: 'text',
          temperature: DEFAULT_MODEL_SETTINGS.temperature,
          maxTokens: DEFAULT_MODEL_SETTINGS.maxTokens,
          topK: 0,
          topP: DEFAULT_MODEL_SETTINGS.topP,
          status: 1
        };
        insertModelConfigList.push(data);
      });
      modelConfigList = await createInitModelConfig(insertModelConfigList);
    }
    modelConfigList = sortProvidersByPriority(modelConfigList, item => item.providerId);
    let project = await getProjectFor(projectId, user.id);
    return NextResponse.json({ data: modelConfigList, defaultModelConfigId: project.defaultModelConfigId });
  } catch (error) {
    console.error('Error obtaining model configuration:', String(error));
    return NextResponse.json({ error: 'Failed to obtain model configuration' }, { status: 500 });
  }
});

// 保存模型配置
export const POST = withAuth(
  { scope: 'project', ids: { body: { id: 'modelConfig' } } },
  async (request, { params, user }) => {
    try {
      const { projectId } = params;

      // 验证项目 ID
      if (!projectId) {
        return NextResponse.json({ error: 'The project ID cannot be empty' }, { status: 400 });
      }
      // 获取请求体
      const body = await request.json();

      // 验证请求体
      if (!body) {
        return NextResponse.json({ error: 'The model configuration cannot be empty ' }, { status: 400 });
      }
      const fields = pickFields(body, [
        'id',
        'providerId',
        'providerName',
        'endpoint',
        'apiKey',
        'modelId',
        'modelName',
        'type',
        'temperature',
        'maxTokens',
        'topP',
        'topK',
        'status'
      ]);
      const modelConfig = { ...fields, projectId, userId: user.id };
      modelConfig.endpoint = normalizeModelEndpoint(modelConfig.endpoint);
      // 如果没有 modelId，使用 modelName 补齐（兼容旧逻辑）
      if (!modelConfig.modelId && modelConfig.modelName) {
        modelConfig.modelId = modelConfig.modelName;
      }
      // 如果没有 modelName，使用 modelId 补齐
      if (!modelConfig.modelName && modelConfig.modelId) {
        modelConfig.modelName = modelConfig.modelId;
      }
      if (!modelConfig.topK) {
        modelConfig.topK = 0;
      }
      if (!modelConfig.status) {
        modelConfig.status = 1;
      }
      const parsedMaxTokens = Number(modelConfig.maxTokens ?? DEFAULT_MODEL_SETTINGS.maxTokens);
      if (!Number.isInteger(parsedMaxTokens) || parsedMaxTokens < 1) {
        return NextResponse.json({ error: 'maxTokens must be a positive integer' }, { status: 400 });
      }
      modelConfig.maxTokens = parsedMaxTokens;
      const res = await saveModelConfig(modelConfig);

      return NextResponse.json(res);
    } catch (error) {
      console.error('Error updating model configuration:', String(error));
      return NextResponse.json({ error: 'Failed to update model configuration' }, { status: 500 });
    }
  }
);
