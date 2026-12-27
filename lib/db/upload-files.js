import { Prisma } from '@prisma/client';
import { ensureDir } from '@/lib/db/base';
import { db } from '@/lib/db/index';
import { createHash } from 'crypto';
import fs from 'fs';
import path from 'path';
import { nanoid } from 'nanoid';
import { projectFile } from '@/lib/util/project-file';
import { deleteDataset } from './datasets';
import { keepTextInDatasets } from './chunks';

//获取文件列表
export async function getUploadFilesPagination(projectId, page = 1, pageSize = 10, fileName) {
  try {
    const whereClause = {
      projectId,
      fileName: { contains: fileName }
    };
    const [data, total] = await Promise.all([
      db.uploadFiles.findMany({
        where: whereClause,
        orderBy: {
          createAt: 'desc'
        },
        skip: (page - 1) * pageSize,
        take: pageSize
      }),
      db.uploadFiles.count({
        where: whereClause
      })
    ]);
    return { data, total };
  } catch (error) {
    console.error('Failed to get uploadFiles by pagination in database');
    throw error;
  }
}

export async function getUploadFileInfoById(fileId) {
  try {
    return await db.uploadFiles.findUnique({ where: { id: fileId } });
  } catch (error) {
    console.error('Failed to get uploadFiles by id in database');
    throw error;
  }
}

/**
 * 项目中是否已有同名文件（忽略大小写和扩展名：a.pdf 转换后会写入 a.md）
 */
export async function hasFileWithSameName(projectId, fileName, client = db) {
  const stem = name => path.parse(name).name.toLowerCase();
  const files = await client.uploadFiles.findMany({ where: { projectId }, select: { fileName: true } });
  return files.some(file => stem(file.fileName) === stem(fileName));
}

/**
 * Saves a new file and its row, and never writes over another file
 * @param {{ projectId: string, fileName: string, content: Buffer|string, id?: string, sourceUrl?: string }} file
 * @returns {Promise<object|null>} the row; null when the project has a file with that name
 */
export async function saveNewFile({ projectId, fileName, content, ...more }) {
  const filePath = await projectFile(projectId, 'files', fileName);
  const folder = path.dirname(filePath);
  await ensureDir(folder);
  // Under its name only when that is free
  const newPath = path.join(folder, `${nanoid()}.tmp`);
  try {
    await fs.promises.writeFile(newPath, content);
    const md5 = createHash('md5').update(content).digest('hex');
    const size = Buffer.byteLength(content);
    const row = { ...more, projectId, fileName, size, md5, fileExt: path.extname(fileName), path: folder };
    // Transactions wait in line for the only connection, so the name stays free until the row has it
    return await db.$transaction(async tx => {
      if (await hasFileWithSameName(projectId, fileName, tx)) return null;
      const saved = await tx.uploadFiles.create({ data: row });
      await fs.promises.rename(newPath, filePath);
      return saved;
    });
  } finally {
    await fs.promises.rm(newPath, { force: true });
  }
}

export async function delUploadFileInfoById(fileId) {
  try {
    // 1. 获取文件信息
    let fileInfo = await db.uploadFiles.findUnique({ where: { id: fileId } });
    if (!fileInfo) {
      throw new Error('File not found');
    }

    // 2. 获取与文件关联的所有文本块
    const chunks = await db.chunks.findMany({
      where: { fileId: fileId }
    });

    // 记录统计数据，用于返回给前端显示
    const chunkIds = chunks.map(chunk => chunk.id);
    const stats = {
      chunks: chunks.length,
      questions: 0,
      datasets: 0
    };

    // 3. 找出所有关联的问题和数据集
    let questionIds = [];
    let datasets = [];

    if (chunkIds.length > 0) {
      // 统计问题数量
      const questionsCount = await db.questions.count({
        where: { chunkId: { in: chunkIds } }
      });
      stats.questions = questionsCount;

      // 获取所有问题ID
      const questions = await db.questions.findMany({
        where: { chunkId: { in: chunkIds } },
        select: { id: true }
      });

      questionIds = questions.map(q => q.id);

      // 4. 统计数据集数量
      if (questionIds.length > 0) {
        const datasetsCount = await db.datasets.count({
          where: { projectId: fileInfo.projectId, questionId: { in: questionIds } }
        });
        stats.datasets = datasetsCount;

        // 获取所有数据集
        datasets = await db.datasets.findMany({
          where: { projectId: fileInfo.projectId, questionId: { in: questionIds } },
          select: { id: true }
        });
      }
    }

    // 5. 使用事务批量删除所有数据库数据
    // 按照外键依赖关系从外到内删除
    const deleteOperations = [];

    // 先删除数据集
    if (datasets.length > 0) {
      deleteOperations.push(
        db.datasets.deleteMany({
          where: { id: { in: datasets.map(d => d.id) } }
        })
      );
    }

    // 再删除问题
    if (questionIds.length > 0) {
      deleteOperations.push(
        db.questions.deleteMany({
          where: { id: { in: questionIds } }
        })
      );
    }

    // 然后删除文本块
    if (chunkIds.length > 0) {
      deleteOperations.push(
        // Datasets whose question was deleted before stay
        keepTextInDatasets(Prisma.sql`Chunks.fileId = ${fileId}`),
        db.chunks.deleteMany({
          where: { id: { in: chunkIds } }
        })
      );
    }

    // 最后删除文件记录
    deleteOperations.push(
      db.uploadFiles.delete({
        where: { id: fileId }
      })
    );

    // 执行数据库事务，确保原子性
    await db.$transaction(deleteOperations);

    // 6. 删除文件系统中的文件
    for (const name of new Set([fileInfo.fileName, fileInfo.fileName.replace(/\.[^/.]+$/, '.md')])) {
      let filePath;
      try {
        filePath = await projectFile(fileInfo.projectId, 'files', name);
      } catch (error) {
        // An older version may have stored a name that is refused today. Its rows are gone, the file stays
        console.error('File left on disk:', String(error));
        continue;
      }
      await fs.promises.rm(filePath, { recursive: true, force: true });
    }

    return { success: true, stats, fileName: fileInfo.fileName, fileInfo };
  } catch (error) {
    console.error('Failed to delete uploadFiles by id in database:', error);
    throw error;
  }
}
