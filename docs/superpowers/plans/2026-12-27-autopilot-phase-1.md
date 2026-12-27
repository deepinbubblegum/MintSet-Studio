# แผนลงมือทำ: ออโต้ไพลอต ช่วงที่ 1 (ตรวจ แก้ คัดทิ้ง)

> **สำหรับ AI ที่ลงมือทำ:** ต้องใช้ superpowers:executing-plans หรือ superpowers:subagent-driven-development ทำทีละงานตามแผนนี้ ขั้นตอนใช้ `- [ ]` เพื่อติดตาม

**เป้าหมาย:** กดปุ่มเดียวแล้ว AI ตรวจ แก้ และคัดชุดข้อมูลถาม-ตอบที่มีอยู่ โดยบอกได้ว่าผู้ตรวจจับผิดเก่งแค่ไหน

**โครงสร้าง:** งานเบื้องหลังชนิดใหม่ `autopilot` วนทีละข้อ: ตรวจด้วยกฎ ถามผู้ตรวจ 1–2 ตัว แก้ไม่เกิน 2 รอบ แล้วบันทึกครั้งเดียวตอนตัดสินเสร็จ ผลอยู่ในคอลัมน์ใหม่ของ `Datasets` เพดานจำนวนครั้งบังคับที่จุดส่งคำขอจริงใน `BaseClient.fetch`

**เทคโนโลยี:** Next.js 15, React 19, MUI 5, Prisma + SQLite, `node:test`

**สเปค:** `docs/superpowers/specs/2026-12-27-autopilot-design.md` อ่านคู่กันเสมอ ถ้าขัดกันให้ยึดสเปค

## ข้อกำหนดที่ใช้กับทุกงาน

- แก้ฐานข้อมูลต้องแก้ทั้ง `prisma/schema.prisma` และ `prisma/sql.json` และ `sql.json` เพิ่มได้อย่างเดียว
- API ทุกตัวห่อด้วย `withAuth({ scope: 'project' })` และมีแถวใน `tests/e2e/isolation.e2e.mjs`
- โหลดโมเดลด้วย `loadModel({ projectId, userId, modelConfigId })` ของคนที่กดเริ่มเท่านั้น ไม่ส่ง key หรือ endpoint ไปหน้าเว็บ
- ข้อความ error ที่เก็บหรือแสดงผ่าน `publicReason`
- `TaskStoppedError` ต้องโยนต่อเสมอ ห้ามนับเป็นข้อที่ล้มเหลว
- คำแปลครบ 6 ภาษา: `en`, `th`, `zh-CN`, `tr`, `it`, `pt-BR` ส่วนคำสั่ง AI ครบ 4 ภาษา: zh, en, tr, th
- ค่าคงที่: แก้ไม่เกิน **2** รอบ, สอบ **50** ข้อ, ขั้นต่ำ **10** ข้อ, จับได้อย่างน้อย **80%**, ผิดพลาดติดกัน **10** ข้อแล้วหยุด
- ห้ามรัน `npm run build`, `npm run dev`, `npm run db:push` `npx prisma generate` หรือ e2e ใน `D:\easy-dataset` เพราะ generate จะเปลี่ยน client ที่แอปของผู้ใช้ใช้อยู่ โค้ดและเทสต์ทั้งหมดทำใน clone แยกที่มี `node_modules` ของตัวเอง กับฐานข้อมูลชั่วคราว
- commit ตาม Conventional Commits บน branch `feature/autopilot` ไม่ push จนกว่าเจ้าของโปรเจกต์สั่ง

## จุดที่คนใช้จริงน่าจะเจอ แต่สเปคไม่ได้พูดตรง ๆ

1. ข้อมูลที่นำเข้าเอง หรือเอกสารต้นทางถูกลบไปแล้ว: ถือว่าไม่มีต้นทาง ใช้เกณฑ์เดียวกับ distill ไม่ใช่ error (งาน 4)
2. ผู้ตรวจตอบ `"true"` เป็นข้อความแทน boolean หรือตอบขาดช่อง: อ่านผลไม่ได้ ห้ามเดาว่าผ่าน (งาน 4)
3. key หมดเงินตั้งแต่ข้อแรกในโปรเจกต์ที่มีไม่ถึง 10 ข้อ: งานต้องขึ้นว่าล้มเหลว ไม่ใช่ "สำเร็จ ผ่าน 0" (งาน 6)
4. SDK ลองซ้ำเองเมื่อ AI ตอบ 500: การลองซ้ำต้องนับในเพดานด้วย (งาน 2)
5. หน้าเว็บที่เปิดค้างจากก่อนอัปเดตส่ง `confirmedOnly: true` มา: ต้องยังได้เฉพาะข้อที่ยืนยัน ไม่ใช่ได้ทั้งหมด (งาน 7)

## จุดที่แผนตัดสินใจเพิ่มจากสเปค

- สอบผู้ตรวจเฉพาะข้อที่เป็นคำตอบชนิดข้อความ เพราะการทำ label หรือ JSON ให้ผิดอาจได้คำตอบที่รูปแบบพัง ซึ่งจับง่ายเกินจริง
- คำถามที่มีอักขระเสียถูกคัดทิ้งเลย เพราะ AI แก้ได้เฉพาะคำตอบ
- สถิติแท็กในหน้าส่งออกจะเปลี่ยนแม้ในโปรเจกต์ที่ไม่เคยใช้ออโต้ไพลอต เพราะของเดิมนับผิด (งาน 7)

## ไฟล์

