import { TASK } from '@/constant';
import { db } from '@/lib/db/index';
import { updateUnchangedDataset } from '@/lib/db/datasets';
import { getTaskConfig } from '@/lib/db/projects';
import { examineJudges, hasPassedExam } from '@/lib/services/autopilot/exam';
import { reviewDataset } from '@/lib/services/autopilot/review';
import { loadModel } from '@/lib/services/model-access';
import { assertActive, limitCalls, TaskStoppedError } from '@/lib/services/task-context';
import { processInParallel } from '@/lib/util/async';
import { findExtraCopies } from '@/lib/util/dataset-quality';
import { parseObject } from '@/lib/util/parse-object';
import { updateTask } from './index';
import { errorSummary, publicReason } from './public-reason';

const MAX_FAILURES_IN_A_ROW = 10;

/** The datasets that this task has to judge, and the ids of those that only repeat another one */
async function findWork({ id: taskId, projectId }, includeRejected) {
  const rows = await db.datasets.findMany({
    where: { projectId },
    // Without the source texts: together they can be large
    select: {
      id: true,
      question: true,
      answer: true,
      answerType: true,
      confirmed: true,
      aiReview: true,
      aiReviewData: true
    },
    orderBy: [{ createAt: 'asc' }, { id: 'asc' }]
  });
  const isLeft = row =>
    !row.confirmed &&
    (row.aiReview === '' ||
      // After a restart, those that were rejected before it are done
      (includeRejected && row.aiReview === 'rejected' && parseObject(row.aiReviewData).taskId !== taskId));
  const left = rows.filter(isLeft);
  // The copy that stays: one that a person confirmed, else one that passed, else the oldest
  const rank = row => (row.confirmed ? 0 : row.aiReview === 'passed' ? 1 : 2);
  const kept = rows.filter(row => row.confirmed || row.aiReview !== 'rejected' || isLeft(row));
  const extraCopies = findExtraCopies(kept.sort((a, b) => rank(a) - rank(b)));
  return { left, extraCopies };
}

/**
 * Judges, corrects and rejects the datasets of a project. Only a verdict is saved, together with the text that it is
 * about, so that the task can go on after a restart with what has none.
 * @param {object} task the row, with the writer as task.model. Its note is { judgeIds, maxCalls, includeRejected }, and
 *   its detail { step, calls, exam, passed, fixed, rejected, failed, stoppedBy, lastError, judgedByWriter }
 */
export async function processAutopilotTask(task) {
  const { id: taskId, projectId, userId, language, model: writer } = task;
  const { judgeIds, maxCalls, includeRejected } = parseObject(task.note);
  const judges = await Promise.all(judgeIds.map(modelConfigId => loadModel({ projectId, userId, modelConfigId })));
  const judgeNames = judges.map(({ modelName, modelId }) => modelName || modelId);

  const before = parseObject(task.detail);
  const state = {
    step: 'exam',
    exam: before.exam ?? null,
    passed: before.passed ?? 0,
    fixed: before.fixed ?? 0,
    rejected: before.rejected ?? 0,
    // These are judged again
    failed: 0,
    stoppedBy: '',
    lastError: '',
    judgedByWriter: judgeIds.every(id => id === writer.id)
  };
  let completedCount = state.passed + state.rejected;
  // One after the other, so that an older state never replaces a newer one. A failed save only concerns its caller
  let saving = Promise.resolve();
  const save = () =>
    (saving = saving
      .catch(() => {})
      .then(() =>
        updateTask(taskId, { completedCount, detail: JSON.stringify({ ...state, calls: limit?.used ?? before.calls }) })
      ));
  const limit = limitCalls({ used: before.calls ?? 0, max: maxCalls, save });

  const { left, extraCopies } = await findWork(task, includeRejected);
  const totalCount = completedCount + left.length;
  await updateTask(taskId, { startTime: new Date(), totalCount });
  await save();
  const concurrency = (await getTaskConfig(projectId)).concurrencyLimit || 5;
  const reasons = new Set();

  if (!state.exam) {
    try {
      const options = { datasets: left, writer, judges, language, projectId, concurrency };
      const exam = await examineJudges(options);
      if (!limit.isReached) state.exam = exam;
    } catch (error) {
      if (error instanceof TaskStoppedError || !limit.isReached) throw error;
    }
  }
  state.step = 'review';
  await save();
  if (state.exam && !state.exam.isSkipped && !hasPassedExam(state.exam)) {
    const { planted, caught } = state.exam;
    throw new Error(`The judges noticed only ${caught} of ${planted} planted errors. Choose other models as judges`);
  }

  const saveVerdict = async (dataset, { verdict, reason, rounds, question, answer, cot }, names) => {
    const isPassed = verdict === 'passed';
    const isChanged = isPassed && (answer !== dataset.answer || cot !== dataset.cot);
    const original = isChanged ? { answer: dataset.answer, cot: dataset.cot } : undefined;
    const { id, aiReview } = dataset;
    const given = {
      id,
      question: dataset.question,
      answer: dataset.answer,
      cot: dataset.cot,
      confirmed: false,
      aiReview
    };
    const isSaved = await updateUnchangedDataset(given, {
      ...(isPassed && { question, answer, cot }),
      aiReview: verdict,
      aiReviewData: JSON.stringify({ reason, rounds, judges: names, taskId, original })
    });
    // Otherwise a person changed it meanwhile, and that stays
    if (!isSaved) return;
    state[verdict]++;
    if (isChanged) state.fixed++;
  };

  let failuresInARow = 0;
  const processDataset = async ({ id, aiReview }) => {
    if (limit.isReached) return;
    await assertActive();
    try {
      const dataset = await db.datasets.findFirst({ where: { id, confirmed: false, aiReview } });
      if (dataset && extraCopies.has(id)) {
        await saveVerdict(dataset, { verdict: 'rejected', reason: 'exact_duplicate', rounds: 0 }, []);
      } else if (dataset) {
        const result = await reviewDataset({ dataset, writer, judges, language, projectId });
        await saveVerdict(dataset, result, judgeNames);
      }
      failuresInARow = 0;
    } catch (error) {
      if (error instanceof TaskStoppedError) throw error;
      // Not a failure: it is left for the next time. Requests that are under way may still end
      if (limit.isReached) return;
      console.error(`Autopilot could not judge dataset ${id}:`, String(error));
      state.failed++;
      state.lastError = await publicReason(error);
      reasons.add(state.lastError);
      if (++failuresInARow >= MAX_FAILURES_IN_A_ROW) {
        completedCount++;
        await save();
        throw error;
      }
    }
    completedCount++;
    await save();
  };
  await processInParallel(limit.isReached ? [] : left, processDataset, concurrency);

  if (limit.isReached) state.stoppedBy = 'limit';
  await save();
  const { passed, rejected, failed } = state;
  if (failed > 0 && passed + rejected === 0 && !limit.isReached) throw new Error(state.lastError);
  await updateTask(taskId, {
    status: TASK.STATUS.COMPLETED,
    note:
      `Processed: ${completedCount}/${totalCount}, succeeded: ${passed + rejected}, failed: ${failed}` +
      (limit.isReached ? `, stopped at the limit of ${maxCalls} AI requests` : '') +
      errorSummary(reasons)
  });
}
