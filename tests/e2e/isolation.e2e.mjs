// Nobody reaches a project that is not theirs, through any handler, and nobody saves a field that is not offered.
//
// A owns a project that B is a member of. C has a project of their own. Every handler wrapped with withAuth needs
// a row in ROWS; the tests fail without one. A row describes one request that works, and the tests derive the
// requests that must not:
//   request(ids)  { params, query, json, headers, body, form }. Take every id from `ids`: the tests replace them,
//                 one at a time, with those of another project. Leave ids that the handler ignores out.
//   as            who may do it, when that is not every member: 'owner' or 'admin'
//   status        of the answer when it works; 200 when left out
//   saves(ids, changed)  what changes in the database: { 'Table id': { field: value } }. Needed for PUT and PATCH.
//                 `changed` is what did change, for the ids of new rows
//   finds: true   the answer has to hold something of the own project, so that an empty one does not pass
//   setup(ids)    changes the seed of a project first
//   replies       what the AI answers, in order; the last one repeats
//   leaves        the status of the tasks afterwards; 1 (done) when left out. Open blind tests do not count
//   works: false  not tried, because it would do something outside the app. Say why, and test it by itself
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, test } from 'node:test';
import { routes } from '../routes.mjs';
import { MODEL_NOT_READY } from '../../constant/model.js';
import { PASSWORD, root, startAi, startApp } from './harness.mjs';

const require = createRequire(import.meta.url);
const AdmZip = require('adm-zip');
const { Prisma } = require('@prisma/client');

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64'
);
const PDF = Buffer.from(`%PDF-1.4
1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 20 20]>>endobj
trailer<</Root 1 0 R>>
`);
/** AdmZip cleans the names that it is given, so a bad name is put in afterwards */
function zipOf(name) {
  const zip = new AdmZip();
  const placeholder = 'x'.repeat(Buffer.byteLength(name) - 4) + '.png';
  zip.addFile(placeholder, PNG);
  return Buffer.from(zip.toBuffer().toString('latin1').replaceAll(placeholder, name), 'latin1');
}

/** These answer 404 for the model of someone else */
const SAVES_MODELS = [
  'PUT projects/[projectId]',
  'POST projects/[projectId]/model-config',
  'DELETE projects/[projectId]/model-config/[modelConfigId]'
];
const FORGED = 'forged-id';
const FORGED_PROJECT = 'forged-project';

