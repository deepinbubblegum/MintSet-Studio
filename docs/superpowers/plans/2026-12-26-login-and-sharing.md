# ระบบล็อกอินและแชร์โปรเจค Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ทุกคนล็อกอินด้วยบัญชีตัวเอง เห็นเฉพาะโปรเจคของตัวเองกับที่ถูกแชร์ และจ่ายค่า AI ด้วย key ของตัวเอง

**Architecture:** ตัวเปิดแอปตัวเดียวสร้างรหัสลับลง env ก่อนโหลด Next `middleware.js` ปฏิเสธเป็นค่าเริ่มต้น และ API ทุกตัวถูกครอบด้วย `withAuth` ที่ตรวจ session, สิทธิ์ และ id ซ้ำเอง งานเบื้องหลังมี context ต่องานที่ `LLMClient` ใช้เช็กสิทธิ์และยกเลิกคำขอ

**Tech Stack:** Next.js 14.2.35, React 18, MUI 5, Prisma 6 + SQLite, `node:crypto`, `node:async_hooks`, `node:test`

**Spec:** `docs/superpowers/specs/2026-12-26-login-and-sharing-design.md` อ่านคู่กันเสมอ แผนไม่เล่าซ้ำค่าที่สเปคกำหนดแล้ว

## Global Constraints

- ไม่เพิ่ม npm package ปรับได้เฉพาะ `next` เป็น `^14.2.35`
- เทสต์ทุกตัวใช้ฐานข้อมูลและโฟลเดอร์ชั่วคราว ห้ามแตะ `prisma/db.sqlite` และ `local-db/` จริง **ห้ามรัน `npm run build` หรือ `npm run dev` โดยไม่ตั้ง `DATABASE_URL`** เพราะทั้งสองคำสั่งเรียก `prisma db push`
- `getProjectRoot()` ใช้ `process.cwd()/local-db` เซิร์ฟเวอร์ทดสอบจึงต้องรันจากโฟลเดอร์ชั่วคราว
- ห้ามเขียน key, token, รหัสผ่าน หรือรหัสลับภายในลง log, ผลลัพธ์ API, `Task` หรือ localStorage
- ห้ามส่ง body เข้า Prisma ตรง ๆ
- ข้อความใหม่ใน UI มีครบ en, it, pt-BR, th, tr, zh-CN
- ES6+, async/await, JSDoc, conventional commits และรัน `npm run lint` กับ `npm test` ก่อน commit commit เฉพาะไฟล์ของงานนั้น
- **ช่วงที่ยังใช้ไม่ครบ:** หลัง Task 5 ถึงจบ Task 10 งาน distill, MinerU และ Hugging Face จะใช้ไม่ได้ชั่วคราว เพราะด่านเปิดแล้วและ token ย้ายที่ ไม่ใช่บั๊กที่ต้องแก้กลางทาง
- ไม่ push และไม่เปิดให้หลายคนใช้จนกว่า Task 14 ผ่าน

## Review Focus

1. เอาสมาชิกออกแล้วเชิญกลับ: คนนั้นเริ่มแบบไม่มี key และงานเก่าไม่กลับมาทำต่อ (Task 11)
2. session หมดอายุขณะพิมพ์แก้ข้อมูลอยู่: API ตอบ 401 แอปพาไปล็อกอินและกลับหน้าเดิม ไม่ขึ้นว่าบันทึกสำเร็จ (Task 6)
3. เปลี่ยน endpoint โดยเว้นช่อง key: key เดิมถูกส่งไปที่อยู่ใหม่ของเจ้าของ key เอง ห้ามใช้ key ของคนอื่น (Task 8)
4. ลบโมเดลของตัวเองขณะงานกำลังใช้: งานหยุดพร้อมสถานะ "หยุด" ไม่ค้างที่ "กำลังทำ" และประวัติยังเปิดได้ (Task 9)
5. กดปุ่มสั่งงานตอนที่สิทธิ์เพิ่งถูกถอน: แถวงานที่เพิ่งสร้างต้องหยุดก่อนเรียก AI ครั้งแรก (Task 9)

## File Structure

| ไฟล์ใหม่                                                  | หน้าที่                                                  |
| ------------------------------------------------------- | ----------------------------------------------------- |
| `electron/modules/launcher.cjs`                         | env, ประทับ IP, เปิดเซิร์ฟเวอร์, ผู้ดูแลจาก env หรือรหัสตั้งค่า    |
| `electron/modules/db-upgrade.cjs`                       | ตรวจโครงสร้าง สำรอง และรัน SQL ที่ขาด                     |
| `electron/modules/password.cjs`                         | scrypt ใช้ร่วมกันระหว่างแอปและสคริปต์                       |
| `electron/scripts/*.cjs`                                | `start`, `upgrade-db`, `prepare-db`, `reset-password` |
| `lib/auth/session.js`, `rate-limit.js`, `validation.js` | session/cookie, ตัวนับ, กฎ username/รหัส/ปลายทาง         |
| `lib/auth/access.js`                                    | สิทธิ์โปรเจค, เจ้าของ id, สมาชิก                           |
| `lib/auth/guard.js`                                     | `withAuth`, `HttpError`                               |
| `lib/auth/setup.js`, `accounts.js`                      | ผู้ดูแลคนแรก, สร้าง/ปิดบัญชี                                 |
| `lib/services/task-context.js`                          | context ต่องาน, เช็กก่อนเรียก AI, ยกเลิก                   |
| `lib/services/model-access.js`                          | โหลดและบันทึกโมเดล/token ของคนสั่ง                        |
| `lib/util/pick-fields.js`, `project-file.js`            | รายชื่อฟิลด์ที่อนุญาต, ต่อ path ปลอดภัย                        |
| `middleware.js`, `app/api/internal/auth-check/route.js` | ด่านชั้นแรก                                              |

ไฟล์ใน `electron/` ใช้นามสกุล `.cjs` เพราะ `tests/hook.mjs` บังคับ `.js` เป็น ESM และโฟลเดอร์นี้ถูกคัดลอกเข้า Docker กับแอปบนเครื่องอยู่แล้ว

---

### Task 1: อัปเดต Next.js และปิด Server Actions

**Files:**

- Create: `lib/llm/prompts/scoreAnchors.js`, `tests/server-boundary.test.mjs`
- Modify: `package.json`, `pnpm-lock.yaml`, `lib/llm/prompts/llmJudge.js`, `ScoreAnchorsForm.js` และ `useEvalTaskForm.js` ใน `app/projects/[projectId]/eval-tasks/`, 16 ไฟล์จาก `grep -rl "^'use server'" lib`

**Interfaces:**

- Produces: `scoreAnchors.js` export ค่าคงที่ `DEFAULT_*_SCORE_ANCHORS_*` ทั้ง 8 ตัว, `getDefaultScoreAnchors(questionType, language)`, `formatScoreAnchors(scoreAnchors)`

- [ ] **Step 1:** อ่านประกาศความปลอดภัยของ Next.js 14.2.30–14.2.35 จดสิ่งที่กระทบ middleware ลงข้อความ commit
- [ ] **Step 2: เขียนเทสต์ที่ล้ม** ไล่ import (แบบ `from`, `import()`, `require`) จากทุกไฟล์ `'use client'`

