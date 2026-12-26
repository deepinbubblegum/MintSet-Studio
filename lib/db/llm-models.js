import { db } from '@/lib/db/index';

export async function getLlmModelsByProviderId(providerId) {
  try {
    return await db.llmModels.findMany({ where: { providerId } });
  } catch (error) {
    console.error('Failed to get llmModels by providerId in database');
    throw error;
  }
}
