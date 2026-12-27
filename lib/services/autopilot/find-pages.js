import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { nanoid } from 'nanoid';
import { ensureDir } from '@/lib/db/base';
import { db } from '@/lib/db/index';
import { createUploadFileInfo, hasFileWithSameName } from '@/lib/db/upload-files';
import { getPageCheckPrompt } from '@/lib/llm/prompts/pageCheck';
import { getSearchQueriesPrompt } from '@/lib/llm/prompts/searchQueries';
import { MAX_FAILURES_IN_A_ROW } from '@/lib/services/autopilot/from-files';
import { askForJson } from '@/lib/services/autopilot/review';
import { makeReader, MIN_LETTERS, searchSearxng, searchWikipedia } from '@/lib/services/autopilot/web-search';
import { assertActive, currentSignal, TaskStoppedError } from '@/lib/services/task-context';
import { publicReason } from '@/lib/services/tasks/public-reason';
import { projectFile } from '@/lib/util/project-file';
import { isOnSites } from '@/lib/util/web-sites';

const MAX_QUERIES = 5;
/** How much of a page tells what it is about */
const SAMPLE_LETTERS = 3000;
/** A name can have 255 bytes on most systems, and gets an ending. A letter has up to 4 */
const MAX_NAME_LETTERS = 55;

/** "pt" for "pt-BR". It becomes a part of an address, so it can be nothing else */
const languageCode = language =>
  String(language)
    .toLowerCase()
    .match(/^([a-z]{2,3})([-_][a-z]+)*$/)?.[1];
const isQuery = query => typeof query?.text === 'string' && query.text.trim() && languageCode(query.language);

async function askQueries({ projectId, model, language }, topic) {
  const prompt = await getSearchQueriesPrompt(language, { topic }, projectId);
  const { queries } = await askForJson(
    model,
    prompt,
    json => Array.isArray(json?.queries) && json.queries.length > 0 && json.queries.every(isQuery)
  );
  return queries
    .slice(0, MAX_QUERIES)
    .map(({ text, language }) => ({ text: text.trim(), language: languageCode(language) }));
}

/** Pages that the project does not have yet. The first ones come from every query */
async function search(projectId, web) {
  const signal = currentSignal();
  const found = [];
  for (const query of web.queries) {
    try {
      found.push(
        await (web.source === 'searxng'
          ? searchSearxng(process.env.SEARXNG_URL, query, web.sites, signal)
          : searchWikipedia(query, signal))
      );
    } catch (error) {
      await assertActive();
      console.error(`Autopilot could not search with ${web.source}:`, String(error));
      web.searchError = await publicReason(error);
    }
  }
  const longest = Math.max(0, ...found.map(({ length }) => length));
  const mixed = Array.from({ length: longest }, (_, i) => found.map(list => list[i])).flat();
  const known = await db.uploadFiles.findMany({
    where: { projectId, sourceUrl: { not: '' } },
    select: { sourceUrl: true }
  });
  const old = new Set(known.map(({ sourceUrl }) => sourceUrl));
  return [...new Set(mixed)].filter(url => url && !old.has(url) && isOnSites(url, web.sites));
}

