import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const languages = ['en', 'it', 'pt-BR', 'th', 'tr', 'zh-CN'];
const read = language => JSON.parse(fs.readFileSync(path.resolve('locales', language, 'translation.json'), 'utf8'));

test('every language has every text about accounts', () => {
  const folders = {
    auth: ['app/login', 'app/setup', 'components/auth'],
    sharing: ['components/home'],
    users: ['app/admin/users']
  };
  for (const [section, names] of Object.entries(folders)) {
    const keys = Object.keys(read('en')[section]).sort();
    assert.ok(keys.length > 0);
    for (const language of languages) {
      const { [section]: texts, common } = read(language);
      assert.ok(common.itemsGone?.trim(), `${language} itemsGone`);
      assert.deepEqual(Object.keys(texts).sort(), keys, language);
      for (const key of keys) {
        assert.ok(texts[key].trim(), `${language} ${key}`);
        const fields = text => (text.match(/\{\{\w+\}\}/g) ?? []).sort();
        assert.deepEqual(fields(texts[key]), fields(read('en')[section][key]), `${language} ${key}`);
      }
    }

    const files = names.flatMap(folder =>
      fs.readdirSync(path.resolve(folder)).map(file => fs.readFileSync(path.resolve(folder, file), 'utf8'))
    );
    const pattern = new RegExp(`['"]${section}\\.(\\w+)['"]`, 'g');
    const used = new Set(files.flatMap(source => [...source.matchAll(pattern)].map(match => match[1])));
    assert.deepEqual([...used].sort(), keys);
  }
});

test('every language has every text of the distillation screens', () => {
  const files = ['components/distill', 'app/projects/[projectId]/distill'].flatMap(folder =>
    fs.readdirSync(path.resolve(folder)).map(file => fs.readFileSync(path.resolve(folder, file), 'utf8'))
  );
  const used = new Set(files.flatMap(source => [...source.matchAll(/\bt\(\s*'([\w.]+)'/g)].map(match => match[1])));
  assert.ok(used.size > 50);
  for (const language of languages) {
    const texts = read(language);
    const missing = [...used].filter(key => !key.split('.').reduce((part, name) => part?.[name], texts));
    assert.deepEqual(missing, [], language);
  }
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

test('every language has the texts of a blind test and of the "not found" page', () => {
  for (const language of languages) {
    const { blindTest, common, projects } = read(language);
    for (const key of ['winner', 'viewOnly', 'stoppedHint', 'answerFailed', 'answersIncomplete', 'askAgain'])
      assert.ok(blindTest[key]?.trim(), `${language} ${key}`);
    for (const key of ['pageNotFound', 'pageNotFoundText']) assert.ok(common[key]?.trim(), `${language} ${key}`);
    assert.ok(projects.backToHome?.trim(), language);
  }
});
