import { NextResponse } from 'next/server';
import { getImages, deleteImage, getImageDetail } from '@/lib/db/images';
import { getProjectRoot } from '@/lib/db/base';
import { db } from '@/lib/db/index';
import { importImagesFromDirectories } from '@/lib/services/images';
import fs from 'fs/promises';
import path from 'path';
import { HttpError, withAuth } from '@/lib/auth/guard';
import { projectFile } from '@/lib/util/project-file';

// 获取图片列表
export const GET = withAuth({ scope: 'project' }, async (request, { params }) => {
  try {
    const { projectId } = params;
    const { searchParams } = new URL(request.url);

    const page = parseInt(searchParams.get('page')) || 1;
    const pageSize = parseInt(searchParams.get('pageSize')) || 20;
    const imageName = searchParams.get('imageName') || '';
    const hasQuestions = searchParams.get('hasQuestions');
    const hasDatasets = searchParams.get('hasDatasets');
    const simple = searchParams.get('simple');

    const result = await getImages(projectId, page, pageSize, imageName, hasQuestions, hasDatasets, simple);

    return NextResponse.json(result);
  } catch (error) {
    console.error('Failed to get images:', error);
    return NextResponse.json({ error: error.message || 'Failed to get images' }, { status: 500 });
  }
});

// The real place of a folder, whatever links lead there
const realFolder = folder => fs.realpath(folder).catch(() => path.resolve(folder));

// Another name for a folder of this computer can hide that it is the data folder: \\localhost\C$, \\?\C:
const refuseRemote = folder => {
  if (/^[\\/]{2}/.test(folder)) throw new HttpError(400, 'Folders on another computer or device cannot be imported');
};

// 导入图片：读取服务器上的目录，仅限管理员。Scope "admin" would not check access to the project
export const POST = withAuth({ scope: 'project' }, async (request, { projectId, user }) => {
  if (user.role !== 'admin') throw new HttpError(404, 'Not found');
  try {
    const body = await request.json();
    const isPath = folder => folder && typeof folder === 'string';
    if (!Array.isArray(body.directories) || !body.directories.length || !body.directories.every(isPath)) {
      return NextResponse.json({ error: '请选择至少一个目录' }, { status: 400 });
    }

    // Before the folder is looked up, which would already contact the other computer
    body.directories.forEach(refuseRemote);
    // The data folder holds the projects of everybody
    const dataFolder = await realFolder(await getProjectRoot());
    const directories = await Promise.all(body.directories.map(realFolder));
    for (const folder of directories) {
      refuseRemote(folder); // a drive letter can stand for one
      const relative = path.relative(dataFolder, folder);
      if (!path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..')
        throw new HttpError(400, 'Folders inside the data folder cannot be imported');
    }

    // 调用服务层处理图片导入
    const result = await importImagesFromDirectories(projectId, directories);

    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    console.error('Failed to import images:', error);
    return NextResponse.json({ error: error.message || 'Failed to import images' }, { status: 500 });
  }
});

// 删除图片
export const DELETE = withAuth(
  { scope: 'project', ids: { query: { imageId: 'images' } } },
  async (request, { params }) => {
    try {
      const { projectId } = params;
      const { searchParams } = new URL(request.url);
      const imageId = searchParams.get('imageId');

      if (!imageId) {
        return NextResponse.json({ error: '缺少图片ID' }, { status: 400 });
      }

      // 获取图片信息
      const image = await getImageDetail(imageId);

      if (!image) {
        return NextResponse.json({ error: '图片不存在' }, { status: 404 });
      }

      // 删除关联的数据集
      await db.imageDatasets.deleteMany({
        where: { imageId }
      });

      // 删除关联的问题
      await db.questions.deleteMany({
        where: { imageId }
      });

      // 删除文件
      try {
        await fs.unlink(await projectFile(projectId, 'images', image.imageName));
      } catch (err) {
        console.warn('删除文件失败:', err);
      }

      // 删除数据库记录
      await deleteImage(imageId);

      return NextResponse.json({ success: true });
    } catch (error) {
      console.error('Failed to delete image:', error);
      return NextResponse.json({ error: error.message || 'Failed to delete image' }, { status: 500 });
    }
  }
);