```js
test('browser code never reaches the database layer', () => {
  assert.deepEqual(
    clientImportPathsTo(f => f.startsWith('lib/db/')),
    []
  );
});
test('no server actions are declared', () => {
  assert.deepEqual(filesStartingWith('use server'), []);
});
```

- [ ] **Step 3:** `npm test` ต้องล้มด้วยเส้นทาง `ScoreAnchorsForm.js > llmJudge.js > prompt-loader.js > custom-prompts.js` และรายชื่อ 16 ไฟล์
- [ ] **Step 4:** ย้ายเกณฑ์คะแนนไป `scoreAnchors.js` และให้ client import จากไฟล์นั้น **ก่อน** แล้วจึงลบ `'use server'` ทั้ง 16 ไฟล์ ถ้าสลับลำดับ build จะดึง Prisma เข้าเบราว์เซอร์
- [ ] **Step 5:** `pnpm up next@14.2.35` แล้วรัน `npm test` และ `npx next build` ด้วย `DATABASE_URL` ชั่วคราว
      Expected: ผ่าน และ `.next/server/server-reference-manifest.json` มี `node` และ `edge` เป็น `{}`
- [ ] **Step 6: แปลงเป็น ESM ล้วน** 8 ไฟล์ใน `lib/llm/core/` พร้อมผู้เรียกแบบ `require` ในคราวเดียว: `distill/questions/route.js`, `distill/tags/route.js`, `lib/services/ga/ga-generation.js` และแปลง `lib/db/files.js`, `eval-datasets/route.js` (`require` ของ `evalDatasets`) ด้วย ไม่เช่นนั้น `new LLMClient` พังตอนรันและ `node:test` โหลดไม่ได้ เทสต์: import ทั้งหมดนี้ได้ และ `typeof LLMClient === 'function'` จากทั้ง 3 ผู้เรียก
- [ ] **Step 7:** เปิดหน้าแบบทดสอบ แก้เกณฑ์คะแนนทั้งสองแบบได้ แล้ว commit `fix: close exposed server actions and update next`

### Task 2: ตารางใหม่ ตัวอัปเกรด และการสำรอง

**Files:**

- Create: `electron/modules/db-upgrade.cjs`, `electron/scripts/upgrade-db.cjs`, `electron/scripts/prepare-db.cjs`, `tests/db-upgrade.test.mjs`
- Modify: `prisma/schema.prisma`, `prisma/sql.json`, `docker-entrypoint.sh`, `electron/modules/database.js`, `package.json`
- Delete: `electron/modules/db-updater.js`

**Interfaces:**

- Produces: `upgradeDatabase({ dbPath, sqlPath, backupDir, log }) => Promise<{ backupPath: string|null, applied: number }>` โยน error เมื่ออัปเกรดหรือสำรองไม่สำเร็จ
- Produces: ตาราง `Users`, `Sessions`, `ProjectMembers` และคอลัมน์ `Projects.ownerId`, `ModelConfig.userId`, `Task.userId`, `Task.modelConfigId`

- [ ] **Step 1: schema** ตามสเปค `ProjectMembers` มี `defaultModelConfigId`, `huggingfaceToken`, `minerUToken` (สองตัวหลัง default `""`) ฟิลด์ใน `Task`:

```prisma
userId        String?
modelConfigId String?
modelConfig   ModelConfig? @relation(fields: [modelConfigId], references: [id], onDelete: SetNull)
```

- [ ] **Step 2: `sql.json`** เวอร์ชัน `1.8.0` หนึ่งรายการต่อหนึ่งคำสั่ง ตัวที่มี FK ใช้ `ALTER TABLE Task ADD COLUMN modelConfigId TEXT REFERENCES ModelConfig(id) ON DELETE SET NULL ON UPDATE CASCADE` (ทดลองแล้ว `prisma migrate diff` ไม่พบความต่าง)
- [ ] **Step 3: เขียนเทสต์ที่ล้ม** บันทึก schema ปัจจุบันก่อนแก้ไว้ที่ `tests/fixtures/schema-1.7.3.prisma` แล้วใช้สร้างฐานข้อมูลเก่า

```js
for (const mode of ['delete', 'wal']) test(`old ${mode} database upgrades and backs up every row`, …);
// ข้อมูลที่ commit แล้วแต่ยังอยู่ใน -wal ต้องพบทั้งในฐานข้อมูลใหม่และไฟล์สำรอง
test('current database is left alone', …);         // { backupPath: null, applied: 0 } ทั้ง template และเปิดครั้งที่สอง
test('new sql.json beside an old database still upgrades', …);
test('one existing column does not skip the rest of its entry', …);
test('a failing statement throws, keeps the backup and can be rerun', …);
test('upgraded tables match schema.prisma', …);    // migrate diff เฉพาะตารางและคอลัมน์ที่เพิ่มในงานนี้
test('deleting a model keeps its task history', async () => {
  await db.modelConfig.delete({ where: { id: 'm' } });
  const task = await db.task.findUnique({ where: { id: 't' } });
  assert.equal(task.modelConfigId, null);
  assert.equal(JSON.parse(task.modelInfo).modelName, 'M');
});
```

- [ ] **Step 4: เขียน `upgradeDatabase`** แยก SQL ทีละคำสั่ง รู้จัก 3 แบบที่มีในไฟล์: `ALTER TABLE x ADD`, `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX` แบบอื่นให้โยน error "ต้องอัปเกรด" คือขาดตารางหรือคอลัมน์เท่านั้น สร้าง index เฉพาะของตารางที่เพิ่งสร้าง ถ้าต้องอัปเกรดจึง `VACUUM INTO` ไป `<backupDir>/db-backup-<YYYYMMDD-HHmmss>.sqlite` รันแต่ละคำสั่ง แล้วตรวจโครงสร้างซ้ำ
- [ ] **Step 5: ต่อเข้าทุกทางเปิดแอป**
  - Docker: หลังพบ `DB_FILE` เรียก `upgrade-db.cjs` ด้วย `prisma-template/sql.json` และสำรองไว้ใน `/app/prisma` ล้มแล้ว container ต้องหยุด
  - Electron: สำรองไว้ที่ `<userData>/db-backups` เมื่อล้มแสดงกล่องข้อความแล้วปิดแอป
  - Source: `prepare-db.cjs` ใช้ `prisma migrate diff --exit-code` (0 ข้าม, 2 สำรอง, อื่น ๆ หยุด, ไม่มีไฟล์ฐานข้อมูลข้าม) แล้วเรียก `prisma db push` แทนที่ `prisma db push` ใน `dev`, `build`, `db:push` และ `electron-build*` ทั้ง 4 คำสั่ง
- [ ] **Step 6:** `npm test` ผ่าน และล้างแคชใน Electron แล้วไฟล์ใน `db-backups` ยังอยู่ commit `feat: add account tables and safe database upgrades`

### Task 3: รหัสผ่าน session และกฎของข้อมูลเข้า

