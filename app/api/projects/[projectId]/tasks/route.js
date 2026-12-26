import { NextResponse } from 'next/server';
import path from 'path';
import fs from 'fs/promises';
import { getProjectPath } from '@/lib/db/base';
import { getTaskConfig } from '@/lib/db/projects';
import { processTask } from '@/lib/services/tasks';
import { publicTask } from '@/lib/services/task-view';
import { db } from '@/lib/db/index';
import { getTokenStatus, loadModel, saveUserTokens, taskModel } from '@/lib/services/model-access';
import { HttpError, withAuth } from '@/lib/auth/guard';
import { canConvertPdf } from '@/lib/util/model';
import { pickFields } from '@/lib/util/pick-fields';

// Evaluations and blind tests have routes of their own, which check what is in their detail
const TASK_TYPES = [
  'question-generation',
  'answer-generation',
  'data-cleaning',
  'data-distillation',
  'eval-generation',
  'file-processing',
  'image-dataset-generation',
  'image-question-generation',
  'multi-turn-generation'
];

// 获取任务配置
export const GET = withAuth({ scope: 'project' }, async (request, { projectId, user }) => {
  try {
    // 检查项目是否存在
    try {
      await fs.access(await getProjectPath(projectId));
    } catch (error) {
      return NextResponse.json({ error: 'Project does not exist' }, { status: 404 });
    }

    const taskConfig = await getTaskConfig(projectId);
    return NextResponse.json({ ...taskConfig, ...(await getTokenStatus({ projectId, userId: user.id })) });
  } catch (error) {
    console.error('Failed to obtain task configuration:', String(error));
    return NextResponse.json({ error: 'Failed to obtain task configuration' }, { status: 500 });
  }
});

// 更新任务配置
export const PUT = withAuth({ scope: 'project' }, async (request, { projectId, user }) => {
  try {
    const body = await request.json();

    // The tokens belong to one person, and the file with the settings to everybody in the project
    const tokens = pickFields(body, ['huggingfaceToken', 'minerUToken']);
    const settings = pickFields(body, [
      'textSplitMinLength',
      'textSplitMaxLength',
      'questionGenerationLength',
      'questionMaskRemovingProbability',
      'concurrencyLimit',
      'visionConcurrencyLimit',
      'multiTurnSystemPrompt',
      'multiTurnScenario',
      'multiTurnRounds',
      'multiTurnRoleA',
      'multiTurnRoleB',
      'evalQuestionTypeRatios',
      'chunkSize',
      'chunkOverlap',
      'separator',
      'separators',
      'separatorsInput',
      'customSeparator',
      'splitLanguage',
      'splitType',
      'minerULocalUrl'
    ]);
    // 验证请求体
    const hasSettings = Object.keys(settings).length > 0;
    if (!hasSettings && Object.keys(tokens).length === 0) {
      return NextResponse.json({ error: 'Task configuration cannot be empty' }, { status: 400 });
    }
    const { evalQuestionTypeRatios: ratios } = settings;
    const taskConfig = {
      ...settings,
      ...(ratios && {
        evalQuestionTypeRatios: pickFields(ratios, [
          'true_false',
          'single_choice',
          'multiple_choice',
          'short_answer',
          'open_ended'
        ])
      })
    };

    const projectPath = await getProjectPath(projectId);

    // 检查项目是否存在
    try {
      await fs.access(projectPath);
    } catch (error) {
      return NextResponse.json({ error: 'Project does not exist' }, { status: 404 });
    }

    // First, because it refuses a wrong token
    await saveUserTokens({ projectId, userId: user.id, input: tokens });
    // 写入任务配置文件
    if (hasSettings) {
      await fs.writeFile(path.join(projectPath, 'task-config.json'), JSON.stringify(taskConfig, null, 2), 'utf-8');
    }

    return NextResponse.json({ message: 'Task configuration updated successfully' });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    console.error('Failed to update task configuration:', error.code ?? error.name);
    return NextResponse.json({ error: 'Failed to update task configuration' }, { status: 500 });
  }
});

// 创建新任务
export const POST = withAuth(
  {
    scope: 'project',
    ids: {
      body: {
        'note.chunkIds': 'chunks',
        'note.fileList[].fileId': 'uploadFiles'
      }
    }
  },
  async (request, { projectId, user }) => {
    try {
      const { taskType, language, detail, totalCount, note, modelConfigId } = await request.json();
      const refuse = error => NextResponse.json({ code: 400, error }, { status: 400 });

      // 验证必填字段
      if (!taskType) return refuse('Missing required parameter: taskType');
      if (!TASK_TYPES.includes(taskType)) return refuse('Unknown task type');

      const person = { projectId, userId: user.id };
      // What each type of task reads from its note
      let taskNote;
      if (taskType === 'question-generation' || taskType === 'data-cleaning') {
        taskNote = pickFields(note, ['chunkIds']);
        const { chunkIds } = taskNote;
        // Without ids, the task would take every chunk
        if (chunkIds !== undefined && !(Array.isArray(chunkIds) && chunkIds.length > 0 && chunkIds.every(Boolean)))
          return refuse('chunkIds must be a list of ids');
      } else if (taskType === 'image-question-generation') {
        taskNote = pickFields(note, ['questionCount']);
      } else if (taskType === 'data-distillation') {
        taskNote = pickFields(note, [
          'topic',
          'levels',
          'tagsPerLevel',
          'questionsPerTag',
          'datasetType',
          'estimatedTags',
          'estimatedQuestions'
        ]);
      } else if (taskType === 'file-processing') {
        const { fileList, strategy, visionModelConfigId } = note ?? {};
        if (!Array.isArray(fileList) || fileList.length === 0 || fileList.some(file => !file.fileId))
          return refuse('Please select files to process');
        const vsionModel =
          strategy === 'vision' && taskModel(await loadModel({ ...person, modelConfigId: visionModelConfigId }));
        if (vsionModel && !canConvertPdf(vsionModel))
          return refuse('This model cannot convert PDF files. Please choose a vision model that is not from Ollama');
        taskNote = {
          ...pickFields(note, ['strategy', 'domainTreeAction']),
          // The task looks the names up
          fileList: fileList.map(({ fileId }) => ({ fileId })),
          ...(vsionModel && { vsionModel })
        };
      }

      // Without a key, people can still split files and leave the domain tree as it is
      const needsModel = taskType !== 'file-processing' || taskNote.domainTreeAction !== 'keep';
      const model = needsModel ? taskModel(await loadModel({ ...person, modelConfigId })) : {};

      // 创建新任务
      const newTask = await db.task.create({
        data: {
          projectId,
          userId: user.id,
          taskType,
          status: 0, // 初始状态: 处理中
          modelInfo: JSON.stringify(model),
          language: String(language || 'zh-CN'),
          detail: String(detail || ''),
          totalCount: totalCount | 0, // always fits: the error of Prisma would show the key in the log
          note: note && taskNote ? JSON.stringify(taskNote) : '',
          completedCount: 0
        }
      });

      // 异步启动任务处理
      processTask(newTask.id).catch(err => {
        console.error(`Task startup failed: ${newTask.id}`, String(err));
      });

      return NextResponse.json({
        code: 0,
        data: publicTask(newTask),
        message: 'Task created successfully'
      });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      // Not its text, which can show the key
      console.error('Failed to create task:', error.code ?? error.name);
      return NextResponse.json({ code: 500, error: 'Failed to create task' }, { status: 500 });
    }
  }
);
