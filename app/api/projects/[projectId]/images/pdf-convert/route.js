import { NextResponse } from 'next/server';
import { getProjectPath } from '@/lib/db/base';
import { importImagesFromDirectories } from '@/lib/services/images';
import fs from 'fs/promises';
import path from 'path';
import { savePdfAsImages } from '@/lib/util/file';
import { HttpError, withAuth } from '@/lib/auth/guard';
import { projectFile } from '@/lib/util/project-file';

// PDF 转图片并导入
export const POST = withAuth({ scope: 'project' }, async (request, { params }) => {
  let workDir = null;

  try {
    const { projectId } = params;
    const formData = await request.formData();
    const pdfFile = formData.get('file');

    if (!pdfFile) {
      return NextResponse.json({ error: '请选择 PDF 文件' }, { status: 400 });
    }

    if (!pdfFile.name.toLowerCase().endsWith('.pdf')) {
      return NextResponse.json({ error: '只支持 PDF 文件' }, { status: 400 });
    }

    // Refuses a name that leads out of the folder
    await projectFile(projectId, 'temp', pdfFile.name);
    const tempDir = path.join(await getProjectPath(projectId), 'temp');
    await fs.mkdir(tempDir, { recursive: true });
    workDir = await fs.mkdtemp(path.join(tempDir, 'pdf_'));

    // The pictures are named after the PDF, so its name stays as it is: the same PDF again gives the same pictures
    const pdfPath = path.join(workDir, pdfFile.name);
    await fs.writeFile(pdfPath, Buffer.from(await pdfFile.arrayBuffer()));
    const imagePaths = await savePdfAsImages(pdfPath, workDir, 3);
    if (imagePaths.length === 0) {
      throw new Error('PDF 转换失败，未生成图片');
    }

    const { count, images, skipped, failed } = await importImagesFromDirectories(projectId, [workDir]);
    return NextResponse.json({ success: true, count, images, skipped, failed, pdfName: pdfFile.name });
  } catch (error) {
    console.error('Failed to convert PDF:', error);
    if (error instanceof HttpError) throw error;
    return NextResponse.json({ error: error.message || 'Failed to convert PDF' }, { status: 500 });
  } finally {
    if (workDir) {
      await fs.rm(workDir, { recursive: true, force: true }).catch(err => console.warn('清理临时文件失败:', err));
      // Only goes when it is empty
      await fs.rmdir(path.dirname(workDir)).catch(() => {});
    }
  }
});
