import { Prisma } from '@prisma/client';
import { db } from '@/lib/db/index';

export async function saveChunks(chunks) {
  try {
    return await db.chunks.createMany({ data: chunks });
  } catch (error) {
    console.error('Failed to create chunks in database');
    throw error;
  }
}

/** The one text block of a project that holds the questions of its distillation. Makes it when there is none */
export async function getDistillChunk(projectId) {
  const chunk = await db.chunks.findFirst({ where: { projectId, name: 'Distilled Content' } });
  if (chunk) return chunk;
  // Requests for several tags come at the same time, and questions in a second block would get no answer
  const id = `distilled-${projectId}`;
  return db.chunks.upsert({
    where: { id },
    update: {},
    create: {
      id,
      name: 'Distilled Content',
      projectId,
      fileId: 'distilled',
      fileName: 'distilled.md',
      content:
        'This text block is used to store questions generated through data distillation and is not related to actual literature.',
      summary: 'Questions generated through data distillation',
      size: 0
    }
  });
}

export async function getChunkById(chunkId) {
  try {
    return await db.chunks.findUnique({ where: { id: chunkId } });
  } catch (error) {
    console.error('Failed to get chunks by id in database');
    throw error;
  }
}

export async function getChunksByFileIds(fileIds) {
  try {
    return await db.chunks.findMany({
      where: { fileId: { in: fileIds } },
      include: {
        Questions: {
          select: {
            question: true
          }
        }
      }
    });
  } catch (error) {
    console.error('Failed to get chunks by id in database');
    throw error;
  }
}

// 获取项目中所有文本片段的ID
export async function getChunkByProjectId(projectId, filter) {
  try {
    const whereClause = {
      projectId,
      NOT: {
        name: {
          in: ['Image Chunk', 'Distilled Content']
        }
      }
    };
    if (filter === 'generated') {
      whereClause.Questions = {
        some: {}
      };
    } else if (filter === 'ungenerated') {
      whereClause.Questions = {
        none: {}
      };
    }
    return await db.chunks.findMany({
      where: whereClause,
      include: {
        Questions: {
          select: {
            question: true
          }
        },
        EvalDatasets: {
          select: {
            id: true
          }
        }
      }
    });
  } catch (error) {
    console.error('Failed to get chunks by projectId in database');
    throw error;
  }
}

/** A block for a list, which shows the start of its text only. One character more than it shows, as a sign of the rest */
export const chunkPreview = chunk => ({ ...chunk, content: chunk.content.slice(0, 151) });

/**
 * Datasets find the text of their block by its name, which another block can get later. So the text stays with them.
 * For the transaction that deletes the blocks, before it does.
 * @param {Prisma.Sql} which - the condition for the blocks
 */
export const keepTextInDatasets = which => db.$executeRaw`
  UPDATE Datasets SET chunkContent = Chunks.content FROM Chunks
  WHERE ${which} AND Datasets.projectId = Chunks.projectId
    AND Datasets.chunkName = Chunks.name AND Datasets.chunkContent = ''`;

export async function deleteChunkById(chunkId) {
  try {
    const keepText = keepTextInDatasets(Prisma.sql`Chunks.id = ${chunkId}`);
    const delQuestions = db.questions.deleteMany({ where: { chunkId } });
    const delChunk = db.chunks.delete({ where: { id: chunkId } });
    return await db.$transaction([keepText, delQuestions, delChunk]);
  } catch (error) {
    console.error('Failed to delete chunks by id in database');
    throw error;
  }
}

/**
 * 根据文本块名称获取文本块
 * @param {string} projectId - 项目ID
 * @param {string} chunkName - 文本块名称
 * @returns {Promise} - 查询结果
 */
export async function getChunkByName(projectId, chunkName) {
  try {
    return await db.chunks.findFirst({
      where: {
        projectId,
        name: chunkName
      }
    });
  } catch (error) {
    console.error('根据名称获取文本块失败', error);
    throw error;
  }
}

/**
 * 批量根据文本块名称获取文本块内容
 * @param {string} projectId - 项目ID
 * @param {string[]} chunkNames - 文本块名称数组
 * @returns {Promise<Object>} - 以 chunkName 为 key，content 为 value 的对象
 */
export async function getChunkContentsByNames(projectId, chunkNames) {
  try {
    if (!chunkNames || chunkNames.length === 0) {
      return {};
    }

    const chunks = await db.chunks.findMany({
      where: {
        projectId,
        name: { in: chunkNames }
      },
      select: {
        name: true,
        content: true
      }
    });

    // 转换为 name -> content 的映射
    const contentMap = {};
    chunks.forEach(chunk => {
      contentMap[chunk.name] = chunk.content;
    });

    return contentMap;
  } catch (error) {
    console.error('批量获取文本块内容失败', error);
    throw error;
  }
}

/**
 * 用新的文本块替换文件原有的文本块及其问题；保存失败时原有内容保持不变
 * @param {string} projectId - 项目ID
 * @param {string} fileId - 文件ID
 * @param {Array} chunks - 新的文本块
 */
export async function replaceChunksOfFile(projectId, fileId, chunks) {
  try {
    const old = await db.chunks.findMany({ where: { projectId, fileId }, select: { id: true } });
    const ids = old.map(chunk => chunk.id);
    await db.$transaction([
      keepTextInDatasets(Prisma.sql`Chunks.projectId = ${projectId} AND Chunks.fileId = ${fileId}`),
      db.questions.deleteMany({ where: { chunkId: { in: ids } } }),
      db.chunks.deleteMany({ where: { id: { in: ids } } }),
      db.chunks.createMany({ data: chunks })
    ]);
  } catch (error) {
    console.error('替换文件文本块失败:', error);
    throw error;
  }
}

export async function updateChunkById(chunkId, chunkData) {
  try {
    return await db.chunks.update({ where: { id: chunkId }, data: chunkData });
  } catch (error) {
    console.error('Failed to update chunks by id in database');
    throw error;
  }
}

// 更新文本块内容
export async function updateChunkContent(chunkId, newContent) {
  try {
    return await db.chunks.update({
      where: { id: chunkId },
      data: {
        content: newContent,
        size: newContent.length
      }
    });
  } catch (error) {
    console.error('Failed to update chunk content in database');
    throw error;
  }
}

// 获取文本块列表（支持分页）
export async function getChunks(projectId, page = 1, pageSize = 20) {
  try {
    const whereClause = {
      projectId,
      NOT: {
        name: {
          in: ['Image Chunk', 'Distilled Content']
        }
      }
    };

    const [data, total] = await Promise.all([
      db.chunks.findMany({
        where: whereClause,
        orderBy: {
          createAt: 'desc'
        },
        skip: (page - 1) * pageSize,
        take: pageSize
      }),
      db.chunks.count({
        where: whereClause
      })
    ]);

    return {
      data,
      total,
      page,
      pageSize
    };
  } catch (error) {
    console.error('Failed to get chunks with pagination:', error);
    throw error;
  }
}
