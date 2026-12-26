import pdf2md from '@opendocsg/pdf2md';
import { projectFile } from '@/lib/util/project-file';
import fs from 'fs';

export async function defaultProcessing(projectId, fileName) {
  console.log('executing default pdf conversion strategy......');

  // 获取文件路径
  const filePath = await projectFile(projectId, 'files', fileName);

  // 读取文件
  const pdfBuffer = fs.readFileSync(filePath);

  // 转换后文件名
  const convertName = fileName.replace(/\.([^.]*)$/, '') + '.md';

  try {
    const text = await pdf2md(pdfBuffer);
    const outputFile = await projectFile(projectId, 'files', convertName);
    console.log(`Writing to ${outputFile}...`);
    fs.writeFileSync(outputFile, text);
    console.log('pdf conversion completed!');

    // 返回转换后的文件名
    return { success: true, fileName: convertName };
  } catch (err) {
    console.error('pdf conversion failed:', err);
    throw err;
  }
}

export default {
  defaultProcessing
};