/** The files that Next hands out to everybody, to notice new ones */
const publicFiles = () =>
  fs
    .readdirSync(path.join(root, 'public'), { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(({ parentPath, name }) => [
      path.join(parentPath, name),
      fs.readFileSync(path.join(parentPath, name), 'base64')
    ])
    .sort();
const publicAtFirst = publicFiles();

let app;
/** Where requests say that the model is. Nobody may ask it for anything */
let forgedAi;
/** The settings of a model, as they are saved */
const model = () => ({
  providerId: 'openai',
  endpoint: app.ai.url,
  apiKey: 'KEY',
  modelId: 'mock',
  modelName: 'mock',
  type: 'vision'
});
const QUESTIONS = ['["What is it?"]', '[{"question":"What is it?","label":"Tag"}]'];
const PROMPT = { promptType: 'answer', promptKey: 'ANSWER_PROMPT', language: 'zh-CN' };

const GA = JSON.stringify([
  { genre: { title: 'New', description: 'New' }, audience: { title: 'New', description: 'New' } }
]);
const PAIR = { genreTitle: 'New', genreDesc: 'New', audienceTitle: 'New', audienceDesc: 'New' };
const EVALUATION = '{"score":4,"evaluation":"fine"}';
/** Gives a person their own default model */
const setDefault = (ids, defaultModelConfigId = ids.model) =>
  app.db.projectMembers.updateMany({
    where: { projectId: ids.project, userId: ids.user },
    data: { defaultModelConfigId }
  });

/** Another model with the key of the same person */
const addSecondModel = async ids => {
  const row = await app.db.modelConfig.findUnique({ where: { id: ids.model } });
  return app.db.modelConfig.create({ data: { ...row, id: `${ids.model}-2`, modelId: 'mock-2', modelName: 'mock-2' } });
};
/** Makes the task of the seed a blind test that this person just started, about one question */
const openBlindTest = async ids => {
  await addSecondModel(ids);
  await app.db.evalResults.delete({ where: { id: ids.evalResult } });
  const info = (id, modelId) => ({ id, modelId, modelName: modelId, providerId: 'openai', providerName: 'p' });
  const modelInfo = { modelA: info(ids.model, 'mock'), modelB: info(`${ids.model}-2`, 'mock-2') };
  return app.db.task.update({
    where: { id: ids.task },
    data: {
      taskType: 'blind-test',
      status: 0,
      userId: ids.user,
      totalCount: 1,
      modelConfigId: ids.model,
      modelInfo: JSON.stringify(modelInfo),
      detail: JSON.stringify({ evalDatasetIds: [ids.evalDataset], currentIndex: 0 })
    }
  });
};
const addUsage = ids =>
  app.db.llmUsageLogs.create({
    data: {
      projectId: ids.project,
      provider: secretOf(ids),
      model: secretOf(ids),
      totalTokens: 5,
      dateString: new Date().toISOString().slice(0, 10)
    }
  });
const SETTINGS = {
  textSplitMinLength: 1,
  concurrencyLimit: 3,
  multiTurnScenario: 'New',
  evalQuestionTypeRatios: { true_false: 1, open_ended: 2 },
  splitType: 'text',
  minerULocalUrl: 'http://localhost:1'
};

const P = 'projects/[projectId]';
const taskRequest = json => ids => ({ params: { taskId: ids.task }, json });
const stopped = (ids, changed) => ({
  [`Task ${ids.task}`]: { status: 3, endTime: changed[`Task ${ids.task}`]?.endTime }
});
const chunkRequest = json => ids => ({ params: { chunkId: ids.chunk }, json });
const ROWS = {
  'POST llm/fetch-models': {
    request: ids => ({ json: { endpoint: app.ai.url, providerId: 'openai', modelConfigId: ids.model, apiKey: ' ' } })
  },
  'GET llm/model': { request: () => ({ query: { providerId: 'openai' } }) },
  'GET llm/providers': { request: () => ({}) },
  'GET projects': { request: () => ({}) },
  'POST projects': {
    status: 201,
    request: ids => ({ json: { name: 'Another', description: '', reuseConfigFrom: ids.project } })
  },
  'GET projects/unmigrated': { as: 'admin', request: () => ({}) },
  'POST projects/migrate': { as: 'admin', request: () => ({}) },
  'GET projects/migrate': { as: 'admin', status: 404, request: () => ({ query: { taskId: 'none' } }) },
  // It would open a window on this computer; the names it refuses are tested below
  'POST projects/open-directory': { as: 'admin', works: false, request: () => ({ json: { projectId: 'leftover' } }) },
  'POST projects/delete-directory': { as: 'admin', request: () => ({ json: { projectId: 'leftover' } }) },

  [`GET ${P}`]: { request: () => ({}) },
  [`PUT ${P}`]: {
    request: ids => ({ json: { name: 'New', description: 'Newer', defaultModelConfigId: ids.model } }),
    saves: ids => ({
      [`Projects ${ids.project}`]: { name: 'New', description: 'Newer' },
      [`ProjectMembers ${ids.project} ${ids.user}`]: { defaultModelConfigId: ids.model }
    })
  },
  [`DELETE ${P}`]: { as: 'owner', request: () => ({}) },
  // Leaving, and what else belongs to accounts and sharing, is in sharing.e2e.mjs
  [`GET ${P}/members`]: { as: 'owner', request: () => ({}) },
  [`POST ${P}/members`]: { as: 'owner', status: 201, request: () => ({ json: { username: 'guest' } }) },
  [`DELETE ${P}/members`]: { as: 'owner', request: () => ({ json: { username: 'admin' } }) },
  'GET users': { as: 'admin', request: () => ({}) },
  'POST users': { as: 'admin', status: 201, request: () => ({ json: { username: 'new-user', password: PASSWORD } }) },
  'PATCH users/[userId]': {
    as: 'admin',
    request: () => ({ params: { userId: 'closing' }, json: { disabled: true, role: 'admin', username: 'x' } }),
    saves: () => ({ 'Users closing': { disabled: true } })
  },
  [`GET ${P}/default-prompts`]: { request: () => ({ query: PROMPT }) },
  [`GET ${P}/custom-prompts`]: { request: () => ({}) },
  [`POST ${P}/custom-prompts`]: { request: () => ({ json: { ...PROMPT, content: 'New' } }) },
  [`DELETE ${P}/custom-prompts`]: { request: () => ({ query: PROMPT }) },
  [`GET ${P}/model-config`]: { request: () => ({}) },
  [`POST ${P}/model-config`]: {
    request: ids => ({
      json: {
        ...model(),
        id: ids.model,
        providerName: 'New',
        temperature: 1,
        maxTokens: 9,
        topP: 1,
        topK: 0,
        status: 1
      }
    })
  },
  [`DELETE ${P}/model-config/[modelConfigId]`]: { request: ids => ({ params: { modelConfigId: ids.model } }) },
  [`POST ${P}/playground/chat`]: {
    request: ids => ({ json: { modelConfigId: ids.model, messages: [{ role: 'user', content: 'hi' }] } })
  },
  [`POST ${P}/playground/chat/stream`]: {
    request: ids => ({ json: { modelConfigId: ids.model, messages: [{ role: 'user', content: 'hi' }] } })
  },

  [`GET ${P}/files`]: { request: () => ({}) },
  [`POST ${P}/files`]: {
    request: () => ({
      headers: { 'x-file-name': encodeURIComponent('ไฟล์ ใหม่ v1.2.md'), 'content-type': 'application/octet-stream' },
      body: '# New'
    })
  },
  [`POST ${P}/batch-delete-files`]: {
    replies: ['[{"label":"1 New"}]'],
    request: ids => ({ json: { fileIds: [ids.file], domainTreeAction: 'rebuild', modelConfigId: ids.model } })
  },
  [`GET ${P}/preview/[fileId]`]: { request: ids => ({ params: { fileId: ids.file } }) },
  [`GET ${P}/split`]: { request: () => ({}) },
  [`POST ${P}/split`]: {
    replies: ['[{"label":"1 New"}]'],
    request: ids => ({
      json: { fileNames: [{ fileName: 'doc.md', fileId: ids.file }], modelConfigId: ids.model, language: 'en' }
    })
  },
  [`POST ${P}/custom-split`]: {
    request: ids => ({
      json: { fileId: ids.file, fileName: 'doc.md', content: 'one two', splitPoints: [{ position: 3, preview: 'one' }] }
    })
  },
  [`POST ${P}/chunks`]: { request: ids => ({ json: { array: [ids.file] } }) },
  [`GET ${P}/chunks/name`]: { request: () => ({ query: { chunkName: 'doc-part-1' } }) },
  [`POST ${P}/chunks/batch-content`]: { request: () => ({ json: { chunkNames: ['doc-part-1'] } }) },
  [`POST ${P}/chunks/batch-edit`]: {
    request: ids => ({ json: { position: 'end', content: 'More', chunkIds: [ids.chunk] } })
  },
  [`GET ${P}/chunks/[chunkId]`]: { request: chunkRequest() },
  [`DELETE ${P}/chunks/[chunkId]`]: { request: ids => ({ params: { chunkId: ids.unusedChunk } }) },
  [`PATCH ${P}/chunks/[chunkId]`]: {
    request: ids => chunkRequest({ content: 'New', name: 'Not here', fileId: 'other', size: 9 })(ids),
    saves: ids => ({ [`Chunks ${ids.chunk}`]: { content: 'New' } })
  },
  [`POST ${P}/chunks/[chunkId]/clean`]: { request: ids => chunkRequest({ modelConfigId: ids.model })(ids) },
  [`POST ${P}/chunks/[chunkId]/eval-questions`]: {
    // The type is chosen at random, and one of these fits every type
    replies: [
      '[{"question":"Is it?","options":["yes","no"],"correctAnswer":"A"},{"question":"Is it?","correctAnswer":"✅"}]'
    ],
    request: ids => chunkRequest({ modelConfigId: ids.model, language: 'en' })(ids)
  },
  [`GET ${P}/chunks/[chunkId]/questions`]: { request: chunkRequest() },
  [`POST ${P}/chunks/[chunkId]/questions`]: {
    replies: QUESTIONS,
    request: ids => chunkRequest({ modelConfigId: ids.model, number: 1, language: 'en' })(ids)
  },

  [`GET ${P}/images`]: { request: () => ({}) },
  [`POST ${P}/images`]: { as: 'admin', request: () => ({ json: { directories: [app.importDir] } }) },
  [`DELETE ${P}/images`]: { request: ids => ({ query: { imageId: ids.image } }) },
  [`GET ${P}/images/[imageId]`]: { request: ids => ({ params: { imageId: ids.image } }) },
  [`POST ${P}/images/annotations`]: {
    request: ids => ({
      json: { imageId: ids.image, questionId: ids.imageQuestion, question: 'q', answerType: 'text', answer: 'a' }
    })
  },
  [`POST ${P}/images/datasets`]: {
    request: ids => ({
      json: {
        imageName: 'pic.png',
        question: { id: ids.imageQuestion, question: 'q' },
        modelConfigId: ids.model,
        language: 'en'
      }
    })
  },
  [`GET ${P}/images/next-unanswered`]: { request: () => ({}) },
  [`POST ${P}/images/questions`]: {
    replies: QUESTIONS,
    request: ids => ({ json: { imageName: 'pic.png', count: 1, modelConfigId: ids.model, language: 'en' } })
  },
  [`POST ${P}/images/pdf-convert`]: { request: () => ({ form: { file: ['ใบ เสนอ v1.2.pdf', PDF] } }) },
  [`POST ${P}/images/zip-import`]: {
    request: () => ({ form: { file: ['รูป v1.2.zip', zipOf('a folder/new pic.png')] } })
  },

  [`GET ${P}/questions`]: { finds: true, request: () => ({ query: { page: 1, size: 10 } }) },
  [`POST ${P}/questions`]: {
    request: ids => ({ json: { question: 'New', chunkId: ids.chunk, label: 'l', imageId: ids.image, imageName: 'x' } })
  },
  [`PUT ${P}/questions`]: {
    request: ids => ({
      json: {
        id: ids.question,
        question: 'New',
        chunkId: ids.unusedChunk,
        label: 'New',
        imageId: ids.image,
        imageName: 'Not here',
        templateId: FORGED,
        gaPairId: FORGED,
        answered: true
      }
    }),
    saves: ids => ({
      [`Questions ${ids.question}`]: {
        question: 'New',
        chunkId: ids.unusedChunk,
        label: 'New',
        imageId: ids.image,
        imageName: 'pic.png'
      }
    })
  },
  [`DELETE ${P}/questions/[questionId]`]: { request: ids => ({ params: { questionId: ids.question } }) },
  [`DELETE ${P}/questions/batch-delete`]: { request: ids => ({ json: { questionIds: [ids.question] } }) },
  [`POST ${P}/questions/export`]: {
    finds: true,
    request: ids => ({ json: { format: 'json', selectedIds: [ids.question] } })
  },
  [`GET ${P}/questions/duplicates`]: {
    finds: true,
    setup: async ids => {
      const { id, createAt, updateAt, ...question } = await app.db.questions.findUnique({
        where: { id: ids.question }
      });
      await app.db.questions.create({ data: question });
    },
    request: () => ({ query: { includeImages: true } })
  },
  [`GET ${P}/questions/templates`]: { finds: true, request: () => ({}) },
  [`POST ${P}/questions/templates`]: {
    request: () => ({ json: { question: 'New', sourceType: 'text', answerType: 'text', autoGenerate: true } })
  },
  [`GET ${P}/questions/templates/[templateId]`]: {
    finds: true,
    request: ids => ({ params: { templateId: ids.template } })
  },
  [`PUT ${P}/questions/templates/[templateId]`]: {
    request: ids => ({
      params: { templateId: ids.template },
      json: {
        question: 'New',
        sourceType: 'text',
        answerType: 'label',
        description: 'New',
        labels: ['New'],
        customFormat: 'New',
        order: 2,
        autoGenerate: false
      }
    }),
    saves: ids => ({
      [`QuestionTemplates ${ids.template}`]: {
        question: 'New',
        sourceType: 'text',
        answerType: 'label',
        description: 'New',
        labels: '["New"]',
        customFormat: '"New"',
        order: 2
      }
    })
  },
  [`DELETE ${P}/questions/templates/[templateId]`]: {
    setup: ids => app.db.questions.updateMany({ where: { projectId: ids.project }, data: { templateId: null } }),
    request: ids => ({ params: { templateId: ids.template } })
  },
  [`GET ${P}/questions/tree`]: { finds: true, request: () => ({ query: { tag: 'Distilled', isDistill: 'true' } }) },

  [`GET ${P}/tags`]: { finds: true, request: () => ({}) },
  [`PUT ${P}/tags`]: {
    request: ids => ({ json: { tags: { id: ids.tag, label: 'New', parentId: ids.tag } } }),
    saves: ids => ({
      [`Tags ${ids.tag}`]: { label: 'New' },
      [`Questions ${ids.question}`]: { label: 'New' },
      [`Questions ${ids.imageQuestion}`]: { label: 'New' },
      [`Datasets ${ids.dataset}`]: { questionLabel: 'New' },
      [`DatasetConversations ${ids.conversation}`]: { questionLabel: 'New' }
    })
  },
  [`POST ${P}/tags`]: { finds: true, request: () => ({ json: { tagName: 'Distilled' } }) },
  [`DELETE ${P}/tags`]: { request: ids => ({ query: { id: ids.tag } }) },
  [`GET ${P}/distill/questions/by-tag`]: { finds: true, request: ids => ({ query: { tagId: ids.childTag } }) },
  [`POST ${P}/distill/questions`]: {
    replies: ['["New?"]'],
    request: ids => ({
      json: {
        tagPath: 'x',
        currentTag: 'Distilled',
        tagId: ids.childTag,
        count: 1,
        modelConfigId: ids.model,
        language: 'en'
      }
    })
  },
  [`POST ${P}/distill/tags`]: {
    replies: ['["New"]'],
    request: ids => ({
      json: { parentTag: 'x', parentTagId: ids.tag, tagPath: 'x', count: 1, modelConfigId: ids.model }
    })
  },
  [`GET ${P}/distill/tags/all`]: { finds: true, request: () => ({}) },
  [`PUT ${P}/distill/tags/[tagId]`]: {
    request: ids => ({ params: { tagId: ids.tag }, json: { label: 'New', parentId: FORGED } }),
    saves: ids => ({
      [`Tags ${ids.tag}`]: { label: 'New' },
      [`Questions ${ids.question}`]: { label: 'New' },
      [`Questions ${ids.imageQuestion}`]: { label: 'New' },
      [`Datasets ${ids.dataset}`]: { questionLabel: 'New' },
      [`DatasetConversations ${ids.conversation}`]: { questionLabel: 'New' }
    })
  },

  [`POST ${P}/batch-add-manual-ga`]: {
    request: ids => ({ json: { fileIds: [ids.file], gaPair: PAIR, appendMode: true } })
  },
  [`POST ${P}/batch-generateGA`]: {
    setup: ids => setDefault(ids),
    replies: [GA],
    request: ids => ({ json: { fileIds: [ids.file], language: 'en', appendMode: true } })
  },
  [`GET ${P}/files/[fileId]/ga-pairs`]: { finds: true, request: ids => ({ params: { fileId: ids.file } }) },
  [`POST ${P}/files/[fileId]/ga-pairs`]: {
    setup: ids => setDefault(ids),
    replies: [GA],
    request: ids => ({ params: { fileId: ids.file }, json: { appendMode: true, language: 'en' } })
  },
  [`PUT ${P}/files/[fileId]/ga-pairs`]: {
    request: ids => ({
      params: { fileId: ids.file },
      json: { updates: [{ ...PAIR, isActive: false, pairNumber: 9, fileId: FORGED }] }
    }),
    saves: (ids, changed) => {
      const [key] = Object.keys(changed).filter(name => changed[name]);
      const { id, createAt, updateAt } = changed[key] ?? {};
      const own = { projectId: ids.project, fileId: ids.file, pairNumber: 1 };
      return {
        [`GaPairs ${ids.gaPair}`]: null,
        [key]: { id, createAt, updateAt, ...own, ...PAIR, isActive: false }
      };
    }
  },
  [`PATCH ${P}/files/[fileId]/ga-pairs`]: {
    request: ids => ({
      params: { fileId: ids.file },
      json: { gaPairId: ids.gaPair, isActive: false, genreTitle: 'Not here' }
    }),
    saves: ids => ({ [`GaPairs ${ids.gaPair}`]: { isActive: false } })
  },

  [`GET ${P}/datasets`]: { finds: true, request: () => ({}) },
  [`POST ${P}/datasets`]: {
    request: ids => ({ json: { questionId: ids.question, modelConfigId: ids.model, language: 'en' } })
  },
  [`DELETE ${P}/datasets`]: { request: ids => ({ query: { id: ids.dataset } }) },
  [`PATCH ${P}/datasets`]: {
    request: ids => ({
      query: { id: ids.dataset },
      json: { answer: 'New', cot: 'New', question: 'New', confirmed: true, questionId: FORGED, note: 'Not here' }
    }),
    saves: ids => ({ [`Datasets ${ids.dataset}`]: { answer: 'New', cot: 'New', question: 'New', confirmed: true } })
  },
  [`GET ${P}/datasets/[datasetId]`]: { finds: true, request: ids => ({ params: { datasetId: ids.dataset } }) },
  [`PATCH ${P}/datasets/[datasetId]`]: {
    request: ids => ({
      params: { datasetId: ids.dataset },
      json: { score: 3, tags: ['New'], note: 'New', answer: 'Not here', questionId: FORGED }
    }),
    saves: ids => ({ [`Datasets ${ids.dataset}`]: { score: 3, tags: '["New"]', note: 'New' } })
  },
  [`POST ${P}/datasets/[datasetId]/copy-to-eval`]: { request: ids => ({ params: { datasetId: ids.dataset } }) },
  [`POST ${P}/datasets/[datasetId]/evaluate`]: {
    replies: [EVALUATION],
    request: ids => ({ params: { datasetId: ids.dataset }, json: { modelConfigId: ids.model, language: 'en' } })
  },
  // Without text, because the encoding for the count is downloaded from the internet
  [`GET ${P}/datasets/[datasetId]/token-count`]: {
    setup: ids => app.db.datasets.update({ where: { id: ids.dataset }, data: { answer: '', cot: '' } }),
    request: ids => ({ params: { datasetId: ids.dataset } })
  },
  [`GET ${P}/autopilot`]: { request: () => ({}) },
  [`POST ${P}/autopilot`]: {
    status: 201,
    replies: ['{"questionOk":true,"correct":true,"supported":true,"complete":true,"reason":""}'],
    request: ids => ({ json: { writerId: ids.model, judgeIds: [ids.model], maxCalls: 100, language: 'en' } })
  },
  [`GET ${P}/autopilot/items`]: { finds: true, request: () => ({ query: { view: 'unreviewed' } }) },
  [`POST ${P}/autopilot/restore`]: {
    setup: ids =>
      app.db.datasets.update({
        where: { id: ids.dataset },
        data: { aiReview: 'passed', aiReviewData: '{"original":{"answer":"New","cot":""}}' }
      }),
    request: ids => ({ json: { datasetId: ids.dataset } })
  },
  [`POST ${P}/datasets/batch-evaluate`]: {
    replies: [EVALUATION],
    request: ids => ({ json: { modelConfigId: ids.model, language: 'en' } })
  },
  [`GET ${P}/datasets/export`]: { finds: true, request: () => ({ query: { confirmed: 'false' } }) },
  [`POST ${P}/datasets/export`]: { finds: true, request: ids => ({ json: { selectedIds: [ids.dataset] } }) },
  [`GET ${P}/datasets/quality`]: { finds: true, request: () => ({ query: { page: '1', pageSize: '20' } }) },
  [`POST ${P}/datasets/generate-eval-variant`]: {
    replies: ['[{"question":"q","correctAnswer":"a"}]'],
    request: ids => ({ json: { datasetId: ids.dataset, modelConfigId: ids.model, language: 'en', count: 1 } })
  },
  [`POST ${P}/datasets/import`]: {
    request: () => ({ json: { datasets: [{ question: 'New', answer: 'New', tags: ['New'], questionId: FORGED }] } })
  },
  [`POST ${P}/datasets/optimize`]: {
    replies: ['{"answer":"New","cot":"New"}'],
    request: ids => ({ json: { datasetId: ids.dataset, modelConfigId: ids.model, advice: 'x', language: 'en' } })
  },
  [`GET ${P}/datasets/tags`]: { finds: true, request: () => ({}) },

  [`GET ${P}/dataset-conversations`]: { finds: true, request: () => ({}) },
  [`POST ${P}/dataset-conversations`]: {
    request: ids => ({ json: { questionId: ids.question, rounds: 1, modelConfigId: ids.model, language: 'en' } })
  },
  [`GET ${P}/dataset-conversations/[conversationId]`]: {
    finds: true,
    request: ids => ({ params: { conversationId: ids.conversation } })
  },
  [`PUT ${P}/dataset-conversations/[conversationId]`]: {
    request: ids => ({
      params: { conversationId: ids.conversation },
      json: {
        score: 3,
        tags: 'New',
        note: 'New',
        confirmed: true,
        aiEvaluation: 'New',
        messages: [{ role: 'user', content: 'New' }],
        question: 'Not here',
        questionId: FORGED,
        rawMessages: 'Not here'
      }
    }),
    saves: ids => ({
      [`DatasetConversations ${ids.conversation}`]: {
        score: 3,
        tags: 'New',
        note: 'New',
        confirmed: true,
        aiEvaluation: 'New',
        rawMessages: '[{"role":"user","content":"New"}]'
      }
    })
  },
  [`DELETE ${P}/dataset-conversations/[conversationId]`]: {
    request: ids => ({ params: { conversationId: ids.conversation } })
  },
  [`GET ${P}/dataset-conversations/export`]: { finds: true, request: () => ({}) },
  [`GET ${P}/dataset-conversations/tags`]: { finds: true, request: () => ({}) },

  [`GET ${P}/image-datasets`]: { finds: true, request: () => ({}) },
  [`GET ${P}/image-datasets/[datasetId]`]: {
    finds: true,
    request: ids => ({ params: { datasetId: ids.imageDataset } })
  },
  [`PUT ${P}/image-datasets/[datasetId]`]: {
    request: ids => ({
      params: { datasetId: ids.imageDataset },
      json: {
        answer: 'New',
        confirmed: true,
        score: 3,
        tags: '["New"]',
        note: 'New',
        imageName: '../x.png',
        imageId: FORGED,
        questionId: FORGED
      }
    }),
    saves: ids => ({
      [`ImageDatasets ${ids.imageDataset}`]: {
        answer: 'New',
        confirmed: true,
        score: 3,
        tags: '["New"]',
        note: 'New'
      }
    })
  },
  [`DELETE ${P}/image-datasets/[datasetId]`]: { request: ids => ({ params: { datasetId: ids.imageDataset } }) },
  [`POST ${P}/image-datasets/export`]: { finds: true, request: () => ({ json: { confirmedOnly: false } }) },
  // What is in the archive is checked below
  [`GET ${P}/image-datasets/export-zip`]: { request: () => ({}) },
  [`GET ${P}/image-datasets/tags`]: { finds: true, request: () => ({}) },

  [`GET ${P}/eval-datasets`]: {
    finds: true,
    request: ids => ({ query: { chunkId: ids.chunk, includeStats: 'true' } })
  },
  [`POST ${P}/eval-datasets`]: {
    request: ids => ({
      json: { chunkId: ids.chunk, items: [{ question: 'New', correctAnswer: 'New', chunkId: ids.chunk }] }
    })
  },
  [`DELETE ${P}/eval-datasets`]: { request: ids => ({ json: { ids: [ids.evalDataset] } }) },
  [`GET ${P}/eval-datasets/[evalId]`]: { finds: true, request: ids => ({ params: { evalId: ids.evalDataset } }) },
  [`PUT ${P}/eval-datasets/[evalId]`]: {
    request: ids => ({
      params: { evalId: ids.evalDataset },
      json: {
        question: 'New',
        options: '["New"]',
        correctAnswer: 'New',
        tags: 'New',
        note: 'New',
        chunkId: FORGED,
        questionType: 'x'
      }
    }),
    saves: ids => ({
      [`EvalDatasets ${ids.evalDataset}`]: {
        question: 'New',
        options: '["New"]',
        correctAnswer: 'New',
        tags: 'New',
        note: 'New'
      }
    })
  },
  [`DELETE ${P}/eval-datasets/[evalId]`]: { request: ids => ({ params: { evalId: ids.evalDataset } }) },
  [`GET ${P}/eval-datasets/count`]: { request: ids => ({ query: { chunkId: ids.chunk } }) },
  [`GET ${P}/eval-datasets/export`]: { request: () => ({}) },
  [`POST ${P}/eval-datasets/export`]: { finds: true, request: () => ({ json: { format: 'csv' } }) },
  [`POST ${P}/eval-datasets/import`]: {
    request: () => ({
      form: {
        file: ['new.json', JSON.stringify([{ question: 'New', correctAnswer: 'New', projectId: FORGED, id: FORGED }])],
        questionType: 'open_ended',
        tags: 'New'
      }
    })
  },
  [`POST ${P}/eval-datasets/sample`]: { request: ids => ({ json: { chunkId: ids.chunk, limit: 1 } }) },
  [`GET ${P}/eval-datasets/tags`]: { finds: true, request: () => ({}) },

  [`GET ${P}/tasks`]: { finds: true, request: () => ({}) },
  [`PUT ${P}/tasks`]: {
    request: () => ({ json: { ...SETTINGS, huggingfaceToken: 'NEW-TOKEN', minerUToken: 'NEW-TOKEN' } }),
    saves: ids => ({
      [`file ${ids.project}/task-config.json`]: { content: JSON.stringify(SETTINGS, null, 2) },
      [`ProjectMembers ${ids.project} ${ids.user}`]: { huggingfaceToken: 'NEW-TOKEN', minerUToken: 'NEW-TOKEN' }
    })
  },
  [`POST ${P}/tasks`]: {
    replies: QUESTIONS,
    request: ids => ({
      json: {
        taskType: 'question-generation',
        modelConfigId: ids.model,
        language: 'en',
        detail: 'x',
        note: { chunkIds: [ids.chunk] }
      }
    })
  },
  [`GET ${P}/tasks/list`]: { finds: true, request: () => ({}) },
  [`GET ${P}/tasks/[taskId]`]: { finds: true, request: taskRequest() },
  [`PATCH ${P}/tasks/[taskId]`]: {
    leaves: 3,
    setup: ids => app.db.task.update({ where: { id: ids.task }, data: { status: 0 } }),
    request: taskRequest({ status: 3, note: 'Not here', detail: 'Not here', modelInfo: 'Not here', taskType: 'x' }),
    saves: (ids, changed) => ({
      [`Task ${ids.task}`]: {
        status: 3,
        note: 'Task was interrupted',
        endTime: changed[`Task ${ids.task}`]?.endTime
      }
    })
  },
  [`DELETE ${P}/tasks/[taskId]`]: { request: taskRequest() },

  [`GET ${P}/eval-tasks`]: { finds: true, request: () => ({}) },
  [`POST ${P}/eval-tasks`]: {
    setup: ids => addSecondModel(ids),
    replies: ['mock answer', '{"score":1,"reason":"fine"}'],
    request: ids => ({
      json: {
        models: [{ modelConfigId: ids.model }],
        judgeModelConfigId: `${ids.model}-2`,
        evalDatasetIds: [ids.evalDataset],
        language: 'en',
        customScoreAnchors: { open_ended: [{ range: '1.0', description: 'good' }] }
      }
    })
  },
  [`GET ${P}/eval-tasks/[taskId]`]: { finds: true, request: taskRequest() },
  [`PUT ${P}/eval-tasks/[taskId]`]: {
    leaves: 3,
    setup: ids => app.db.task.update({ where: { id: ids.task }, data: { status: 0 } }),
    request: taskRequest({ action: 'interrupt', status: 1, detail: 'Not here' }),
    saves: stopped
  },
  [`DELETE ${P}/eval-tasks/[taskId]`]: { request: taskRequest() },

  [`GET ${P}/blind-test-tasks`]: { finds: true, setup: ids => openBlindTest(ids), request: () => ({}) },
  [`POST ${P}/blind-test-tasks`]: {
    setup: ids => addSecondModel(ids),
    request: ids => ({
      json: {
        modelA: { id: ids.model, modelId: 'mock', providerId: 'openai' },
        modelB: { id: `${ids.model}-2`, modelId: 'mock-2', providerId: 'openai' },
        evalDatasetIds: [ids.evalDataset]
      }
    })
  },
  [`GET ${P}/blind-test-tasks/[taskId]`]: {
    finds: true,
    setup: ids => openBlindTest(ids),
    request: taskRequest()
  },
  [`PUT ${P}/blind-test-tasks/[taskId]`]: {
    leaves: 3,
    setup: ids => openBlindTest(ids),
    request: taskRequest({ action: 'interrupt', status: 1, detail: 'Not here' }),
    saves: stopped
  },
  [`DELETE ${P}/blind-test-tasks/[taskId]`]: { setup: ids => openBlindTest(ids), request: taskRequest() },
  [`GET ${P}/blind-test-tasks/[taskId]/question`]: {
    finds: true,
    setup: ids => openBlindTest(ids),
    request: taskRequest()
  },
  [`POST ${P}/blind-test-tasks/[taskId]/stream-model`]: {
    setup: ids => openBlindTest(ids),
    request: ids => ({ params: { taskId: ids.task }, query: { model: 'B' } })
  },
  [`POST ${P}/blind-test-tasks/[taskId]/vote`]: {
    setup: ids => openBlindTest(ids),
    request: ids => ({
      params: { taskId: ids.task },
      json: { vote: 'left', questionId: ids.evalDataset, isSwapped: false, leftAnswer: 'l', rightAnswer: 'r' }
    })
  },

  'GET monitoring/logs': {
    finds: true,
    setup: ids => addUsage(ids),
    request: ids => ({ query: { projectId: ids.project } })
  },
  'GET monitoring/summary': {
    finds: true,
    setup: ids => addUsage(ids),
    request: ids => ({ query: { projectId: ids.project } })
  },

  [`GET ${P}/llamaFactory/checkConfig`]: { request: () => ({}) },
  [`POST ${P}/llamaFactory/generate`]: {
    request: () => ({
      json: { formatType: '../x', systemPrompt: 's', confirmedOnly: false, includeCOT: true, configPath: '../x' }
    })
  },
  // It would send the datasets to huggingface.co; huggingface.test.mjs has a pretended one
  [`POST ${P}/huggingface/upload`]: {
    works: false,
    request: () => ({ json: { datasetName: 'x/x', fileFormat: 'json' } })
  }
};

const handlers = routes
  .filter(({ route }) => !/^(auth|internal)\//.test(route)) // auth.e2e.mjs has those
  .flatMap(({ route, handlers }) =>
    handlers
      .filter(({ options }) => options)
      .map(({ method, options }) => ({ key: `${method} ${route}`, method, route, options }))
  );

let people, idsA, idsB, idsC, idsAdmin;

/** The ids of a project's rows, for one person: only the models differ within a project */
const idsOf = (project, { user }) => ({
  project,
  user: user.id,
  model: `${project}-model-${user.username}`,
  ...Object.fromEntries(
    [
      'file',
      'chunk',
      'unusedChunk',
      'distillChunk',
      'tag',
      'childTag',
      'gaPair',
      'question',
      'imageQuestion',
      'distillQuestion',
      'template',
      'dataset',
      'conversation',
      'image',
      'imageDataset',
      'evalDataset',
      'evalResult',
      'task',
      'prompt'
    ].map(name => [name, `${project}-${name}`])
  )
});
const secretOf = ids => `SECRET-${ids.project}`;
const keyOf = (ids, { user }) => `KEY-${ids.project}-${user.username}`;
/** Another picture in every project, under the same name */
const pictureOf = ids => Buffer.concat([PNG, Buffer.from(secretOf(ids))]);
const projectDir = ids => path.join(app.dataDir, 'local-db', ids.project);

/** Tables in an order in which they can be emptied */
const TABLES = [
  'evalResults',
  'evalDatasets',
  'imageDatasets',
  'datasets',
  'datasetConversations',
  'questions',
  'questionTemplates',
  'images',
  'gaPairs',
  'chunks',
  'uploadFiles',
  'tags',
  'customPrompts',
  'task',
  'modelConfig',
  'projectMembers',
  'projects',
  'llmUsageLogs'
];

/** One row in every table that belongs to a project, and its files. Names are the same in every project. */
async function addProject(ids, members) {
  const { db } = app;
  const { project: projectId } = ids;
  const secret = secretOf(ids);
  const add = (table, id, data) => db[table].create({ data: { id, projectId, ...data } });
  await db.projects.create({
    data: { id: projectId, name: secret, description: secret, globalPrompt: secret, ownerId: ids.user }
  });
  for (const { user } of members) {
    await db.projectMembers.create({ data: { projectId, userId: user.id, huggingfaceToken: 'TOKEN-MEMBER' } });
    const settings = { providerName: 'p', temperature: 1, maxTokens: 9, topP: 1, topK: 0, status: 1, type: 'vision' };
    await add('modelConfig', `${projectId}-model-${user.username}`, {
      ...model(),
      ...settings,
      apiKey: keyOf(ids, { user }),
      userId: user.id
    });
  }
  await add('uploadFiles', ids.file, {
    fileName: 'doc.md',
    fileExt: '.md',
    size: 1,
    md5: secret,
    path: path.join(projectDir(ids), 'files')
  });
  for (const [id, name] of [
    [ids.chunk, 'doc-part-1'],
    [ids.unusedChunk, 'doc-part-2']
  ])
    await add('chunks', id, { name, fileId: ids.file, fileName: 'doc.md', content: secret, summary: secret, size: 1 });
  // It has to be found by its name, like the questions with the label of the child tag
  const distilled = { name: 'Distilled Content', fileId: 'distilled', fileName: 'distilled.md' };
  await add('chunks', ids.distillChunk, { ...distilled, content: '', summary: '', size: 0 });
  await add('tags', ids.tag, { label: secret });
  await add('tags', ids.childTag, { label: 'Distilled', parentId: ids.tag });
  const pair = { genreTitle: secret, genreDesc: secret, audienceTitle: secret, audienceDesc: secret };
  await add('gaPairs', ids.gaPair, { fileId: ids.file, pairNumber: 1, ...pair });
  const template = { question: 'q', sourceType: 'image', answerType: 'text', description: secret };
  await add('questionTemplates', ids.template, template);
  await add('images', ids.image, { imageName: 'pic.png', path: secret, size: 1 });
  const question = { chunkId: ids.chunk, label: secret };
  await add('questions', ids.question, { ...question, question: secret });
  const imageRow = { imageId: ids.image, imageName: 'pic.png' };
  await add('questions', ids.imageQuestion, { ...question, ...imageRow, question: 'q', templateId: ids.template });
  await add('questions', ids.distillQuestion, { chunkId: ids.distillChunk, label: 'Distilled', question: secret });
  await add('datasets', ids.dataset, {
    questionId: ids.question,
    question: secret,
    answer: secret,
    chunkName: 'doc-part-1',
    chunkContent: secret,
    model: 'm',
    questionLabel: secret,
    cot: secret,
    tags: JSON.stringify([secret])
  });
  await add('datasetConversations', ids.conversation, {
    questionId: ids.question,
    question: secret,
    chunkId: ids.chunk,
    model: 'm',
    questionLabel: secret,
    tags: secret,
    scenario: secret,
    roleA: 'a',
    roleB: 'b',
    turnCount: 1,
    maxTurns: 1,
    rawMessages: JSON.stringify([{ role: 'user', content: secret }])
  });
  await add('imageDatasets', ids.imageDataset, {
    ...imageRow,
    questionId: ids.imageQuestion,
    question: 'an answered one',
    answer: secret,
    model: 'm',
    tags: JSON.stringify([secret])
  });
  await add('evalDatasets', ids.evalDataset, {
    question: secret,
    questionType: 'open_ended',
    correctAnswer: secret,
    chunkId: ids.chunk,
    tags: secret
  });
  const ownerKey = keyOf(ids, members[0]);
  await add('task', ids.task, {
    taskType: 'model-evaluation',
    status: 1,
    // Tasks hold the key of the person who started them
    modelInfo: JSON.stringify({ ...model(), apiKey: ownerKey }),
    note: JSON.stringify({ secret, vsionModel: { ...model(), apiKey: ownerKey } }),
    userId: ids.user
  });
  const result = { taskId: ids.task, evalDatasetId: ids.evalDataset, modelAnswer: secret };
  await add('evalResults', ids.evalResult, result);
  await add('customPrompts', ids.prompt, { ...PROMPT, content: secret });

  const files = {
    'files/doc.md': `# ${secret}\n\ntext\n`,
    'toc/doc-toc.json': JSON.stringify([{ title: secret, children: [] }]),
    'images/pic.png': pictureOf(ids),
    'task-config.json': JSON.stringify({
      multiTurnScenario: secret,
      huggingfaceToken: 'TOKEN-HF',
      minerUToken: 'TOKEN-MU'
    })
  };
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(projectDir(ids), file)), { recursive: true });
    fs.writeFileSync(path.join(projectDir(ids), file), content);
  }
}