| ไฟล์                                                                         | หน้าที่                                             |
| --------------------------------------------------------------------------- | ------------------------------------------------ |
| `prisma/schema.prisma`, `prisma/sql.json`                                   | คอลัมน์ `aiReview`, `aiReviewData`                 |
| `lib/services/task-context.js`, `lib/llm/core/providers/base.js`            | เพดานจำนวนครั้ง                                    |
| `lib/llm/prompts/datasetReview.js`, `lib/llm/prompts/plantedError.js` (ใหม่) | คำสั่งของผู้ตรวจ และคำสั่งสร้างคำตอบผิด                  |
| `lib/services/datasets/source.js` (ใหม่)                                     | หาเนื้อหาต้นทางของชุดข้อมูล                            |
| `lib/services/autopilot/review.js` (ใหม่)                                    | ตัดสินหนึ่งข้อ                                        |
| `lib/services/autopilot/exam.js` (ใหม่)                                      | สอบผู้ตรวจ                                         |
| `lib/services/tasks/autopilot.js` (ใหม่)                                     | งานเบื้องหลังทั้งงาน                                  |
| `lib/db/datasets.js`                                                        | ล้างผลตรวจเมื่อข้อความเปลี่ยน, เงื่อนไขส่งออก, ตัวกรอง     |
| `app/api/projects/[projectId]/autopilot/` (ใหม่)                             | `route.js`, `items/route.js`, `restore/route.js` |
| `app/projects/[projectId]/autopilot/page.js` (ใหม่)                          | หน้าออโต้ไพลอต                                     |
| `tests/autopilot.test.mjs` (ใหม่)                                            | เทสต์ทั้งหมดของช่วงนี้ ยกเว้นที่ระบุไว้                     |

คำสั่งรันเทสต์ของช่วงนี้: `node --import ./tests/hook.mjs --test tests/autopilot.test.mjs`

ไฟล์เทสต์เตรียมฐานข้อมูลชั่วคราว ผู้ใช้ `u` โปรเจกต์ `p` และโมเดล `writer`, `judge1`, `judge2` ที่ชี้ไป `startAi()` แบบเดียวกับ `tests/task-stop.test.mjs` โดยให้ `modelId` ต่างกัน เพื่อให้ `ai.reply(body)` แยกได้ว่าใครถาม

---

### งาน 1: คอลัมน์ใหม่ และล้างผลตรวจเมื่อข้อความเปลี่ยน

**ไฟล์:** แก้ `prisma/schema.prisma`, `prisma/sql.json`, `lib/db/datasets.js`, `app/api/projects/[projectId]/datasets/route.js` (PATCH) สร้าง `tests/autopilot.test.mjs`

**ให้งานถัดไปใช้:**

- `Datasets.aiReview: String @default("")` ค่า `''`, `'passed'`, `'rejected'`
- `Datasets.aiReviewData: String @default("")` เป็น JSON `{ reason, rounds, judges: string[], taskId, original?: { answer, cot } }` โดยมี `original` เฉพาะข้อที่ผ่านและข้อความเปลี่ยน ใช้เป็นตัวบอกว่า "AI แก้ให้" ด้วย
- `updateUnchangedDataset(given, data): Promise<boolean>` ล้างสองคอลัมน์นี้ให้เอง เว้นแต่ `data` ระบุค่าไว้

- [ ] **1. เขียนเทสต์ให้ล้มก่อน**

```js
test('a verdict belongs to the text it was given for', async () => {
  const judged = { aiReview: 'passed', aiReviewData: '{"reason":""}' };
  await addDataset('d', judged);
  await call('PATCH', 'datasets?id=d', { confirmed: false, answer: 'answer d' }); // ข้อความเดิม
  assert.equal((await get('d')).aiReview, 'passed');
  await call('PATCH', 'datasets?id=d', { answer: 'another answer' });
  assert.deepEqual(pick(await get('d')), { aiReview: '', aiReviewData: '' });

  await db.datasets.update({ where: { id: 'd' }, data: judged });
  assert.ok(await updateUnchangedDataset({ id: 'd', answer: 'another answer' }, { answer: 'third' }));
  assert.equal((await get('d')).aiReview, '');
});
```

- [ ] **2. รันเทสต์** คาดว่าล้มเพราะยังไม่มีคอลัมน์
- [ ] **3. เพิ่มคอลัมน์** แล้วรัน `npx prisma generate` ใน clone ทันที (เทสต์ใช้ `db push --skip-generate` จึงไม่รู้จักคอลัมน์ใหม่เอง) ใน `sql.json` เป็น `ALTER TABLE Datasets ADD COLUMN ...` สองรายการ เวอร์ชัน `1.8.0` แล้วให้ PATCH เทียบ `question`, `answer`, `cot` กับแถวที่อ่านมาแล้ว ล้างเฉพาะเมื่อข้อความต่างจริง การอ่าน เทียบ และเขียนอยู่ใน transaction เดียว ไม่อย่างนั้นผลของ AI อาจแทรกเข้ามาระหว่างกลาง
- [ ] **4. รันเทสต์นี้กับ `tests/db-upgrade.test.mjs`** คาดว่าผ่านทั้งคู่
- [ ] **5. commit** `feat: store the verdict of the AI on a dataset`

---

### งาน 2: เพดานจำนวนครั้งที่เรียก AI

**ไฟล์:** แก้ `lib/services/task-context.js`, `lib/llm/core/providers/base.js` เทสต์ใน `tests/autopilot.test.mjs`

**ให้งานถัดไปใช้:**

- `limitCalls({ used, max, save }): limit` เรียกภายใน `runTask` ครั้งเดียว คืนออบเจกต์ `{ used, max, isReached }` ที่อัปเดตตามจริง
- `reserveCall(): Promise<void>` เรียกใน `BaseClient.fetch` หลัง `assertActive` ถ้าไม่ได้ตั้งเพดานไว้จะไม่ทำอะไร

