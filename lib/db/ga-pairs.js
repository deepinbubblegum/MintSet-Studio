import { db } from '@/lib/db/index';

/**
 * 获取文件的所有 GA 对
 * @param {string} projectId - 项目 ID
 * @param {string} fileId - 文件 ID
 * @returns {Promise<Array>} GA 对列表
 */
export async function getGaPairsByFileId(projectId, fileId) {
  try {
    return await db.gaPairs.findMany({
      where: { projectId, fileId },
      orderBy: { pairNumber: 'asc' }
    });
  } catch (error) {
    console.error('Failed to get GA pairs by fileId in database:', error);
    throw error;
  }
}

/**
 * 创建 GA 对
 * @param {Array} gaPairs - GA 对数据数组
 * @returns {Promise<Array>} 创建的 GA 对
 */
export async function createGaPairs(gaPairs) {
  try {
    return await db.gaPairs.createManyAndReturn({ data: gaPairs });
  } catch (error) {
    console.error('Failed to create GA pairs in database:', error);
    throw error;
  }
}

/**
 * 切换 GA 对的激活状态
 * @param {string} id - GA 对 ID
 * @param {boolean} isActive - 激活状态
 * @returns {Promise<Object>} 更新后的 GA 对
 */
export async function toggleGaPairActive(id, isActive) {
  try {
    return await db.gaPairs.update({
      where: { id },
      data: { isActive }
    });
  } catch (error) {
    console.error('Failed to toggle GA pair active status in database:', error);
    throw error;
  }
}

/**
 * 获取文件的激活 GA 对
 * @param {string} projectId - 项目 ID
 * @param {string} fileId - 文件 ID
 * @returns {Promise<Array>} 激活的 GA 对列表
 */
export async function getActiveGaPairsByFileId(projectId, fileId) {
  try {
    return await db.gaPairs.findMany({
      where: {
        projectId,
        fileId,
        isActive: true
      },
      orderBy: { pairNumber: 'asc' }
    });
  } catch (error) {
    console.error('Failed to get active GA pairs by fileId in database:', error);
    throw error;
  }
}

/**
 * Generate and save GA pairs for a specific file using LLM
 * @param {string} projectId - Project ID
 * @param {string} fileId - File ID
 * @param {Array} gaPairs - Array of GA pair objects from LLM
 * @returns {Promise<{ count: number }>}
 */
export async function saveGaPairs(projectId, fileId, gaPairs) {
  try {
    // Map the GA pairs to database format
    const gaPairData = gaPairs.map((pair, index) => ({
      projectId,
      fileId,
      pairNumber: index + 1, // 1-5
      genreTitle: pair.genre.title,
      genreDesc: pair.genre.description,
      audienceTitle: pair.audience.title,
      audienceDesc: pair.audience.description,
      isActive: true
    }));

    // By file only: pair numbers are unique in a file, whichever project an old pair names
    const [, created] = await db.$transaction([
      db.gaPairs.deleteMany({ where: { fileId } }),
      db.gaPairs.createMany({ data: gaPairData })
    ]);
    return created;
  } catch (error) {
    console.error('Failed to save GA pairs in database:', error);
    throw error;
  }
}

/**
 * Check if GA pairs exist for a file
 * @param {string} projectId - Project ID
 * @param {string} fileId - File ID
 * @returns {Promise<boolean>} - Whether GA pairs exist
 */
export async function hasGaPairs(projectId, fileId) {
  try {
    const count = await db.gaPairs.count({
      where: { projectId, fileId }
    });
    return count > 0;
  } catch (error) {
    console.error('Failed to check GA pairs existence:', error);
    throw error;
  }
}