async function reset() {
  await app.db.$transaction(TABLES.map(table => app.db[table].deleteMany()));
  const folder = path.join(app.dataDir, 'local-db');
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  const { a, b, c, admin } = people;
  await addProject(idsA, [a, b, admin]);
  await addProject(idsC, [c]);
  fs.mkdirSync(path.join(folder, 'leftover'));
  fs.writeFileSync(path.join(folder, 'leftover', 'note.txt'), 'x');
}

/** The whole database and data folder as { 'Table id' or 'file path': row or content } */
async function snapshot() {
  const all = {};
  for (const { name } of Prisma.dmmf.datamodel.models)
    for (const row of await app.db[name[0].toLowerCase() + name.slice(1)].findMany())
      all[`${name} ${row.id ?? row.tokenHash ?? `${row.projectId} ${row.userId}`}`] = JSON.parse(JSON.stringify(row));
  const folder = path.join(app.dataDir, 'local-db');
  for (const entry of fs.readdirSync(folder, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    const key = `file ${path.relative(folder, file).replaceAll('\\', '/')}`;
    all[key] = { content: entry.isFile() ? fs.readFileSync(file, 'latin1') : null };
  }
  return all;
}

/** { key: the changed fields, a whole new row, or null when it is gone } */
function changes(before, now) {
  const found = {};
  // The use of the AI is written down some time after the answer: see usedFor
  const isLate = key => key.startsWith('LlmUsageLogs ');
  for (const key of new Set([...Object.keys(before), ...Object.keys(now)])) {
    if (isLate(key)) continue;
    if (!now[key]) found[key] = null;
    else {
      const fields = Object.entries(now[key]).filter(
        ([name, value]) => !before[key] || (name !== 'updateAt' && value !== before[key][name])
      );
      if (fields.length > 0) found[key] = Object.fromEntries(fields);
    }
  }
  return found;
}

/** Copies of `own`, each with one id from `other`. In a list, the other id comes after an own one. */
function withForeignIds(own, other) {
  if (Buffer.isBuffer(own)) return [];
  if (Array.isArray(own)) return own.flatMap((item, i) => withForeignIds(item, other[i]).map(bad => [...own, bad]));
  if (own && typeof own === 'object')
    return Object.keys(own).flatMap(key => withForeignIds(own[key], other[key]).map(bad => ({ ...own, [key]: bad })));
  return own === other ? [] : [other];
}

/** Adds to every object the fields that nobody may choose, and a forged model, unless the row uses them */
function forge(value, other) {
  if (Array.isArray(value)) return value.map(item => forge(item, other));
  if (!value || typeof value !== 'object') return value;
  const fields = Object.entries(value).map(([key, inner]) => [key, forge(inner, other)]);
  const forged = { projectId: other.project, ownerId: other.user, userId: other.user };
  if ('modelConfigId' in value) {
    // The use of a model is written down for the project that its settings name
    const settings = { ...model(), endpoint: forgedAi.url, apiKey: 'KEY-FORGED', projectId: FORGED_PROJECT };
    Object.assign(forged, settings, { model: settings, modelInfo: settings });
  }
  return { id: FORGED, ...forged, createAt: 0, ...Object.fromEntries(fields) };
}

/** The projects that the use of the AI is written down for, once all the requests are */
async function usedFor(own, count) {
  const where = { projectId: { in: [own.project, FORGED_PROJECT, 'unknown'] } };
  let logs = [];
  for (let i = 0; i < 250 && logs.length < count; i++) {
    await new Promise(resolve => setTimeout(resolve, 20));
    logs = await app.db.llmUsageLogs.findMany({ where });
  }
  return logs.map(({ projectId }) => projectId);
}

async function untilNoTask(where) {
  for (let i = 0; i < 250 && (await app.db.task.count({ where })) > 0; i++)
    await new Promise(resolve => setTimeout(resolve, 20));
}

async function send(person, method, route, project, { params = {}, query = {}, json, headers, body, form }) {
  const url = route.replace(/\[(\w+)\]/g, (_, name) =>
    encodeURIComponent(name === 'projectId' ? project : (params[name] ?? 'any'))
  );
  if (form) {
    const data = new FormData();
    for (const [name, value] of Object.entries(form))
      data.set(name, typeof value === 'string' ? value : new File([value[1]], value[0]));
    const encoded = new Response(data);
    headers = { 'content-type': encoded.headers.get('content-type') };
    body = Buffer.from(await encoded.arrayBuffer());
  }
  return person.send(method, `/api/${url}?${new URLSearchParams(query)}`, { json, headers, body });
}

/**
 * Sends the request of a row that has to work, and looks for what this person may not see or change:
 * anything of the other project, any key or token, and any key but their own in what goes to the AI.
 */
async function allowed(person, { key, method, route }, own, other) {
  const row = ROWS[key];
  const replies = [...(row.replies ?? ['mock answer'])];
  app.ai.reply = () => (replies.length > 1 ? replies.shift() : replies[0]);
  const before = await snapshot();
  const asked = app.ai.requests.length;
  const request = row.request(own);
  const answer = await send(person, method, route, own.project, { ...request, json: forge(request.json, other) });
  assert.equal(answer.status, row.status ?? 200, answer.text);

  if (row.finds) assert.ok(answer.text.includes(secretOf(own)), answer.text);
  // Some requests start a task and answer at once
  const tasks = { projectId: own.project, taskType: { not: 'blind-test' } };
  await untilNoTask({ ...tasks, status: 0 });
  const unfinished = await app.db.task.findMany({ where: { ...tasks, status: { not: row.leaves ?? 1 } } });
  assert.deepEqual(unfinished, [], 'every task is done');

  const changed = changes(before, await snapshot());
  const toAi = app.ai.requests.slice(asked);
  for (const [what, value] of Object.entries({ answer: answer.text, change: changed, 'AI request': toAi })) {
    const text = typeof value === 'string' ? value : JSON.stringify(value);
    for (const bad of [secretOf(other), other.project, pictureOf(other).toString('base64')])
      assert.ok(!text.includes(bad), `${what} with ${bad}: ${text}`);
  }
  assert.doesNotMatch(answer.text, /KEY|TOKEN|apiKey|"(huggingface|minerU)Token/);
  assert.doesNotMatch(JSON.stringify(toAi), /TOKEN/);
  for (const { key, endpoint } of toAi)
    assert.deepEqual([key, `${endpoint}/v1`], [keyOf(own, person), app.ai.url], 'the key and address that are saved');
  assert.deepEqual(forgedAi.requests, [], 'nothing goes to an address in a request');
  // Every request but those for a list of models
  const used = toAi.filter(({ path }) => !path.endsWith('/models')).length;
  if (used > 0) assert.deepEqual(await usedFor(own, used), Array(used).fill(own.project));
  return changed;
}

before(async () => {
  app = await startApp();
  forgedAi = await startAi();
  const [a, b, c, admin] = await Promise.all(['user-a', 'user-b', 'user-c', 'admin'].map(name => app.login(name)));
  people = { a, b, c, admin };
  idsA = idsOf('Pa_1-x', a);
  idsB = idsOf('Pa_1-x', b);
  idsAdmin = idsOf('Pa_1-x', admin);
  idsC = idsOf('Pc_1-x', c);
  // Nobody logs in as these two
  for (const id of ['guest', 'closing'])
    await app.db.users.create({ data: { id, username: id, passwordHash: 'x', role: 'user' } });
  app.importDir = path.join(app.dataDir, 'folder to import');
  fs.mkdirSync(app.importDir);
  fs.writeFileSync(path.join(app.importDir, 'รูป 1.2.png'), PNG);
  // The first request for a task stops the tasks that an earlier run of the app left open
  await b.send('GET', `/api/projects/${idsA.project}/tasks`);
});
beforeEach(async () => {
  await reset();
  app.ai.reply = () => 'mock answer';
});
after(async () => {
  forgedAi?.stop();
  await app?.stop();
});

test('every wrapped handler has a row, and every row a handler', () => {
  assert.deepEqual(Object.keys(ROWS).sort(), handlers.map(({ key }) => key).sort());
  for (const key of Object.keys(ROWS)) if (/^(PUT|PATCH)/.test(key)) assert.ok(ROWS[key].saves, `${key} needs "saves"`);
});

describe('every handler', () => {
  for (const handler of handlers) {
    const { key, method, route } = handler;
    const row = ROWS[key];
    if (!row) continue; // reported above

    test(key, async () => {
      const { a, b, c, admin } = people;
      const inProject = route.includes('[projectId]');
      const [person, ids] = { owner: [a, idsA], admin: [admin, idsAdmin] }[row.as] ?? [b, idsB];
      const setup = async () => {
        for (const each of [ids, idsC]) await row.setup?.(each);
      };
      await setup();
      const before = await snapshot();
      const requestsBefore = app.ai.requests.length;

      const refuse = async (who, project, request, what) => {
        const { status, json, text } = await send(who, method, route, project, request);
        const { missingIds = [], ...rest } = json;
        const message = `${what}: ${JSON.stringify(request)} ${text}`;
        // To run the AI with it. The screens explain that better than an id that is gone
        const isOtherModel = what.startsWith('with a') && !SAVES_MODELS.includes(key) && message.includes(idsA.model);
        const expected = isOtherModel ? [400, MODEL_NOT_READY] : [404, 'Not found'];
        assert.deepEqual([status, json.error], expected, message);
        if (!isOtherModel) assert.deepEqual(rest, { error: 'Not found' }, message);
        // Only ids that the caller sent, and none to people without access
        const may = what.startsWith('with an id') || what.startsWith('with a model');
        assert.ok(may || missingIds.length === 0, message);
        for (const id of missingIds) assert.ok(JSON.stringify(request).includes(id), message);
      };
      if (inProject) await refuse(c, idsA.project, row.request(idsA), 'in the project of someone else');
      if (row.as === 'admin') await refuse(c, idsC.project, row.request(idsC), 'without the role');
      if (row.as) await refuse(b, idsA.project, row.request(idsB), 'without the role');
      if (row.as === 'admin') await refuse(a, idsA.project, row.request(idsA), 'without the role');
      const foreign = withForeignIds(row.request(idsC), row.request(idsA));
      for (const request of foreign) await refuse(c, idsC.project, request, 'with an id from another project');
      for (const request of withForeignIds(row.request(idsB), row.request(idsA)))
        await refuse(b, idsA.project, request, 'with a model of someone else');
      assert.deepEqual(changes(before, await snapshot()), {}, 'a refused request changes nothing');
      assert.equal(app.ai.requests.length, requestsBefore, 'a refused request does not reach the AI');

      // Their own request works, and finds nothing of A, whose rows and files have the same names and come first
      if (!row.as && row.works !== false) {
        await allowed(c, handler, idsC, idsA);
        await reset();
        await setup();
      }

      // People who may do it still can, and the fields that they may not choose are ignored
      if (row.works !== false) {
        const changed = await allowed(person, handler, ids, idsC);
        if (row.saves) assert.deepEqual(changed, row.saves(ids, changed));
        else if (method === 'GET') assert.deepEqual(changed, {});
        else if (method === 'DELETE') assert.notDeepEqual(changed, {});
        for (const bad of [FORGED, FORGED_PROJECT, idsC.user, '1970-01-01'])
          assert.ok(!JSON.stringify(changed).includes(bad), `${bad} was saved: ${JSON.stringify(changed)}`);
      }
    });
  }
});

describe('projects, models and defaults belong to people', () => {
  test('whoever creates a project owns it, and names only repeat between people', async () => {
    const { b, c } = people;
    const create = (person, json) => person.send('POST', '/api/projects', { json });
    const made = await create(b, { name: 'Same', description: 'd', ownerId: c.user.id, id: FORGED });
    assert.equal(made.status, 201, made.text);
    assert.equal(made.json.ownerId, b.user.id);
    const members = await app.db.projectMembers.findMany({ where: { projectId: made.json.id } });
    assert.deepEqual(
      members.map(({ userId }) => userId),
      [b.user.id]
    );
    assert.equal((await create(b, { name: 'Same', description: 'd' })).status, 400);
    assert.equal((await create(c, { name: 'Same', description: 'd' })).status, 201);
  });

  test('a copied project gets the models of the person who copies, not those of the others', async () => {
    const { b } = people;
    const json = { name: 'Copy', description: 'd', reuseConfigFrom: idsA.project };
    const { json: copy } = await b.send('POST', '/api/projects', { json });
    const models = await app.db.modelConfig.findMany({ where: { projectId: copy.id } });
    assert.deepEqual(
      models.map(({ apiKey, userId }) => [apiKey, userId]),
      [[`KEY-${idsA.project}-user-b`, b.user.id]]
    );
  });

  test('everybody has a default model of their own, and sees only their own models', async () => {
    const { a, b } = people;
    const url = `/api/projects/${idsA.project}`;
    const defaults = async person => {
      const list = (await person.send('GET', '/api/projects')).json.find(({ id }) => id === idsA.project);
      const rest = await Promise.all(['', '/model-config'].map(part => person.send('GET', url + part)));
      return [list, ...rest.map(({ json }) => json)].map(json => json.defaultModelConfigId);
    };
    const put = id => b.send('PUT', url, { json: { defaultModelConfigId: id } });
    assert.equal((await put(idsB.model)).json.defaultModelConfigId, idsB.model);
    assert.deepEqual(await defaults(b), Array(3).fill(idsB.model));
    assert.deepEqual(await defaults(a), Array(3).fill(null));
    assert.equal((await put(null)).json.defaultModelConfigId, null);
    assert.deepEqual(await defaults(b), Array(3).fill(null));

    const list = async () => (await b.send('GET', `${url}/model-config`)).json.data;
    assert.deepEqual(
      (await list()).map(({ id }) => id),
      [idsB.model]
    );
    await app.db.modelConfig.delete({ where: { id: idsB.model } });
    const fresh = await list();
    assert.ok(fresh.length > 1 && fresh.every(({ userId }) => userId === b.user.id));
    const json = { ...model(), id: '', providerName: 'p', temperature: 1, maxTokens: 9, topP: 1 };
    assert.equal((await b.send('POST', `${url}/model-config`, { json })).json.userId, b.user.id);
  });

  test('migrated projects belong to the administrator who started it', async () => {
    const { admin } = people;
    // Another project has the same question, not answered yet
    const SAME = 'the same question';
    await app.db.questions.update({ where: { id: idsC.question }, data: { question: SAME } });
    const question = { question: SAME, label: 'l' };
    const add = (id, uploadedFiles) => {
      const folder = path.join(app.dataDir, 'local-db', id);
      fs.mkdirSync(path.join(folder, 'files'), { recursive: true });
      const write = (name, value) => fs.writeFileSync(path.join(folder, name), JSON.stringify(value));
      write('config.json', { name: id, description: 'd', uploadedFiles });
      write('model-config.json', [{ name: 'm', providerId: 'p', provider: 'p', endpoint: 'e', apiKey: 'k' }]);
      write('questions.json', [{ chunkId: 'doc-part-1', questions: [question] }]);
      const createdAt = '2025-01-01T00:00:00.000Z';
      const answer = { questionLabel: 'l', answer: 'a', model: 'm', createdAt };
      write('datasets.json', [{ chunkId: 'doc-part-1', question: SAME, ...answer }]);
      fs.mkdirSync(path.join(folder, 'chunks'));
      fs.writeFileSync(path.join(folder, 'chunks', 'doc-part-1.txt'), 'text');
      fs.writeFileSync(path.join(folder, 'files', 'doc.md'), 'x');
    };
    add('old-project', ['doc.md']);
    add('bad-project', ['../../Pc_1-x/files/doc.md']);
    // No project: Docker made such a folder for the database once
    const other = path.join(app.dataDir, 'local-db/prisma');
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, 'db.sqlite'), 'x');
    const unmigrated = async () => (await admin.send('GET', '/api/projects/unmigrated')).json.data.sort();
    assert.deepEqual(await unmigrated(), ['bad-project', 'old-project']);
    const { json } = await admin.send('POST', '/api/projects/migrate');
    let task;
    for (let i = 0; i < 100 && task?.status !== 'completed'; i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      ({ task } = (await admin.send('GET', `/api/projects/migrate?taskId=${json.taskId}`)).json);
    }
    assert.deepEqual([task.status, task.total, task.completed], ['completed', 2, 1]);
    assert.deepEqual(await unmigrated(), ['bad-project']);
    assert.ok(fs.existsSync(path.join(other, 'db.sqlite')));
    // The folder without a config is skipped, the one with a bad name is reported
    assert.deepEqual(
      task.errors.map(({ projectId }) => projectId),
      ['bad-project']
    );
    const include = { ProjectMembers: true, ModelConfig: true, UploadFiles: true, Questions: true, Datasets: true };
    const project = await app.db.projects.findUnique({ where: { id: 'old-project' }, include });
    const { id } = admin.user;
    assert.deepEqual(
      [project.ownerId, project.ProjectMembers[0].userId, project.ModelConfig[0].userId, project.UploadFiles.length],
      [id, id, id, 1]
    );
    assert.equal(project.Datasets[0].questionId, project.Questions[0].id);
    assert.equal(project.Questions[0].answered, true);
    assert.equal((await app.db.questions.findUnique({ where: { id: idsC.question } })).answered, false);
    assert.equal(await app.db.projects.count({ where: { id: 'bad-project' } }), 0);
  });
});

