import fs from 'fs';
import path from 'path';
import { getProjectRoot, ensureDir } from '../db/base';
import { getProject, getTaskConfig } from '@/lib/db/projects';
import { getChunkByProjectId, saveChunks } from '@/lib/db/chunks';
import { projectFile } from '@/lib/util/project-file';
import { DEFAULT_SETTINGS } from '@/constant/setting';
import { CharacterTextSplitter, RecursiveCharacterTextSplitter } from '@langchain/textsplitters';
import { Document } from '@langchain/core/documents';
import { getEncoding } from '@langchain/core/utils/tiktoken';
// 导入Markdown分割工具
import markdownSplitter from './split-markdown/index';

/** A separator as typed in the settings, where a line break can only be written as \n */
const typed = separator => separator.replaceAll('\\n', '\n').replaceAll('\\t', '\t');

/**
 * Cuts a text into parts of at most chunkSize tokens, of which chunkOverlap are also in the part before.
 * A character can take several tokens; a part gets all of them or none
 */
export function splitByTokens(tokenizer, text, chunkSize, chunkOverlap) {
  // Without special tokens: a text may contain "<|endoftext|>"
  const ids = tokenizer.encode(text, [], []);
  const decode = (from, to) => tokenizer.decode(ids.slice(from, to));
  /** The nearest place, at most 3 tokens back, where a character ends. A "\ufffd" can also be in the text itself */
  const charEnd = (from, to) => {
    if (to >= ids.length) return ids.length;
    for (let end = to; end > from && end > to - 4; end--) if (!decode(from, end).endsWith('\ufffd')) return end;
    return Math.max(from, to - 4) === from ? from : to;
  };
  const parts = [];
  for (let start = 0; start < ids.length;) {
    const cut = charEnd(start, start + chunkSize);
    const end = cut > start ? cut : start + chunkSize;
    parts.push(decode(start, end));
    if (end === ids.length) break;
    const next = charEnd(start, end - chunkOverlap);
    start = next > start ? next : end;
  }
  return parts;
}