**Files:**

- Create: `electron/modules/password.cjs`, `lib/auth/session.js`, `lib/auth/rate-limit.js`, `lib/auth/validation.js`, `tests/auth-core.test.mjs`

**Interfaces (Produces):**

- `hashPassword(password) => Promise<string>`, `verifyPassword(password, hash|null) => Promise<boolean>` เมื่อ hash เป็น null ยังคำนวณ scrypt แล้วตอบ false
- `normalizeUsername(value) => string|null`, `isValidPassword(value) => boolean`, `safeRedirect(value) => string`
- `createSession(userId, tx = db) => Promise<string>`, `getSessionUser(request) => Promise<{ id, username, role }|null>`, `sessionCookie(request, token|null) => string`, `rotateSession(userId, request) => Promise<string>`, `deleteExpiredSessions()`
- `createLoginLimiter({ now = Date.now, maxEntries = 10000 }) => { attempt(username, ip) => boolean, success(username, ip) }` ใช้ instance เดียวใน `globalThis`

- [ ] **Step 1: เขียนเทสต์ที่ล้ม** ด้วยค่าจากสเปค

```js
assert.equal(normalizeUsername('  Somchai '), 'somchai');
for (const bad of ['ab', 'a'.repeat(33), '.ab', 'a b', 'สมชาย']) assert.equal(normalizeUsername(bad), null);
for (const bad of ['//evil.test', '/\\evil.test', '/\t/evil.test', 'https://evil.test', 'javascript:x', null])
  assert.equal(safeRedirect(bad), '/');
assert.equal(safeRedirect('/projects/x?y=1'), '/projects/x?y=1');
```

ตัวนับ: ครั้งที่ 6 ของ username + IP เดียวกันถูกปฏิเสธ, IP อื่นยังได้, ครบ 60 วินาทีได้อีก, ครั้งที่ 51 จาก IP เดียวถูกปฏิเสธ 5 นาที, `success` ล้างคู่ username + IP แต่ลดตัวนับ IP แค่ 1, ใส่ 10,001 ชื่อแล้วไม่เกิน 10,000 รายการ
Session: DB เก็บเฉพาะ SHA-256 ของ token, หมดอายุหรือบัญชีปิดได้ null, `rotateSession` ทำให้ token เก่าทุกตัวใช้ไม่ได้
Cookie: `Secure` ตาม `COOKIE_SECURE` ก่อน แล้วจึง `x-client-proto`

- [ ] **Step 2:** รันแล้วล้ม → เขียนโค้ด → `npm test` ผ่าน → commit `feat(auth): add password, session and rate limit core`

### Task 4: ตัวเปิดแอปตัวเดียว

**Files:**

- Create: `electron/modules/launcher.cjs`, `electron/scripts/start.cjs`, `tests/launcher.test.mjs`
- Modify: `package.json` (`start`, `dev`), `electron/modules/server.js`

**Interfaces (Produces):**

- `prepareEnv({ port }) => void` ตั้ง `PORT`, `INTERNAL_AUTH_SECRET`, `SETUP_TOKEN` ทับค่าจากข้างนอกเสมอ
- `stampRequest(req) => void` เขียน header `x-client-ip`, `x-client-proto`
- `startServer({ dev, port, hostname, dir }) => Promise<http.Server>` ใช้ `next({ dev, dir, port, hostname })` และส่ง `upgrade` ให้ Next เพื่อให้ hot reload ทำงาน **ห้ามส่ง `conf`** อย่างที่ `electron/modules/server.js` ทำอยู่ เพราะค่านี้แทนที่ `next.config.js` ทั้งไฟล์ ตั้ง `NODE_ENV` ก่อน `require('next')` และรับทุก interface เป็นค่าเริ่มต้นเหมือนเดิม ไม่เช่นนั้น Docker เข้าไม่ได้

- [ ] **Step 1: เขียนเทสต์ที่ล้ม** ค่าปลอมใน env และ header ถูกทับ, `TRUST_PROXY=1` ใช้ค่าขวาสุดของ `x-forwarded-for: 9.9.9.9, 10.0.0.5` ได้ `10.0.0.5`, ไม่ตั้งได้ IP จาก socket, รหัสลับสองครั้งไม่เท่ากันและยาว 64 ตัวฐานสิบหก
- [ ] **Step 2:** เขียนโค้ด `start` เป็น `node electron/scripts/start.cjs` และ `dev` เป็น `node electron/scripts/prepare-db.cjs && node electron/scripts/start.cjs --dev`
- [ ] **Step 3:** ลอง `start`, `dev` (แก้ไฟล์แล้วหน้าเว็บเปลี่ยนเอง) และ `npm run electron` ด้วยฐานข้อมูลชั่วคราว ทั้งสามต้องเปิดหน้าแรกได้ แล้ว commit `feat: start every mode through one launcher`

### Task 5: ด่านสองชั้นและบัญชีแรก

**Files:**

- Create: `lib/auth/access.js`, `lib/auth/guard.js`, `lib/auth/setup.js`, `middleware.js`, `app/api/internal/auth-check/route.js`, `app/api/auth/{setup,login,logout,me,password}/route.js`, `electron/scripts/reset-password.cjs`, `tests/guard.test.mjs`, `tests/setup.test.mjs`, `tests/e2e/harness.mjs`, `tests/e2e/auth.e2e.mjs`
- Modify: `launcher.cjs`, `tests/hook.mjs` (ให้ `next/server` ชี้ `next/server.js`), `package.json` (`test:e2e`, `reset-password`)

**Interfaces (Produces):**

- `new HttpError(status, message)`
- `withAuth({ scope, ids }, handler)` คืน route handler
  - `scope`: `'public' | 'user' | 'project' | 'owner' | 'admin'`
  - `ids`: `{ params?, query?, body? }` แต่ละตัวเป็น `{ ชื่อฟิลด์: ชื่อโมเดล Prisma }` ค่าเป็น id เดียวหรือ array ก็ได้ ชื่อฟิลด์ซ้อนเขียน `'updates[].id'` อ่าน body จาก `request.clone()`
  - handler ได้ `(request, { params, user, projectId, isOwner })`
- `getProjectAccess(userId, projectId) => Promise<'owner'|'member'|null>` บัญชีปิดได้ null
- `assertInProject(projectId, model, ids)` ไม่พบหรือมีของโปรเจคอื่นปนแม้ตัวเดียวโยน 404 `modelConfig` ต้องตรง `userId` ด้วย
- `createFirstAdmin({ username, password }) => Promise<user>` ซ้ำแล้วโยน 409
- e2e: `startApp() => { baseUrl, dataDir, db, ai, stop }`, `login(name) => client`, `ai.requests` เก็บ key, endpoint และเวลาที่ถูกตัดของทุกคำขอ, `ai.hold()` ค้างคำตอบไว้

- [ ] **Step 1: เทสต์ `withAuth`** เรียก handler ตัวอย่างตรง ๆ ไม่ผ่าน middleware: ไม่มี cookie 401, คนนอก 404, สมาชิกเข้า `owner` 404, ผู้ใช้ทั่วไปเข้า `admin` 404, ปลอม `x-user-id`/`x-role` ไม่มีผล, id ปนโปรเจคอื่น 404 และ handler ไม่ถูกเรียก
- [ ] **Step 2: เทสต์ผู้ดูแลคนแรก**

