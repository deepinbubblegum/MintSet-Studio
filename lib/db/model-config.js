import { db } from '@/lib/db/index';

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

export async function deleteModelConfigById(id) {
  try {
    return await db.modelConfig.delete({ where: { id } });
  } catch (error) {
    console.error('Failed to delete modelConfig by id in database');
    throw error;
  }
}
