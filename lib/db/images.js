import fs from 'fs/promises';
import { db } from '@/lib/db/index';
import { projectFile } from '@/lib/util/project-file';
import { getMimeType } from '@/lib/util/image';

/**
 * 获取项目的图片列表（分页）
 */
export async function getImages(projectId, page = 1, pageSize = 20, imageName = '', hasQuestions, hasDatasets, simple) {
  try {
    const where = {
      projectId,
      ...(imageName && { imageName: { contains: imageName } }),
      ...(hasDatasets === 'true' && { ImageDatasets: { some: {} } }),
      ...(hasDatasets === 'false' && { ImageDatasets: { none: {} } })
    };
    // Images that came in together can have the same time
    const orderBy = [{ createAt: 'desc' }, { id: 'desc' }];

    if (simple) {
      return { data: await db.images.findMany({ where, orderBy }) };
    }

    const skip = (page - 1) * pageSize;
    let images;
    let total;
    if (hasQuestions === 'true' || hasQuestions === 'false') {
      // The database knows no relation between images and questions
      const [all, asked] = await Promise.all([
        db.images.findMany({ where, orderBy, select: { id: true } }),
        db.questions.groupBy({ by: ['imageId'], where: { projectId, imageId: { not: null } } })
      ]);
      const askedIds = new Set(asked.map(({ imageId }) => imageId));
      const ids = all.map(({ id }) => id).filter(id => askedIds.has(id) === (hasQuestions === 'true'));
      total = ids.length;
      images = await db.images.findMany({ where: { id: { in: ids.slice(skip, skip + pageSize) } }, orderBy });
    } else {
      [images, total] = await Promise.all([
        db.images.findMany({ where, orderBy, skip, take: pageSize }),
        db.images.count({ where })
      ]);
    }

    // 只统计当前页图片的问题和数据集数量
    const imageId = { in: images.map(({ id }) => id) };
    const count = { by: ['imageId'], _count: { _all: true } };
    const [questions, datasets] = await Promise.all([
      db.questions.groupBy({ ...count, where: { projectId, imageId } }),
      db.imageDatasets.groupBy({ ...count, where: { imageId } })
    ]);
    const countOf = (groups, id) => groups.find(group => group.imageId === id)?._count._all ?? 0;

    // 读取图片文件并转换为 base64
    const data = await Promise.all(
      images.map(async image => {
        let base64 = null;
        try {
          const buffer = await fs.readFile(await projectFile(projectId, 'images', image.imageName));
          base64 = `data:${getMimeType(image.imageName)};base64,${buffer.toString('base64')}`;
        } catch (err) {
          console.warn(`Failed to read image: ${image.imageName}`, err);
        }
        return {
          ...image,
          questionCount: countOf(questions, image.id),
          datasetCount: countOf(datasets, image.id),
          base64
        };
      })
    );

    return { data, total, page, pageSize };
  } catch (error) {
    console.error('Failed to get images:', error);
    throw error;
  }
}

/**
 * 创建图片记录
 */
export async function createImage(projectId, imageData) {
  try {
    return await db.images.create({
      data: {
        projectId,
        ...imageData
      }
    });
  } catch (error) {
    console.error('Failed to create image:', error);
    throw error;
  }
}

/**
 * 批量创建图片记录
 */
export async function createImages(projectId, imagesData) {
  try {
    const results = [];
    for (const imageData of imagesData) {
      // 检查是否已存在
      const existing = await db.images.findFirst({
        where: {
          projectId,
          imageName: imageData.imageName
        }
      });

      if (existing) {
        // 更新现有记录
        const updated = await db.images.update({
          where: { id: existing.id },
          data: imageData
        });
        results.push(updated);
      } else {
        // 创建新记录
        const created = await db.images.create({
          data: {
            projectId,
            ...imageData
          }
        });
        results.push(created);
      }
    }
    return results;
  } catch (error) {
    console.error('Failed to create images:', error);
    throw error;
  }
}

/**
 * 根据图片 ID 获取图片
 */
export async function getImageById(imageId) {
  try {
    return await db.images.findUnique({
      where: { id: imageId }
    });
  } catch (error) {
    console.error('Failed to get image by id:', error);
    throw error;
  }
}

/**
 * 根据图片名称获取图片
 */
export async function getImageByName(projectId, imageName) {
  try {
    return await db.images.findFirst({
      where: {
        projectId,
        imageName
      }
    });
  } catch (error) {
    console.error('Failed to get image by name:', error);
    throw error;
  }
}

/**
 * 删除图片
 */
export async function deleteImage(imageId) {
  try {
    return await db.images.delete({
      where: { id: imageId }
    });
  } catch (error) {
    console.error('Failed to delete image:', error);
    throw error;
  }
}

/**
 * 获取图片详情（包含统计信息）
 */
export async function getImageDetail(imageId) {
  try {
    const image = await db.images.findUnique({
      where: { id: imageId }
    });

    if (!image) {
      return null;
    }

    const [questionCount, datasetCount] = await Promise.all([
      db.questions.count({
        where: {
          projectId: image.projectId,
          imageId: image.id
        }
      }),
      db.imageDatasets.count({
        where: {
          imageId: image.id
        }
      })
    ]);

    return {
      ...image,
      questionCount,
      datasetCount
    };
  } catch (error) {
    console.error('Failed to get image detail:', error);
    throw error;
  }
}

export async function getImageChunk(projectId) {
  let imageChunk = await db.chunks.findFirst({
    where: {
      projectId,
      name: 'Image Chunk'
    }
  });

  if (!imageChunk) {
    imageChunk = await db.chunks.create({
      data: {
        name: 'Image Chunk',
        projectId,
        fileId: 'image',
        fileName: 'image.md',
        content: '',
        summary: '',
        size: 0
      }
    });
  }

  return imageChunk;
}