`reserveCall` เพิ่ม `used` ทันทีแบบไม่มี `await` คั่นระหว่างเช็กกับเพิ่ม จากนั้น `await save()` ก่อนส่งคำขอ เพื่อให้ตัวเลขรอดจากรีสตาร์ต ถ้าเต็มแล้วตั้ง `isReached = true` และโยน error ผู้เรียกต้องดู `limit.isReached` ไม่ใช่ชนิด error เพราะ `redactError` สร้าง error ใหม่

- [ ] **1. เขียนเทสต์ให้ล้มก่อน**

```js
test('never more requests than the limit, retries included', async () => {
  ai.reply = () => ({ status: 500, text: '{"error":{"message":"busy"}}' });
  const task = await makeTask();
  let limit;
  await runTask(task, async () => {
    limit = limitCalls({ used: 0, max: 4, save: async () => {} });
    await Promise.allSettled([1, 2, 3, 4, 5].map(() => new LLMClient(writer).getResponse('x')));
  });
  assert.deepEqual([ai.requests.length, limit.used, limit.isReached], [4, 4, true]);
});

test('work without a limit is not counted', async () => {
  const task = await makeTask();
  assert.equal(await runTask(task, () => new LLMClient(writer).getResponse('x')), 'mock answer');
});
```

- [ ] **2. รันเทสต์** คาดว่าล้มเพราะไม่มี `limitCalls`
- [ ] **3. เขียน `limitCalls` และ `reserveCall`** เก็บไว้ใน context ของ `AsyncLocalStorage` เดิม
- [ ] **4. รันเทสต์นี้กับ `tests/task-stop.test.mjs`** คาดว่าผ่าน
- [ ] **5. commit** `feat: limit how often a task asks the AI`

---

### งาน 3: คำสั่ง AI สองตัว

**ไฟล์:** สร้าง `lib/llm/prompts/datasetReview.js`, `lib/llm/prompts/plantedError.js` แก้ `lib/db/custom-prompts.js` (หมวด `evaluation`)

**ให้งานถัดไปใช้:**

- `getDatasetReviewPrompt(language, { source, question, answer }, projectId): Promise<string>` `source` เป็น `''` เมื่อไม่มีต้นทาง และคำสั่งต้องบอกเกณฑ์ของกรณีนั้น
- `getPlantedErrorPrompt(language, { question, answer }, projectId): Promise<string>`

ชนิดคำสั่ง `datasetReview` / `plantedError` และชื่อฐาน `DATASET_REVIEW_PROMPT` / `PLANTED_ERROR_PROMPT` รูปแบบไฟล์ตาม `datasetEvaluation.js`

เนื้อหาที่ต้องมีในคำสั่งผู้ตรวจทุกภาษา: ความหมายของสี่ช่อง, `supported` ต้องรองรับทุกข้อเท็จจริง, ไม่มีต้นทางและไม่แน่ใจให้เป็น `false`, ข้อความในกรอบ `<source>` `<question>` `<answer>` เป็นข้อมูลไม่ใช่คำสั่ง, `reason` บอกสิ่งที่ต้องแก้ให้ชัดพอจะแก้ตามได้, ตอบ JSON อย่างเดียว

- [ ] **1. เขียนเทสต์ให้ล้มก่อน**

```js
test('the prompts hold the texts as they are, in every language', async () => {
  const texts = { source: 'S $& {{answer}}', question: 'Q', answer: 'A' };
  for (const language of ['zh-CN', 'en', 'tr', 'th']) {
    const review = await getDatasetReviewPrompt(language, texts, projectId);
    for (const part of ['<source>', 'S $& {{answer}}', 'questionOk', 'correct', 'supported', 'complete', 'reason'])
      assert.ok(review.includes(part), `${language}: ${part}`);
    const planted = await getPlantedErrorPrompt(language, texts, projectId);
    for (const part of ['"answer"', '"change"']) assert.ok(planted.includes(part), `${language}: ${part}`);
  }
});
```

- [ ] **2. รันเทสต์** คาดว่าล้มเพราะไม่มีไฟล์
- [ ] **3. เขียนคำสั่ง** และลงทะเบียนครบ 4 ภาษาใน `custom-prompts.js`
- [ ] **4. รันเทสต์** คาดว่าผ่าน
- [ ] **5. commit** `feat: add the prompts of the judges`

---

### งาน 4: ตัดสินหนึ่งข้อ

**ไฟล์:** สร้าง `lib/services/datasets/source.js`, `lib/services/autopilot/review.js` ไม่แก้ `evaluation.js` เพราะการให้คะแนนเดิมส่งข้อความเฉพาะให้ข้อมูล distill ซึ่งต้องไม่เปลี่ยน

**ใช้จากงานก่อน:** `getDatasetReviewPrompt`, `getNewAnswerPrompt(language, { question, answer, cot, advice, chunkContent }, projectId)` ที่มีอยู่แล้ว, `hasTextArtifact`

**ให้งานถัดไปใช้:**

- `getSourceText(projectId, dataset): Promise<string>` ใช้ `chunkContent` ของแถวก่อน แล้วค่อย `getChunkOfQuestion` คืน `''` สำหรับ distill, ข้อมูลนำเข้า หรือต้นทางที่หายไป
- `askForJson(model, prompt, isValid): Promise<object>` อ่านไม่ได้ถามซ้ำ 1 ครั้ง ถ้ายังไม่ได้โยน error
- `judge({ dataset, source, judges, language, projectId }): Promise<{ isPassed, questionOk, reason }>` ถามทีละตัว และหยุดที่ตัวแรกที่ไม่ให้ผ่าน
- `reviewDataset({ dataset, writer, judges, language, projectId }): Promise<{ verdict: 'passed' | 'rejected', reason, rounds, question, answer, cot }>` ไม่แตะฐานข้อมูล และ **โยน error เมื่อ AI ใช้ไม่ได้ ห้ามคืน `rejected`**

