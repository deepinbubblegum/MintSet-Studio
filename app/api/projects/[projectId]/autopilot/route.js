import { NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth/guard';
import { getAutopilotCounts } from '@/lib/db/datasets';
import { db } from '@/lib/db/index';
import { loadModel } from '@/lib/services/model-access';
import { startTask } from '@/lib/services/tasks';
import { modelNames, publicTask } from '@/lib/services/task-view';
import { estimateCalls, isRouter, MAX_CALLS } from '@/lib/util/autopilot';

/** The last run of the autopilot, and how many datasets have which verdict */
export const GET = withAuth({ scope: 'project' }, async (request, { projectId }) => {
  const [task, counts] = await Promise.all([
    db.task.findFirst({ where: { projectId, taskType: 'autopilot' }, orderBy: { createAt: 'desc' } }),
    getAutopilotCounts(projectId)
  ]);
  return NextResponse.json({ task: task && publicTask(task), counts });
});

/** Starts a run, with models of the person who starts it */
export const POST = withAuth({ scope: 'project' }, async (request, { projectId, user }) => {
  const { writerId, judgeIds, maxCalls, includeRejected, language } = await request.json();
  const refuse = error => NextResponse.json({ error }, { status: 400 });
  // The same judge twice is allowed: it is asked twice
  if (!Array.isArray(judgeIds) || judgeIds.length > 2) return refuse('Choose one or two judges');
  if (!Number.isInteger(maxCalls) || maxCalls > MAX_CALLS) return refuse(`maxCalls must be at most ${MAX_CALLS}`);

  const counts = await getAutopilotCounts(projectId);
  const left = counts.unreviewed + (includeRejected ? counts.rejected : 0);
  if (left === 0) return refuse('There are no datasets to judge');
  // Each run would pay for the exam, and judge nothing
  const { lowestLimit } = estimateCalls(left, judgeIds.length);
  if (maxCalls < lowestLimit)
    return refuse(`maxCalls must be at least ${lowestLimit}, as the judges are examined first`);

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
    detail: '',
    totalCount: left,
    note: JSON.stringify({ judgeIds: judges.map(({ id }) => id), maxCalls, includeRejected: Boolean(includeRejected) })
  });
  return NextResponse.json({ task: publicTask(task) }, { status: 201 });
});
