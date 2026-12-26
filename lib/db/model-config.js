import { db } from '@/lib/db/index';
import { abortTasks, stopTasks, usesOfModel } from '@/lib/services/task-context';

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

/** Deletes a model, and stops the tasks that use it */
export async function deleteModelConfigById(id) {
  try {
    const stopped = await db.$transaction(async tx => {
      // First, because deleting the model clears modelConfigId
      const ids = await stopTasks(tx, { OR: usesOfModel(id) });
      await tx.modelConfig.delete({ where: { id } });
      return ids;
    });
    abortTasks(stopped);
  } catch (error) {
    console.error('Failed to delete modelConfig by id in database');
    throw error;
  }
}