```js
const results = await Promise.allSettled([1, 2, 3, 4].map(n => createFirstAdmin({ username: `admin${n}`, password })));
assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
assert.equal((await db.users.findFirst()).id, 'first-admin');
```

แล้วยืนยันว่าสร้างผู้ดูแลเพิ่มอีก 2 คนได้ id สุ่มและมีสิทธิ์เท่ากัน, ปิดบัญชี `first-admin` ได้เมื่อมีผู้ดูแลอื่น และหน้าตั้งครั้งแรกยังปิดอยู่
ข้อมูลเก่า: `ownerId`/`userId` ถูกเติม, แถวสมาชิกของเจ้าของมีโมเดลเริ่มต้นและ token เดิม, `task-config.json` ไม่มี token, งานสถานะ 0 เป็น 3, `apiKey` และ `endpoint` หายจาก `modelInfo` และจาก `note.vsionModel`

- [ ] **Step 3: เขียน guard และ setup** `createFirstAdmin` ใส่แถว `Users.id = 'first-admin'` เป็นคำสั่งแรกของ transaction ห้ามโค้ดอื่นอ้าง id นี้ คำนวณ hash และอ่าน `task-config.json` ทุกไฟล์ให้เสร็จก่อนเริ่ม transaction และตั้ง `timeout: 60000` เพราะค่าเริ่มต้น 5 วินาทีอาจไม่พอกับฐานข้อมูลใหญ่ ล้าง key เก่าด้วย `json_remove(modelInfo, '$.apiKey', '$.endpoint')` และ `json_remove(note, '$.vsionModel.apiKey', '$.vsionModel.endpoint')` ภายใต้ `json_valid` token ในไฟล์ลบหลัง commit
- [ ] **Step 4: middleware และ route ตรวจสิทธิ์** ตาม "ชั้นที่ 1" ในสเปค ผลตรวจเป็น `{ status: 'ok' | 'login' | 'forbidden' | 'setup' }`
- [ ] **Step 5: launcher หลัง listen** ถาม route ตรวจสิทธิ์ว่ายังไม่มีบัญชีไหม ถ้ามี `ADMIN_USERNAME`/`ADMIN_PASSWORD` ส่งไป `/api/auth/setup` พร้อมรหัสตั้งค่าผ่าน `127.0.0.1` ไม่ผ่านให้ปิดแอปด้วย exit code 1 ถ้าไม่มี env ให้พิมพ์รหัสตั้งค่า
- [ ] **Step 6: e2e** ตรวจรายการ "ด่านและสิทธิ์" ที่เกี่ยวกับ middleware (ยกเว้น distill ซึ่งอยู่ใน Task 10) และ "ล็อกอินและบัญชี" ในสเปค harness build ครั้งเดียวและใช้ PORT ว่าง

Run: `npm test && npm run test:e2e` Expected: ผ่านทั้งหมด

- [ ] **Step 7:** commit `feat(auth): add default-deny gate, login and first admin`

### Task 6: หน้าล็อกอิน ตั้งผู้ดูแล และเมนูบัญชี

**Files:**

- Create: `app/login/page.js`, `app/setup/page.js`, `components/auth/{AuthForm,AccountMenu,ChangePasswordDialog,SessionGuard}.js`
- Modify: `app/layout.js`, `components/Navbar/ActionButtons.js`, `components/Navbar/MobileDrawer.js`, `lib/store.js`, `locales/*/translation.json`, `electron/modules/{server,menu}.js`

**Interfaces:**

- Consumes: `/api/auth/*`, `safeRedirect`
- Produces: `SessionGuard` ดัก 401 จากทั้ง `fetch` และ `axios` แล้วไป `/login?redirect=<path ปัจจุบัน>` และ `useCurrentUser() => { user, loading }`

- [ ] **Step 1:** e2e: session ถูกลบระหว่างแก้ข้อมูล คำขอบันทึกได้ 401 และหน้าเว็บไป `/login?redirect=…` ล็อกอินแล้วกลับหน้าเดิม
- [ ] **Step 2:** ทำหน้าตามภาพร่างในสเปค ช่องกรอกมี label, ใช้ Enter ส่งได้, error ประกาศด้วย `role="alert"` หน้า `/setup` อ่านรหัสจาก `location.hash` แล้วลบออกจาก URL ทันที
- [ ] **Step 3:** ตอนเปิดแอปลบ `apiKey` ที่ค้างใน `modelConfigList` และ `selectedModelInfo` ตอนออกจากระบบล้างทั้งสองค่า
- [ ] **Step 4:** Electron เปิด `/setup#token=…` เมื่อยังไม่มีบัญชี และเพิ่มเมนูตั้งรหัสผู้ดูแลใหม่ซึ่งสุ่มรหัส แสดงในกล่องข้อความ และตัด session เดิม
- [ ] **Step 5:** ตรวจ key ภาษาใหม่ครบ 6 ภาษาด้วยเทสต์เทียบชุด key ของ namespace `auth` ดูหน้าจอจริงทั้งไทย/อังกฤษ มือถือ/คอมพิวเตอร์ แล้ว commit `feat(auth): add login, setup and account menu`

### Task 7: ครอบ API ทุกตัว จำกัดฟิลด์และไฟล์

**Files:**

- Create: `lib/util/pick-fields.js`, `lib/util/project-file.js`, `tests/route-policy.test.mjs`, `tests/fields-and-files.test.mjs`, `tests/e2e/isolation.e2e.mjs`
- Modify: `app/api/**/route.js` ทั้ง 95 ไฟล์, `lib/db/{projects,questions,ga-pairs}.js`, `lib/file/**` และ `lib/db/files.js` ที่ต่อ path จากชื่อไฟล์, UI นำเข้ารูปใน `images/components/ImportDialog.js`

**Interfaces (Produces):**

- `pickFields(body, fields) => object` คัดเฉพาะ own property
- `projectFile(projectId, folder, name) => Promise<string>` ชื่อต้องเท่ากับ `path.basename` ทั้งแบบ posix และ win32 ไม่ว่าง ไม่ใช่ `.`/`..` ไม่มี NUL ไม่ผ่านโยน 400

- [ ] **Step 1: เทสต์นโยบาย (static)** อ่าน source ของ route ทุกไฟล์รวมไฟล์ใหม่ในอนาคต
  - export method ทุกตัวต้องเป็น `withAuth(`
  - ฟิลด์ที่ชื่อลงท้าย `Id`, `Ids` หรือเป็น `id` ซึ่งอ่านจาก params, query หรือ body ต้องอยู่ใน `ids` หรืออยู่ในรายการยกเว้นที่มีเหตุผลกำกับ
  - `scope: 'public'` มีได้เฉพาะ `auth/setup`, `auth/login` และ `internal/auth-check` ซึ่งตรวจรหัสลับเอง