describe('files stay in the folder of their project', () => {
  const BAD = ['../x', '..\\x', 'C:\\x', 'C:x', '/etc/x', 'a/b', 'a\\b', '../../Pc_1-x/files/doc'];
  const url = part => `/api/projects/${idsA.project}/${part}`;
  /** Nothing in the database or on disk may change, apart from what the request is allowed to */
  async function refused(requests, status = 400) {
    const now = await snapshot();
    for (const [name, request] of requests) {
      const answer = await request();
      assert.equal(answer.status, status, `${name}: ${answer.text}`);
    }
    assert.deepEqual(changes(now, await snapshot()), {});
  }

  test('uploaded names', () =>
    refused(
      [...BAD, 'x\0'].map(name => [
        name,
        () =>
          people.b.send('POST', url('files'), {
            headers: { 'x-file-name': encodeURIComponent(`${name}.md`) },
            body: 'x'
          })
      ])
    ));

  test('names in a request to split', () =>
    refused([
      ...BAD.map(name => [
        name,
        () => {
          const fileNames = [
            { fileName: 'doc.md', fileId: idsA.file },
            { fileName: `${name}.md`, fileId: idsA.file }
          ];
          return people.b.send('POST', url('split'), { json: { fileNames, modelConfigId: idsB.model } });
        }
      ]),
      ...[undefined, 'doc.md', [{ fileName: 'doc.md' }], ['doc.md']].map(fileNames => [
        JSON.stringify(fileNames),
        () => people.b.send('POST', url('split'), { json: { fileNames, modelConfigId: idsB.model } })
      ])
    ]));

  test('names of a zip, of its entries and of a PDF', () => {
    const upload = (part, name, content) => () =>
      send(people.b, 'POST', `${P}/images/${part}`, idsA.project, { form: { file: [name, content] } });
    return refused([
      // Folders in a zip are left out, so only names that leave the zip are bad
      ...BAD.filter(name => !/^a.b$/.test(name)).map(name => [
        `entry ${name}`,
        upload('zip-import', 'a.zip', zipOf(`${name}.png`))
      ]),
      ['entry ..', upload('zip-import', 'a.zip', zipOf('a/../../../x.png'))],
      ...['../x', '..\\x', 'a/b'].flatMap(name => [
        [name, upload('zip-import', `${name}.zip`, zipOf('new pic.png'))],
        [name, upload('pdf-convert', `${name}.pdf`, PDF)]
      ])
    ]);
  });

  test('encoded names are names like any other, and lead nowhere', async () => {
    const start = await snapshot();
    for (const name of ['..%2Fx', '%2e%2e%2fx', '..%5Cx']) {
      await refused(
        [
          [
            name,
            () =>
              people.b.send('POST', url('split'), {
                json: { fileNames: [{ fileName: `${name}.md`, fileId: idsA.file }], domainTreeAction: 'keep' }
              })
          ]
        ],
        500
      );
      const headers = { 'x-file-name': encodeURIComponent(`${name}.md`) };
      const uploaded = await people.b.send('POST', url('files'), { headers, body: name });
      assert.equal(uploaded.status, 200, uploaded.text);
      // A name that begins with a dot is a hidden file, which an import leaves out
      const form = { file: ['a.zip', zipOf(`a${name}.png`)] };
      const imported = await send(people.b, 'POST', `${P}/images/zip-import`, idsA.project, { form });
      assert.equal(imported.status, 200, imported.text);
      const found = Object.keys(changes(start, await snapshot())).filter(key => key.startsWith('file '));
      for (const file of [`files/${name}.md`, `images/a${name}.png`])
        assert.ok(found.includes(`file ${idsA.project}/${file}`), `${file}: ${found}`);
      assert.ok(
        found.every(key => key.startsWith(`file ${idsA.project}/`)),
        String(found)
      );
    }
    for (const folder of ['', 'local-db'])
      assert.ok(!fs.readdirSync(path.join(app.dataDir, folder)).some(file => /^x\./.test(file)));
  });

  test('folders for administrators', async () => {
    const { admin } = people;
    const names = ['..', '.', '../leftover', '..\\x', 'a/b', '/etc', 'C:\\x', { a: 1 }, ['leftover']];
    await refused(
      ['open-directory', 'delete-directory'].flatMap(part =>
        names.map(projectId => [
          `${part} ${projectId}`,
          () => admin.send('POST', `/api/projects/${part}`, { json: { projectId } })
        ])
      ),
      500
    );
    await refused(
      [idsC.project, idsC.project.toLowerCase()]
        .filter(name => fs.existsSync(path.join(app.dataDir, 'local-db', name)))
        .map(projectId => [
          projectId,
          () => admin.send('POST', '/api/projects/delete-directory', { json: { projectId } })
        ]),
      409
    );
  });

  test('images are not imported from the data folder', async () => {
    const link = path.join(app.dataDir, 'link');
    const root = path.join(app.dataDir, 'local-db');
    const images = path.join(root, idsC.project, 'images');
    fs.symlinkSync(images, link, 'junction');
    try {
      const folders = [root, images, link, `local-db/${idsC.project}/images`, path.join(app.importDir, '../local-db')];
      await refused(
        [undefined, 'x', [], [1], [''], ...folders.map(folder => [app.importDir, folder])].map(directories => [
          JSON.stringify(directories),
          () => people.admin.send('POST', url('images'), { json: { directories } })
        ])
      );
    } finally {
      fs.rmSync(link);
    }
  });

  test('images are not imported from other computers or devices', () => {
    const shared = app.importDir.replace(/^(\w):/, '$1$');
    const folders = [
      `\\\\localhost\\${shared}`,
      `//localhost/${shared}`,
      `\\\\?\\${app.importDir}`,
      `//./${app.importDir}`
    ];
    return refused(
      folders.map(folder => [
        folder,
        () => people.admin.send('POST', url('images'), { json: { directories: [app.importDir, folder] } })
      ])
    );
  });

  test('links in a folder with images are left out', async t => {
    const folder = path.join(app.dataDir, 'folder with links');
    fs.mkdirSync(folder);
    t.after(() => fs.rmSync(folder, { recursive: true }));
    fs.symlinkSync(projectDir(idsC), path.join(folder, '0.png'), 'junction');
    fs.writeFileSync(path.join(folder, '1.png'), PNG);
    try {
      fs.symlinkSync(path.join(projectDir(idsC), 'images', 'pic.png'), path.join(folder, '2.png'), 'file');
    } catch (error) {
      if (error.code !== 'EPERM') throw error;
      t.diagnostic('This account may not create links to files');
    }
    const { json } = await people.admin.send('POST', url('images'), { json: { directories: [folder] } });
    assert.deepEqual(
      json.images.map(({ imageName }) => imageName),
      ['1.png']
    );
  });

  test('a stored path or name does not lead out of the project', async () => {
    const { b } = people;
    const { db } = app;
    const preview = () => b.send('GET', url(`preview/${idsA.file}`));
    const where = { id: idsA.file };
    await db.uploadFiles.update({ where, data: { path: path.join(projectDir(idsC), 'files') } });
    assert.ok((await preview()).json.content.includes(secretOf(idsA)));

    const fileName = `../../${idsC.project}/files/doc.md`;
    await db.uploadFiles.update({ where, data: { fileName } });
    assert.equal((await preview()).status, 400);
    await db.images.update({ where: { id: idsA.image }, data: { imageName: `../../${idsC.project}/images/pic.png` } });
    assert.equal((await b.send('GET', url(`images/${idsA.image}`))).json.data.base64, null);

    // It can still be deleted, and the other project keeps its files
    const now = await snapshot();
    assert.equal((await b.send('POST', url('batch-delete-files'), { json: { fileIds: [idsA.file] } })).status, 200);
    assert.equal((await b.send('DELETE', url(`images?imageId=${idsA.image}`))).status, 200);
    const changed = changes(now, await snapshot());
    assert.deepEqual([changed[`UploadFiles ${idsA.file}`], changed[`Images ${idsA.image}`]], [null, null]);
    assert.deepEqual(
      Object.keys(changed).filter(key => key.startsWith('file ')),
      [`file ${idsA.project}/toc/doc-toc.json`]
    );
  });
});

