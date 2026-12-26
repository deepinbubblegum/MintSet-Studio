import fs from 'fs';
import path from 'path';
import { getProjectPath, getProjectRoot, readJsonFile } from './base';
import { DEFAULT_SETTINGS } from '@/constant/setting';
import { db } from '@/lib/db/index';
import { openTo } from '@/lib/auth/access';
import { abortDirect, abortTasks, stopTasks } from '@/lib/services/task-context';
import { nanoid } from 'nanoid';

// The project as this person sees it: the default model is their own, not one for everybody
const forPerson = ({ ProjectMembers, ...project }) => ({
  ...project,
  defaultModelConfigId: ProjectMembers[0]?.defaultModelConfigId ?? null
});
const ownDefault = userId => ({ ProjectMembers: { where: { userId }, select: { defaultModelConfigId: true } } });

/**
 * 创建新项目
 * @param {{ name: string, description: string }} projectData
 * @param {string} ownerId who creates it, and becomes its first member
 * @param {object[]} modelConfigs rows to start with, without id and projectId
 */
export async function createProject(projectData, ownerId, modelConfigs = []) {
  try {
    let projectId = nanoid(12);
    const projectRoot = await getProjectRoot();
    const projectDir = path.join(projectRoot, projectId);
    // 创建项目目录
    await fs.promises.mkdir(projectDir, { recursive: true });
    // 创建子目录
    await fs.promises.mkdir(path.join(projectDir, 'files'), { recursive: true }); // 原始文件
    return await db.projects.create({
      data: {
        id: projectId,
        name: projectData.name,
        description: projectData.description,
        ownerId,
        ProjectMembers: { create: { userId: ownerId } },
        ModelConfig: { create: modelConfigs }
      }
    });
  } catch (error) {
    console.error('Failed to create project in database');
    throw error;
  }
}

// 名称只在同一所有者的项目中检查
export async function isExistByName(name, ownerId) {
  try {
    const count = await db.projects.count({
      where: {
        name: name,
        ownerId
      }
    });
    return count > 0;
  } catch (error) {
    console.error('Failed to get project by name in database');
    throw error;
  }
}

// 获取此用户可以访问的项目
export async function getProjects(userId) {
  try {
    const projects = await db.projects.findMany({
      where: openTo(userId),
      include: {
        ...ownDefault(userId),
        _count: {
          select: {
            Datasets: true,
            Questions: true,
            ImageDatasets: true,
            EvalDatasets: true
          }
        }
      },
      orderBy: {
        createAt: 'desc'
      }
    });

    // 批量获取每个项目的 Token 统计（使用聚合查询优化性能）
    const projectIds = projects.map(p => p.id);

    const tokenStats = await db.llmUsageLogs.groupBy({
      by: ['projectId'],
      where: {
        projectId: {
          in: projectIds
        }
      },
      _sum: {
        inputTokens: true,
        outputTokens: true
      }
    });

    // 将 Token 统计映射到项目
    const tokenStatsMap = new Map(
      tokenStats.map(stat => [
        stat.projectId,
        {
          totalTokens: (stat._sum.inputTokens || 0) + (stat._sum.outputTokens || 0)
        }
      ])
    );

    // 合并数据
    return projects.map(project => ({
      ...forPerson(project),
      totalTokens: tokenStatsMap.get(project.id)?.totalTokens || 0
    }));
  } catch (error) {
    console.error('Failed to get projects in database');
    throw error;
  }
}

// 获取项目详情
export async function getProject(projectId) {
  try {
    return await db.projects.findUnique({ where: { id: projectId } });
  } catch (error) {
    console.error('Failed to get project by id in database');
    throw error;
  }
}

// 获取项目详情，默认模型为此用户自己的
export async function getProjectFor(projectId, userId) {
  const project = await db.projects.findUnique({ where: { id: projectId }, include: ownDefault(userId) });
  return project && forPerson(project);
}

// 更新项目配置
export async function updateProject(projectId, projectData) {
  try {
    delete projectData.projectId;
    return await db.projects.update({
      where: { id: projectId },
      data: { ...projectData }
    });
  } catch (error) {
    console.error('Failed to update project in database');
    throw error;
  }
}

/** Whether the folder with this name belongs to a project. Names that differ in case can be the same folder */
export async function isProjectFolder(name) {
  const projects = await db.projects.findMany({ select: { id: true } });
  return projects.some(({ id }) => id.toLowerCase() === name.toLowerCase());
}

/**
 * 删除项目
 * @returns {Promise<boolean>} false when there is no such project
 */
export async function deleteProject(projectId) {
  if (!(await db.projects.count({ where: { id: projectId } }))) return false;
  // Before the rows go, because it throws for an id that is not a plain folder name
  const projectPath = await getProjectPath(projectId);
  const stopped = await db.$transaction(
    async tx => {
      const ids = await stopTasks(tx, { projectId });
      await tx.projects.delete({ where: { id: projectId } });
      return ids;
    },
    { timeout: 120000 } // Deleting the rows of a large project can take longer than the usual 5 seconds
  );
  abortTasks(stopped);
  abortDirect({ projectId });
  if (await isProjectFolder(projectId)) return true;
  try {
    await fs.promises.rm(projectPath, { recursive: true, force: true });
  } catch (error) {
    const folder = path.join(path.basename(path.dirname(projectPath)), projectId);
    throw new Error(
      `The project was deleted, but not all of its files, because one is in use (${error.code}). Delete this folder yourself: ${folder}`
    );
  }
  return true;
}

// 获取任务配置
export async function getTaskConfig(projectId) {
  const projectRoot = await getProjectRoot();
  const projectPath = path.join(projectRoot, projectId);
  const taskConfigPath = path.join(projectPath, 'task-config.json');
  const taskData = await readJsonFile(taskConfigPath);
  if (!taskData) {
    return DEFAULT_SETTINGS;
  }
  // Tokens belong to one person, and nobody else may read them
  const { huggingfaceToken, minerUToken, ...taskConfig } = taskData;
  return taskConfig;
}
