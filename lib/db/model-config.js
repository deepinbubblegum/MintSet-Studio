import { db } from '@/lib/db/index';
import { nanoid } from 'nanoid';

// 此用户自己的模型配置
export async function getOwnModelConfigs(projectId, userId) {
  return await db.modelConfig.findMany({ where: { projectId, userId } });
}

export async function createInitModelConfig(data) {
  try {
    return await db.modelConfig.createManyAndReturn({ data });
  } catch (error) {
    console.error('Failed to create init modelConfig list in database');
    throw error;
  }
}

export async function getModelConfigById(id) {
  try {
    return await db.modelConfig.findUnique({ where: { id } });
  } catch (error) {
    console.error('Failed to get modelConfig by id in database');
    throw error;
  }
}

export async function deleteModelConfigById(id) {
  try {
    return await db.modelConfig.delete({ where: { id } });
  } catch (error) {
    console.error('Failed to delete modelConfig by id in database');
    throw error;
  }
}

export async function saveModelConfig(models) {
  try {
    if (!models.id) {
      models.id = nanoid(12);
    }
    return await db.modelConfig.upsert({ create: models, update: models, where: { id: models.id } });
  } catch (error) {
    console.error('Failed to create modelConfig in database');
    throw error;
  }
}