async function splitFileByType({ fileContent, fileName, projectId, fileId }) {
  // 获取任务配置
  const taskConfig = await getTaskConfig(projectId);
  // 获取分割参数，默认值与设置页面显示的一致
  const minLength = taskConfig.textSplitMinLength || DEFAULT_SETTINGS.textSplitMinLength;
  const maxLength = taskConfig.textSplitMaxLength || DEFAULT_SETTINGS.textSplitMaxLength;
  const chunkSize = taskConfig.chunkSize || 3000;
  const chunkOverlap = taskConfig.chunkOverlap || 200;
  const separator = typed(taskConfig.separator || '\n\n');
  // 分隔符都不适用时，依次按段落、行、空格和字符切分，保证不超过 chunkSize
  const separators = [
    ...(taskConfig.separators || ['|', '##', '>', '-']).map(typed).filter(Boolean),
    '\n\n',
    '\n',
    ' ',
    ''
  ];
  const splitLanguage = taskConfig.splitLanguage || 'js';
  const splitType = taskConfig.splitType;

  if (splitType === 'text') {
    // 字符分块
    const textSplitter = new CharacterTextSplitter({
      separator,
      chunkSize,
      chunkOverlap
    });
    const splitResult = await textSplitter.createDocuments([fileContent]);
    return splitResult.map((part, index) => {
      const chunkId = `${path.basename(fileName, path.extname(fileName))}-part-${index + 1}`;
      return {
        projectId,
        name: chunkId,
        fileId,
        fileName,
        content: part.pageContent,
        summary: '',
        size: part.pageContent.length
      };
    });
  } else if (splitType === 'token') {
    // Token 分块
    const splitResult = splitByTokens(await getEncoding('gpt2'), fileContent, chunkSize, chunkOverlap);
    return splitResult.map((part, index) => {
      const chunkId = `${path.basename(fileName, path.extname(fileName))}-part-${index + 1}`;
      return {
        projectId,
        name: chunkId,
        fileId,
        fileName,
        content: part,
        summary: '',
        size: part.length
      };
    });
  } else if (splitType === 'code') {
    // 递归分块
    const textSplitter = new RecursiveCharacterTextSplitter({
      chunkSize,
      chunkOverlap,
      separators
    });
    const jsSplitter = RecursiveCharacterTextSplitter.fromLanguage(splitLanguage, {
      chunkSize,
      chunkOverlap
    });
    const splitResult = await jsSplitter.createDocuments([fileContent]);
    return splitResult.map((part, index) => {
      const chunkId = `${path.basename(fileName, path.extname(fileName))}-part-${index + 1}`;
      return {
        projectId,
        name: chunkId,
        fileId,
        fileName,
        content: part.pageContent,
        summary: '',
        size: part.pageContent.length
      };
    });
  } else if (splitType === 'recursive') {
    // 递归分块
    const textSplitter = new RecursiveCharacterTextSplitter({
      chunkSize,
      chunkOverlap,
      separators
    });
    const splitResult = await textSplitter.splitDocuments([new Document({ pageContent: fileContent })]);
    return splitResult.map((part, index) => {
      const chunkId = `${path.basename(fileName, path.extname(fileName))}-part-${index + 1}`;
      return {
        projectId,
        name: chunkId,
        fileId,
        fileName,
        content: part.pageContent,
        summary: '',
        size: part.pageContent.length
      };
    });
  } else if (splitType === 'custom') {
    // 自定义符号分块
    const customSeparator = typed(taskConfig.customSeparator || '---');
    // 使用自定义分隔符分割文本，过滤掉空块
    const splitResult = fileContent.split(customSeparator).filter(content => content.trim().length > 0);

    return splitResult.map((part, index) => {
      const chunkId = `${path.basename(fileName, path.extname(fileName))}-part-${index + 1}`;
      // 去除首尾空白字符
      const trimmedContent = part.trim();
      return {
        projectId,
        name: chunkId,
        fileId,
        fileName,
        content: trimmedContent,
        summary: '',
        size: trimmedContent.length
      };
    });
  } else {
    // 默认采用之前的分块方法
    const splitResult = markdownSplitter.splitMarkdown(fileContent, minLength, maxLength);
    return splitResult.map((part, index) => {
      const chunkId = `${path.basename(fileName, path.extname(fileName))}-part-${index + 1}`;
      return {
        projectId,
        name: chunkId,
        fileId,
        fileName,
        content: part.content,
        summary: part.summary,
        size: part.content.length
      };
    });
  }
}

/**
 * 分割项目中的Markdown文件
 * @param {string} projectId - 项目ID
 * @param {string} fileName - 文件名
 * @returns {Promise<Array>} - 分割结果数组
 */
export async function splitProjectFile(projectId, file) {
  const { fileName, fileId } = file;
  try {
    let filePath = await projectFile(projectId, 'files', fileName);

    if (!filePath.endsWith('.md')) {
      filePath = await projectFile(projectId, 'files', fileName.replace(/\.[^/.]+$/, '.md'));
    }
    try {
      await fs.promises.access(filePath);
    } catch (error) {
      throw new Error(`文件 ${fileName} 不存在`);
    }

    // 读取文件内容
    const fileContent = await fs.promises.readFile(filePath, 'utf8');

    // 保存分割结果到chunks目录
    const savedChunks = await splitFileByType({ fileContent, fileName, projectId, fileId });
    await saveChunks(savedChunks);

    // 提取目录结构（如果需要所有文件的内容拼接后再提取目录）
    const tocJSON = markdownSplitter.extractTableOfContents(fileContent);
    const toc = markdownSplitter.tocToMarkdown(tocJSON, { isNested: true });

    // 保存目录结构到单独的toc文件夹
    const tocName = `${path.basename(fileName, path.extname(fileName))}-toc.json`;
    const tocPath = await projectFile(projectId, 'toc', tocName);
    await ensureDir(path.dirname(tocPath));
    await fs.promises.writeFile(tocPath, JSON.stringify(tocJSON, null, 2));

    return {
      fileName,
      totalChunks: savedChunks.length,
      chunks: savedChunks,
      toc
    };
  } catch (error) {
    console.error('文本分割出错:', error);
    throw error;
  }
}