test('a provider that refuses the key does not look like an ended session', async t => {
  const { b } = people;
  const provider = http.createServer((req, res) => res.writeHead(401).end('{}')).listen(0, '127.0.0.1');
  t.after(() => provider.close());
  await once(provider, 'listening');
  const endpoint = `http://127.0.0.1:${provider.address().port}/v1`;
  const json = { endpoint, providerId: 'openai', apiKey: 'wrong' };
  const answer = await b.send('POST', '/api/llm/fetch-models', { json });
  assert.deepEqual([answer.status, answer.json], [403, { error: 'Invalid API key' }]);

  await app.db.modelConfig.update({ where: { id: idsB.model }, data: { endpoint } });
  for (const [part, more] of [
    ['playground/chat', { messages: [{ role: 'user', content: 'hi' }] }],
    ['playground/chat/stream', { messages: [{ role: 'user', content: 'hi' }] }],
    ['datasets', { questionId: idsA.question, language: 'en' }],
    ['distill/tags', { parentTag: 'x', tagPath: 'x', count: 1 }]
  ]) {
    const { status, text } = await b.send('POST', `/api/projects/${idsA.project}/${part}`, {
      json: { modelConfigId: idsB.model, ...more }
    });
    assert.ok(status >= 400 && status !== 401, `${part}: ${status} ${text}`);
    assert.doesNotMatch(text, /KEY-/);
  }
});

describe('the list of models of a provider', () => {
  const ask = async json => {
    const asked = app.ai.requests.length;
    const { status, text } = await people.b.send('POST', '/api/llm/fetch-models', {
      json: { providerId: 'openai', endpoint: app.ai.url, ...json }
    });
    assert.doesNotMatch(text, /KEY/);
    return [status, ...app.ai.requests.slice(asked).map(({ key }) => key)];
  };

  test('is asked for with a typed key, or else with the one of a saved model', async () => {
    const own = keyOf(idsA, people.b);
    assert.deepEqual(await ask({ apiKey: ' TYPED ' }), [200, 'TYPED']);
    assert.deepEqual(await ask({ apiKey: 'TYPED', modelConfigId: idsB.model }), [200, 'TYPED']);
    assert.deepEqual(await ask({}), [200, undefined]);
    for (const apiKey of [undefined, '', '  ', null])
      assert.deepEqual(await ask({ apiKey, modelConfigId: idsB.model }), [200, own]);
    const endpoint = `${app.ai.url}/chat/completions`;
    assert.deepEqual(await ask({ endpoint, modelConfigId: idsB.model }), [200, own]);
    for (const modelConfigId of [idsA.model, idsC.model, 'deleted', { not: '' }])
      assert.deepEqual(await ask({ modelConfigId }), [400]);
  });

  test('a stored key does not go to an address that is not saved with it', async () => {
    await app.db.modelConfig.update({ where: { id: idsB.model }, data: { endpoint: 'http://saved.test/v1' } });
    assert.deepEqual(await ask({ modelConfigId: idsB.model }), [200, undefined]);
  });
});

test('a model without a key, or one that is deleted, asks no AI and changes nothing', async () => {
  const { b } = people;
  const post = (part, json) => b.send('POST', `/api/projects/${idsA.project}/${part}`, { json });
  const requests = [
    json => post(`chunks/${idsA.chunk}/clean`, json),
    json => post('tasks', { taskType: 'answer-generation', ...json }),
    json => post('distill/questions', { tagPath: 'x', currentTag: 'New', tagId: idsA.tag, ...json }),
    json => post('batch-delete-files', { fileIds: [idsA.file], domainTreeAction: 'rebuild', ...json })
  ];
  await app.db.modelConfig.update({ where: { id: idsB.model }, data: { apiKey: ' ' } });
  const before = await snapshot();
  const asked = app.ai.requests.length;
  for (const modelConfigId of [idsB.model, 'deleted', undefined])
    for (const request of requests) {
      const { status, json } = await request({ modelConfigId, model: { ...model(), id: idsA.model } });
      assert.deepEqual([status, json.error], [400, MODEL_NOT_READY]);
    }
  assert.deepEqual(changes(before, await snapshot()), {});
  assert.equal(app.ai.requests.length, asked);
});

test('people without a key can split files as long as the domain tree stays as it is', async () => {
  const { b } = people;
  await app.db.modelConfig.update({ where: { id: idsB.model }, data: { apiKey: '' } });
  const asked = app.ai.requests.length;
  const fileList = [{ fileId: idsA.file }];
  const send = domainTreeAction =>
    Promise.all(
      [
        ['split', { fileNames: [{ fileName: 'doc.md', fileId: idsA.file }], domainTreeAction }],
        ['tasks', { taskType: 'file-processing', note: { fileList, domainTreeAction } }]
      ].map(([part, json]) =>
        b.send('POST', `/api/projects/${idsA.project}/${part}`, { json: { modelConfigId: idsB.model, ...json } })
      )
    );
  for (const action of ['rebuild', 'revise', undefined])
    for (const { status, json } of await send(action))
      assert.deepEqual([status, json.error], [400, MODEL_NOT_READY], String(action));

  const [split, task] = await send('keep');
  assert.deepEqual([split.status, task.status], [200, 200], split.text + task.text);
  const { id } = task.json.data;
  await untilNoTask({ id, status: 0 });
  assert.equal((await app.db.task.findUnique({ where: { id } })).status, 1);
  assert.equal(app.ai.requests.length, asked);
});

test('keys and tokens stay when others are saved, and no answer shows them', async () => {
  const { a, b } = people;
  const url = `/api/projects/${idsA.project}`;
  const answers = [];
  const call = async (person, method, part, json) => {
    const answer = await person.send(method, `${url}/${part}`, { json });
    assert.equal(answer.status, 200, answer.text);
    answers.push(answer.text);
    return answer.json;
  };
  const key = async () => (await app.db.modelConfig.findUnique({ where: { id: idsB.model } })).apiKey;
  const tokens = async ({ user }) => {
    const where = { projectId_userId: { projectId: idsA.project, userId: user.id } };
    const { huggingfaceToken, minerUToken } = await app.db.projectMembers.findUnique({ where });
    return [huggingfaceToken, minerUToken];
  };

  const save = json => call(b, 'POST', 'model-config', { ...model(), id: idsB.model, ...json });
  assert.equal((await save({ apiKey: '' })).hasKey, true);
  assert.equal(await key(), keyOf(idsA, b));
  assert.equal((await save({ apiKey: null })).hasKey, false);
  assert.equal(await key(), '');
  assert.equal((await call(b, 'GET', 'model-config')).data[0].hasKey, false);
  assert.equal((await save({ apiKey: 'KEY-NEW' })).hasKey, true);

  const flags = async person => {
    const { hasHuggingfaceToken, hasMinerUToken } = await call(person, 'GET', 'tasks');
    return [hasHuggingfaceToken, hasMinerUToken];
  };
  const config = path.join(projectDir(idsA), 'task-config.json');
  await call(b, 'PUT', 'tasks', { ...SETTINGS, minerUToken: 'TOKEN-NEW', huggingfaceToken: '' });
  assert.deepEqual(
    [await tokens(a), await tokens(b)],
    [
      ['TOKEN-MEMBER', ''],
      ['TOKEN-MEMBER', 'TOKEN-NEW']
    ]
  );
  assert.deepEqual(
    [await flags(a), await flags(b)],
    [
      [true, false],
      [true, true]
    ]
  );
  // The button that removes a token sends nothing else
  await call(b, 'PUT', 'tasks', { huggingfaceToken: null });
  assert.deepEqual(
    [await tokens(a), await tokens(b)],
    [
      ['TOKEN-MEMBER', ''],
      ['', 'TOKEN-NEW']
    ]
  );
  assert.deepEqual(JSON.parse(fs.readFileSync(config)), SETTINGS);
  const refused = await b.send('PUT', `${url}/tasks`, { json: { ...SETTINGS, concurrencyLimit: 9, minerUToken: 5 } });
  assert.equal(refused.status, 400);
  assert.deepEqual(JSON.parse(fs.readFileSync(config)), SETTINGS);

  await call(b, 'GET', 'tasks/list');
  for (const text of [...answers, app.output()]) assert.doesNotMatch(text, /KEY-|TOKEN-/);
});

test('settings that are saved while a failing split runs stay saved', async () => {
  const { b } = people;
  const json = { fileNames: [{ fileName: 'doc.md', fileId: idsA.file }], modelConfigId: idsB.model, language: 'en' };
  // Nothing that can be made into a list of labels
  app.ai.reply = () => 'null';
  const count = app.ai.requests.length;
  const release = app.ai.hold();
  const split = b.send('POST', `/api/projects/${idsA.project}/split`, { json });
  const saved = { globalPrompt: 'saved meanwhile', ownerId: b.user.id };
  try {
    await app.ai.waitFor(count + 1);
    await app.db.projects.update({ where: { id: idsA.project }, data: saved });
  } finally {
    release();
  }
  assert.equal((await split).status, 400);
  const { globalPrompt, ownerId } = await app.db.projects.findUnique({ where: { id: idsA.project } });
  assert.deepEqual({ globalPrompt, ownerId }, saved);
});

test('rows of another project are not reached through a row of the own project', async () => {
  const { b } = people;
  const url = part => `/api/projects/${idsA.project}/${part}`;
  await app.db.questions.update({ where: { id: idsA.imageQuestion }, data: { templateId: idsC.template } });
  const { text } = await b.send('GET', url(`images/${idsA.image}`));
  assert.ok(text.includes(idsA.imageQuestion) && !text.includes(secretOf(idsC)), text);

  // The person who runs the model decides what it answers
  const replies = [QUESTIONS[0], JSON.stringify([{ question: 'q', label: 'l', templateId: idsC.template }])];
  app.ai.reply = () => replies.shift();
  const json = { modelConfigId: idsB.model, number: 1, language: 'en' };
  assert.equal((await b.send('POST', url(`chunks/${idsA.chunk}/questions`), { json })).status, 200);
  assert.equal(await app.db.questions.count({ where: { projectId: idsA.project, templateId: idsC.template } }), 1);

  // Migrated chunks may have an empty file id
  await app.db.chunks.update({ where: { id: idsC.chunk }, data: { fileId: '' } });
  for (const array of [undefined, [''], [null], [idsA.file, '']])
    assert.equal((await b.send('POST', url('chunks'), { json: { array } })).status, 400, JSON.stringify(array));
});

