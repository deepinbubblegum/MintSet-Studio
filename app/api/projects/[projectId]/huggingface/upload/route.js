import { NextResponse } from 'next/server';
import { getProject } from '@/lib/db/projects';
import { getDatasets } from '@/lib/db/datasets';
import { getChunkContentsByNames } from '@/lib/db/chunks';
import { formatDataBatch } from '@/lib/util/datasetFormat';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { getUserTokens } from '@/lib/services/model-access';
import { redactError } from '@/lib/util/redact';
import { withAuth } from '@/lib/auth/guard';
import { uploadFiles, createRepo, datasetInfo, fileExists } from '@huggingface/hub';

// 上传数据集到 HuggingFace
export const POST = withAuth({ scope: 'project' }, async (request, { projectId, user }) => {
  let tempDir;
  try {
    const {
      datasetName,
      isPrivate,
      formatType,
      systemPrompt,
      status,
      confirmedOnly,
      includeCOT,
      fileFormat,
      customFields,
      reasoningLanguage
    } = await request.json();

    // It becomes part of the path of a file that is uploaded
    if (!['json', 'jsonl', 'csv'].includes(fileFormat)) {
      return NextResponse.json({ error: 'Unknown file format' }, { status: 400 });
    }

    const { huggingfaceToken: token } = await getUserTokens({ projectId, userId: user.id });
    if (!token) {
      return NextResponse.json(
        { error: 'Please enter your Hugging Face token in the task settings first' },
        { status: 400 }
      );
    }

    // 获取项目信息
    const project = await getProject(projectId);
    if (!project) {
      return NextResponse.json({ error: '项目不存在' }, { status: 404 });
    }

    // 获取数据集问题. A page from before the update sends confirmedOnly
    const isDpo = formatType === 'dpo';
    const questions = await getDatasets(projectId, status ?? (confirmedOnly ? 'confirmed' : 'all'), isDpo);
    if (!isDpo && questions.length === 0) {
      return NextResponse.json({ error: '没有可用的数据集问题' }, { status: 400 });
    }

    // 格式化数据集
    if (formatType === 'custom' && customFields?.includeChunk) {
      const chunkContents = await getChunkContentsByNames(projectId, [...new Set(questions.map(q => q.chunkName))]);
      questions.forEach(q => {
        q.chunkContent ||= chunkContents[q.chunkName];
      });
    }
    const formattedData = formatDataBatch(questions, {
      formatType,
      systemPrompt,
      includeCOT,
      customFields,
      reasoningLanguage,
      alpacaFieldType: 'instruction'
    });
    if (isDpo && formattedData.length === 0) {
      return NextResponse.json({ error: 'There are no pairs of answers. Run the autopilot first' }, { status: 400 });
    }

    // 创建临时目录
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-upload-'));

    // 创建数据集文件
    const datasetFilePath = path.join(tempDir, `dataset.${fileFormat}`);
    if (fileFormat === 'json') {
      fs.writeFileSync(datasetFilePath, JSON.stringify(formattedData, null, 2));
    } else if (fileFormat === 'jsonl') {
      const jsonlContent = formattedData.map(item => JSON.stringify(item)).join('\n');
      fs.writeFileSync(datasetFilePath, jsonlContent);
    } else if (fileFormat === 'csv') {
      const csvContent = convertToCSV(formattedData);
      fs.writeFileSync(datasetFilePath, csvContent);
    }

    // 创建 README.md 文件
    const readmePath = path.join(tempDir, 'README.md');
    const readmeContent = generateReadme(project.name, project.description, formatType);
    fs.writeFileSync(readmePath, readmeContent);

    // 使用 Hugging Face REST API 上传数据集
    try {
      // 准备仓库配置
      const repo = { type: 'dataset', name: datasetName };

      // 检查仓库是否存在
      let existing;
      try {
        existing = await datasetInfo({ name: datasetName, accessToken: token });
        console.log(`Repository ${datasetName} exists, continuing to upload files`);
      } catch (error) {
        // If error code is 404, the repository does not exist
        if (error.statusCode === 404) {
          console.log(`Repository ${datasetName} does not exist, preparing to create`);
        } else {
          // Other errors (e.g., permission errors)
          throw new Error(`Failed to check repository access: ${error.message}`);
        }
      }

      if (existing && isPrivate && !existing.private) {
        throw new Error(
          `${datasetName} already exists and is public. Make it private on Hugging Face, or choose another name`
        );
      }
      // If the repository does not exist, create a new one
      if (!existing) {
        try {
          await createRepo({
            repo,
            accessToken: token,
            private: isPrivate,
            license: 'mit',
            description: project.description || 'Dataset created with MintSet Studio'
          });
          console.log(`Successfully created dataset repository: ${datasetName}`);
        } catch (error) {
          throw new Error(`Failed to create dataset repository: ${error.message}`);
        }
      }

      // The page of the dataset may have been edited on Hugging Face
      const hasReadme = existing && (await fileExists({ repo, path: 'README.md', accessToken: token }));

      // 2. 上传数据集文件
      await uploadFile(token, datasetName, datasetFilePath, `dataset.${fileFormat}`);

      // 3. 上传 README.md
      if (!hasReadme) await uploadFile(token, datasetName, readmePath, 'README.md');
    } catch (error) {
      const { message } = redactError(error, token);
      console.error('Upload to HuggingFace Failed:', message);
      return NextResponse.json({ error: `Upload Error: ${message}` }, { status: 500 });
    }

    // 返回成功信息
    const datasetUrl = `https://huggingface.co/datasets/${datasetName}`;
    return NextResponse.json({
      success: true,
      message: 'Upload successfully HuggingFace',
      url: datasetUrl
    });
  } catch (error) {
    console.error('Upload Faile:', String(error));
    return NextResponse.json({ error: error.message }, { status: 500 });
  } finally {
    // 清理临时目录
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

// 将数据转换为 CSV 格式
function convertToCSV(data) {
  if (!data || data.length === 0) return '';

  // A row leaves out the fields it has no value for
  const headers = [...new Set(data.flatMap(item => Object.keys(item)))];
  const headerRow = headers.join(',');

  const rows = data.map(item => {
    return headers
      .map(header => {
        const value = item[header];
        if (typeof value === 'string') {
          // 处理字符串中的逗号和引号
          return `"${value.replace(/"/g, '""')}"`;
        } else if (Array.isArray(value)) {
          return `"${JSON.stringify(value).replace(/"/g, '""')}"`;
        } else if (typeof value === 'object' && value !== null) {
          return `"${JSON.stringify(value).replace(/"/g, '""')}"`;
        }
        return value;
      })
      .join(',');
  });

  return [headerRow, ...rows].join('\n');
}

// 使用 @huggingface/hub 包上传文件到 HuggingFace
async function uploadFile(token, datasetName, filePath, destFileName) {
  try {
    // 准备仓库配置
    const repo = { type: 'dataset', name: datasetName };

    // 创建文件 URL
    const fileUrl = new URL(`file://${filePath}`);

    // 使用 @huggingface/hub 包上传文件
    await uploadFiles({
      repo,
      accessToken: token,
      files: [
        {
          path: destFileName,
          content: fileUrl
        }
      ],
      commitTitle: `Upload ${destFileName}`,
      commitDescription: `Files uploaded using MintSet Studio`
    });

    return { success: true };
  } catch (error) {
    console.error(`File ${destFileName} Upload Error:`, redactError(error, token).message);
    throw error;
  }
}

// Generate README.md file
function generateReadme(projectName, projectDescription, formatType) {
  return `# ${projectName}

## Description
${projectDescription || 'This dataset was created using MintSet Studio.'}

## Format
This dataset is in ${formatType} format.

## Creation Method
This dataset was created using [MintSet Studio](https://github.com/deepinbubblegum/MintSet-Studio).

> MintSet Studio is a specialized application designed to streamline the creation of fine-tuning datasets for Large Language Models (LLMs). It offers an intuitive interface for uploading domain-specific files, intelligently splitting content, generating questions, and producing high-quality training data for model fine-tuning.

`;
}
