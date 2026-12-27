import { getProjectRoot, readJsonFile } from '@/lib/db/base';
import fs from 'fs';
import path from 'path';
import { db } from '@/lib/db/index';
import { DEFAULT_MODEL_SETTINGS } from '@/constant/model';
import { getFileMD5 } from '@/lib/util/file';
import { projectFile } from '@/lib/util/project-file';

/** The names of the folders that hold a project of an old version, which has a config.json, and are not in the database */
export async function findUnmigrated() {
  const projectRoot = await getProjectRoot();
  const files = await fs.promises.readdir(projectRoot, { withFileTypes: true });
  const names = files
    .filter(file => file.isDirectory() && fs.existsSync(path.join(projectRoot, file.name, 'config.json')))
    .map(({ name }) => name);
  const migrated = await db.projects.findMany({ where: { id: { in: names } }, select: { id: true } });
  const ids = new Set(migrated.map(({ id }) => id));
  return names.filter(name => !ids.has(name));
}

/**
 * 执行迁移操作
 * @param {Object} task 任务对象，用于更新进度
 * @param {string} userId 迁移后项目的所有者
 * @returns {Promise<number>} 迁移项目数量
 */
export async function main(task, userId) {
  const projectRoot = await getProjectRoot();
  let count = 0;
  const unmigratedProjects = await findUnmigrated();

  // 如果有任务对象，初始化任务信息
  if (task) {
    task.total = unmigratedProjects.length;
    task.completed = 0;
    task.errors = [];

    if (task.total === 0) {
      task.progress = 100;
      task.status = 'completed';
      return 0;
    }
  }

  // 使用互斥锁来安全地更新计数器
  let completedCount = 0;

  // 创建并行任务，保留原有的 Promise.all 高效并行处理
  const promises = unmigratedProjects.map(async projectId => {
    const projectPath = path.join(projectRoot, projectId);
    let projectDB;
    try {
      const project = await db.projects.findUnique({ where: { id: projectId } });
      if (!project) {
        // 再次检查项目是否已迁移
        projectDB = await projectHandle(projectId, projectRoot, projectPath, userId);
        if (projectDB) {
          await chunkHandle(projectId, projectPath);
          await tagsHandle(projectId, projectPath);
          await modelConfigHandle(projectId, projectPath, userId);
          await questionHandle(projectId, projectPath);
          await datasetHandle(projectId, projectPath);
          await updateQuestions(projectId);

          // 原子操作增加完成数量
          completedCount++;

          // 更新进度
          if (task) {
            task.completed = completedCount;
            task.progress = Math.floor((completedCount / task.total) * 100);
          }

          return 1; // 返回1表示迁移了一个项目
        }
      }
      return 0;
    } catch (error) {
      console.error(`处理项目出错：${projectPath}`, error);
      // 删除只迁移了一部分的数据（原文件不变），否则该项目会被当作已迁移，无法重试
      if (projectDB)
        await db.projects
          .delete({ where: { id: projectDB.id } })
          .catch(cleanupError => console.error(`清理未完成的项目失败：${projectPath}`, cleanupError));
      if (task) {
        task.errors.push({
          projectId,
          error: error.message
        });
      }
      return 0; // 出错时返回0
    }
  });

  // 等待所有并行任务完成
  const results = await Promise.all(promises);

  // 统计总完成数量
  count = results.reduce((total, curr) => total + curr, 0);

  // 确保最终进度为100%
  if (task && count > 0) {
    task.progress = 100;
  }

  return count;
}

//项目文件数据处理
async function projectHandle(projectId, projectRoot, projectPath, userId) {
  try {
    const configPath = path.join(projectPath, 'config.json');
    let projectData = await readJsonFile(configPath);
    if (!projectData) return null;
    // Before anything is saved, so that a refused name leaves the project unmigrated
    const uploadedFiles = [];
    for (const fileName of projectData.uploadedFiles ?? [])
      uploadedFiles.push([fileName, await projectFile(projectId, 'files', fileName)]);
    const newProjectPath = path.join(projectRoot, projectId, 'files');
    const uploadFileList = [];
    for (const [fileName, fPath] of uploadedFiles) {
      const { size } = await fs.promises.stat(fPath);
      uploadFileList.push({
        fileName,
        size,
        md5: await getFileMD5(fPath),
        fileExt: path.extname(fPath),
        path: newProjectPath
      });
    }
    return await db.projects.create({
      data: {
        id: projectId,
        name: projectData.name,
        description: projectData.description,
        ownerId: userId,
        ProjectMembers: { create: { userId } },
        UploadFiles: { create: uploadFileList }
      }
    });
  } catch (error) {
    console.error('Error project insert db:', error);
    throw error;
  }
}

async function tagsHandle(projectId, projectPath) {
  const tagsPath = path.join(projectPath, 'tags.json');
  try {
    if (!fs.existsSync(tagsPath)) {
      return;
    }
    const tagsData = await readJsonFile(tagsPath);
    if (tagsData.length === 0) return;
    await insertTags(projectId, tagsData);
  } catch (error) {
    console.error('Error tags.json insert db:', error);
    throw error;
  }
}

async function insertTags(projectId, tags, parentId = null) {
  for (const tag of tags) {
    // 插入当前节点
    const createdTag = await db.tags.create({
      data: {
        projectId,
        label: tag.label,
        parentId: parentId
      }
    });
    // 如果有子节点，递归插入
    if (tag.child && tag.child.length > 0) {
      await insertTags(projectId, tag.child, createdTag.id);
    }
  }
}

