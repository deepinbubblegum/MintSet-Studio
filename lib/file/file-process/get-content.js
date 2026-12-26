import TurndownService from 'turndown';
import mammoth from 'mammoth';
import { processEpub } from './epub';

/**
 * 获取文件内容
 * @param {*} file
 * @param {function} t 国际化函数
 */
export async function getContent(file, t) {
  let fileContent;
  // The server knows only lower-case endings
  const [, baseName, ending] = /^(.*)(\.[^.]+)$/.exec(file.name);
  const ext = ending.toLowerCase();

  // 如果是 docx 文件，先转换为 markdown
  if (ext === '.docx') {
    const arrayBuffer = await file.arrayBuffer();
    const htmlResult = await mammoth.convertToHtml(
      { arrayBuffer },
      {
        convertImage: image => {
          return mammoth.docx.paragraph({
            children: [
              mammoth.docx.textRun({
                text: ''
              })
            ]
          });
        }
      }
    );
    const turndownService = new TurndownService();
    fileContent = turndownService.turndown(htmlResult.value);
  } else if (ext === '.epub') {
    // 如果是 epub 文件，转换为 markdown
    const arrayBuffer = await file.arrayBuffer();
    fileContent = await processEpub(arrayBuffer);
  } else {
    // 对于 md、txt 和 pdf 文件，直接读取内容
    fileContent = await file.arrayBuffer();
    if (ext !== '.pdf') {
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(fileContent);
      } catch {
        // Such as an old Thai or Chinese text file, which would become unreadable without a word
        throw new Error(t('textSplit.notUtf8'));
      }
    }
  }
  return { fileContent, fileName: `${baseName}${ext === '.pdf' ? ext : '.md'}` };
}