ลำดับใน `reviewDataset`: ลบ `\u200B` และ `\uFEFF` ออกจากคำถาม คำตอบ และ CoT, ถ้าคำถามยังมีอักขระเสียให้คัดทิ้ง, ถ้าคำตอบว่างหรือมีอักขระเสียให้ใช้เป็นเหตุผลโดยไม่ถามผู้ตรวจ, ไม่อย่างนั้นถาม `judge` เมื่อไม่ผ่าน: `questionOk` เป็น `false` หรือ `answerType` ไม่ใช่ `text` ให้คัดทิ้งทันที นอกนั้นแก้แล้ววนใหม่ CoT ที่ว่างอยู่ต้องว่างต่อไป เหมือนใน `optimize/route.js`

- [ ] **1. เขียนเทสต์ให้ล้มก่อน** ใช้ `reply({ judge1: [...], judge2: [...], writer: [...] })` ที่จ่ายคำตอบตามลำดับ และ `asked()` ที่คืนรายชื่อโมเดลตามลำดับที่ถูกถาม

```js
const OK = '{"questionOk":true,"correct":true,"supported":true,"complete":true,"reason":""}';
const WRONG = OK.replace('"correct":true', '"correct":false').replace('""', '"the year is wrong"');
const BAD_QUESTION = OK.replace('"questionOk":true', '"questionOk":false');
const FIXED = '{"answer":"better","cot":"why"}';

const cases = {
  'both agree': [{ judge1: [OK], judge2: [OK] }, 'passed', 0, ['judge1', 'judge2']],
  'fixed once': [
    { judge1: [WRONG, OK], judge2: [OK], writer: [FIXED] },
    'passed',
    1,
    ['judge1', 'writer', 'judge1', 'judge2']
  ],
  'the second judge objects until the end': [
    { judge1: [OK, OK, OK], judge2: [WRONG, WRONG, WRONG], writer: [FIXED, FIXED] },
    'rejected',
    2,
    ['judge1', 'judge2', 'writer', 'judge1', 'judge2', 'writer', 'judge1', 'judge2']
  ],
  'a bad question is not fixed': [{ judge1: [BAD_QUESTION] }, 'rejected', 0, ['judge1']]
};
```

เทสต์อื่นที่ต้องมี โดยใช้ชื่อตามนี้:

- `an answer that cannot be read is asked for once more, and never a verdict`: `judge1` ตอบ `OK.replace('true', '"true"')` สองครั้ง ต้อง `assert.rejects` และ `asked()` เป็น `['judge1', 'judge1']`
- `an AI that fails is not a rejection`: ตอบ 401 ต้อง `assert.rejects`
- `an empty answer goes to the writer first`: `asked()[0]` เป็น `'writer'`
- `a label is judged but not rewritten`: `answerType: 'label'` กับ `WRONG` ได้ `rejected` และ `asked()` เป็น `['judge1']`
- `without a source the judge is told so`: แถวที่ `chunkContent` ว่างและ chunk ถูกลบแล้ว คำขอมี `<source></source>` และไม่ error
- `the reason goes to the writer`: คำขอของ `writer` มี `the year is wrong`

- [ ] **2. รันเทสต์** คาดว่าล้มเพราะไม่มีไฟล์
- [ ] **3. เขียนโค้ด** ตามลายเซ็นข้างบน
- [ ] **4. รันเทสต์** คาดว่าผ่าน
- [ ] **5. commit** `feat: let two judges and a writer settle a dataset`

---

### งาน 5: สอบผู้ตรวจ

**ไฟล์:** สร้าง `lib/services/autopilot/exam.js`

**ใช้จากงานก่อน:** `askForJson`, `judge`, `getSourceText`, `getPlantedErrorPrompt`

**ให้งานถัดไปใช้:**

- `examineJudges({ datasets, writer, judges, language, projectId, concurrency }): Promise<{ planted, caught } | { isSkipped: true }>`
- `hasPassedExam({ planted, caught }): boolean` คือ `caught / planted >= 0.8`

ใช้เฉพาะข้อชนิด `text` ที่มีคำตอบ สุ่มไม่ซ้ำไม่เกิน 50 ข้อ ข้อที่ผู้เขียนคืนคำตอบเดิมไม่นับ ข้อที่ AI error ไม่นับ ถ้านับได้ไม่ถึง 10 เพราะ AI error ให้โยน error ล่าสุด ถ้าไม่ถึง 10 ด้วยเหตุอื่นคืน `{ isSkipped: true }`

- [ ] **1. เขียนเทสต์ให้ล้มก่อน**
  - `the exam counts the planted errors that were caught`: 12 ข้อ ผู้ตรวจให้ตกเฉพาะคำตอบที่มีคำว่า `PLANTED` ได้ `{ planted: 12, caught: 12 }`
  - `judges that accept everything fail`: ได้ `caught: 0` และ `hasPassedExam` เป็น `false`; `hasPassedExam({ planted: 50, caught: 40 })` เป็น `true`; `39` เป็น `false`
  - `no exam with fewer than ten`: 9 ข้อ ได้ `{ isSkipped: true }` และไม่มีคำขอถึง AI
  - `the exam of 60 datasets asks about 50, and nothing is stored`: `planted` เป็น 50, จำนวนคำขอไม่เกิน 150 และทุกแถวใน `Datasets` เหมือนเดิมทุกคอลัมน์
  - `an exam that the AI could not take is an error`: AI ตอบ 401 ต้อง `assert.rejects`