- [ ] **Step 2: เทสต์ฟิลด์** รันผ่าน HTTP ใน `isolation.e2e.mjs` ไล่ `PUT`/`PATCH` ทั้ง 18 ตัวจากตาราง ส่งค่าที่ใช้ได้ปนกับ `{ id: 'x', projectId: other, ownerId: attacker, userId: attacker, createAt: 0 }` แล้วเทียบแถวก่อน/หลัง เทสต์ต้องล้มถ้ามี `PUT`/`PATCH` ใหม่ที่ไม่อยู่ในตาราง

| Endpoint                                               | ฟิลด์ที่รับ                                                                                                                                                                                                                          |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUT [projectId]`                                      | `name`, `description`, `defaultModelConfigId` (ตัวหลังลงแถวสมาชิกของคนเรียก)                                                                                                                                                        |
| `PUT config`                                           | `prompts.{globalPrompt, questionPrompt, answerPrompt, labelPrompt, domainTreePrompt, cleanPrompt}`                                                                                                                              |
| `PUT tasks`                                            | key ของ `DEFAULT_SETTINGS` ยกเว้น `huggingfaceToken` และ `chunkSize, chunkOverlap, separator, separators, separatorsInput, customSeparator, splitLanguage, splitType, minerULocalUrl` token สองตัวแยกไป `saveUserTokens` (Task 8) |
| `PATCH tasks/[taskId]`                                 | `status` เท่ากับ 3 เท่านั้น                                                                                                                                                                                                          |
| `PUT eval-tasks/[taskId]`, `blind-test-tasks/[taskId]` | `action` เท่ากับ `interrupt`                                                                                                                                                                                                      |
| `PATCH chunks/[chunkId]`                               | `content`                                                                                                                                                                                                                       |
| `PUT dataset-conversations/[conversationId]`           | `score, tags, note, confirmed, aiEvaluation, messages`                                                                                                                                                                          |
| `PATCH datasets/[datasetId]`                           | `score, tags, note`                                                                                                                                                                                                             |
| `PATCH datasets?id=`                                   | `answer, cot, question, confirmed`                                                                                                                                                                                              |
| `PUT distill/tags/[tagId]`                             | `label`                                                                                                                                                                                                                         |
| `PUT eval-datasets/[evalId]`                           | `question, options, correctAnswer, tags, note`                                                                                                                                                                                  |
| `PUT files/[fileId]/ga-pairs`                          | `updates[].{genreTitle, genreDesc, audienceTitle, audienceDesc, genre, audience, isActive}`                                                                                                                                     |
| `PATCH files/[fileId]/ga-pairs`                        | `gaPairId, isActive`                                                                                                                                                                                                            |
| `PUT image-datasets/[datasetId]`                       | `answer, confirmed, score, tags, note`                                                                                                                                                                                          |
| `PUT questions`                                        | `id, question, chunkId, label, imageId` (`imageName` เซิร์ฟเวอร์หาเอง)                                                                                                                                                             |
| `PUT questions/templates/[templateId]`                 | `question, sourceType, answerType, description, labels, customFormat, order, autoGenerate`                                                                                                                                      |
| `PUT tags`                                             | `tags.{id, label, parentId}`                                                                                                                                                                                                    |

`POST tasks` รับ `taskType, modelConfigId, language, totalCount, detail, note` และ `note` จำกัดตามประเภท ฟิลด์อื่นถูกทิ้ง:

| `taskType`                             | `note`                                                                                                                                 |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `question-generation`, `data-cleaning` | `chunkIds[]` ตรวจกับ `chunks`                                                                                                           |
| `image-question-generation`            | `questionCount`                                                                                                                        |
| `data-distillation`                    | `topic, levels, tagsPerLevel, questionsPerTag, datasetType, estimatedTags, estimatedQuestions`                                         |
| `file-processing`                      | `fileList[].fileId` ตรวจกับ `uploadFiles` แล้วเซิร์ฟเวอร์หาชื่อไฟล์เอง, `strategy`, `domainTreeAction`, `visionModelConfigId` ตรวจว่าเป็นของคนสั่ง |

processor ทุกตัวใช้ `task.projectId` เท่านั้น ตอนนี้ `file-processing.js` เชื่อ `projectId` จาก `note` ที่เบราว์เซอร์ส่งมา เทสต์: B สร้างงานในโปรเจคตัวเองโดยใส่ `note.projectId` และ `fileList` ของ A แล้วต้องได้ 404 และไฟล์ของ A ไม่ถูกอ่าน

- [ ] **Step 3: เทสต์ไฟล์** `../x.md`, `..\\x.md`, `C:\\x.md`, `/etc/x`, `a/b.md`, `''`, `..`, `x\0.md` ถูกปฏิเสธ ชื่อไทยและชื่อที่มีจุดหลายจุดใช้ได้
- [ ] **Step 4: ครอบ route ทีละกลุ่ม** รันเทสต์หลังแต่ละกลุ่มและ commit แยก: (ก) global และตั้งค่าโปรเจค (ข) files, chunks, split, preview, images (ค) questions, tags, distill, GA (ง) datasets, conversations, eval (จ) tasks, blind test, monitoring, export
  - scope ตามสเปค: `admin` สำหรับ `open-directory`, `delete-directory`, `migrate`, `unmigrated`, `POST llm/model`, `POST images` และ `owner` สำหรับ `DELETE [projectId]`
  - `POST` ที่สร้างหรือบันทึกข้อมูลสร้าง object จากฟิลด์ที่ระบุเอง รวม item ใน import และ batch
  - `POST projects`: `ownerId = user.id` ชื่อซ้ำเช็กเฉพาะเจ้าของเดียวกัน; `GET projects` และ monitoring กรองตามสิทธิ์
  - `POST images` ปฏิเสธโฟลเดอร์ใน `getProjectRoot()` หลัง `realpath` ซ่อนปุ่มนำเข้าโฟลเดอร์สำหรับคนที่ไม่ใช่ผู้ดูแล
  - `preview` สร้าง path ด้วย `projectFile(projectId, 'files', fileName)`
  - เปลี่ยน `stream-model` เป็น `POST` ทั้ง route และ `useBlindTestDetail.js`
- [ ] **Step 5: e2e แยกโปรเจค** A, B, C ตามสเปค เรียกทุก handler ด้วย id ของ A ในฐานะ C แล้วเทียบ snapshot ของฐานข้อมูลและโฟลเดอร์ก่อน/หลัง และยืนยันว่า B ยังใช้งานปกติ
- [ ] **Step 6:** `npm test && npm run test:e2e` ผ่าน แล้ว commit กลุ่มสุดท้าย

### Task 8: key และ token รายคน

**Files:**

- Create: `lib/services/model-access.js`, `tests/model-access.test.mjs`
- Modify: `lib/db/model-config.js`, `lib/services/models.js`, `lib/services/ga/*.js`, `model-config` routes, `llm/fetch-models`, `tasks`, `config`, `huggingface/upload`, `playground/*`, `projects/route.js`, route ที่รับ `model` ทั้งหมด, `components/ModelSelect.js`, `components/playground/ModelSelector.js`, `components/text-split/components/{FileList,PdfProcessingDialog}.js`, `components/settings/{ModelSettings,TaskSettings}.js`, `components/export/HuggingFaceTab.js`, `eval-tasks/hooks/useEvalTaskForm.js`

**Interfaces (Produces):**

- `loadModel({ projectId, userId, modelConfigId }) => Promise<ModelConfig>` ไม่พบหรือยังไม่มี key (ยกเว้น ollama) โยน `HttpError(400, …)` ให้ไปตั้งค่า
- `loadDefaultModel({ projectId, userId })` แบบเดียวกัน
- `publicModel(row)` ตัด `apiKey` และเพิ่ม `hasKey: boolean`
- `saveModel({ projectId, userId, input }) => Promise<publicModel>`
- `getUserTokens({ projectId, userId }) => { huggingfaceToken, minerUToken }`, `saveUserTokens({ projectId, userId, input })`
- กติกาช่องลับ: `undefined`, `''`, ช่องว่างล้วน = คงเดิม; `null` = ลบ; อื่น ๆ = แทนที่หลัง trim

- [ ] **Step 1: เขียนเทสต์ที่ล้ม**

```js
for (const apiKey of [undefined, '', '   ']) {
  await saveModel({ projectId, userId: 'a', input: { id: 'm', temperature: 0.2, apiKey } });
  const row = await db.modelConfig.findUnique({ where: { id: 'm' } });
  assert.equal(row.apiKey, 'KEY-A');
  assert.equal(row.temperature, 0.2);
}
await saveModel({ projectId, userId: 'a', input: { id: 'm', apiKey: null } });
assert.equal((await db.modelConfig.findUnique({ where: { id: 'm' } })).apiKey, '');
await assert.rejects(saveModel({ projectId, userId: 'b', input: { id: 'm', apiKey: 'X' } }), { status: 404 });
```

ใช้ตารางเดียวกันกับ token ทั้งสอง และเพิ่ม: บันทึกบางฟิลด์ไม่ล้างฟิลด์อื่น, เปลี่ยน endpoint พร้อมเว้น key ใช้ key เดิมของแถวเดียวกัน, สมาชิกบันทึก `PUT tasks` แล้ว token ของเจ้าของไม่เปลี่ยน, คัดลอกโปรเจคได้เฉพาะโมเดลที่ `userId` เป็นตัวเอง

- [ ] **Step 2: เขียน `saveModel`** ฟิลด์ที่รับ: `id, providerId, providerName, endpoint, apiKey, modelId, modelName, type, temperature, maxTokens, topP, topK, status` id เดิมอัปเดตด้วย `where: { id, projectId, userId }`
- [ ] **Step 3: เปลี่ยน route ที่รับ `model`** ให้รับ `modelConfigId` และเรียก `loadModel` ด้วย `user.id` ช่วงเปลี่ยนรับ `model.id` ได้ แต่ห้ามอ่าน `endpoint` หรือ `apiKey` จาก body `GET model-config` สร้างรายการเริ่มต้นแยกต่อคน และ `GET [projectId]`, `GET config`, `GET model-config` ส่ง `defaultModelConfigId` จากแถวสมาชิกของคนเรียก ไม่ใช่จาก `Projects`
- [ ] **Step 4: UI** ใช้ `hasKey` แทน `.apiKey` ทั้ง 5 จุด ช่อง key/token ว่างเสมอ มี placeholder "ใส่แล้ว เว้นว่างไว้เพื่อใช้ตัวเดิม" และปุ่มลบที่ต้องยืนยัน บันทึกค่าอื่นห้ามส่ง `null` ให้เอง
- [ ] **Step 5: e2e** key และ token ทดสอบไม่ปรากฏในคำตอบ API ใด รวมคำตอบหลังบันทึก และ endpoint ปลอมใน body ไม่ได้รับคำขอ แล้ว commit `feat: use each person's own model keys and tokens`

### Task 9: context ของงาน การหยุด และการตัด key จาก error

**Files:**

- Create: `lib/services/task-context.js`, `lib/services/task-view.js`, `tests/task-stop.test.mjs`
- Modify: `lib/services/tasks/*.js`, `lib/llm/core/index.js`, `lib/llm/core/providers/*.js`, `lib/auth/guard.js`, routes ที่สร้างหรือส่ง `Task`

**Interfaces (Produces):**

- `class TaskStoppedError extends Error`
- `runTask(task, fn)` สร้าง `AbortController` ใน `globalThis.__taskControllers` (Map ตาม task id) และรัน `fn` ใน `AsyncLocalStorage` ลบออกจาก Map ใน `finally`
- `runInTask(taskId, fn)` ใช้ controller เดิมของงาน สำหรับคำขอภายใน
- `runForUser({ userId, projectId }, fn)` สำหรับคำสั่ง AI ที่ไม่ใช่งานเบื้องหลัง
- `assertActive(modelConfigId?) => Promise<void>`, `currentSignal() => AbortSignal|undefined` เรียก `assertActive` นอก context ต้องโยน error ไม่ใช่ผ่าน
- ตัว `AsyncLocalStorage` เก็บใน `globalThis` เช่นเดียวกับ Map เพราะ Next แยกโมดูลตาม route
- `stopTasks(tx, where) => Promise<string[]>` เปลี่ยนสถานะ 0 เป็น 3 และคืน id, `abortTasks(ids)` เรียก **หลัง** transaction commit
- `publicTask(row)` ฟิลด์: `id, projectId, taskType, status, startTime, endTime, completedCount, totalCount, modelConfigId, modelInfo, language, detail, note, createAt, updateAt` โดยคัด `modelInfo` เหลือชื่อและ id อีกชั้น

`assertActive` ในงานผ่านเมื่อครบทุกข้อ: แถวยังอยู่, สถานะ 0, `getProjectAccess(task.userId, projectId)` ไม่เป็น null, และถ้าส่ง `modelConfigId` มา แถวนั้นยังอยู่และเป็นของคนสั่งในโปรเจคนี้ `LLMClient` ส่ง id จาก `config.id` ของตัวเอง จึงครอบคลุมโมเดลตรวจคำตอบ โมเดลภาพ และโมเดล B ของ Blind test ด้วย `lib/services/evaluation/index.js` ซึ่งประกอบ config เองต้องส่ง `id` ต่อ ไม่ผ่านให้ตั้งสถานะ 3 ถ้ายังเป็น 0, abort แล้วโยน `TaskStoppedError`

- [ ] **Step 1: เขียนเทสต์ที่ล้ม** ใช้ AI จำลองที่ค้างคำตอบไว้

```js
test('a stop cancels the request in flight and sends no more', async () => {
  const running = runTask(task, () => processInParallel(items, () => new LLMClient(model).getResponse('x'), 2));
  await ai.waitFor(2);
  abortTasks(await db.$transaction(tx => stopTasks(tx, { id: task.id })));
  await assert.rejects(running, TaskStoppedError);
  await ai.closed(2); // สองคำขอที่ค้างถูกตัดการเชื่อมต่อ
  assert.equal(ai.requests.length, 2);
  assert.equal((await db.task.findUnique({ where: { id: task.id } })).status, 3);
});
```

และ: เปลี่ยนแค่ DB โดยไม่ abort ก็ไม่มีคำขอใหม่, ลบโมเดลหลักหรือโมเดลตรวจคำตอบกลางงานได้สถานะ 3, คำตอบที่ปล่อยมาหลังถอนสิทธิ์ไม่ถูกบันทึก, แถวที่สร้างหลังถอนสิทธิ์ไม่เรียก AI เลย, ผลที่มาช้าไม่เปลี่ยน 3 เป็น 1 หรือ 2, recovery ข้าม `userId` ว่าง/คนถูกปิด, AI ส่ง key กลับมาใน error ทั้งก่อนและระหว่าง stream แล้วไม่พบใน error, log, `Task` หรือสถิติ

- [ ] **Step 2: จุดเช็กกลาง** `_callClientMethod` เรียก `await assertActive()` แล้วส่ง `abortSignal: currentSignal()` ใน options ส่งต่อเข้า `generateText`, `streamText` และ `fetch` ใน `base.js`, `alibailian.js`, `ollama.js` เช็ก `assertActive` **ซ้ำหลังได้คำตอบ** ก่อนคืนค่า ผลที่มาหลังถูกถอนสิทธิ์จึงไม่ถูกบันทึก
- [ ] **Step 3: ตัด key** ที่ `_callClientMethod` และ stream ใน provider แทนค่า `config.apiKey` ที่ไม่ว่างด้วย `***` ก่อน log, บันทึก หรือโยนต่อ โดยสร้าง `Error` ใหม่ที่ไม่มี object คำขอเดิม
- [ ] **Step 4: processor ทุกตัว** `processTask` เป็นทางเข้าเดียว recovery ก็เรียกตัวนี้ แต่ยังทำต่อเฉพาะงานสร้างคำถามและคำตอบ งานประเภทอื่นถูกตั้งเป็นล้มเหลวเหมือนเดิม แล้วครอบด้วย `runTask` และโหลดโมเดลด้วย `loadModel({ …, userId: task.userId, modelConfigId: task.modelConfigId })` เรียก `assertActive` ก่อนแต่ละรายการ `TaskStoppedError` ต้องโยนต่อ ไม่นับเป็นรายการล้มเหลว
- [ ] **Step 5: `updateTask`** ใช้ `updateMany({ where: { id, status: 0 }, data })` คืน `null` เมื่อไม่มีแถวถูกแก้ ปุ่มหยุดทั้งสามทาง (`PATCH tasks`, `PUT eval-tasks`, `PUT blind-test-tasks`) เรียก `stopTasks` แล้ว `abortTasks`
- [ ] **Step 6: ทุก route ที่สร้าง `Task`** ตั้ง `userId` และ `modelConfigId` จากโมเดลที่ `loadModel` ตรวจแล้ว `modelInfo` เก็บ `{ modelId, modelName, providerId, providerName }` Blind test ใช้โมเดล A เป็น `modelConfigId` และเก็บ id ของ A/B ใน `modelInfo` `note.vsionModel` ของงานไฟล์เปลี่ยนเป็น `note.visionModelConfigId` ทุก route ที่ตอบ `Task` ใช้ `publicTask` โมเดลที่ถูกลบแล้วต้องเปิดประวัติได้
- [ ] **Step 7:** `npm test && npm run test:e2e` ผ่าน commit `feat: stop background work as soon as access ends`

### Task 10: distill, PDF และ MinerU

**Files:**

- Create: `lib/services/internal-api.js`, `lib/services/ai-relay.js`, `tests/ai-relay.test.mjs`, `tests/e2e/distill-stop.e2e.mjs`
- Modify: `lib/services/tasks/data-distillation.js` (13 จุด), `lib/auth/guard.js`, `app/api/internal/auth-check/route.js`, `lib/file/file-process/pdf/{vision,mineru,mineru-local}.js`, `lib/services/tasks/file-processing.js`

**Interfaces (Produces):**

- `internalApi(taskId) => { get(path), post(path, body) }` ใช้ `http://127.0.0.1:${PORT}`, header `x-internal-secret` และ `x-internal-task`, `signal: currentSignal()` และไม่ตาม redirect
- `withAiRelay({ endpoint, apiKey, check, signal }, fn) => Promise` เปิด `http.Server` ที่ `127.0.0.1:0` เรียก `fn({ baseUrl, token })` แล้วปิดใน `finally` ผู้เรียกส่ง `check` (ผูก context ด้วย `AsyncLocalStorage.bind`) และ `signal` เข้ามาตรง ๆ ไม่พึ่งว่า context ตามเข้า request handler

**ลำดับการหยุด distill:** (1) ถอนสิทธิ์และ `stopTasks` ใน transaction เดียว (2) `abortTasks` ตัดคำขอภายในและคำขอ AI ที่ค้าง (3) ทุกคำขอภายในหลังจากนั้น middleware และ `withAuth` ตรวจงานซ้ำและตอบ 409 (4) `_callClientMethod` เช็กอีกครั้งก่อนเรียก AI (5) loop ของ distill พบ `TaskStoppedError` แล้วจบ แม้ข้อ 2 พลาด ข้อ 3–4 ต้องหยุดได้เอง

- [ ] **Step 1: e2e ที่ล้ม** เริ่ม distill ของ B, `ai.hold()` ระหว่างสร้างคำถาม แล้วสั่งหยุดด้วย `PATCH tasks/[taskId]` คำขอที่ค้างต้องถูกตัดภายใน 2 วินาที, รออีก 3 วินาทีไม่มีคำขอใหม่ด้วย key ของ B, สถานะ 3, ไม่มีคำถามใหม่ และงานของ A ที่รันพร้อมกันจบปกติ ทำซ้ำในช่วงสร้างแท็กและคำตอบ และทำซ้ำโดยลบแถวสมาชิกของ B ในฐานข้อมูลตรง ๆ ซึ่งไม่เรียก `abortTasks` เพื่อพิสูจน์ข้อ 3–4: ปล่อยคำตอบที่ค้างแล้วต้องไม่มีอะไรถูกบันทึก ไม่มีคำขอใหม่ และสถานะเป็น 3 (การเอาออกผ่าน API ทดสอบใน Task 11) สุดท้ายรัน distill แบบ single-turn และ multi-turn จนจบเมื่อไม่มีใครหยุด
- [ ] **Step 2: guard ภายใน** รับรหัสลับคู่กับ id งานที่สถานะ 0 และโปรเจคตรงกับ URL ใช้ `user` จาก `Task.userId` แล้วรัน handler ใน `runInTask` เปลี่ยนทั้ง 13 จุดเป็น `internalApi` ส่ง `modelConfigId` ไม่ส่งโมเดลทั้งก้อน `catch` รายรายการใน distill ต้องโยน `TaskStoppedError` และ HTTP 409 ต่อ
- [ ] **Step 3: เทสต์ relay** รันภายใน `runTask` จริง: ไม่มี token ได้ 403, รันครบ 6 หน้า AI ได้ 7 คำขอด้วย key จริง (6 หน้ากับจัดหัวข้อ), หยุดหลังหน้าที่ 2 AI ได้ 2 คำขอ, ทำงานกับทั้ง `Authorization`, `x-api-key` และ `?key=`
- [ ] **Step 4: เขียน relay** สร้าง token สุ่มต่อการเรียก รักษา path ของ `endpoint` เดิมใน `baseUrl` ทุกคำขอเรียก `check()` ก่อนและหลังได้คำตอบ แทน token ด้วย key จริงใน URL และ header ตัด header `host`, `connection`, `content-length`, `transfer-encoding` ส่งต่อพร้อม `signal` หยุดแล้วตอบ 409 `vision.js` ส่ง `token` ให้ `parsePdf` แทน key จริง
- [ ] **Step 5: MinerU** token จาก `getUserTokens` ของ `task.userId` เช็ก `assertActive` ก่อนส่งไฟล์และทุกรอบ การรอ 3 วินาทีหยุดด้วย signal ได้ ตัด token ออกจาก error `mineru-local.js` เช็กแบบเดียวกัน งานไฟล์เช็กก่อนแต่ละไฟล์และก่อนสร้าง domain tree
- [ ] **Step 6:** เทสต์ผ่านทั้งหมด commit `feat: make distill and pdf jobs stoppable`

### Task 11: แชร์โปรเจค สมาชิก และผู้ดูแล (API)

**Files:**

- Create: `lib/auth/accounts.js`, `app/api/projects/[projectId]/members/route.js`, `app/api/users/route.js`, `app/api/users/[userId]/route.js`, `tests/accounts.test.mjs`, `tests/e2e/sharing.e2e.mjs`

**Interfaces (Produces):**

- `GET|POST|DELETE projects/[projectId]/members` ใช้ `username` GET และ POST เป็น `owner` DELETE เป็น `project` โดยสมาชิกลบได้เฉพาะตัวเอง และลบเจ้าของไม่ได้
- `GET|POST users`, `PATCH users/[userId]` รับ `disabled` และ `password` เป็น `admin`
- `removeMember(projectId, userId)`, `setUserDisabled(userId, disabled)`, `createUser({ username, password, role })`

- [ ] **Step 1: เทสต์ที่ล้ม** ทุกแถวของตาราง "เมื่อคนออกจากโปรเจคหรือบัญชีถูกปิด" ในสเปค, เอาออกแล้วเชิญกลับไม่มี key และงานเก่ายังเป็น 3, งานเก่าของคนที่ถูกเอาออกยังเปิดดูได้และมีชื่อโมเดล, ปิดผู้ดูแลสองคนสุดท้ายพร้อมกันต้องเหลืออย่างน้อยหนึ่ง, ชื่อซ้ำได้ 409
- [ ] **Step 2: เขียน `removeMember` และ `setUserDisabled`** ทุกอย่างใน `$transaction` เดียวตามลำดับ: ถอนสิทธิ์ → `stopTasks` → ลบ `ModelConfig` และแถวสมาชิก (เฉพาะเอาออก) หรือลบ session (เฉพาะปิดบัญชี) แล้ว `abortTasks` หลัง commit การกันผู้ดูแลคนสุดท้ายใช้ `UPDATE … WHERE` ที่มีเงื่อนไขนับผู้ดูแลที่เปิดอยู่ในคำสั่งเดียว
- [ ] **Step 3:** ทำซ้ำเทสต์เอาออกและปิดบัญชีผ่าน API กับงานทุกประเภทใน `processTask` รวม distill และแปลง PDF ผ่านแล้ว commit `feat: add project sharing and user management api`

### Task 12: หน้าแชร์และจัดการผู้ใช้

**Files:**

- Create: `components/home/ShareProjectDialog.js`, `app/admin/users/page.js`
- Modify: `components/home/ProjectCard.js`, `components/auth/AccountMenu.js`, blind test UI, `locales/*/translation.json`

- [ ] **Step 1:** ทำตามภาพร่างในสเปค การ์ดมีป้าย "แชร์กับฉัน" ปุ่มแชร์และลบมีเฉพาะเจ้าของ สมาชิกมีปุ่มออกจากโปรเจค เอาคนออก ออกเอง และปิดบัญชีต้องยืนยันพร้อมบอกว่างานที่กำลังทำจะหยุด Blind test ของคนอื่นดูได้อย่างเดียว
- [ ] **Step 2:** ลองในเบราว์เซอร์ด้วย A, B และผู้ดูแล ทั้งไทย/อังกฤษและจอมือถือ ใช้คีย์บอร์ดอย่างเดียวได้ เทสต์ชุด key ภาษาผ่าน แล้ว commit `feat: add sharing and user management screens`

### Task 13: Docker, Electron และเอกสาร

**Files:**

- Modify: `Dockerfile`, `docker-compose.yml`, `docker-entrypoint.sh`, `README.md`, `README.zh-CN.md`, `AGENTS.md`

- [ ] **Step 1:** compose ใช้ `build: .` พอร์ตและ volume เดิม ส่งต่อ `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `TRUST_PROXY`, `COOKIE_SECURE` อธิบายใน README พร้อมวิธีดูรหัสตั้งค่า ตั้งรหัสใหม่ผ่าน `docker exec` และกู้ไฟล์สำรอง
- [ ] **Step 2: ลอง Docker** ด้วย volume ชั่วคราว ชื่อ container ใหม่ และพอร์ตเครื่องอื่นที่ไม่ใช่ 1717 ไม่แตะ container เดิม: ฐานข้อมูลใหม่, ฐานข้อมูลเก่าที่คู่กับ `sql.json` ใหม่, เปิดซ้ำ, SQL ล้ม, ผู้ดูแลจาก env และ distill จนจบ
- [ ] **Step 3: ลอง Electron ที่แพ็กแล้ว** ด้วย `--user-data-dir` ชั่วคราว: ตั้งครั้งแรก, อัปเกรดฐานข้อมูลเก่า, เมนูตั้งรหัสใหม่
- [ ] **Step 4:** commit `docs: cover accounts in docker and desktop setup`

### Task 14: ตรวจรอบสุดท้าย

- [ ] **Step 1:** ไล่ทุกข้อใน "การทดสอบ" ของสเปค จับคู่กับชื่อเทสต์หรือผลที่ลองด้วยมือ ข้อที่ไม่มีให้เพิ่ม
- [ ] **Step 2:** รัน `npm test`, `npm run test:e2e`, `npm run lint` และ build จากโฟลเดอร์สะอาด แล้วค้น key ทดสอบใน log, ฐานข้อมูล, โฟลเดอร์โปรเจค, `public/` และ `.next/`
      Expected: ผ่านทั้งหมด พบ key ได้เฉพาะ `ModelConfig.apiKey`, token ได้เฉพาะ `ProjectMembers`
- [ ] **Step 3:** ให้ผู้ตรวจอ่าน diff ทั้ง branch โดยเน้นข้ามโปรเจค, key และการหยุดงาน แก้สิ่งที่พบ แล้วรายงานข้อที่ยังไม่ได้ลองตามจริง
