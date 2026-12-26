import { pickFields } from '@/lib/util/pick-fields';

const namesOf = model => pickFields(model, ['id', 'modelId', 'modelName', 'providerId', 'providerName']);

/** What a task remembers of a model, also after the model is deleted: only names */
export const modelNames = ({ modelId, modelName, providerId, providerName }) => ({
  modelId,
  modelName: modelName || modelId,
  providerId,
  providerName: providerName || providerId
});

function parseObject(text) {
  try {
    return Object(JSON.parse(text));
  } catch {
    return {};
  }
}

/** The ids and names in a task's modelInfo, never its key or address. A blind test has two models. */
function publicModelInfo(text) {
  const info = parseObject(text);
  if (!info.modelA && !info.modelB) return namesOf(info);
  return { modelA: namesOf(info.modelA), modelB: namesOf(info.modelB) };
}

/** Older notes hold the vision model with its key */
function publicNote(note) {
  const value = parseObject(note);
  return value.vsionModel ? JSON.stringify({ ...value, vsionModel: namesOf(value.vsionModel) }) : note;
}

/**
 * A task as people may see it: whoever opens the project can read it, but the models in it belong to one person.
 * @param {object} task a whole row
 * @returns {object} the row without the settings of the models; modelInfo and note are still strings
 */
export function publicTask(task) {
  return {
    ...pickFields(task, [
      'id',
      'projectId',
      'taskType',
      'status',
      'startTime',
      'endTime',
      'completedCount',
      'totalCount',
      'modelConfigId',
      'language',
      'detail',
      'createAt',
      'updateAt'
    ]),
    modelInfo: JSON.stringify(publicModelInfo(task.modelInfo)),
    note: publicNote(task.note)
  };
}

/** publicTask with detail and modelInfo as objects, as the pages for evaluations and blind tests expect them */
export function publicParsedTask(task) {
  return { ...publicTask(task), detail: parseObject(task.detail), modelInfo: publicModelInfo(task.modelInfo) };
}
