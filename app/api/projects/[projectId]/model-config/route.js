import { NextResponse } from 'next/server';
import { createInitModelConfig, getOwnModelConfigs } from '@/lib/db/model-config';
import { DEFAULT_MODEL_SETTINGS, MODEL_PROVIDERS } from '@/constant/model';
import { getProjectFor } from '@/lib/db/projects';
import { publicModel, saveModel } from '@/lib/services/model-access';
import { sortProvidersByPriority } from '@/lib/util/providerLogo';
import { HttpError, withAuth } from '@/lib/auth/guard';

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
      modelConfigList = await createInitModelConfig({ projectId, userId: user.id }, insertModelConfigList);
    }
    modelConfigList = sortProvidersByPriority(modelConfigList, item => item.providerId);
    let project = await getProjectFor(projectId, user.id);
    return NextResponse.json({
      data: modelConfigList.map(publicModel),
      defaultModelConfigId: project.defaultModelConfigId
    });
  } catch (error) {
    if (error instanceof HttpError) throw error;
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
      return NextResponse.json(await saveModel({ projectId, userId: user.id, input: body }));
    } catch (error) {
      if (error instanceof HttpError) throw error;
      // Not its text, which can show the key
      console.error('Error updating model configuration:', error.code ?? error.name);
      return NextResponse.json({ error: 'Failed to update model configuration' }, { status: 500 });
    }
  }
);
