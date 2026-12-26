import { nanoid } from 'nanoid';
import { DEFAULT_MODEL_SETTINGS, MODEL_NOT_READY } from '@/constant/model';
import { HttpError, openTo } from '@/lib/auth/access';
import { db } from '@/lib/db/index';
import { needsKey, normalizeEndpoint } from '@/lib/util/model';
import { pickFields } from '@/lib/util/pick-fields';

const isId = value => typeof value === 'string' && value !== '';
const isSet = secret => Boolean(secret?.trim());

/**
 * What to save for a field with a key or token. undefined leaves what is there, as Prisma does.
 * @param {unknown} value nothing or blank keeps the old one, null removes it, other text replaces it
 */
function secretToSave(value) {
  if (value === null) return '';
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new HttpError(400, 'A key or token must be text');
  return value.trim() || undefined;
}

/** The only form in which a model goes to the browser, also to its owner */
export function publicModel({ apiKey, ...model }) {
  return { ...model, hasKey: isSet(apiKey) };
}

/** Whether the server can use this row. Without an address, some clients would send the key to one of their own */
const isUsable = row => Boolean(normalizeEndpoint(row.endpoint)) && (isSet(row.apiKey) || !needsKey(row));

/**
 * A person's own model in a project, with its key.
 * @returns {Promise<object>} throws 400 when it is not theirs, is deleted, or has no key or address
 */
export async function loadModel({ projectId, userId, modelConfigId }) {
  // Prisma ignores a condition that is undefined
  const isComplete = [projectId, userId, modelConfigId].every(isId);
  const row = isComplete && (await db.modelConfig.findFirst({ where: { id: modelConfigId, projectId, userId } }));
  if (!row || !isUsable(row)) throw new HttpError(400, MODEL_NOT_READY);
  // Migrated rows were never saved by saveModel
  return { ...row, endpoint: normalizeEndpoint(row.endpoint) };
}

/** The model that a person chose as their default in a project; see loadModel */
export async function loadDefaultModel({ projectId, userId }) {
  const member = await findMember({ projectId, userId });
  return loadModel({ projectId, userId, modelConfigId: member?.defaultModelConfigId });
}

/**
 * A person's own model in any project that they can still open. It may have no key.
 * @returns {Promise<object>} throws 400 when there is none
 */
export async function findOwnModel({ userId, modelConfigId }) {
  const row =
    [userId, modelConfigId].every(isId) &&
    (await db.modelConfig.findFirst({ where: { id: modelConfigId, userId, project: openTo(userId) } }));
  if (!row) throw new HttpError(400, MODEL_NOT_READY);
  return row;
}

/**
 * Creates a model, or changes the given fields of the caller's own.
 * @param {{ projectId: string, userId: string, input: object }} options input straight from the request
 * @returns {Promise<object>} the saved model as publicModel
 */
export async function saveModel({ projectId, userId, input }) {
  const { id, ...fields } = pickFields(input, [
    'id',
    'providerId',
    'providerName',
    'endpoint',
    'apiKey',
    'modelId',
    'modelName',
    'type',
    'temperature',
    'maxTokens',
    'topP',
    'topK',
    'status'
  ]);
  const data = { ...fields, apiKey: secretToSave(fields.apiKey) };
  if ('endpoint' in data) data.endpoint = normalizeEndpoint(data.endpoint);
  // 兼容旧逻辑：modelId 与 modelName 互相补齐
  if (!id || ('modelId' in data && 'modelName' in data)) {
    data.modelId ||= data.modelName || '';
    data.modelName ||= data.modelId;
  }
  if ('maxTokens' in data) {
    data.maxTokens = Number(data.maxTokens);
    if (!Number.isInteger(data.maxTokens) || data.maxTokens < 1)
      throw new HttpError(400, 'maxTokens must be a positive integer');
  }

  if (!id) {
    const defaults = { ...DEFAULT_MODEL_SETTINGS, providerName: '', endpoint: '' };
    const row = { ...defaults, type: 'text', topK: 0, status: 1, ...data, apiKey: data.apiKey ?? '' };
    return publicModel(await db.modelConfig.create({ data: { ...row, id: nanoid(12), projectId, userId } }));
  }
  if (![id, projectId, userId].every(isId)) throw new HttpError(404, 'Not found');
  const { count } = await db.modelConfig.updateMany({ where: { id, projectId, userId }, data });
  if (count === 0) throw new HttpError(404, 'Not found');
  return publicModel(await db.modelConfig.findUnique({ where: { id } }));
}

const findMember = ({ projectId, userId }) =>
  [projectId, userId].every(isId)
    ? db.projectMembers.findUnique({ where: { projectId_userId: { projectId, userId } } })
    : null;

/** A person's own tokens in a project, for use on the server only. Empty when not set */
export async function getUserTokens({ projectId, userId }) {
  const { huggingfaceToken = '', minerUToken = '' } = (await findMember({ projectId, userId })) ?? {};
  return { huggingfaceToken, minerUToken };
}

/** What the browser may know about the tokens of the person who asks */
export async function getTokenStatus(person) {
  const { huggingfaceToken, minerUToken } = await getUserTokens(person);
  return { hasHuggingfaceToken: isSet(huggingfaceToken), hasMinerUToken: isSet(minerUToken) };
}

/** Saves a person's own tokens, by the same rule as the key of a model */
export async function saveUserTokens({ projectId, userId, input }) {
  const data = {
    huggingfaceToken: secretToSave(input.huggingfaceToken),
    minerUToken: secretToSave(input.minerUToken)
  };
  await db.projectMembers.update({ where: { projectId_userId: { projectId, userId } }, data });
}

/** The settings of a model as a task keeps them until it runs, key included */
export const taskModel = row =>
  pickFields(row, [
    'id',
    'providerId',
    'providerName',
    'endpoint',
    'apiKey',
    'modelId',
    'modelName',
    'type',
    'temperature',
    'maxTokens',
    'topP',
    'topK'
  ]);
