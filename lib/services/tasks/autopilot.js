import { TASK } from '@/constant';
import { db } from '@/lib/db/index';
import { updateUnchangedDataset } from '@/lib/db/datasets';
import { getTaskConfig } from '@/lib/db/projects';
import { examineJudges } from '@/lib/services/autopilot/exam';
import { findPages } from '@/lib/services/autopilot/find-pages';
import { makeDatasets, MAX_FAILURES_IN_A_ROW, questionIdsOf } from '@/lib/services/autopilot/from-files';
import { ANSWER_TIMEOUT, pickModels } from '@/lib/services/autopilot/pick-models';
import { reviewDataset } from '@/lib/services/autopilot/review';
import { loadModel } from '@/lib/services/model-access';
import { assertActive, limitCalls, TaskStoppedError } from '@/lib/services/task-context';
import { processInParallel } from '@/lib/util/async';
import { EXAM_SIZE, examCalls, hasPassedExam, MAX_PICK_CALLS } from '@/lib/util/autopilot';
import { findExtraCopies } from '@/lib/util/dataset-quality';
import { parseObject } from '@/lib/util/parse-object';
import { updateTask } from './index';
import { errorSummary, publicReason } from './public-reason';

/**
 * The datasets that this task has to judge, and the ids of those that only repeat another one
 * @param {object} task
 * @param {boolean} includeRejected
 * @param {string[]} [fileIds] only what was made from these files
 */
async function findWork({ id: taskId, projectId }, includeRejected, fileIds) {
  const questionIds = fileIds && (await questionIdsOf(projectId, fileIds));
  const templated = await db.questions.findMany({
    where: { projectId, templateId: { not: null } },
    select: { id: true }
  });
  const templatedIds = new Set(templated.map(({ id }) => id));
  const datasets = await db.datasets.findMany({
    where: { projectId },
    // Without the source texts: together they can be large
    select: {
      id: true,
      questionId: true,
      question: true,
      answer: true,
      answerType: true,
      confirmed: true,
      aiReview: true,
      aiReviewData: true
    },
    orderBy: [{ createAt: 'asc' }, { id: 'asc' }]
  });
  const rows = datasets.map(row => ({ ...row, isTemplate: templatedIds.has(row.questionId) }));
  const isLeft = row =>
    !row.confirmed &&
    (!questionIds || questionIds.has(row.questionId)) &&
    (row.aiReview === '' ||
      // After a restart, those that were rejected before it are done
      (includeRejected && row.aiReview === 'rejected' && parseObject(row.aiReviewData).taskId !== taskId));
  const left = rows.filter(isLeft);
  // The copy that stays: one that a person confirmed, else one that passed, else the oldest
  const rank = row => (row.confirmed ? 0 : row.aiReview === 'passed' ? 1 : 2);
  const kept = rows.filter(row => row.confirmed || row.aiReview !== 'rejected' || isLeft(row));
  const extraCopies = findExtraCopies(kept.sort((a, b) => rank(a) - rank(b)));
  // In any order: the same few that always fail would otherwise be first in every run, and stop it
  for (let i = left.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [left[i], left[j]] = [left[j], left[i]];
  }
  return { left, extraCopies };
}

/**
 * Judges, corrects and rejects the datasets of a project. Only a verdict is saved, together with the text that it is
 * about, so that the task can go on after a restart with what has none.
 * @param {object} task the row, with the writer as task.model. Its note is { judgeIds, maxCalls, includeRejected }, and
 *   its detail { step, calls, picked, standIns, exam, passed, fixed, rejected, failed, stoppedBy, lastError,
 *   judgedByWriter }. Without judgeIds, the model is one that chooses others, and picked are those for this run.
 *   With fileIds in its detail, it first makes datasets from these files, and judges only those: see makeDatasets.
 *   With web too, it finds the files itself: see findPages
 */