describe('rows that already point to another project', () => {
  const url = part => `/api/projects/${idsA.project}/${part}`;
  const update = (table, id, data) => app.db[table].update({ where: { id }, data });
  /** Sends a request as B and checks that neither the answer nor the AI gets anything of C */
  async function own(method, part, json, status = 200) {
    const asked = app.ai.requests.length;
    const answer = await people.b.send(method, url(part), { json });
    assert.equal(answer.status, status, `${part}: ${answer.text}`);
    const toAi = app.ai.requests.slice(asked);
    for (const text of [answer.text, JSON.stringify(toAi)])
      assert.ok(!text.includes(secretOf(idsC)), `${method} ${part}: ${text}`);
    return { ...answer, toAi };
  }

  // Older versions could link a dataset to the same question of another project
  test('a dataset of a question of another project', async () => {
    await update('datasets', idsA.dataset, { questionId: idsC.question, chunkContent: '' });
    await update('questions', idsC.question, { answered: true });
    await app.db.datasets.delete({ where: { id: idsC.dataset } });
    const part = `datasets/${idsA.dataset}`;

    const { json } = await own('POST', `${part}/copy-to-eval`);
    assert.equal(json.evalDataset.chunkId, null);
    app.ai.reply = () => EVALUATION;
    assert.equal((await own('POST', `${part}/evaluate`, { modelConfigId: idsB.model, language: 'en' })).toAi.length, 1);
    app.ai.reply = () => '{"answer":"New","cot":"New"}';
    const optimize = { datasetId: idsA.dataset, modelConfigId: idsB.model, advice: 'x', language: 'en' };
    assert.equal((await own('POST', 'datasets/optimize', optimize)).toAi.length, 1);

    const before = await snapshot();
    await own('DELETE', `datasets?id=${idsA.dataset}`);
    assert.deepEqual(changes(before, await snapshot()), { [`Datasets ${idsA.dataset}`]: null });
  });

  test('deleting a file leaves the datasets of other projects', async () => {
    await update('datasets', idsA.dataset, { questionId: idsC.question });
    const answer = await people.c.send('POST', `/api/projects/${idsC.project}/batch-delete-files`, {
      json: { fileIds: [idsC.file], language: 'en', domainTreeAction: 'keep' }
    });
    assert.equal(answer.status, 200, answer.text);
    assert.equal(await app.db.datasets.count({ where: { id: idsC.dataset } }), 0);
    assert.equal(await app.db.datasets.count({ where: { id: idsA.dataset } }), 1);
  });

  test('a question of a chunk of another project', async () => {
    await update('questions', idsA.question, { chunkId: idsC.chunk });
    const json = { questionId: idsA.question, modelConfigId: idsB.model, rounds: 1, language: 'en' };
    for (const part of ['datasets', 'dataset-conversations'])
      assert.equal((await own('POST', part, json, 500)).toAi.length, 0);

    const tag = secretOf(idsA);
    for (const [method, part, body] of [
      ['GET', 'questions?page=1&size=10'],
      ['GET', `questions/tree?tag=${tag}`],
      ['POST', 'tags', { tagName: tag }]
    ]) {
      const { json: answer } = await own(method, part, body);
      const question = (answer.data ?? answer).find(({ id }) => id === idsA.question);
      assert.equal(question.chunk, null, part);
    }
    await update('chunks', idsC.chunk, { name: secretOf(idsC) });
    await own('POST', 'questions/export', { selectedIds: [idsA.question] });
    await own('POST', 'questions/export', {});
  });

  test('images and tests', async () => {
    await update('imageDatasets', idsA.imageDataset, { questionId: idsC.imageQuestion });
    const { json } = await own('GET', `image-datasets/${idsA.imageDataset}`);
    assert.deepEqual(json.questionData, { id: 'x', question: 'an answered one' });
    await update('imageDatasets', idsA.imageDataset, { questionId: idsA.imageQuestion });
    await update('questions', idsA.imageQuestion, { templateId: idsC.template });
    assert.equal((await own('GET', `image-datasets/${idsA.imageDataset}`)).json.questionTemplate, undefined);
    await update('questions', idsA.imageQuestion, { templateId: idsA.template });
    for (const questionId of [idsA.imageQuestion, idsC.imageQuestion]) {
      await update('imageDatasets', idsA.imageDataset, { imageId: idsC.image, questionId });
      assert.equal((await own('GET', `image-datasets/${idsA.imageDataset}`)).json.image, null);
    }

    await update('evalDatasets', idsA.evalDataset, { chunkId: idsC.chunk });
    assert.equal((await own('GET', `eval-datasets/${idsA.evalDataset}`)).json.chunks, null);
    assert.equal((await own('GET', 'eval-datasets')).json.items[0].chunks, null);
  });

  test('counts leave the other project out', async () => {
    const count = async () => {
      const { data } = (await own('GET', 'questions?page=1&size=10')).json;
      const { templates } = (await own('GET', 'questions/templates')).json;
      const { template } = (await own('GET', `questions/templates/${idsA.template}`)).json;
      const byTag = (await own('GET', `questions/tree?tag=${secretOf(idsA)}`)).json;
      const datasets = Object.fromEntries([...data, ...byTag].map(({ id, datasetCount }) => [id, datasetCount]));
      return [datasets, templates[0].usageCount, template.usageCount];
    };
    const before = await count();
    assert.deepEqual([before[0][idsA.question], before[1], before[2]], [2, 1, 1]);
    await update('datasets', idsC.dataset, { questionId: idsA.question });
    await update('datasetConversations', idsC.conversation, { questionId: idsA.question });
    await update('imageDatasets', idsC.imageDataset, { imageId: idsA.image, question: 'q' });
    await update('questions', idsC.imageQuestion, { templateId: idsA.template });
    assert.deepEqual(await count(), before);
  });

  test('GA pairs of another project on the same file', async () => {
    await update('gaPairs', idsC.gaPair, { fileId: idsA.file, pairNumber: 9 });
    const { json } = await own('GET', `files/${idsA.file}/ga-pairs`);
    assert.deepEqual(
      json.data.map(({ id }) => id),
      [idsA.gaPair]
    );
  });

  test('a conversation comes without the settings of the project', async () => {
    const { json } = await own('GET', `dataset-conversations/${idsA.conversation}`);
    assert.equal(json.project ?? json.data?.project, undefined);
  });

  test('an export of chosen datasets goes on when one is deleted on the way', async () => {
    const row = await app.db.datasets.findUnique({ where: { id: idsA.dataset } });
    const selectedIds = ['one', 'two', 'three', 'four'];
    for (const id of selectedIds) await app.db.datasets.create({ data: { ...row, id } });
    const batch = (offset, ids = selectedIds, status) =>
      own('POST', 'datasets/export', { batchSize: 1, offset, selectedIds: ids }, status);
    const seen = [];
    for (let offset = 0, more = true; more;) {
      const { json } = await batch(offset);
      seen.push(json.data.map(({ id }) => id));
      if (offset === 0) await app.db.datasets.delete({ where: { id: 'two' } });
      ({ offset, hasMore: more } = json);
    }
    assert.deepEqual(seen, [['one'], [], ['three'], ['four']]);

    // A new export names what is gone, and what never was there gives nothing at any offset
    assert.deepEqual((await batch(0, selectedIds, 404)).json.missingIds, ['two']);
    assert.deepEqual((await batch(0, [idsC.dataset], 404)).json.missingIds, [idsC.dataset]);
    assert.deepEqual((await batch(1, ['one', idsC.dataset])).json.data, []);
    await batch(1, ['one', { not: 'x' }], 400);
  });

  test('the next and the previous item stay in the project', async () => {
    // Both projects have one row each, so any neighbour is of the other project
    for (const part of [
      `datasets/${idsA.dataset}`,
      `dataset-conversations/${idsA.conversation}`,
      `eval-datasets/${idsA.evalDataset}`
    ])
      for (const type of ['prev', 'next']) assert.equal((await own('GET', `${part}?operateType=${type}`)).json, null);
  });

  test('pictures are only read from the folder of the project', async () => {
    const zipped = async () => {
      const answer = await fetch(app.baseUrl + url('image-datasets/export-zip'), {
        headers: { cookie: people.b.cookie }
      });
      assert.equal(answer.status, 200);
      const zip = new AdmZip(Buffer.from(await answer.arrayBuffer()));
      return zip.getEntries().map(entry => [entry.entryName, entry.getData()]);
    };
    assert.deepEqual(await zipped(), [['pic.png', pictureOf(idsA)]]);
    const { json } = await own('GET', `image-datasets/${idsA.imageDataset}`);
    assert.equal(json.base64, `data:image/png;base64,${pictureOf(idsA).toString('base64')}`);

    const row = await app.db.imageDatasets.findUnique({ where: { id: idsA.imageDataset } });
    const imageName = `../../${idsC.project}/images/pic.png`;
    await app.db.imageDatasets.create({ data: { ...row, id: 'bad-name', imageName } });
    assert.deepEqual(await zipped(), [['pic.png', pictureOf(idsA)]]);
    assert.equal((await own('GET', 'image-datasets/bad-name')).json.base64, null);
    assert.equal((await own('PUT', 'image-datasets/bad-name', { note: 'New' })).json.base64, null);
    const list = (await own('GET', 'image-datasets')).json.data;
    assert.equal(list.find(({ id }) => id === 'bad-name').base64, null);
  });
});

test('GA pairs are made with the default model of the person who asks', async () => {
  const { b } = people;
  const url = part => `/api/projects/${idsA.project}/${part}`;
  const generate = [
    () => b.send('POST', url(`files/${idsA.file}/ga-pairs`), { json: { appendMode: true, language: 'en' } }),
    () =>
      b.send('POST', url('batch-generateGA'), {
        json: { fileIds: [idsA.file], language: 'en', appendMode: true }
      })
  ];
  app.ai.reply = () => GA;
  // The default of older versions, and that of the owner
  await app.db.projects.update({ where: { id: idsA.project }, data: { defaultModelConfigId: idsA.model } });
  await setDefault(idsA);

  for (const model of [null, idsA.model, idsC.model, 'deleted']) {
    await setDefault(idsB, model);
    const before = await snapshot();
    const asked = app.ai.requests.length;
    for (const request of generate) {
      const { status, json } = await request();
      assert.equal(status, 400, String(model));
      assert.equal(json.error, MODEL_NOT_READY);
    }
    assert.equal(app.ai.requests.length, asked);
    assert.deepEqual(changes(before, await snapshot()), {});
  }

  await setDefault(idsB);
  for (const request of generate) {
    const asked = app.ai.requests.length;
    const { status, text } = await request();
    assert.equal(status, 200, text);
    assert.deepEqual(
      app.ai.requests.slice(asked).map(({ key }) => key),
      [keyOf(idsA, people.b)]
    );
  }
  assert.equal(await app.db.gaPairs.count({ where: { projectId: idsA.project } }), 3);
});

test('a request without the id that it needs changes nothing', async () => {
  const before = await snapshot();
  const { question, chunk, evalDataset } = idsA;
  for (const [method, part, json] of [
    ['PUT', 'questions', { question: 'New' }],
    ['PUT', 'questions', { id: '', question: 'New' }],
    ['PUT', 'questions', { id: { not: '' }, question: 'New' }],
    ['POST', 'questions', { question: 'New', label: 'l' }],
    ['POST', 'questions', { question: 'New', label: 'l', chunkId: { not: '' } }],
    ...[undefined, [], question, [{ not: '' }], [null]].map(questionIds => [
      'DELETE',
      'questions/batch-delete',
      { questionIds }
    ]),
    ['POST', 'questions/export', { selectedIds: [{ not: '' }] }],
    ['POST', 'tags', {}],
    ['POST', 'tags', { tagName: { not: '' } }],
    ['PUT', 'tags', { tags: 'x' }],
    ['PUT', 'tags', { tags: { id: { not: '' }, label: 'New' } }],
    ['DELETE', 'tags'],
    ['GET', 'distill/questions/by-tag'],
    ['DELETE', 'datasets'],
    ['PATCH', 'datasets', { answer: 'New' }],
    ['POST', 'datasets', { modelConfigId: idsB.model }],
    ['POST', 'datasets', { questionId: question }],
    ['POST', 'datasets/optimize', { modelConfigId: idsB.model, advice: 'x' }],
    ['POST', 'datasets/generate-eval-variant', { modelConfigId: idsB.model }],
    ['POST', 'datasets/batch-evaluate', {}],
    ['POST', 'autopilot', {}],
    ['POST', 'autopilot/restore', {}],
    ['POST', 'dataset-conversations', { modelConfigId: idsB.model }],
    ['PUT', `dataset-conversations/${idsA.conversation}`, { messages: 'x' }],
    ['POST', 'batch-add-manual-ga', { gaPair: PAIR }],
    ['POST', 'batch-generateGA', { language: 'en' }],
    ['PATCH', `files/${idsA.file}/ga-pairs`, { isActive: false }],
    ...[undefined, [], evalDataset, [{ not: '' }]].map(ids => ['DELETE', 'eval-datasets', { ids }]),
    ['POST', 'eval-datasets', [{ question: 'New', correctAnswer: 'New', chunkId: chunk }]],
    ['POST', 'eval-datasets', { items: [{ question: 'New', correctAnswer: 'New', chunkId: { not: '' } }] }]
  ]) {
    const { status, text } = await people.b.send(method, `/api/projects/${idsA.project}/${part}`, { json });
    assert.equal(status, 400, `${method} ${part} ${JSON.stringify(json)}: ${text}`);
  }
  assert.deepEqual(changes(before, await snapshot()), {});
});

test('a new tag and a new question for an image', async () => {
  const send = (method, part, json) => people.b.send(method, `/api/projects/${idsA.project}/${part}`, { json });
  const { json } = await send('PUT', 'tags', { tags: { label: 'New', parentId: idsA.tag } });
  assert.deepEqual([json.tags.parentId, json.tags.projectId], [idsA.tag, idsA.project]);
  const refused = await send('PUT', 'tags', { tags: { label: 'New', parentId: idsC.tag } });
  assert.equal(refused.status, 404);

  const question = { question: 'New', chunkId: '', label: '', imageId: idsA.image, imageName: '../x.png' };
  assert.equal((await send('POST', 'questions', question)).status, 200);
  const saved = await app.db.questions.findFirst({ where: { question: 'New' }, include: { chunk: true } });
  assert.deepEqual([saved.imageName, saved.label, saved.chunk.name], ['pic.png', 'image', 'Image Chunk']);
});