/**
 * 获取项目中的所有文本块
 * @param {string} projectId - 项目ID
 * @returns {Promise<Array>} - 文本块详细信息数组
 */
export async function getProjectChunks(projectId, filter) {
  try {
    const projectRoot = await getProjectRoot();
    const projectPath = path.join(projectRoot, projectId);
    const tocDir = path.join(projectPath, 'toc');
    const project = await getProject(projectId);

    let chunks = await getChunkByProjectId(projectId, filter);
    // 读取所有TOC文件
    const tocByFile = {};
    let toc = '';
    try {
      await fs.promises.access(tocDir);
      const tocFiles = await fs.promises.readdir(tocDir);

      for (const tocFile of tocFiles) {
        if (tocFile.endsWith('-toc.json')) {
          const tocPath = path.join(tocDir, tocFile);
          const tocContent = await fs.promises.readFile(tocPath, 'utf8');
          const fileName = tocFile.replace('-toc.json', '.md');

          try {
            tocByFile[fileName] = JSON.parse(tocContent);
            toc += '### File：' + fileName + '\n';
            toc += markdownSplitter.tocToMarkdown(tocByFile[fileName], { isNested: true }) + '\n';
          } catch (e) {
            console.error(`解析TOC文件 ${tocFile} 出错:`, e);
          }
        }
      }
    } catch (error) {
      // TOC目录不存在或读取出错，继续处理
    }
    // 整合结果
    let fileResult = {
      fileName: project.name + '.md',
      totalChunks: chunks.length,
      chunks,
      toc
    };

    return {
      fileResult, // 单个文件结果，而不是数组
      chunks
    };
  } catch (error) {
    console.error('获取文本块出错:', error);
    throw error;
  }
}

/**
 * 获取项目中的所有目录
 * @param {string} projectId - 项目ID
 */
export async function getProjectTocs(projectId) {
  try {
    const projectRoot = await getProjectRoot();
    const projectPath = path.join(projectRoot, projectId);
    const tocDir = path.join(projectPath, 'toc');

    // 读取所有TOC文件
    const tocByFile = {};
    let toc = '';
    try {
      await fs.promises.access(tocDir);
      const tocFiles = await fs.promises.readdir(tocDir);

      for (const tocFile of tocFiles) {
        if (tocFile.endsWith('-toc.json')) {
          const tocPath = path.join(tocDir, tocFile);
          const tocContent = await fs.promises.readFile(tocPath, 'utf8');
          const fileName = tocFile.replace('-toc.json', '.md');

          try {
            tocByFile[fileName] = JSON.parse(tocContent);
            toc += '### File：' + fileName + '\n';
            toc += markdownSplitter.tocToMarkdown(tocByFile[fileName], { isNested: true }) + '\n';
          } catch (e) {
            console.error(`解析TOC文件 ${tocFile} 出错:`, e);
          }
        }
      }
    } catch (error) {
      // TOC目录不存在或读取出错，继续处理
    }

    return toc;
  } catch (error) {
    console.error('获取文本块出错:', error);
    throw error;
  }
}

/**
 * 指定文件的目录
 */
export async function getProjectTocByName(projectId, fileName) {
  try {
    const { name } = path.parse(fileName);
    const tocPath = await projectFile(projectId, 'toc', `${name}-toc.json`);
    const toc = JSON.parse(await fs.promises.readFile(tocPath, 'utf8'));
    return `### File：${name}.md\n${markdownSplitter.tocToMarkdown(toc, { isNested: true })}\n`;
  } catch (error) {
    // 没有目录文件
    if (error.code !== 'ENOENT') console.error(`读取 ${fileName} 的目录出错:`, String(error));
    return '';
  }
}
