// What the tests know about app/api. It is read from the source, so that no new handler can be missed.
import fs from 'node:fs';
import path from 'node:path';

const apiRoot = path.resolve(import.meta.dirname, '../app/api');
const METHODS = 'GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS';

/** The first argument of withAuth( as a value; it must be a plain object without variables */
function readOptions(text) {
  const start = text.indexOf('{', text.indexOf('withAuth('));
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '{') depth++;
    if (text[i] === '}' && --depth === 0) return new Function(`return ${text.slice(start, i + 1)}`)();
  }
}

/** @returns {{ method: string, text: string, options: object|null }[]} options is null when withAuth is missing */
export function handlersIn(source) {
  const starts = [...source.matchAll(/^export\s/gm)].map(match => match.index);
  return starts.flatMap((start, i) => {
    const text = source.slice(start, starts[i + 1]);
    const [, , method] =
      text.match(new RegExp(`^export\\s+(async\\s+)?(?:function|const|let|var)\\s+(${METHODS})\\b`)) ?? [];
    if (!method) return [];
    const isWrapped = text.startsWith(`export const ${method} = withAuth(`);
    return [{ method, text, options: isWrapped ? readOptions(text) : null }];
  });
}

/** Every route file as { route: 'projects/[projectId]/chunks', source, handlers } */
export const routes = fs
  .readdirSync(apiRoot, { recursive: true })
  .filter(file => path.basename(file) === 'route.js')
  .map(file => {
    const source = fs.readFileSync(path.join(apiRoot, file), 'utf8');
    return { route: path.dirname(file).replaceAll('\\', '/'), source, handlers: handlersIn(source) };
  })
  .sort((a, b) => (a.route < b.route ? -1 : 1));