export async function processAutopilotTask(task) {
  const { id: taskId, projectId, userId, language, model } = task;
  const { judgeIds, maxCalls, includeRejected } = parseObject(task.note);
  const isAutomatic = judgeIds.length === 0;
  let writer = model;
  let judges = await Promise.all(judgeIds.map(modelConfigId => loadModel({ projectId, userId, modelConfigId })));

  const before = parseObject(task.detail);
  const state = {
    step: isAutomatic && !before.picked ? 'pick' : 'exam',
    picked: before.picked,
    standIns: before.standIns ?? 0,
    exam: before.exam ?? null,
    passed: before.passed ?? 0,
    fixed: before.fixed ?? 0,
    rejected: before.rejected ?? 0,
    // These are judged again
    failed: 0,
    stoppedBy: '',
    lastError: '',
    judgedByWriter: !isAutomatic && judgeIds.every(id => id === model.id),
    ...(before.fileIds && {
      fileIds: before.fileIds,
      emptyBlocks: before.emptyBlocks ?? [],
      unreadable: before.unreadable ?? [],
      tree: before.tree,
      duplicates: before.duplicates ?? 0,
      notMade: 0,
      makeError: ''
    }),
    // What a run counts begins at 0, also in one that was made without it
    ...(before.web && {
      web: { offTopic: 0, unreadable: 0, failed: 0, searchError: '', crawlError: '', ...before.web }
    })
  };
  let completedCount = state.passed + state.rejected;
  // One after the other, so that an older state never replaces a newer one. A failed save only concerns its caller
  let saving = Promise.resolve();
  let countStandIns = () => state.standIns;
  const save = () =>
    (saving = saving
      .catch(() => {})
      .then(() =>
        updateTask(taskId, {
          completedCount,
          detail: JSON.stringify({ ...state, standIns: countStandIns(), calls: limit?.used ?? before.calls })
        })
      ));
  const limit = limitCalls({ used: before.calls ?? 0, max: maxCalls, save });

  if (state.fileIds) {
    await updateTask(taskId, { startTime: new Date() });
    const exam = state.exam ? 0 : examCalls(EXAM_SIZE, judgeIds.length || 2);
    const reserved = exam + (state.step === 'pick' ? MAX_PICK_CALLS : 0);
    if (state.web) await findPages({ task, state, save, limit });
    await makeDatasets({ task, state, save, limit, reserved });
    state.step = isAutomatic && !state.picked ? 'pick' : 'exam';
  }
  const { left, extraCopies } = await findWork(task, includeRejected, state.fileIds);
  const totalCount = completedCount + left.length;
  await updateTask(taskId, { startTime: new Date(), totalCount });
  await save();
  const concurrency = (await getTaskConfig(projectId)).concurrencyLimit || 5;
  const reasons = new Set([state.makeError].filter(Boolean));

  if (isAutomatic) {
    if (!state.picked) {
      const picked = await pickModels({ router: model, language, projectId });
      if (!limit.isReached) state.picked = picked;
    }
    const { judges: judgeNames = [], writer: writerName } = state.picked ?? {};
    // It counts what it answers in place of the others
    const standIn = { ...model, answers: state.standIns };
    const choose = modelId => ({ ...model, modelId, modelName: modelId, standIn, timeout: ANSWER_TIMEOUT });
    judges = judgeNames.length ? judgeNames.map(choose) : [model];
    writer = writerName ? choose(writerName) : model;
    countStandIns = () => standIn.answers;
    state.judgedByWriter = judgeNames.length === 0;
    state.step = 'exam';
    await save();
  }

  if (!state.exam && !limit.isReached) {
    try {
      const datasets = left.filter(({ id }) => !extraCopies.has(id));
      const options = { datasets, writer, judges, language, projectId, concurrency };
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

  const saveVerdict = async (dataset, { verdict, reason, rounds, names, question, answer, cot }) => {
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
  const processDataset = async ({ id, aiReview, isTemplate }) => {
    if (limit.isReached) return;
    await assertActive();
    try {
      const dataset = await db.datasets.findFirst({ where: { id, confirmed: false, aiReview } });
      if (dataset && extraCopies.has(id)) {
        await saveVerdict(dataset, { verdict: 'rejected', reason: 'exact_duplicate', rounds: 0, names: [] });
      } else if (dataset) {
        const result = await reviewDataset({ dataset, isTemplate, writer, judges, language, projectId });
        await saveVerdict(dataset, result);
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
      (state.stoppedBy === 'limit' ? `, stopped at the limit of ${maxCalls} AI requests` : '') +
      errorSummary(reasons)
  });
}