async function modelConfigHandle(projectId, projectPath, userId) {
  const modelConfigPath = path.join(projectPath, 'model-config.json');
  try {
    if (!fs.existsSync(modelConfigPath)) {
      return;
    }
    const modelConfigData = await readJsonFile(modelConfigPath);
    if (modelConfigData.length === 0) return;
    let modelConfigList = [];
    for (const modelConfig of modelConfigData) {
      if (!modelConfig.name) continue;
      modelConfigList.push({
        projectId,
        userId,
        providerId: modelConfig.providerId,
        providerName: modelConfig.provider,
        endpoint: modelConfig.endpoint,
        apiKey: modelConfig.apiKey,
        modelId: modelConfig.name,
        modelName: modelConfig.name,
        type: modelConfig.type ? modelConfig.type : 'text',
        maxTokens: modelConfig.maxTokens ? modelConfig.maxTokens : DEFAULT_MODEL_SETTINGS.maxTokens,
        temperature: modelConfig.temperature ?? DEFAULT_MODEL_SETTINGS.temperature,
        topK: 0,
        topP: DEFAULT_MODEL_SETTINGS.topP,
        status: 1
      });
    }
    return await db.modelConfig.createMany({ data: modelConfigList });
  } catch (error) {
    console.error('Error model-config.json insert db:', error);
    throw error;
  }
}

//chunk文件数据处理
async function chunkHandle(projectId, projectPath) {
  try {
    const filesPath = path.join(projectPath, 'files');
    const fileList = await safeReadDir(filesPath);

    let chunkList = [];
    for (const fileName of fileList) {
      const baseName = path.basename(fileName, path.extname(fileName));
      let file = await db.uploadFiles.findFirst({ where: { fileName, projectId } });
      const chunksPath = path.join(projectPath, 'chunks');
      const chunks = await safeReadDir(chunksPath, { withFileTypes: true });
      for (const chunk of chunks) {
        if (chunk.name.startsWith(baseName + '-part-')) {
          const content = await fs.promises.readFile(path.join(chunksPath, chunk.name), 'utf8');
          chunkList.push({
            name: path.basename(chunk.name, path.extname(chunk.name)),
            projectId,
            fileId: file !== null ? file.id : '',
            fileName,
            content,
            // TODO summary 暂时使用 content
            summary: content,
            size: content.length
          });
        }
      }
    }
    return await db.chunks.createMany({ data: chunkList });
  } catch (error) {
    console.error('Error chunk insert db:', error);
    throw error;
  }
}

//问题文件处理
async function questionHandle(projectId, projectPath) {
  const questionsPath = path.join(projectPath, 'questions.json');
  let questionList = [];
  try {
    const questionsData = await readJsonFile(questionsPath);
    if (questionsData.length === 0) return;
    for (const question of questionsData) {
      // 确保 chunk 已存在
      let chunk = await db.chunks.findFirst({ where: { name: question.chunkId, projectId } });
      if (!chunk) {
        console.error(`Chunk with name ${question.chunkId} not found for project ${projectPath}`);
        continue;
      }
      if (!question.questions || question.questions.length === 0) continue;
      for (const item of question.questions) {
        const questionData = {
          projectId: projectId,
          chunkId: chunk.id,
          question: item.question,
          label: item.label
        };
        questionList.push(questionData);
      }
    }
    return await db.questions.createMany({ data: questionList });
  } catch (error) {
    console.error('Error questions.json insert db:', error);
    throw error;
  }
}

//数据集文件处理
async function datasetHandle(projectId, projectPath) {
  const datasetsPath = path.join(projectPath, 'datasets.json');
  let datasetList = [];
  try {
    const datasetsData = await readJsonFile(datasetsPath);
    if (datasetsData.length === 0) return;
    for (const dataset of datasetsData) {
      let chunk = await db.chunks.findFirst({ where: { name: dataset.chunkId, projectId } });
      if (!chunk) {
        console.error(`Chunk with name ${dataset.chunkId} not found for project ${projectPath}`);
        continue;
      }
      let question = await db.questions.findFirst({ where: { question: dataset.question, projectId } });
      if (!question) {
        console.error(`Question with name ${dataset.question} not found for project ${projectPath}`);
        continue;
      }
      const datasetData = {
        projectId: projectId,
        chunkName: chunk.name,
        chunkContent: '',
        questionId: question.id,
        question: dataset.question,
        answer: dataset.answer,
        model: dataset.model,
        questionLabel: dataset.questionLabel,
        createAt: dataset.createdAt,
        cot: dataset.cot ? dataset.cot : '',
        confirmed: dataset.confirmed ? dataset.confirmed : false
      };
      datasetList.push(datasetData);
    }
    return await db.datasets.createMany({ data: datasetList });
  } catch (error) {
    console.error('Error datasets.json insert db:', error);
    throw error;
  }
}

//批量更新问题的答案状态
async function updateQuestions(projectId) {
  const result = await db.$queryRaw`
    UPDATE Questions
    SET answered = 1
    WHERE EXISTS (
      SELECT 1
      FROM Datasets d
      WHERE d.question = Questions.question
        AND d.projectId = ${projectId}
    )
    AND projectId = ${projectId}
  `;

  console.log(result);
}

async function safeReadDir(dirPath, options = {}) {
  try {
    if (fs.existsSync(dirPath)) {
      return await fs.promises.readdir(dirPath, options);
    }
    return [];
  } catch (error) {
    console.error(`Error reading directory: ${dirPath}`, error);
    return [];
  }
}
