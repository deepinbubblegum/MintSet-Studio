// Lets node:test load the app's source: resolves "@/..." and imports without a file extension.
// Needs Node 22.15+ (module.registerHooks).
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');

registerHooks({
  resolve(specifier, context, nextResolve) {
    // Next has no exports map, so plain Node needs the extension that webpack adds
    if (specifier === 'next/server') return nextResolve('next/server.js', context);
    let file;
    if (specifier.startsWith('@/')) file = path.join(root, specifier.slice(2));
    else if (
      /^\.\.?\//.test(specifier) &&
      context.parentURL?.startsWith('file:') &&
      !context.parentURL.includes('node_modules')
    )
      file = fileURLToPath(new URL(specifier, context.parentURL));

    const match =
      file &&
      ['', '.js', '/index.js'].map(end => file + end).find(f => fs.statSync(f, { throwIfNoEntry: false })?.isFile());
    if (!match) return nextResolve(specifier, context);
    // A few older files are CommonJS, which webpack recognizes
    const isOld = () => /^module\.exports = /m.test(fs.readFileSync(match, 'utf8'));
    const format = match.endsWith('.js') ? (isOld() ? 'commonjs' : 'module') : undefined;
    return { url: pathToFileURL(match).href, format, shortCircuit: true };
  }
});