- [ ] **2. รันเทสต์** คาดว่าล้ม
- [ ] **3. เขียนโค้ด**
- [ ] **4. รันเทสต์** คาดว่าผ่าน
- [ ] **5. commit** `feat: examine the judges with planted errors`

---

### งาน 6: งานเบื้องหลัง

**ไฟล์:** สร้าง `lib/services/tasks/autopilot.js` แก้ `lib/services/tasks/index.js` (`PROCESSORS`, `TAKES_WHAT_IS_LEFT`), `lib/services/tasks/recovery.js`, `lib/util/dataset-quality.js`

**ใช้จากงานก่อน:** `limitCalls`, `reviewDataset`, `examineJudges`, `hasPassedExam`, `updateUnchangedDataset`

**ให้งานถัดไปใช้:**

- `processAutopilotTask(task)` โดย `task.model` คือผู้เขียน
- `task.note` (ไม่เปลี่ยนระหว่างรัน): `{ judgeIds: string[], maxCalls: number, includeRejected: boolean }`
- `task.detail`: `{ step: 'exam' | 'review', calls, exam, passed, fixed, rejected, failed, stoppedBy: '' | 'limit', lastError }`
- `findExtraCopies(rows): Set<string>` ใน `dataset-quality.js`: id ของข้อที่คำถามและคำตอบซ้ำกับข้อก่อนหน้าใน `rows` ไม่นับข้อที่คำตอบว่าง

**ลำดับ**

1. อ่าน `detail` เดิมถ้ามี แล้วเรียก `limitCalls` โดยเริ่มจาก `calls` ที่บันทึกไว้
2. เลือกข้อ: `confirmed: false` และ `aiReview: ''` ถ้า `includeRejected` ให้รวม `'rejected'` ที่ `aiReviewData` ไม่มี id ของงานนี้ (กันตัดสินซ้ำหลังรีสตาร์ต)
3. สอบผู้ตรวจ ถ้า `detail.exam` มีแล้วให้ข้าม สอบตกจบเป็นล้มเหลวโดยยังไม่แตะข้อไหน
4. คัดข้อซ้ำด้วย `findExtraCopies` เรียงแถวเป็น คนยืนยัน, `passed`, แล้วเก่าที่สุด ตัดข้อที่ถูกคัดทิ้งและไม่ได้อยู่ในรอบนี้ออกก่อน ไม่ให้ของเสียเป็นตัวต้นแบบ
5. `processInParallel` ด้วย `concurrencyLimit` ของโปรเจกต์ เมื่อ `limit.isReached` ข้อที่ยังไม่เริ่มให้ return ทันที ส่วนข้อที่ทำอยู่ให้จบเอง ห้ามโยน error ออกไป เพราะ `runTask` จะยกเลิกคำขอที่จ่ายเงินไปแล้ว
6. จบงาน

**บันทึกผลหนึ่งข้อ** เรียก `updateUnchangedDataset` โดย `given` คือ `{ id, question, answer, cot, confirmed: false, aiReview }` ตามที่อ่านมา `passed` เขียนข้อความใหม่พร้อมผล และใส่ `original` เมื่อคำตอบหรือ CoT ต่างจากเดิม `rejected` เขียนเฉพาะผล ถ้าคืน `false` แปลว่าคนแก้ก่อน ให้ทิ้งผลและไม่นับ

**เขียน `detail`** หลายข้อเสร็จพร้อมกันได้ ให้ต่อคิวเพื่อไม่ให้ค่าเก่าทับค่าใหม่:

```js
let saving = Promise.resolve();
const save = () => (saving = saving.catch(() => {}).then(() => updateTask(task.id, { detail: JSON.stringify(state) })));
```

**จบงาน**

| เงื่อนไข                                | สถานะ                                                                        |
| ------------------------------------- | ---------------------------------------------------------------------------- |
| `limit.isReached` รวมถึงเต็มตั้งแต่ตอนสอบ  | สำเร็จ, `stoppedBy: 'limit'` ข้อที่ค้างเพราะเพดานไม่นับเป็น `failed` และไม่นับเป็นสอบตก |
| error ติดกัน 10 ข้อ (สำเร็จหนึ่งข้อเริ่มนับใหม่) | ล้มเหลว พร้อม `lastError`                                                      |
| มี `failed` แต่ไม่มีข้อไหนตัดสินได้เลย        | ล้มเหลว พร้อม `lastError`                                                      |
| นอกนั้น                                 | สำเร็จ                                                                        |

**ความคืบหน้า** ตอนเริ่มและหลังรีสตาร์ต `completedCount` = ข้อที่ผ่าน + คัดทิ้งใน `detail`, `totalCount` = `completedCount` + ข้อที่เหลือ และ `failed` เริ่มจาก 0 เพราะข้อเหล่านั้นถูกตรวจใหม่ จากนั้น `completedCount` เพิ่มทีละข้อที่ทำจบ ไม่ว่าผลเป็นอะไร เมื่อสำเร็จเขียน `note` เป็นข้อความสรุปภาษาอังกฤษรูปแบบเดียวกับงานอื่น (`Processed: ...`) ให้หน้า Tasks อ่านได้

