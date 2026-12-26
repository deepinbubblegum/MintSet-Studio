/**
 * Who the AI is asked for, and whether that is still allowed. The database decides; aborting only makes it faster.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { getProjectAccess } from '@/lib/auth/access';
import { db } from '@/lib/db/index';

// On globalThis, because Next bundles this module once per route
const storage = (globalThis.__taskContext ??= new AsyncLocalStorage());
/** The AbortController of every task that runs, by task id */
const controllers = (globalThis.__taskControllers ??= new Map());

/** The task was stopped, or its person or model may no longer be used. Never a failed item: always throw it on */
export class TaskStoppedError extends Error {
  name = 'TaskStoppedError';

  constructor() {
    super('Stopped: the task has ended, or the project or model is no longer available to the person who started it');
  }
}

/**
 * Runs the work of a task. When fn ends, whatever it left running is cancelled.
 * Does nothing for a task that runs already: the recovery at startup can find one that was just made.
 * @param {{ id: string }} task
 * @param {() => Promise<any>} fn
 */
export async function runTask(task, fn) {
  if (controllers.has(task.id)) return console.log(`Task runs already: ${task.id}`);
  const controller = new AbortController();
  controllers.set(task.id, controller);
  try {
    return await storage.run({ taskId: task.id, controller }, fn);
  } finally {
    controller.abort();
    if (controllers.get(task.id) === controller) controllers.delete(task.id);
  }
}

/**
 * Runs a request that belongs to a task, so that it stops together with the task.
 * For a blind test, which has no runTask, the controller has to outlive fn because the answer is still streaming.
 * abortTasks takes it away, as does assertActive when it refuses.
 * shortcut: a blind test that is never finished nor asked for again keeps its controller until a restart,
 * clean up if they pile up
 */
export function runInTask(taskId, fn) {
  if (!controllers.has(taskId)) controllers.set(taskId, new AbortController());
  return storage.run({ taskId, controller: controllers.get(taskId) }, fn);
}

/** Runs what a person asks for directly, without a task */
export function runForUser({ userId, projectId }, fn) {
  return storage.run({ userId, projectId, controller: new AbortController() }, fn);
}

/** Aborted once the current work has to stop */
export const currentSignal = () => storage.getStore()?.controller.signal;

/**
 * Throws TaskStoppedError unless the current work may go on, and stops its task then.
 * @param {string} [modelConfigId] a model that is about to be used, or was
 */
export async function assertActive(modelConfigId) {
  const context = storage.getStore();
  if (!context) throw new Error('The AI can only be asked inside runTask, runInTask or runForUser');
  if (context.controller.signal.aborted) throw new TaskStoppedError();
  if (await isAllowed(context, modelConfigId)) return;

  if (context.taskId) {
    await stopTasks(db, { id: context.taskId });
    abortTasks([context.taskId]);
  }
  context.controller.abort();
  throw new TaskStoppedError();
}

async function isAllowed({ taskId, ...person }, modelConfigId) {
  if (taskId) {
    const task = await db.task.findUnique({ where: { id: taskId } });
    if (task?.status !== 0) return false;
    // Deleting a model clears the id. A task that never had one has no names either
    if (!task.modelConfigId && task.modelInfo !== '{}') return false;
    person = task;
  }
  const { userId, projectId } = person;
  if (!(await getProjectAccess(userId, projectId))) return false;
  return (
    modelConfigId === undefined ||
    (await db.modelConfig.count({ where: { id: String(modelConfigId), userId, projectId } })) > 0
  );
}

/**
 * Sets running tasks to stopped. Call abortTasks with the answer once the transaction is committed.
 * @param {object} tx a transaction, or db
 * @param {object} where which tasks
 * @returns {Promise<string[]>} the ids of those that were running
 */
export async function stopTasks(tx, where) {
  // Prisma ignores a condition that is undefined, which would stop the tasks of everybody
  const conditions = Object.values(where);
  if (conditions.length === 0 || conditions.includes(undefined)) throw new Error('stopTasks needs to know which tasks');
  const rows = await tx.task.updateManyAndReturn({
    where: { ...where, status: 0 },
    data: { status: 3, endTime: new Date() },
    select: { id: true }
  });
  return rows.map(({ id }) => id);
}

/** Cancels the requests of tasks that were stopped, deleted or finished */
export function abortTasks(ids) {
  for (const id of ids) {
    controllers.get(id)?.abort();
    controllers.delete(id);
  }
}
