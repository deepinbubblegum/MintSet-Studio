import { db } from '@/lib/db/index';
import { abortTasks, stopTasks } from '@/lib/services/task-context';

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
    // A judge is named in detail, the models of a blind test in modelInfo, and one that reads PDF files in note
    const named = { contains: JSON.stringify(id) };
    const uses = { OR: [{ modelConfigId: id }, { modelInfo: named }, { detail: named }, { note: named }] };
    const stopped = await db.$transaction(async tx => {
      // First, because deleting the model clears modelConfigId
      const ids = await stopTasks(tx, uses);
      await tx.modelConfig.delete({ where: { id } });
      return ids;
    });
    abortTasks(stopped);
  } catch (error) {
    console.error('Failed to delete modelConfig by id in database');
    throw error;
  }
}