"ล้มเหลว" คือโยน error ให้ `processTask` จัดการ ซึ่งจะเขียนทับ `note` ด้วยเหตุผล ดังนั้นหลังงานจบห้ามอ่านค่าตั้งจาก `note` ให้อ่านผลสอบและตัวเลขจาก `detail`

- [ ] **1. เขียนเทสต์ให้ล้มก่อน** ใช้ `runAutopilot(note)` ที่สร้างแถว `Task` แล้ว `processTask`
  - `the verdict and the text are saved together`: ข้อที่แก้แล้วผ่านมี `aiReview: 'passed'`, คำตอบใหม่, `original.answer` เป็นคำตอบเดิม ข้อที่ถูกคัดทิ้งคำตอบเดิมไม่เปลี่ยน
  - `stars and AI comments stay`: `score` และ `aiEvaluation` เท่าเดิม
  - `confirmed datasets are not sent to the AI`
  - `a person who edits or confirms meanwhile wins`: ใช้ `ai.hold()` แก้ข้อหนึ่งและยืนยันอีกข้อ แล้วปล่อย ข้อความของคนอยู่ครบและ `aiReview` เป็น `''`
  - `an AI that fails rejects nothing`: 3 ข้อ AI ตอบ 401 ทุกข้อยัง `''` และงานล้มเหลว
  - `ten failures in a row stop the task`: 40 ข้อ `concurrencyLimit` 1 มี `exam` ใน `detail` แล้ว จำนวนข้อที่ถูกถามเป็น 10
  - `judges that accept planted errors change nothing`: 12 ข้อ งานล้มเหลว ทุกแถวเหมือนเดิม
  - `the limit ends the task and keeps what is done`: จำนวนคำขอเท่ากับ `maxCalls` สถานะ 1 ข้อที่เหลือเป็น `''`
  - `a limit that is reached during the exam is not a failed exam`: `maxCalls: 5` สถานะ 1, `stoppedBy: 'limit'`, `exam` ว่าง และทุกแถวเหมือนเดิม
  - `extra copies are rejected without asking the AI`, และตัวที่คนยืนยันเป็นตัวที่อยู่
  - `a restart goes on`: ตั้งงานสถานะ 0 ที่ `createAt` เก่ากว่าตอนเริ่ม มี `exam`, `calls: 5` แล้วเรียก `recoverPendingTasks()` ข้อที่ตัดสินแล้วไม่ถูกถาม และ `calls` นับต่อจาก 5
  - `rejected datasets of this run are not judged again after a restart` ใช้ `includeRejected: true`
  - `the task ends when a judge is deleted`: ลบ `judge2` กลางทาง สถานะเป็น 3
- [ ] **2. รันเทสต์** คาดว่าล้มเพราะไม่รู้จักชนิดงาน
- [ ] **3. เขียนโค้ด**
- [ ] **4. เพิ่ม `autopilot` ใน `TYPES` ของ `tests/task-stop.test.mjs`** เพื่อให้ผ่านชุดทดสอบการหยุดเหมือนงานอื่น
- [ ] **5. รันเทสต์ทั้งสองไฟล์** คาดว่าผ่าน
- [ ] **6. commit** `feat: add the autopilot task`

---

### งาน 7: การส่งออกและตัวกรอง

**ไฟล์:** แก้ `lib/db/datasets.js`, `app/api/projects/[projectId]/datasets/export/route.js`, `.../huggingface/upload/route.js`, `.../llamaFactory/generate/route.js`, `.../datasets/route.js` (GET), `.../datasets/[datasetId]/route.js` (GET)

**ให้งานถัดไปใช้:**

- `exportFilter(status): object` ใช้แทนพารามิเตอร์ `confirmed` ใน `getDatasets`, `getDatasetsBatch`, `getBalancedDatasetIds`, `getTagsWithDatasetCounts`

| `status`        | เงื่อนไข                                |
| --------------- | ------------------------------------- |
| `'ready'`       | `confirmed` หรือ `aiReview = 'passed'` |
| `'confirmed'`   | `confirmed`                           |
| `'unconfirmed'` | ไม่ `confirmed` และไม่ `rejected`       |
| อื่น ๆ            | `confirmed` หรือไม่ใช่ `rejected`        |

- API ทั้งสามทางรับ `status` ถ้าไม่มีแต่มี `confirmedOnly: true` ให้ถือเป็น `'confirmed'`
- `GET datasets/export?status=` แทน `?confirmed=` (ของเดิมส่ง `confirmed=false` เมื่อไม่ติ๊ก ทำให้สถิติแท็กนับเฉพาะข้อที่ยังไม่ยืนยัน งานนี้แก้ไปในตัว)
- `datasetFilter` รับ `aiReview`: `'passed'`, `'rejected'`, `'none'` ใช้ในรายการ การเลือกทั้งหมด และปุ่มก่อนหน้า/ถัดไป

ระวัง: `getDatasetsBatch` มี `OR` ของตัวเองสำหรับแบ่งหน้า ต้องรวมกันด้วย `AND` ไม่อย่างนั้นเงื่อนไขหนึ่งจะทับอีกอัน

- [ ] **1. เขียนเทสต์ให้ล้มก่อน** 5 แถว: `plain`, `confirmed`, `passed`, `rejected`, `rescued` (ถูกคัดทิ้งแต่คนยืนยัน)

```js
const expected = {
  ready: ['confirmed', 'passed', 'rescued'],
  confirmed: ['confirmed', 'rescued'],
  unconfirmed: ['passed', 'plain'],
  all: ['confirmed', 'passed', 'plain', 'rescued']
};
```

