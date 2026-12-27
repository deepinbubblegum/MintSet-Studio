import { NextResponse } from 'next/server';
import { TASK } from '@/constant';
import { withAuth } from '@/lib/auth/guard';
import { getAutopilotCounts } from '@/lib/db/datasets';
import { db } from '@/lib/db/index';
import { countLeft } from '@/lib/services/autopilot/from-files';
import { loadModel } from '@/lib/services/model-access';
import { startTask } from '@/lib/services/tasks';
import { modelNames, publicTask } from '@/lib/services/task-view';
import {
  estimateCalls,
  isRouter,
  lowestSearchLimit,
  MAX_CALLS,
  MAX_PAGES,
  MAX_TOPIC,
  MIN_FILE_CALLS
} from '@/lib/util/autopilot';
import { parseObject } from '@/lib/util/parse-object';
import { parseSites } from '@/lib/util/web-sites';

/** The last run of the autopilot, what it left of its files, and how many datasets have which verdict */
export const GET = withAuth({ scope: 'project' }, async (request, { projectId }) => {
  const where = { projectId, taskType: 'autopilot' };
  const [task, filesTask, counts] = await Promise.all([
    db.task.findFirst({ where, orderBy: { createAt: 'desc' } }),
    // Judging the datasets of the project in between must not hide what is left of the files.
    // Only the last one: the others do not know which blocks are done since then
    db.task.findFirst({ where: { ...where, detail: { contains: '"fileIds":["' } }, orderBy: { createAt: 'desc' } }),
    getAutopilotCounts(projectId)
  ]);
  const filesLeft =
    filesTask && task.status !== TASK.STATUS.PROCESSING
      ? await countLeft(projectId, parseObject(filesTask.detail))
      : null;
  const hasSearxng = Boolean(process.env.SEARXNG_URL);
  return NextResponse.json({
    task: task && publicTask(task),
    counts,
    filesTaskId: filesTask?.id,
    filesLeft,
    hasSearxng
  });
});

/** The files of an earlier run that can be read, and what else the next one has to know */
async function filesOf(projectId, taskId) {
  const { detail } = await db.task.findUniqueOrThrow({ where: { id: taskId } });
  const { fileIds = [], emptyBlocks = [], unreadable = [] } = parseObject(detail);
  const files = await db.uploadFiles.findMany({
    where: { projectId, id: { in: fileIds, notIn: unreadable.map(({ id }) => id) } },
    select: { id: true }
  });
  return { fileIds: files.map(({ id }) => id), emptyBlocks };
}

/** What a person asks to be found, or an error */
function readSearch({ topic, maxPages, sites = '' }) {
  if (typeof topic !== 'string' || !topic.trim() || topic.length > MAX_TOPIC) return { error: 'Enter a topic' };
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > MAX_PAGES)
    return { error: `maxPages must be from 1 to ${MAX_PAGES}` };
  const list = typeof sites === 'string' && sites.length <= 1000 ? parseSites(sites) : null;
  if (!list) return { error: 'The sites must be names such as go.th' };
  if (list.length > 0 && !process.env.SEARXNG_URL) return { error: 'Searching chosen sites needs SearXNG' };
  return { fileIds: [], web: { topic: topic.trim(), maxPages, sites: list } };
}

/** Starts a run, with models of the person who starts it: for a topic, for files, or for the datasets that are there */
export const POST = withAuth(
  { scope: 'project', ids: { body: { fileIds: 'uploadFiles', continueTaskId: 'task' } } },
  async (request, { projectId, user }) => {
    const { writerId, judgeIds, maxCalls, includeRejected, language, fileIds, continueTaskId, topic, maxPages, sites } =
      await request.json();
    const refuse = error => NextResponse.json({ error }, { status: 400 });
    // The same judge twice is allowed: it is asked twice
    if (!Array.isArray(judgeIds) || judgeIds.length > 2) return refuse('Choose one or two judges');
    if (!Number.isInteger(maxCalls) || maxCalls > MAX_CALLS) return refuse(`maxCalls must be at most ${MAX_CALLS}`);

    let files;
    let left = 0;
    if (topic !== undefined) {
      files = readSearch({ topic, maxPages, sites });
      if (files.error) return refuse(files.error);
      const lowestLimit = lowestSearchLimit(maxPages);
      if (maxCalls < lowestLimit) return refuse(`maxCalls must be at least ${lowestLimit}`);
    } else if (continueTaskId || fileIds) {
      files = continueTaskId ? await filesOf(projectId, continueTaskId) : { fileIds };
      if (!Array.isArray(files.fileIds)) return refuse('fileIds must be a list');
      const isNothingLeft = Object.values(await countLeft(projectId, files)).every(count => count === 0);
      if (isNothingLeft) return refuse('There is nothing left to do with these files');
      if (maxCalls < MIN_FILE_CALLS) return refuse(`maxCalls must be at least ${MIN_FILE_CALLS}`);
    } else {
      const counts = await getAutopilotCounts(projectId);
      left = counts.unreviewed + (includeRejected ? counts.rejected : 0);
      if (left === 0) return refuse('There are no datasets to judge');
      // Each run would pay for the exam, and judge nothing
      const { lowestLimit } = estimateCalls(left, judgeIds.length);
      if (maxCalls < lowestLimit)
        return refuse(`maxCalls must be at least ${lowestLimit}, as the judges are examined first`);
    }

    const own = modelConfigId => loadModel({ projectId, userId: user.id, modelConfigId });
    const [writer, ...judges] = await Promise.all([writerId, ...judgeIds].map(own));
    // Without judges, the autopilot chooses all models on the server of the writer
    if (judges.length === 0 && !isRouter(writer)) return refuse('Choose one or two judges');
    const task = await startTask({
      projectId,
      userId: user.id,
      taskType: 'autopilot',
      modelConfigId: writer.id,
      modelInfo: JSON.stringify(modelNames(writer)),
      language: String(language || 'zh-CN'),
      detail: files ? JSON.stringify(files) : '',
      totalCount: left,
      note: JSON.stringify({
        judgeIds: judges.map(({ id }) => id),
        maxCalls,
        includeRejected: Boolean(includeRejected && !files)
      })
    });
    return NextResponse.json({ task: publicTask(task) }, { status: 201 });
  }
);
