import fs from 'node:fs';
import { TASK } from '@/constant';
import { DEFAULT_SETTINGS } from '@/constant/setting';
import { db } from '@/lib/db/index';
import { getTaskConfig } from '@/lib/db/projects';
import { processPdf } from '@/lib/file/file-process/pdf';
import { getProjectTocByName, splitProjectFile } from '@/lib/file/text-splitter';
import { generateDatasetForQuestion } from '@/lib/services/datasets';
import { generateQuestionsForChunkWithGA } from '@/lib/services/questions';
import { assertActive, TaskStoppedError } from '@/lib/services/task-context';
import { publicReason } from '@/lib/services/tasks/public-reason';
import { processInParallel } from '@/lib/util/async';
import { callsToFinish } from '@/lib/util/autopilot';
import { handleDomainTree } from '@/lib/util/domain-tree';
import { projectFile } from '@/lib/util/project-file';
import { findDuplicateGroups } from '@/lib/util/question-duplicates';

export const MAX_FAILURES_IN_A_ROW = 10;
/** They look up at their start what is left to do, so they would do the same work as a run with files */
const WAITS_FOR = ['question-generation', 'answer-generation', 'file-processing'];
const WAIT_MS = 1000;

const blocksOf = (projectId, fileIds) => ({ projectId, fileId: { in: fileIds } });
const waitingQuestions = (projectId, fileIds) => ({
  projectId,
  answered: false,
  imageId: null,
  chunk: { fileId: { in: fileIds } }
});

/** The ids of all questions about these files */
export async function questionIdsOf(projectId, fileIds) {
  const rows = await db.questions.findMany({
    where: { projectId, chunk: { fileId: { in: fileIds } } },
    select: { id: true }
  });
  return new Set(rows.map(({ id }) => id));
}

/** How many datasets about these files have neither a verdict nor a person who confirmed them */
async function countUnreviewed(projectId, fileIds) {
  const ids = await questionIdsOf(projectId, fileIds);
  const rows = await db.datasets.findMany({
    where: { projectId, confirmed: false, aiReview: '' },
    select: { questionId: true }
  });
  return rows.filter(({ questionId }) => ids.has(questionId)).length;
}

/**
 * What another run with the same files would still do
 * @param {string} projectId
 * @param {{ fileIds: string[], emptyBlocks?: string[], unreadable?: { id: string }[] }} detail of the last run
 * @returns {Promise<{ files: number, blocks: number, questions: number, datasets: number }>}
 */
export async function countLeft(projectId, { fileIds, emptyBlocks = [], unreadable = [] }) {
  const [files, blocks, questions, datasets] = await Promise.all([
    db.uploadFiles.findMany({ where: { projectId, id: { in: fileIds } }, select: { id: true } }),
    db.chunks.findMany({
      where: blocksOf(projectId, fileIds),
      select: { id: true, fileId: true, _count: { select: { Questions: true } } }
    }),
    db.questions.count({ where: waitingQuestions(projectId, fileIds) }),
    countUnreviewed(projectId, fileIds)
  ]);
  const done = new Set([...blocks.map(({ fileId }) => fileId), ...unreadable.map(({ id }) => id)]);
  const empty = new Set(emptyBlocks);
  return {
    files: files.filter(({ id }) => !done.has(id)).length,
    blocks: blocks.filter(({ id, _count }) => _count.Questions === 0 && !empty.has(id)).length,
    questions,
    datasets
  };
}

/**
 * Orders blocks so that the first ones, however many, come from everywhere in every file
 * @param {{ fileId: string, name: string }[]} blocks
 */