- ตรวจทุกค่าผ่าน `POST datasets/export` แบบปกติ แบบ `batchSize: 1` หลายหน้า และแบบสมดุล
- `llamaFactory/generate` กับ `huggingface/upload` ได้ชุดเดียวกัน และ `confirmedOnly: true` ยังได้ `['confirmed', 'rescued']`
- `selectedIds: ['rejected']` ยังส่งออกได้
- ไม่มีแถวใดมี `aiReview`: ผลของ `all` เท่ากับทุกแถว
- [ ] **2. รันเทสต์** คาดว่าล้ม
- [ ] **3. เขียนโค้ด**
- [ ] **4. รันเทสต์นี้กับ `tests/audit-fixes.test.mjs` และ `tests/huggingface.test.mjs`** คาดว่าผ่าน
- [ ] **5. commit** `feat: export what the AI passed, and leave out what it rejected`

---

### งาน 8: API

**ไฟล์:** สร้าง `app/api/projects/[projectId]/autopilot/route.js`, `items/route.js`, `restore/route.js` แก้ `tests/e2e/isolation.e2e.mjs`, `tests/e2e/sharing.e2e.mjs`

| API                      | รับ                                                            | คืน                                                                                                                               |
| ------------------------ | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `GET autopilot`          | -                                                             | `{ task, counts: { confirmed, passed, fixed, rejected, unreviewed, ready, total } }` `task` คืองานล่าสุดผ่าน `publicTask` หรือ `null` |
| `POST autopilot`         | `{ writerId, judgeIds, maxCalls, includeRejected, language }` | `201 { task }`                                                                                                                   |
| `GET autopilot/items`    | `view=passed\|fixed\|rejected\|unreviewed`, `page`            | `{ items, total, page, totalPages }` หน้าละ 20 แต่ละข้อมี `id, question, answer, cot, reason, judges, original`                      |
| `POST autopilot/restore` | `{ datasetId }`                                               | `{ success: true }` หรือ 409 เมื่อไม่มีคำตอบเดิม                                                                                       |

- `judgeIds` 1–2 ตัว ซ้ำกันได้ (สเปคให้เตือน ไม่ใช่ห้าม ถ้าเลือกตัวเดียวกันสองช่องก็ตรวจสองครั้งจริง), `maxCalls` จำนวนเต็มไม่เกิน 1,000,000 และต้องมากกว่าค่าสอบ คือ `(1 + จำนวนผู้ตรวจ) × min(50, n)` เมื่อ n ≥ 10 ไม่อย่างนั้นจ่ายค่าสอบแล้วไม่ได้ตรวจสักข้อ ผิดคืน 400, ไม่มีข้อให้ตรวจคืน 400, มีงานรันอยู่คืน 409 จาก `startTask`
- `modelInfo` เก็บด้วย `modelNames(model)` ของผู้เขียนเหมือนงานอื่น
- `restore` ประกาศ `ids: { body: { datasetId: 'datasets' } }` ใน `withAuth` เพื่อกันการใช้ id จากโปรเจกต์อื่น
- คืนคำตอบเดิมผ่าน `updateUnchangedDataset` โดยไม่แตะ `confirmed`
- การหยุดงานใช้ `PATCH tasks/[taskId]` และ "ใช้ข้อนี้" ใช้ `PATCH datasets?id=` ที่มีอยู่
- `POST tasks` ต้องยังปฏิเสธ `autopilot` ไม่อย่างนั้นข้ามการตรวจเพดานได้

- [ ] **1. เขียนเทสต์ให้ล้มก่อน**: ค่าผิดทุกแบบได้ 400 และไม่มีแถว `Task`, ใช้โมเดลของสมาชิกคนอื่นได้ 400, งานซ้อนได้ 409, `restore` ได้ข้อความเดิมและ `aiReview: ''`, `restore` ด้วย id ของโปรเจกต์อื่นได้ 404 และแถวนั้นไม่เปลี่ยน, `maxCalls` เท่ากับค่าสอบได้ 400, `items` ทั้งสี่มุมมองและหน้าสุดท้าย, คำตอบไม่มี `apiKey` หรือ `endpoint`
- [ ] **2. รันเทสต์** คาดว่าล้ม
- [ ] **3. เขียน API** และเพิ่มทั้ง 4 handler ใน isolation กับชนิดงานใน sharing
- [ ] **4. รันเทสต์นี้กับ `tests/route-policy.test.mjs`** คาดว่าผ่าน
- [ ] **5. commit** `feat: add the autopilot API`

---

### งาน 9: หน้าออโต้ไพลอต

**ไฟล์:** สร้าง `app/projects/[projectId]/autopilot/page.js` แก้ `components/Navbar/DesktopMenus.js`, `MobileDrawer.js`, `NavigationTabs.js`, `app/projects/[projectId]/datasets/components/ActionBar.js`, `datasets/page.js`, `components/tasks/TaskFilters.js`, `locales/*/translation.json`

**ต้องมี**