describe('tasks', () => {
  const url = (part, ids = idsA) => `/api/projects/${ids.project}/${part}`;
  const start = (taskType, note, more = {}) =>
    people.b.send('POST', url('tasks'), {
      json: { taskType, modelConfigId: idsB.model, language: 'en', note, ...more }
    });
  /** The row of a task once it has ended */
  async function ended({ json }) {
    await untilNoTask({ id: json.data.id, status: 0 });
    return app.db.task.findUnique({ where: { id: json.data.id } });
  }
  /** The answer of a request that starts several tasks, with only the first */
  const one = ({ json }) => ({ json: { data: json.data[0] } });
  /** Runs requests that have to be refused, and changes nothing and asks no AI */
  async function refused(requests) {
    const before = await snapshot();
    const asked = app.ai.requests.length;
    for (const [status, request] of requests) {
      const answer = await request();
      assert.equal(answer.status, status, `${request} ${answer.text}`);
    }
    assert.deepEqual(changes(before, await snapshot()), {});
    assert.equal(app.ai.requests.length, asked);
  }

  test('ids in a note, and the models, have to be of the project and the person', () => {
    const { b } = people;
    return refused([
      ...[[idsC.chunk], [idsA.chunk, idsC.chunk], idsC.chunk].flatMap(chunkIds =>
        ['question-generation', 'data-cleaning'].map(type => [404, () => start(type, { chunkIds })])
      ),
      ...[[], [''], [null], idsA.chunk, {}].map(chunkIds => [400, () => start('question-generation', { chunkIds })]),
      [404, () => start('file-processing', { fileList: [{ fileId: idsA.file }, { fileId: idsC.file }] })],
      [404, () => start('file-processing', { projectId: idsC.project, fileList: [{ fileId: idsC.file }] })],
      ...[undefined, [], [{ fileName: 'doc.md' }], [{ fileId: '' }]].map(fileList => [
        400,
        () => start('file-processing', { fileList })
      ]),
      ...[idsA.model, 'deleted', { not: '' }, undefined].flatMap(id => [
        [400, () => start('answer-generation', '', { modelConfigId: id, modelInfo: { ...model(), id: idsB.model } })],
        [
          400,
          () =>
            start('file-processing', {
              fileList: [{ fileId: idsA.file }],
              strategy: 'vision',
              visionModelConfigId: id,
              vsionModel: model()
            })
        ]
      ]),
      // These would take a detail that nobody has checked
      ...['model-evaluation', 'blind-test', 'dataset-evaluation', 'x', ['question-generation'], undefined].map(type => [
        400,
        () => start(type, {}, { detail: JSON.stringify({ evalDatasetIds: [idsC.evalDataset] }) })
      ]),
      ...[null, [], {}, { hasMinerUToken: true }, { minerUToken: 5 }].map(json => [
        400,
        () => b.send('PUT', url('tasks'), { json })
      ])
    ]);
  });

  test('PDF files are not converted by Ollama, nor by a model that sees no pictures', async () => {
    const note = { fileList: [{ fileId: idsA.file }], strategy: 'vision', domainTreeAction: 'keep' };
    for (const data of [{ providerId: 'Ollama' }, { providerId: 'openai', type: 'text' }]) {
      await app.db.modelConfig.update({ where: { id: idsB.model }, data });
      const answer = () => start('file-processing', { ...note, visionModelConfigId: idsB.model });
      await refused([[400, answer]]);
      assert.match((await answer()).json.error, /cannot convert PDF files/);
    }
  });

  test('a file task in which every file fails does not end as successful', async () => {
    const row = await app.db.uploadFiles.findUnique({ where: { id: idsA.file } });
    await app.db.uploadFiles.create({ data: { ...row, id: 'missing', fileName: 'missing.pdf', fileExt: '.pdf' } });
    const asked = app.ai.requests.length;
    const process = async (...ids) => {
      const note = { strategy: 'default', domainTreeAction: 'rebuild', fileList: ids.map(fileId => ({ fileId })) };
      const task = await ended(await start('file-processing', note));
      return [task.status, JSON.parse(task.detail)];
    };
    const [status, { stepInfo, errorList }] = await process('missing');
    assert.equal(status, 2);
    assert.match(stepInfo, /^File processing failed/);
    assert.equal(errorList.length, 1);
    assert.equal(app.ai.requests.length, asked, 'there is nothing new for the domain tree');

    app.ai.reply = () => '[{"label":"1 New"}]';
    const [mixed, detail] = await process('missing', idsA.file);
    assert.deepEqual([mixed, detail.errorList.length, detail.processedFiles], [1, 1, 1]);
  });

  test('a file task takes the project and the names from the database', async () => {
    app.ai.reply = () => '[{"label":"1 New"}]';
    const before = await snapshot();
    const asked = app.ai.requests.length;
    const fileList = [{ fileId: idsA.file, fileName: `../../${idsC.project}/files/doc.md`, projectId: idsC.project }];
    const answer = await start('file-processing', {
      projectId: idsC.project,
      fileList,
      strategy: 'default',
      domainTreeAction: 'rebuild',
      options: { projectId: idsC.project },
      vsionModel: { ...model(), apiKey: 'KEY-VISION' }
    });
    assert.equal(answer.status, 200, answer.text);
    assert.doesNotMatch(answer.text, /KEY/);
    const task = await ended(answer);
    assert.equal(task.status, 1, JSON.stringify(task));
    assert.deepEqual([JSON.parse(task.detail).errorList, task.userId], [[], people.b.user.id]);
    const changed = JSON.stringify(changes(before, await snapshot()));
    assert.ok(app.ai.requests.length > asked);
    for (const text of [changed, JSON.stringify(app.ai.requests.slice(asked))])
      assert.ok(text.includes(secretOf(idsA)) && !text.includes(idsC.project), text);
  });

  test('no answer has the key of a model', async () => {
    await openBlindTest(idsA);
    const row = await app.db.task.findUnique({ where: { id: idsA.task } });
    const vision = JSON.stringify({ strategy: 'vision', vsionModel: { ...model(), apiKey: 'KEY-VISION' } });
    const add = data => app.db.task.create({ data: { ...row, modelInfo: JSON.stringify(model()), ...data } });
    await add({ id: 'files', taskType: 'file-processing', note: vision });
    await add({ id: 'evaluation', taskType: 'model-evaluation' });
    for (const [i, modelInfo] of ['KEY', '"KEY"', '["KEY"]', '', 'null'].entries())
      await add({ id: `${i}`, modelInfo });
    for (const part of [
      'tasks/list?limit=99',
      'tasks/files',
      'tasks/0',
      'eval-tasks',
      'eval-tasks/evaluation',
      'blind-test-tasks',
      `blind-test-tasks/${idsA.task}`
    ]) {
      const { status, text } = await people.b.send('GET', url(part));
      assert.equal(status, 200, text);
      assert.doesNotMatch(text, /KEY|apiKey|endpoint/, part);
    }
    // What the list shows
    const { data } = (await people.b.send('GET', url('tasks/files'))).json;
    assert.equal(JSON.parse(data.modelInfo).modelName, 'mock');
    assert.deepEqual(JSON.parse(data.note), {
      strategy: 'vision',
      vsionModel: { modelId: 'mock', modelName: 'mock', providerId: 'openai' }
    });
  });

  test('a task can only be stopped, and only while it runs', async () => {
    const { b } = people;
    const patch = json => () => b.send('PATCH', url(`tasks/${idsA.task}`), { json });
    await refused([[400, patch({ status: 3 })]]);
    await app.db.task.update({ where: { id: idsA.task }, data: { status: 0 } });
    await refused([
      ...[0, 1, 2, '3', undefined].map(status => [400, patch({ status, detail: 'x', note: 'x' })]),
      ...['eval-tasks', 'blind-test-tasks'].map(part => [
        part === 'eval-tasks' ? 400 : 404,
        () => b.send('PUT', url(`${part}/${idsA.task}`), { json: { action: 'finish', status: 1 } })
      ])
    ]);
  });

  test('interrupting an evaluation leaves tasks that ended, and other tasks, as they are', async () => {
    const interrupt = part => () =>
      people.b.send('PUT', url(`${part}/${idsA.task}`), { json: { action: 'interrupt' } });
    const update = data => app.db.task.update({ where: { id: idsA.task }, data });
    for (const status of [1, 2, 3]) {
      await update({ taskType: 'model-evaluation', status });
      await refused([[400, interrupt('eval-tasks')]]);
      await update({ taskType: 'blind-test' });
      await refused([[400, interrupt('blind-test-tasks')]]);
    }
    await update({ taskType: 'blind-test', status: 0 });
    await refused([[404, interrupt('eval-tasks')]]);
    await update({ taskType: 'model-evaluation' });
    await refused([[404, interrupt('blind-test-tasks')]]);
  });

  test('a missing file does not show where the server keeps its files', async () => {
    const row = await app.db.uploadFiles.findUnique({ where: { id: idsA.file } });
    await app.db.uploadFiles.create({ data: { ...row, id: 'missing', fileName: 'missing.pdf', fileExt: '.pdf' } });
    const logged = app.output().length;
    const task = await ended(
      await start('file-processing', {
        fileList: [{ fileId: 'missing' }],
        strategy: 'default',
        domainTreeAction: 'keep'
      })
    );
    const folder = path.basename(app.dataDir);
    assert.match(JSON.parse(task.detail).errorList[0], /^Processing file missing\.pdf failed: /);
    assert.ok(!JSON.stringify(task).includes(folder), task.detail);
    const log = app.output().slice(logged);
    assert.ok(/Processing file missing\.pdf failed:.*ENOENT/.test(log) && log.includes(folder), log);
  });

  describe('evaluations', () => {
    const evaluate = json => () => people.b.send('POST', url('eval-tasks'), { json });

    test('only take questions of the project and own models', async () => {
      const own = { modelConfigId: idsB.model };
      const good = { models: [own], evalDatasetIds: [idsA.evalDataset] };
      await refused([[400, evaluate(good)]]); // An open question needs a judge
      await app.db.evalDatasets.update({ where: { id: idsA.evalDataset }, data: { questionType: 'true_false' } });
      await refused([
        ...[idsA.model, idsB.model, 'deleted', { not: '' }].map(id => [
          400,
          evaluate({ ...good, judgeModelConfigId: id })
        ]),
        ...[
          undefined,
          [],
          'mock',
          [{}],
          [null],
          [{ modelConfigId: { not: '' } }],
          [own, { modelConfigId: idsA.model }],
          [{ modelId: 'mock', providerId: 'openai' }]
        ].map(models => [400, evaluate({ ...good, models })]),
        ...[undefined, [], [''], idsA.evalDataset].map(ids => [400, evaluate({ ...good, evalDatasetIds: ids })]),
        [404, evaluate({ ...good, evalDatasetIds: [idsA.evalDataset, idsC.evalDataset] })]
      ]);
    });

    test('use the chosen models, also when another one has the same names', async () => {
      await addSecondModel(idsB);
      const [first, second] = [idsB.model, `${idsB.model}-2`];
      for (const id of [first, second]) {
        const row = await app.db.modelConfig.update({ where: { id }, data: { apiKey: `KEY ${id}` } });
        const twin = `${id}-twin`;
        await app.db.modelConfig.create({ data: { ...row, id: twin, apiKey: `KEY ${twin}`, status: 0 } });
      }
      for (const [chosen, judge] of [
        [first, `${second}-twin`],
        [`${first}-twin`, second]
      ]) {
        const replies = ['mock answer', '{"score":1,"reason":"fine"}'];
        app.ai.reply = () => replies.shift();
        const asked = app.ai.requests.length;
        const json = {
          models: [{ modelConfigId: chosen, modelId: 'mock', providerId: 'openai' }],
          judgeModelConfigId: judge,
          judgeModelId: 'mock-2',
          judgeProviderId: 'openai',
          evalDatasetIds: [idsA.evalDataset]
        };
        const answer = await evaluate(json)();
        assert.equal(answer.status, 200, answer.text);
        const [{ id }] = answer.json.data;
        await untilNoTask({ id, status: 0 });
        assert.deepEqual(
          app.ai.requests.slice(asked).map(({ key }) => key),
          [`KEY ${chosen}`, `KEY ${judge}`]
        );

        // What the pages show
        const { items } = (await people.b.send('GET', url('eval-tasks'))).json.data;
        const { task } = (await people.b.send('GET', url(`eval-tasks/${id}`))).json.data;
        for (const { status, modelInfo, detail } of [items.find(item => item.id === id), task]) {
          assert.deepEqual([status, detail.finalScore], [1, 100]);
          assert.deepEqual([modelInfo.modelName, modelInfo.providerName], ['mock', 'p']);
          assert.deepEqual([detail.judgeModelId, detail.judgeProviderId], ['mock-2', 'openai']);
        }
      }
    });

    test('leave results about questions of other projects out', async () => {
      const { evalResult, evalDataset, task } = idsA;
      const read = async () => (await people.b.send('GET', url(`eval-tasks/${task}`))).json.data;
      assert.equal((await read()).total, 1);
      assert.notDeepEqual((await read()).stats, {});
      await app.db.evalResults.update({ where: { id: evalResult }, data: { evalDatasetId: idsC.evalDataset } });
      const { results, total, stats } = await read();
      assert.deepEqual([results, total], [[], 0]);
      assert.ok(!JSON.stringify(stats).includes(evalDataset));
      const typed = await people.b.send('GET', url(`eval-tasks/${task}?type=open_ended`));
      assert.equal(typed.json.data.total, 0);
    });
  });

  describe('blind tests', () => {
    const part = (rest = '') => url(`blind-test-tasks/${idsA.task}${rest}`);
    const vote = person => () =>
      person.send('POST', part('/vote'), { json: { vote: 'left', questionId: idsA.evalDataset } });
    const stream = person => () => person.send('POST', part('/stream-model?model=A'));

    test('compare two different models of the person who asks', async () => {
      await addSecondModel(idsB);
      const pair = (a, b, ids = [idsA.evalDataset]) => [
        { modelA: { id: a }, modelB: { id: b }, evalDatasetIds: ids },
        json => people.b.send('POST', url('blind-test-tasks'), { json })
      ];
      const other = `${idsB.model}-2`;
      await refused(
        [
          [400, pair(idsB.model, idsB.model)],
          [400, pair(idsB.model, undefined)],
          [400, pair(idsB.model, idsA.model)],
          ...[[], [''], idsA.evalDataset].map(ids => [400, pair(idsB.model, other, ids)])
        ].map(([status, [json, create]]) => [status, () => create(json)])
      );
    });

    test('go on with the key of the person who started them, and only for that person', async () => {
      const { a, b } = people;
      await openBlindTest(idsA);
      await refused([stream(b), vote(b)].map(request => [403, request]));
      // The screens offer to go on with a test only to the person who started it
      const isMine = async person => {
        const list = await person.send('GET', url('blind-test-tasks'));
        const one = await person.send('GET', part());
        return [list.json.data.items.find(({ id }) => id === idsA.task).isMine, one.json.data.isMine];
      };
      assert.deepEqual(
        [await isMine(a), await isMine(b)],
        [
          [true, true],
          [false, false]
        ]
      );

      const asked = app.ai.requests.length;
      const answer = await stream(a)();
      assert.deepEqual([answer.status, answer.text], [200, 'mock answer']);
      assert.deepEqual(
        app.ai.requests.slice(asked).map(({ key }) => key),
        [keyOf(idsA, a)]
      );
      assert.equal((await vote(a)()).json.data.isCompleted, true);

      // Older tasks do not say who started them
      await app.db.task.update({ where: { id: idsA.task }, data: { userId: null, status: 0 } });
      assert.deepEqual(
        [await isMine(a), await isMine(b)],
        [
          [false, false],
          [false, false]
        ]
      );
      await refused([stream(a), stream(b), vote(a)].map(request => [403, request]));
    });

    test('that have ended ask the AI for nothing', async () => {
      await openBlindTest(idsA);
      for (const status of [1, 2, 3]) {
        await app.db.task.update({ where: { id: idsA.task }, data: { status } });
        await refused([[400, stream(people.a)]]);
      }
    });

    test('never use a model of someone else that a task names', async () => {
      await openBlindTest(idsA);
      const modelInfo = JSON.stringify({ modelA: { id: idsB.model }, modelB: { id: idsC.model } });
      await app.db.task.update({ where: { id: idsA.task }, data: { modelInfo } });
      await refused(['A', 'B'].map(name => [400, () => people.a.send('POST', part(`/stream-model?model=${name}`))]));
    });

    test('answers cannot be asked for by a link or by another website', async () => {
      await openBlindTest(idsA);
      const headers = { 'sec-fetch-site': 'cross-site' };
      await refused([
        [405, () => people.a.send('GET', part('/stream-model?model=A'))],
        [403, () => people.a.send('POST', part('/stream-model?model=A'), { headers })]
      ]);
    });

    test('an answer can be broken off, and asked for again', async () => {
      await openBlindTest(idsA);
      const count = app.ai.requests.length;
      const release = app.ai.hold();
      const controller = new AbortController();
      try {
        const answer = fetch(app.baseUrl + part('/stream-model?model=A'), {
          method: 'POST',
          headers: { cookie: people.a.cookie },
          signal: controller.signal
        });
        await app.ai.waitFor(count + 1);
        controller.abort();
        await assert.rejects(answer, { name: 'AbortError' });
      } finally {
        release();
      }
      assert.equal((await stream(people.a)()).text, 'mock answer');
    });

    test('do not show questions of another project that a task names', async () => {
      const { a } = people;
      await openBlindTest(idsA);
      const detail = JSON.stringify({ evalDatasetIds: [idsC.evalDataset], currentIndex: 0 });
      await app.db.task.update({ where: { id: idsA.task }, data: { detail } });
      // Skipped, like a question that was deleted
      const asked = app.ai.requests.length;
      assert.deepEqual((await stream(a)()).json, { completed: true });
      assert.equal(app.ai.requests.length, asked);
      const question = (await a.send('GET', part('/question'))).json;
      assert.deepEqual(question, { completed: true, currentIndex: 1, totalQuestions: 1 });
      assert.deepEqual((await a.send('GET', part())).json.data.evalDatasets, []);
    });
  });

  test('remember the model by its id and names only, and open after it is deleted', async () => {
    const note = { fileList: [{ fileId: idsA.file }], strategy: 'vision', domainTreeAction: 'keep' };
    const files = await ended(await start('file-processing', { ...note, visionModelConfigId: idsB.model }));
    assert.deepEqual([files.modelConfigId, files.modelInfo], [null, '{}']);
    assert.equal(JSON.parse(files.note).visionModelConfigId, idsB.model);
    assert.ok(!('vsionModel' in JSON.parse(files.note)));

    app.ai.reply = () => 'mock answer';
    const task = await ended(await start('answer-generation', ''));
    const names = { modelId: 'mock', modelName: 'mock', providerId: 'openai', providerName: 'p' };
    assert.deepEqual([task.status, task.modelConfigId, JSON.parse(task.modelInfo)], [1, idsB.model, names]);
    assert.equal((await people.b.send('DELETE', url(`model-config/${idsB.model}`))).status, 200);
    for (const part of ['tasks/list?limit=99', `tasks/${task.id}`, `tasks/${files.id}`]) {
      const answer = await people.b.send('GET', url(part));
      assert.equal(answer.status, 200, answer.text);
      if (!part.endsWith(files.id)) assert.ok(answer.text.includes(task.id) && answer.text.includes('mock'));
    }
    assert.equal((await app.db.task.findUnique({ where: { id: task.id } })).status, 1);
  });

  describe('stop at once', () => {
    let release;
    afterEach(() => release?.());
    const statusOf = async id => (await app.db.task.findUnique({ where: { id } }))?.status;
    const closed = async list => {
      for (let i = 0; i < 200 && !list().every(({ closedAt }) => closedAt); i++)
        await new Promise(r => setTimeout(r, 25));
      assert.ok(
        list().every(({ closedAt }) => closedAt),
        'every request to the AI was cancelled'
      );
    };
    /** Starts work whose requests stay without an answer, ends it, and expects that they are cancelled */
    async function ends(begin, count, end) {
      const from = app.ai.requests.length;
      const sent = () => app.ai.requests.slice(from);
      release = app.ai.hold();
      const answer = await begin();
      assert.equal(answer.status, 200, answer.text);
      const id = [answer.json.data].flat()[0].id;
      await app.ai.waitFor(from + count);
      const results = async () => [await app.db.evalResults.count(), await app.db.datasets.count()];
      const before = await results();
      const { status, text } = await end(id);
      assert.equal(status, 200, text);
      await closed(sent);
      release();
      await new Promise(resolve => setTimeout(resolve, 200));
      assert.equal(sent().length, count, 'nothing more is asked');
      if (await app.db.projects.findUnique({ where: { id: idsA.project } })) {
        assert.deepEqual(await results(), before);
        assert.equal(await statusOf(id), 3);
      }
      return id;
    }
    /** Two questions have no answer yet, and both are asked at the same time */
    const answers = () => start('answer-generation', '');
    const evaluation = () =>
      people.b.send('POST', url('eval-tasks'), {
        json: {
          models: [{ modelConfigId: idsB.model }],
          judgeModelConfigId: `${idsB.model}-2`,
          evalDatasetIds: [idsA.evalDataset]
        }
      });
    const deleteModel = id => () => people.b.send('DELETE', url(`model-config/${id}`));

    test('with the stop button', async () => {
      const id = await ends(answers, 2, id => people.b.send('PATCH', url(`tasks/${id}`), { json: { status: 3 } }));
      assert.equal((await app.db.task.findUnique({ where: { id } })).note, 'Task was interrupted');
      await addSecondModel(idsB);
      await ends(evaluation, 1, id => people.b.send('PUT', url(`eval-tasks/${id}`), { json: { action: 'interrupt' } }));
    });

    test('when the model or the judge is deleted', async () => {
      await addSecondModel(idsB);
      await ends(evaluation, 1, deleteModel(`${idsB.model}-2`));
      await ends(answers, 2, deleteModel(idsB.model));
    });

    test('when the task is deleted', async () => {
      const from = app.ai.requests.length;
      release = app.ai.hold();
      const { json } = await answers();
      await app.ai.waitFor(from + 1);
      assert.equal((await people.b.send('DELETE', url(`tasks/${json.data.id}`))).status, 200);
      await closed(() => app.ai.requests.slice(from));
    });

    test('when the project is deleted', () =>
      ends(answers, 2, () => people.a.send('DELETE', `/api/projects/${idsA.project}`)));

    for (const [event, end] of Object.entries({
      'the member is removed': () =>
        app.db.projectMembers.delete({
          where: { projectId_userId: { projectId: idsA.project, userId: idsB.user } }
        }),
      'the person is disabled': () => app.db.users.update({ where: { id: idsB.user }, data: { disabled: true } })
    }))
      test(`when ${event}, in the database only: the late answer is not saved`, async t => {
        t.after(() => app.db.users.update({ where: { id: idsB.user }, data: { disabled: false } }));
        const from = app.ai.requests.length;
        release = app.ai.hold();
        const { json } = await answers();
        await app.ai.waitFor(from + 2);
        const saved = await app.db.datasets.count();
        await end();
        release();
        await untilNoTask({ id: json.data.id, status: 0 });
        assert.equal(await statusOf(json.data.id), 3);
        assert.deepEqual([await app.db.datasets.count(), app.ai.requests.length], [saved, from + 2]);
      });

    describe('a blind test', () => {
      const part = (rest = '') => url(`blind-test-tasks/${idsA.task}${rest}`);
      const ask = (model, signal) =>
        fetch(`${app.baseUrl}${part('/stream-model')}?model=${model}`, {
          method: 'POST',
          headers: { cookie: people.a.cookie },
          signal
        });
      const stop = () => people.a.send('PUT', part(), { json: { action: 'interrupt' } });
      const ways = {
        'the stop button': stop,
        'deleting model B': () => people.a.send('DELETE', url(`model-config/${idsA.model}-2`)),
        'deleting the project': () => people.a.send('DELETE', `/api/projects/${idsA.project}`),
        'deleting the test': () => people.a.send('DELETE', part())
      };
      for (const [way, end] of Object.entries(ways))
        for (const moment of ['before', 'in the middle of'])
          test(`${way} ends both requests ${moment} the answers`, async () => {
            await openBlindTest(idsA);
            const from = app.ai.requests.length;
            const sent = () => app.ai.requests.slice(from);
            const isBefore = moment === 'before';
            const logged = app.output().length;
            release = isBefore ? app.ai.hold() : app.ai.holdMidway();
            const both = ['A', 'B'].map(model => ask(model));
            await app.ai.waitFor(from + 2);
            // The first characters have arrived
            const readers = isBefore ? [] : (await Promise.all(both)).map(({ body }) => body.getReader());
            for (const reader of readers) assert.equal((await reader.read()).done, false);
            assert.equal((await end()).status, 200);
            await closed(sent);
            // The browser gets an answer that ends, not a broken one
            if (isBefore) for (const answer of await Promise.all(both)) assert.equal(await answer.text(), '');
            for (const reader of readers) while (!(await reader.read()).done);
            assert.doesNotMatch(app.output().slice(logged), /error|failed|\n +at /i);
            assert.equal(sent().length, 2);
            assert.ok([3, undefined].includes(await statusOf(idsA.task)));
          });

      test('ends its request when the browser goes away in the middle of the answer', async () => {
        await openBlindTest(idsA);
        const from = app.ai.requests.length;
        release = app.ai.holdMidway();
        const controller = new AbortController();
        const answer = await ask('A', controller.signal);
        await answer.body.getReader().read();
        controller.abort();
        await closed(() => app.ai.requests.slice(from));
        assert.equal(await statusOf(idsA.task), 0, 'the test itself goes on');
      });

      test('takes no vote after it was stopped', async () => {
        await openBlindTest(idsA);
        await stop();
        const before = await snapshot();
        const json = { vote: 'left', questionId: idsA.evalDataset };
        assert.equal((await people.a.send('POST', part('/vote'), { json })).status, 400);
        assert.deepEqual(changes(before, await snapshot()), {});
      });
    });
  });

  test('an AI that repeats the key does not get it into tasks, results, statistics or logs', async () => {
    const key = keyOf(idsA, people.b);
    const logged = app.output().length;
    app.ai.reply = (body, used) => ({ status: 401, text: JSON.stringify({ error: { message: `Bad key ${used}` } }) });
    await openBlindTest(idsB);
    const evaluation = {
      models: [{ modelConfigId: idsB.model }],
      judgeModelConfigId: `${idsB.model}-2`,
      evalDatasetIds: [idsA.evalDataset]
    };
    const files = { fileList: [{ fileId: idsA.file }], strategy: 'default', domainTreeAction: 'rebuild' };
    const tasks = [
      await ended(await people.b.send('POST', url('eval-tasks'), { json: evaluation }).then(one)),
      await ended(await start('file-processing', files)),
      await ended(await start('question-generation', { chunkIds: [idsA.chunk] }))
    ];
    const image = { imageName: 'pic.png', count: 1, modelConfigId: idsB.model, language: 'en' };
    const direct = await people.b.send('POST', url('images/questions'), { json: image });
    assert.ok(direct.status >= 400, direct.text);
    const stream = await people.b.send('POST', url(`blind-test-tasks/${idsA.task}/stream-model?model=A`));

    let logs = [];
    for (let i = 0; i < 250 && logs.length < 4; i++) {
      await new Promise(resolve => setTimeout(resolve, 20));
      logs = await app.db.llmUsageLogs.findMany();
    }
    const results = await app.db.evalResults.findMany({ where: { taskId: tasks[0].id } });
    const log = app.output().slice(logged);
    const all = { results, stepInfo: tasks[1].detail, statistics: logs, log };
    for (const [what, value] of Object.entries(all)) assert.match(JSON.stringify(value), /Bad key \*\*\*/, what);
    for (const [what, value] of Object.entries({ ...all, tasks, direct: direct.text, stream: stream.text }))
      assert.ok(!JSON.stringify(value).includes(key), `${what} has the key`);
  });
});

