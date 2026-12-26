import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const languages = ['en', 'it', 'pt-BR', 'th', 'tr', 'zh-CN'];
const read = language => JSON.parse(fs.readFileSync(path.resolve('locales', language, 'translation.json'), 'utf8'));

test('every language has every text about accounts', () => {
  const keys = Object.keys(read('en').auth).sort();
  assert.ok(keys.length > 0);
  for (const language of languages) {
    const { auth: texts, common } = read(language);
    assert.ok(common.itemsGone?.trim(), `${language} itemsGone`);
    assert.deepEqual(Object.keys(texts).sort(), keys, language);
    for (const key of keys) assert.ok(texts[key].trim(), `${language} ${key}`);
  }

  const files = ['app/login', 'app/setup', 'components/auth'].flatMap(folder =>
    fs.readdirSync(path.resolve(folder)).map(file => fs.readFileSync(path.resolve(folder, file), 'utf8'))
  );
  const used = new Set(files.flatMap(source => [...source.matchAll(/['"]auth\.(\w+)['"]/g)].map(match => match[1])));
  assert.deepEqual([...used].sort(), keys);
});

test('every language has every text about keys and models', () => {
  const { settings, models } = read('en');
  for (const language of languages) {
    const texts = read(language);
    for (const key of Object.keys(settings).filter(name => name.startsWith('secret')))
      assert.ok(texts.settings[key]?.trim(), `${language} ${key}`);
    assert.ok(texts.settings.secretRemoveConfirm.includes('{{name}}'), language);
    for (const key of ['notReady', 'keyNeedsSavedEndpoint'])
      assert.ok(models[key] && texts.models[key]?.trim(), `${language} ${key}`);
  }
});