async function savePage(projectId, id, { url, title, content, md5 }) {
  const plain = title.replace(/[\\/:*?"<>|\p{C}]+/gu, ' ').replace(/\s+/g, ' ');
  const stem =
    Array.from(plain)
      .slice(0, MAX_NAME_LETTERS)
      .join('')
      .replace(/^[. ]+|[. ]+$/g, '') || new URL(url).hostname;
  let fileName = `${stem}.md`;
  for (let i = 2; await hasFileWithSameName(projectId, fileName); i++) fileName = `${stem} (${i}).md`;
  const filePath = await projectFile(projectId, 'files', fileName);
  const folder = path.dirname(filePath);
  await ensureDir(folder);
  await fs.writeFile(filePath, content);
  const file = { id, projectId, fileName, fileExt: '.md', path: folder, md5, sourceUrl: url };
  await createUploadFileInfo({ ...file, size: Buffer.byteLength(content) });
}

/**
 * Finds pages about a topic on the web, and keeps them as files of the project. Goes on where it was after a restart.
 * @param {object} options
 * @param {object} options.task the row, with its model
 * @param {object} options.state the detail of the task. Gets the ids of the files in fileIds. Its web is { topic,
 *   maxPages, sites }, and gets { queries, source, searchError, crawlError, pages, next, checked, offTopic, unreadable, failed, isDone }
 * @param {() => Promise<any>} options.save
 * @param {{ isReached: boolean }} options.limit
 */
export async function findPages({ task, state, save, limit }) {
  const { projectId, model, language } = task;
  const { web } = state;
  if (web.isDone) return;
  const enter = step => {
    state.step = step;
    return save();
  };
  const countFound = () => db.uploadFiles.count({ where: { projectId, id: { in: state.fileIds } } });

  await enter('search');
  web.queries ??= await askQueries(task, web.topic);

  const read = makeReader(currentSignal(), async error => {
    await assertActive();
    web.crawlError = await publicReason(error);
  });
  let failuresInARow = 0;
  /** Looks at one page. What goes wrong with it is only counted */
  const tryPage = async address => {
    let page;
    try {
      page = await read(address);
    } catch (error) {
      await assertActive();
      console.error('Autopilot could not read a page:', String(error));
    }
    if (!page || page.text.length < MIN_LETTERS) return web.unreadable++;
    const { url, title, text } = page;
    // A redirect can lead anywhere
    if (!isOnSites(url, web.sites)) return web.offTopic++;
    const content = !title || text.startsWith('# ') ? text : `# ${title}\n\n${text}`;
    const md5 = createHash('md5').update(content).digest('hex');
    // The same page can have several addresses
    if (await db.uploadFiles.count({ where: { projectId, OR: [{ sourceUrl: url }, { md5 }] } })) return;

    web.checked++;
    let isRelevant;
    try {
      const texts = { topic: web.topic, title, text: text.slice(0, SAMPLE_LETTERS) };
      const prompt = await getPageCheckPrompt(language, texts, projectId);
      ({ relevant: isRelevant } = await askForJson(model, prompt, json => typeof json?.relevant === 'boolean'));
      failuresInARow = 0;
    } catch (error) {
      if (error instanceof TaskStoppedError || limit.isReached) throw error;
      await assertActive();
      console.error('Autopilot could not check a page:', String(error));
      if (++failuresInARow >= MAX_FAILURES_IN_A_ROW) throw error;
      return web.failed++;
    }
    if (!isRelevant) return web.offTopic++;
    await assertActive();
    const id = nanoid();
    // Before the file, so that a restart in between knows that it belongs to this run
    state.fileIds.push(id);
    await save();
    await savePage(projectId, id, { url, title, content, md5 });
  };

  // Wikipedia helps when the other one finds nothing that can be used
  const sources = [process.env.SEARXNG_URL && 'searxng', isOnSites('https://wikipedia.org', web.sites) && 'wikipedia'];
  const usable = sources.filter(Boolean);
  let found = await countFound();
  for (const source of usable.slice(Math.max(0, usable.indexOf(web.source)))) {
    if (web.source !== source || !web.pages) {
      web.source = source;
      await enter('search');
      Object.assign(web, { pages: await search(projectId, web), next: 0, checked: 0 });
    }
    await enter('read');
    // Each page costs a request, so those that do not fit have a limit too
    while (web.next < web.pages.length && found < web.maxPages && web.checked < 2 * web.maxPages) {
      await assertActive();
      try {
        await tryPage(web.pages[web.next]);
      } catch (error) {
        if (error instanceof TaskStoppedError || !limit.isReached) throw error;
        break;
      }
      web.next++;
      found = await countFound();
      await save();
    }
    if (found > 0 || limit.isReached) break;
  }
  if (found === 0) {
    const { offTopic, unreadable, searchError } = web;
    const reason = searchError ? `. ${searchError}` : '';
    throw new Error(
      `No new page about this topic could be used (${offTopic} about something else, ${unreadable} unreadable)${reason}`
    );
  }
  web.isDone = true;
  delete web.pages;
}