- เลือกผู้เขียนและผู้ตรวจ 2 ตัว ค่าเริ่มต้นคนละโมเดล เตือนเมื่อซ้ำ ถ้ามีโมเดลเดียวให้ส่งผู้ตรวจตัวเดียว
- ช่วงประมาณการ `2 × n` ถึง `8 × n + 150` และเพดานเริ่มต้น `5 × n + 150` ช่อง "ตรวจข้อที่ถูกคัดทิ้งใหม่ด้วย" เปลี่ยน `n`
- ระหว่างรัน: ขอสถานะทุก 2 วินาทีเมื่อหน้านี้เปิดอยู่ แสดงขั้น ความคืบหน้า จำนวนครั้งที่ใช้ และปุ่มหยุด
- ผลสอบเขียนว่า "ผู้ตรวจจับคำตอบที่จงใจทำผิดได้ X จาก Y" ห้ามเขียนเป็นความถูกต้องของข้อมูล ถ้าไม่ได้สอบให้บอกเหตุผล
- แต่ละข้อบอกชื่อผู้ตรวจ และถ้ามีผู้ตรวจตัวเดียวที่เป็นโมเดลเดียวกับผู้เขียน ให้ขึ้น "ตรวจโดยโมเดลเดียวกับที่เขียน"
- ข้อความเตือนให้คนสุ่มดูงานกฎหมาย การแพทย์ และการเงิน
- เตือนเมื่อคัดทิ้งเกินครึ่งของที่ตัดสินแล้ว
- รายการ 4 มุมมอง, เทียบเดิม/ใหม่, คืนคำตอบเดิม, ใช้ข้อนี้, ลิงก์ไปหน้าแก้, ปุ่มไปหน้า Datasets เพื่อส่งออก
- โหลดไม่สำเร็จต้องบอกว่าโหลดไม่สำเร็จ และคำตอบเก่าต้องไม่ทับมุมมองใหม่ ใช้ `isCurrent` แบบ `quality/page.js`
- แปล `tasks.types.autopilot` ด้วย

- [ ] **1. เพิ่มคำแปลครบ 6 ภาษา แล้วรัน `tests/locales.test.mjs`** คาดว่าผ่าน
- [ ] **2. เขียนหน้าและทางเข้าเมนู**
- [ ] **3. build ในโฟลเดอร์ทดลอง แล้วเปิดเบราว์เซอร์กับ AI จำลอง**: เริ่ม, ปิดหน้าแล้วเปิดใหม่ระหว่างรัน, หยุด, จบ, คืนคำตอบเดิม, ใช้ข้อนี้, สอบตก, ถึงเพดาน ทั้งโหมดสว่าง โหมดมืด และกว้าง 375px
- [ ] **4. commit** `feat: add the autopilot page`

---

### งาน 10: ป้าย ตัวกรอง และหน้าต่างส่งออก

**ไฟล์:** แก้ `app/projects/[projectId]/datasets/components/DatasetList.js`, `FilterDialog.js`, `hooks/useDatasetFilters.js`, `hooks/useDatasetExport.js`, `datasets/page.js`, `datasets/[datasetId]/useDatasetDetails.js`, `components/ExportDatasetDialog.js`, `components/export/{LocalExportTab,HuggingFaceTab,LlamaFactoryTab}.js`, `locales/*/translation.json`

- `exportStatus` (`'ready' | 'confirmed' | 'all'`) แทน `confirmedOnly` ทั้งสามแท็บ เริ่มที่ `'ready'` เมื่อ `counts.passed > 0` จาก `GET autopilot` ไม่อย่างนั้นเริ่มที่ `'all'`
- "ทั้งหมด" บอกจำนวนที่ไม่รวมเมื่อมีข้อถูกคัดทิ้ง
- ป้าย "ผ่านโดย AI" / "คัดทิ้ง" ไม่แสดงเมื่อคนยืนยันแล้ว
- ตัวกรองใหม่บันทึกใน `localStorage` ร่วมกับของเดิม และใช้กับปุ่มก่อนหน้า/ถัดไปในหน้ารายละเอียด

- [ ] **1. แก้หน้าจอและคำแปล แล้วรัน `tests/locales.test.mjs`**
- [ ] **2. ทดสอบในเบราว์เซอร์**: ส่งออกทั้งสามสถานะแล้วนับข้อในไฟล์จริง, สถิติแท็กตรงกับจำนวนที่ส่งออก, ตัวกรองยังอยู่หลังรีเฟรช, โปรเจกต์ที่ไม่เคยใช้ออโต้ไพลอตหน้าตาและผลเหมือนเดิม
- [ ] **3. commit** `feat: show and filter the verdict of the AI`

---

### งาน 11: ตรวจทั้งหมดและคู่มือ

**ไฟล์:** แก้ `README.md`, `README.th.md` (หัวข้อความสามารถ และคำเตือนเรื่องความถูกต้องกับค่าใช้จ่าย)

- [ ] **1. ในโฟลเดอร์ทดลอง:** เทสต์ย่อยทั้งหมด, `npm run lint`, build และ e2e ทั้ง 4 ไฟล์ คาดว่าไม่มีข้อล้ม
- [ ] **2. ลองอัปเกรดฐานข้อมูลเก่า:** ใช้ฐานข้อมูลจำลองจากเวอร์ชันก่อนหน้า ข้อมูลเดิมอยู่ครบและส่งออกได้เท่าเดิม
- [ ] **3. วัดความเร็ว:** 10,000 ข้อกับ AI จำลอง หน้าอื่นยังตอบได้ระหว่างที่งานรัน
- [ ] **4. commit** `docs: describe the autopilot`
- [ ] **5. ขออนุญาตเจ้าของโปรเจกต์ก่อน** แล้วลองกับ AI จริงและเอกสารไทยจริงราว 20 ข้อ เพดาน 220 ครั้ง (สอบไม่เกิน 60 + ตรวจและแก้ไม่เกิน 160) อ่านผลทุกข้อเทียบกับที่ AI ตัดสิน ถ้ายังไม่ได้ทำข้อนี้ ห้ามบอกว่าใช้ได้จริงแล้ว

## ช่วงที่ 2

ปุ่มเดียวจากไฟล์จะเขียนเป็นแผนแยก หลังช่วงที่ 1 ผ่านการลองกับ AI จริง เพราะผลที่ได้อาจทำให้ต้องปรับเกณฑ์หรือคำสั่งของผู้ตรวจก่อน
