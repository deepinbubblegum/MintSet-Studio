import { db } from '@/lib/db/index';
import logger from '@/lib/util/logger';

/**
 * The model that a person chose as their own default in a project
 * @param {string} projectId
 * @param {string} userId
 * @returns {Promise<Object|null>} null when they have none; never the model of somebody else
 */
export async function getActiveModel(projectId, userId) {
  if (!projectId || !userId) return null;
  try {
    const member = await db.projectMembers.findUnique({ where: { projectId_userId: { projectId, userId } } });
    if (!member?.defaultModelConfigId) return null;
    return await db.modelConfig.findFirst({ where: { id: member.defaultModelConfigId, projectId, userId } });
  } catch (error) {
    logger.error('Failed to get active model:', error);
    return null;
  }
}