export function spreadBlocks(blocks) {
  const files = new Map();
  for (const block of blocks) files.set(block.fileId, [...(files.get(block.fileId) ?? []), block]);
  const placed = [...files.values()].flatMap(list => {
    // "part-10" comes after "part-9"
    const sorted = list.toSorted((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    // The first, then the one in the middle, then those in the middle of each half, and so on
    const turn = index => {
      let value = 0;
      for (let half = 0.5; index > 0; index >>= 1, half /= 2) value += (index & 1) * half;
      return value;
    };
    const order = sorted.map((_, i) => i).sort((a, b) => turn(a) - turn(b));
    return order.map((index, i) => ({ block: sorted[index], place: i / order.length }));
  });
  return placed.sort((a, b) => a.place - b.place).map(({ block }) => block);
}

async function waitForOtherWork({ id, projectId }) {
  const where = { projectId, id: { not: id }, taskType: { in: WAITS_FOR }, status: TASK.STATUS.PROCESSING };
  while ((await db.task.count({ where })) > 0) {
    await new Promise(resolve => setTimeout(resolve, WAIT_MS));
    await assertActive();
  }
}

/** Splits the files that have no blocks yet, and notes those without a text, such as scanned pages */
async function splitFiles(projectId, state, save) {
  const files = await db.uploadFiles.findMany({ where: { projectId, id: { in: state.fileIds } } });
  // Converting "a.pdf" replaces "a.md", which can be a file of its own
  files.sort((a, b) => a.fileName.endsWith('.pdf') - b.fileName.endsWith('.pdf'));
  state.unreadable = [];
  let readable = 0;
  for (const { id: fileId, fileName } of files) {
    await assertActive();
    if ((await db.chunks.count({ where: { projectId, fileId } })) > 0) {
      readable++;
      continue;
    }
    try {
      if (fileName.endsWith('.pdf')) await processPdf('default', projectId, fileName);
      const text = await fs.promises.readFile(
        await projectFile(projectId, 'files', fileName.replace(/\.[^.]*$/, '.md')),
        'utf8'
      );
      if (!/[\p{L}\p{N}]/u.test(text)) throw new Error('there is no text in it');
      // The conversion can take long
      await assertActive();
      await splitProjectFile(projectId, { fileId, fileName });
      readable++;
    } catch (error) {
      if (error instanceof TaskStoppedError) throw error;
      console.error(`Autopilot could not read ${fileName}:`, String(error));
      state.unreadable.push({ id: fileId, name: fileName });
    }
  }
  // Otherwise another run would be offered for files that cannot be read
  await save();
  if (readable === 0)
    throw new Error(`None of the files could be read: ${state.unreadable.map(({ name }) => name).join(', ')}`);
}

async function makeDomainTree({ projectId, model, language }, { fileIds }) {
  const files = await db.uploadFiles.findMany({ where: { projectId, id: { in: fileIds } } });
  const tocs = await Promise.all(files.map(({ fileName }) => getProjectTocByName(projectId, fileName)));
  try {
    const tags = await handleDomainTree({ projectId, newToc: tocs.join(''), model, language, action: 'revise' });
    return Array.isArray(tags) ? 'done' : 'failed';
  } catch (error) {
    if (error instanceof TaskStoppedError) throw error;
    return 'failed';
  }
}

/** Removes new questions that are asked already. Not when the other one is an old one that still waits for its answer */
async function removeDuplicates(projectId, state, save) {
  const rows = await db.questions.findMany({
    where: { projectId, OR: [{ answered: true }, { chunk: { fileId: { in: state.fileIds } } }] },
    select: { id: true, question: true, answered: true, createAt: true, chunkId: true, imageId: true, templateId: true }
  });
  const { groups } = await findDuplicateGroups(rows, { threshold: 0.99 });
  const gone = new Set(groups.flatMap(({ items }) => items.filter(item => item.suggested).map(({ id }) => id)));
  if (gone.size === 0) return;
  const keeping = new Set(rows.filter(({ id }) => !gone.has(id)).map(({ chunkId }) => chunkId));
  const emptied = rows.filter(({ id, chunkId }) => gone.has(id) && !keeping.has(chunkId)).map(({ chunkId }) => chunkId);
  // Before they go: a block without questions would be asked again after a restart
  state.emptyBlocks = [...new Set([...state.emptyBlocks, ...emptied])];
  await save();
  const { count } = await db.questions.deleteMany({ where: { id: { in: [...gone] }, answered: false } });
  state.duplicates += count;
}

/**
 * Makes datasets from files: splits them, and lets the AI write the questions and the answers. Whatever is there
 * already stays, so that it can go on after a restart, or in another run.
 * @param {object} options
 * @param {object} options.task the row, with its model
 * @param {object} options.state the detail of the task, with fileIds and emptyBlocks. Gets { step, unreadable, tree,
 *   blocks, questions, duplicates, answers, notMade, makeError, stoppedBy }
 * @param {() => Promise<any>} options.save
 * @param {{ used: number, max: number, isReached: boolean }} options.limit
 * @param {number} options.reserved the requests that are needed before the first dataset can be judged
 */
export async function makeDatasets({ task, state, save, limit, reserved }) {
  const { projectId, model, language } = task;
  const { fileIds } = state;
  const { concurrencyLimit, questionGenerationLength } = await getTaskConfig(projectId);
  const enter = step => {
    state.step = step;
    return save();
  };

  await enter('wait');
  await waitForOtherWork(task);
  await enter('split');
  await splitFiles(projectId, state, save);

  const inFiles = { projectId, chunk: { fileId: { in: fileIds } } };
  // Another tree could take away the labels that questions have
  if (!state.tree && (await db.questions.count({ where: inFiles })) === 0) {
    await enter('tree');
    state.tree = await makeDomainTree(task, state);
  }

  /** What is there, but not finished */
  const waiting = { questions: 0, datasets: await countUnreviewed(projectId, fileIds) };
  /**
   * Works on the items, but begins only what the limit lets it finish together with what is waiting
   * @param {object[]} items
   * @param {(item: object) => number} costOf
   * @param {(item: object) => Promise<any>} work
   */
  const workThrough = async (items, costOf, work) => {
    let underway = 0;
    let failuresInARow = 0;
    const process = async item => {
      await assertActive();
      const cost = costOf(item);
      const open = underway + callsToFinish(waiting);
      // With nothing else to do, a block that is too large for any limit is begun, and its questions stay for later
      if (limit.isReached || (open > 0 && limit.max - limit.used - reserved - open < cost)) {
        state.stoppedBy = 'limit';
        return;
      }
      underway += cost;
      try {
        await work(item);
        failuresInARow = 0;
      } catch (error) {
        if (error instanceof TaskStoppedError) throw error;
        // Left for the next run
        if (limit.isReached) return;
        state.notMade++;
        state.makeError = await publicReason(error);
        if (++failuresInARow >= MAX_FAILURES_IN_A_ROW) throw error;
      } finally {
        underway -= cost;
      }
      await save();
    };
    await processInParallel(items, process, concurrencyLimit || 5);
  };

  const blocks = spreadBlocks(
    await db.chunks.findMany({
      where: blocksOf(projectId, fileIds),
      select: { id: true, name: true, fileId: true, size: true, _count: { select: { Questions: true } } }
    })
  );
  const pairs = await db.gaPairs.groupBy({
    by: ['fileId'],
    where: { projectId, fileId: { in: fileIds }, isActive: true },
    _count: true
  });
  const pairsOf = new Map(pairs.map(({ fileId, _count }) => [fileId, _count]));
  const empty = new Set(state.emptyBlocks);
  const newBlocks = blocks.filter(({ id, _count }) => _count.Questions === 0 && !empty.has(id));
  state.blocks = { done: blocks.length - newBlocks.length, total: blocks.length };
  state.questions = await db.questions.count({ where: inFiles });
  waiting.questions = await db.questions.count({ where: waitingQuestions(projectId, fileIds) });
  await enter('questions');
  const costOfBlock = ({ fileId, size }) => {
    const rounds = pairsOf.get(fileId) ?? 1;
    const length = questionGenerationLength || DEFAULT_SETTINGS.questionGenerationLength;
    // The questions, and then their labels
    return rounds * (2 + callsToFinish({ questions: Math.max(1, Math.floor(size / length)), datasets: 0 }));
  };
  await workThrough(newBlocks, costOfBlock, async ({ id }) => {
    // A person can have asked about it meanwhile
    const added = await db.questions.count({ where: { chunkId: id } });
    if (added > 0) {
      state.blocks.done++;
      state.questions += added;
      waiting.questions += added;
      return;
    }
    const { total } = await generateQuestionsForChunkWithGA(projectId, id, { model, language });
    if (total === 0) state.emptyBlocks.push(id);
    state.blocks.done++;
    state.questions += total;
    waiting.questions += total;
  });

  // A crash can come between saving an answer and marking its question
  const answered = await db.datasets.findMany({ where: { projectId }, select: { questionId: true } });
  const answeredIds = new Set(answered.map(({ questionId }) => questionId));
  const marked = await db.questions.findMany({ where: waitingQuestions(projectId, fileIds), select: { id: true } });
  await db.questions.updateMany({
    where: { id: { in: marked.map(({ id }) => id).filter(id => answeredIds.has(id)) } },
    data: { answered: true }
  });
  await removeDuplicates(projectId, state, save);

  const open = await db.questions.findMany({
    where: waitingQuestions(projectId, fileIds),
    select: { id: true, chunkId: true },
    orderBy: [{ createAt: 'asc' }, { id: 'asc' }]
  });
  // One question of every block first, then the second ones
  const placeOfBlock = new Map(blocks.map(({ id }, i) => [id, i]));
  const seen = new Map();
  for (const question of open) {
    question.turn = seen.get(question.chunkId) ?? 0;
    seen.set(question.chunkId, question.turn + 1);
  }
  open.sort((a, b) => a.turn - b.turn || placeOfBlock.get(a.chunkId) - placeOfBlock.get(b.chunkId));
  state.questions = await db.questions.count({ where: inFiles });
  state.answers = state.questions - open.length;
  // They are the work itself now
  waiting.questions = 0;
  await enter('answers');
  await workThrough(
    open,
    () => callsToFinish({ questions: 1, datasets: 0 }),
    async ({ id }) => {
      // A person can have answered or deleted it meanwhile
      if ((await db.questions.count({ where: { id, answered: false } })) === 0) return;
      await generateDatasetForQuestion(projectId, id, { model, language, waitForCot: true });
      state.answers++;
      waiting.datasets++;
    }
  );
  if (state.notMade > 0 && waiting.datasets + state.passed + state.rejected === 0) throw new Error(state.makeError);
}
