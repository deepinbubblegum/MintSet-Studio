import { NextResponse } from 'next/server';
import { getImageDatasetById, updateImageDataset, deleteImageDataset } from '@/lib/db/imageDatasets';
import { db } from '@/lib/db/index';
import { findNeighbour } from '@/lib/db/neighbour';
import { projectFile } from '@/lib/util/project-file';
import { pickFields } from '@/lib/util/pick-fields';
import fs from 'fs/promises';
import { getMimeType } from '@/lib/util/image';
import { withAuth } from '@/lib/auth/guard';

// 获取单个数据集详情
export const GET = withAuth(
  { scope: 'project', ids: { params: { datasetId: 'imageDatasets' } } },
  async (request, { params }) => {
    try {
      const { projectId, datasetId } = params;

      const dataset = await getImageDatasetById(datasetId);

      if (!dataset || dataset.projectId !== projectId) {
        return NextResponse.json({ error: 'Dataset not found' }, { status: 404 });
      }

      // The row before or after this one
      const operateType = new URL(request.url).searchParams.get('operateType');
      if (operateType) {
        const neighbour = await findNeighbour(db.imageDatasets, { projectId }, dataset, operateType);
        return NextResponse.json(neighbour && { id: neighbour.id });
      }

      // 读取图片 base64
      let base64 = null;
      try {
        const imagePath = await projectFile(projectId, 'images', dataset.imageName);
        const imageBuffer = await fs.readFile(imagePath);
        const base64Data = imageBuffer.toString('base64');
        const mimeType = getMimeType(dataset.imageName);
        base64 = `data:${mimeType};base64,${base64Data}`;
      } catch (error) {
        console.error(`Failed to read image ${dataset.imageName}:`, error);
      }

      // 添加图片 base64
      const datasetWithImage = {
        ...dataset,
        base64
      };

      return NextResponse.json(datasetWithImage);
    } catch (error) {
      console.error('Failed to get dataset detail:', error);
      return NextResponse.json({ error: error.message || 'Failed to get dataset detail' }, { status: 500 });
    }
  }
);

// 更新数据集
export const PUT = withAuth(
  { scope: 'project', ids: { params: { datasetId: 'imageDatasets' } } },
  async (request, { params }) => {
    try {
      const { projectId, datasetId } = params;
      const body = await request.json();

      // 验证数据集存在且属于该项目
      const dataset = await getImageDatasetById(datasetId);
      if (!dataset || dataset.projectId !== projectId) {
        return NextResponse.json({ error: 'Dataset not found' }, { status: 404 });
      }

      // 更新数据集
      const updated = await updateImageDataset(
        datasetId,
        pickFields(body, ['answer', 'confirmed', 'score', 'tags', 'note'])
      );

      // 读取图片 base64
      let base64 = null;
      try {
        const imagePath = await projectFile(projectId, 'images', updated.imageName);
        const imageBuffer = await fs.readFile(imagePath);
        const base64Data = imageBuffer.toString('base64');
        const mimeType = getMimeType(updated.imageName);
        base64 = `data:${mimeType};base64,${base64Data}`;
      } catch (error) {
        console.error(`Failed to read image ${updated.imageName}:`, error);
      }

      // 添加图片 base64
      const updatedWithImage = {
        ...updated,
        base64
      };

      return NextResponse.json(updatedWithImage);
    } catch (error) {
      console.error('Failed to update dataset:', error);
      return NextResponse.json({ error: error.message || 'Failed to update dataset' }, { status: 500 });
    }
  }
);

// 删除数据集
export const DELETE = withAuth(
  { scope: 'project', ids: { params: { datasetId: 'imageDatasets' } } },
  async (request, { params }) => {
    try {
      const { projectId, datasetId } = params;

      // 验证数据集存在且属于该项目
      const dataset = await getImageDatasetById(datasetId);
      if (!dataset || dataset.projectId !== projectId) {
        return NextResponse.json({ error: 'Dataset not found' }, { status: 404 });
      }

      await deleteImageDataset(datasetId);

      return NextResponse.json({ success: true });
    } catch (error) {
      console.error('Failed to delete dataset:', error);
      return NextResponse.json({ error: error.message || 'Failed to delete dataset' }, { status: 500 });
    }
  }
);