test('monitoring shows only projects that a person can open, to administrators too', async () => {
  const { a, admin, c } = people;
  await addUsage(idsA);
  await addUsage(idsC);
  await app.db.projectMembers.deleteMany({ where: { projectId: idsA.project, userId: admin.user.id } });
  for (const query of ['', '?projectId=all', '?projectId='])
    for (const [person, ids] of [
      [a, idsA],
      [c, idsC],
      [admin, null]
    ]) {
      const names = ids ? [secretOf(ids)] : [];
      const { json: sums } = await person.send('GET', `/api/monitoring/summary${query}`);
      assert.deepEqual([sums.summary.totalCalls, sums.summary.totalTokens], ids ? [1, 5] : [0, 0]);
      assert.deepEqual([sums.projects.map(({ name }) => name), sums.providers], [names, names]);
      assert.deepEqual(
        sums.modelDistribution.map(({ name }) => name),
        names
      );
      const { json: logs } = await person.send('GET', `/api/monitoring/logs${query}`);
      assert.deepEqual([logs.total, logs.details.map(({ projectName }) => projectName)], [names.length, names]);
    }
  for (const part of ['logs', 'summary'])
    for (const projectId of [idsA.project, idsC.project, 'deleted'])
      assert.equal((await admin.send('GET', `/api/monitoring/${part}?projectId=${projectId}`)).status, 404);
});

test('files for LLaMA Factory are written in the folder of the project', async () => {
  const { b } = people;
  const url = part => `/api/projects/${idsA.project}/llamaFactory/${part}`;
  assert.deepEqual((await b.send('GET', url('checkConfig'))).json, { exists: false, configPath: null });
  const before = await snapshot();
  assert.equal((await b.send('POST', url('generate'), { json: { formatType: '../../x' } })).status, 200);
  assert.deepEqual(
    Object.keys(changes(before, await snapshot())).sort(),
    ['alpaca', 'dataset_info', 'multilingual-thinking', 'sharegpt'].map(name => `file ${idsA.project}/${name}.json`)
  );
  assert.equal((await b.send('GET', url('checkConfig'))).json.exists, true);
});

// Last, because it starts the app again
test('tasks that were stored with ids of another project do not reach it after a restart', async () => {
  const add = (id, taskType, note) =>
    app.db.task.create({
      data: {
        id,
        projectId: idsC.project,
        taskType,
        status: 0,
        userId: idsC.user,
        modelConfigId: idsC.model,
        modelInfo: JSON.stringify({ ...model(), projectId: idsA.project }),
        note: JSON.stringify({ projectId: idsA.project, ...note })
      }
    });
  await add('foreign', 'question-generation', { chunkIds: [idsA.chunk] });
  await add('files', 'file-processing', { fileList: [{ fileId: idsA.file, fileName: 'doc.md' }] });
  await add('questions', 'question-generation', { chunkIds: [idsC.chunk] });
  await add('answers', 'answer-generation', {});
  // Older tasks do not say who started them
  await add('nobody', 'answer-generation', {});
  await app.db.task.update({ where: { id: 'nobody' }, data: { userId: null } });
  await addSecondModel(idsC);

  const { dataDir } = app;
  await app.stop({ keep: true });
  app = await startApp({ dataDir });
  const c = await app.login('user-c');
  // The pretended AI has started again too
  await app.db.modelConfig.updateMany({ data: { endpoint: app.ai.url } });

  // First the questions, then the same with labels
  app.ai.reply = body => QUESTIONS[JSON.stringify(body).includes('What is it') ? 1 : 0];
  // A blind test of this run, in the middle of an answer
  const blind = `/api/projects/${idsC.project}/blind-test-tasks`;
  const pair = {
    modelA: { id: idsC.model },
    modelB: { id: `${idsC.model}-2` },
    evalDatasetIds: [idsC.evalDataset]
  };
  const created = await c.send('POST', blind, { json: pair });
  assert.equal(created.status, 200, created.text);
  const testId = created.json.data.id;
  const release = app.ai.holdMidway();
  const answer = c.send('POST', `${blind}/${testId}/stream-model?model=A`);
  await app.ai.waitFor(1);
  const before = await snapshot();
  await c.send('GET', `/api/projects/${idsC.project}/tasks`);
  await untilNoTask({ status: 0, id: { not: testId } });
  const after = await snapshot();
  assert.deepEqual([after[`Task ${testId}`].status, app.ai.requests[0].closedAt], [0, undefined]);
  release();
  assert.equal((await answer).text, QUESTIONS[0]);
  assert.deepEqual(
    ['foreign', 'files', 'questions', 'answers', 'nobody'].map(id => after[`Task ${id}`].status),
    [1, 2, 1, 1, 3],
    JSON.stringify([after['Task questions'], after['Task answers']])
  );
  for (const text of [JSON.stringify(changes(before, after)), JSON.stringify(app.ai.requests)])
    assert.ok(!text.includes(idsA.project), text);

  // The use of the AI is written down for the project of the task, not for the one that its model names
  const count = app.ai.requests.length;
  assert.ok(count >= 2);
  let logs = [];
  for (let i = 0; i < 250 && logs.length < count; i++) {
    await new Promise(resolve => setTimeout(resolve, 20));
    logs = await app.db.llmUsageLogs.findMany();
  }
  assert.deepEqual(
    logs.map(({ projectId }) => projectId),
    Array(count).fill(idsC.project)
  );
});

// The last test, after every upload, conversion and export above
test('nothing was written where everybody can read it', () => {
  assert.ok(publicAtFirst.length > 0);
  assert.deepEqual(publicFiles(), publicAtFirst);
  assert.equal(fs.existsSync(path.join(app.dataDir, 'public')), false);
});
