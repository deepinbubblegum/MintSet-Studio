# MintSet Studio — ภาพรวมสถาปัตยกรรม

[English](./ARCHITECTURE.md) | [ภาษาไทย](./ARCHITECTURE.th.md)

## ภาพรวม

**MintSet Studio** เป็นเว็บแอปพลิเคชันแบบ Full-stack ด้วย Next.js 15 ที่ใช้ SQLite (ผ่าน Prisma ORM) สำหรับสร้าง คัดกรอง ประเมินผล และ Export ชุดข้อมูล (Dataset) สำหรับการ Fine-tune โมเดล LLM

## แผนภาพสถาปัตยกรรมระดับสูง

```mermaid
flowchart TD
    Browser["Web Browser (React 19 + MUI v5)"] --> MW["middleware.js (Default-Deny Gate)"]
    MW --> AuthCheck["/api/internal/auth-check"]
    MW --> App["Next.js App Router (Pages + API Routes)"]
    App --> Guard["withAuth (lib/auth/guard.js)"]
    Guard --> Services["Business Services (lib/services/)"]
    Services --> FileProc["File Processing & Splitting (lib/file/)"]
    Services --> LLM["Unified LLMClient (lib/llm/)"]
    Services --> DB["Data Access Layer (lib/db/)"]
    DB --> Prisma["Prisma ORM"]
    Prisma --> SQLite["SQLite (prisma/db.sqlite)"]
    Services --> LocalDB["Project Files (local-db/)"]
```

## การเริ่มต้นระบบ (Runtime Bootstrap)

ทุกโหมดการทำงาน (Development, Production และ Docker) เริ่มต้นผ่าน launcher ตัวเดียวกัน:

1. `scripts/prepare-db.cjs` ตรวจสอบ `DATABASE_URL` สำรองไฟล์ SQLite เดิมเมื่อมีการเปลี่ยน schema และรัน `prisma db push`
2. `scripts/start.cjs` เรียก `server/launcher.cjs` เพื่อ:
   - สร้าง `INTERNAL_AUTH_SECRET` และ `SETUP_TOKEN` (กรณีเริ่มใช้งานครั้งแรกที่ยังไม่มีบัญชีผู้ใช้)
   - จัดการ header ที่อยู่ client ตามค่า `TRUST_PROXY`
   - ป้องกัน internal route และรองรับการปิดเซิร์ฟเวอร์อย่างนุ่มนวล (`SIGINT`/`SIGTERM`)
3. บน Docker ไฟล์ `docker-entrypoint.sh` จะตรวจสอบสิทธิ์การเขียนใน `/app/prisma` และ `/app/local-db` สร้างหรืออัปเกรด DB ผ่าน `scripts/upgrade-db.cjs` (`server/db-upgrade.cjs`) แล้วค่อยเปิด `start.cjs`

## ชั้นการทำงานหลัก (Core Layers)

### 1. ระบบความปลอดภัยและ Multi-User (`lib/auth/`, `middleware.js`)

- **Default-deny middleware**: ปฏิเสธ request ที่ยังไม่ยืนยันตัวตนโดยส่งไปตรวจผ่าน `/api/internal/auth-check`
- **Route guards**: API route ทุกตัวครอบด้วย `withAuth(scope, handler)` (`public`, `user`, `project`, `owner`, `admin`)
- **Password hashing**: ใช้ scrypt พร้อม salt ใน `server/password.cjs`
- **API Keys แยกตามผู้ใช้**: สมาชิกแต่ละคนเก็บคีย์ LLM และโทเคน Hugging Face / MinerU ของตัวเอง อ่านฝั่งเซิร์ฟเวอร์เท่านั้นผ่าน `lib/services/model-access.js`

### 2. การประมวลผลเอกสาร (`lib/file/`)

- รองรับ PDF, Markdown, DOCX, EPUB และ TXT
- รองรับการแบ่งข้อความหลายวิธี: โครงสร้าง Markdown, recursive separators, fixed length และตัวคั่นกำหนดเอง
- จัดเก็บไฟล์อัปโหลดและผลลัพธ์ไว้ใน `local-db/<projectId>/`

### 3. การเชื่อมต่อ LLM (`lib/llm/`)

- `lib/llm/core/index.js` รวมศูนย์การเรียกผ่าน `LLMClient` เดียว รองรับทั้งแบบปกติและ Streaming, การแยก Chain-of-Thought (CoT), Vision model และ Abort signal
- บันทึกสถิติการใช้งาน (provider, model, tokens, latency, status) ลงตาราง `LlmUsageLogs`
- เทมเพลต prompt อยู่ใน `lib/llm/prompts/` รองรับการแก้ไขรายโปรเจค (`CustomPrompts`) และควบคุมภาษาผ่าน `lib/llm/common/prompt-language.js`

### 4. งานพื้นหลังและ Services (`lib/services/`)

- **Tasks (`lib/services/tasks/`)**: ประมวลผลไฟล์, สร้างคำถาม, สร้างคำตอบ, สร้างบทสนทนาหลายรอบ และ Data Distillation รองรับการสั่งหยุดผ่าน `lib/services/task-context.js`
- **Evaluation (`lib/services/eval/`, `lib/services/evaluation/`)**: ประเมินคำตอบอัตโนมัติด้วย LLM-as-a-judge
- **Blind Test (`lib/services/blind-test.js`)**: เปรียบเทียบคำตอบ 2 โมเดลแบบปิดชื่อ (Arena)
- **Images (`lib/services/images/`)**: ชุดข้อมูล Image QA และการนำเข้า PDF / ZIP
- **GA Pairs (`lib/services/ga/`)**: สร้างคู่ Genre–Audience เพื่อเพิ่มความหลากหลายของคำถาม

### 5. โครงสร้างข้อมูล (`prisma/schema.prisma`)

กลุ่มตารางหลัก:
- **สิทธิ์และการเข้าถึง**: `Users`, `Sessions`, `Projects`, `ProjectMembers`
- **เนื้อหาต้นทาง**: `UploadFiles`, `Chunks`, `Tags`, `GaPairs`, `Images`
- **ชุดข้อมูล**: `Questions`, `QuestionTemplates`, `Datasets`, `DatasetConversations`, `ImageDatasets`
- **การประเมินผล**: `EvalDatasets`, `EvalResults`
- **ระบบและการตั้งค่า**: `ModelConfig`, `LlmProviders`, `LlmModels`, `CustomPrompts`, `Task`, `LlmUsageLogs`

## การรองรับหลายภาษา (i18n)

- `locales/` รองรับ 6 ภาษา: `en`, `th`, `zh-CN`, `tr`, `it`, `pt-BR`
- ความครบถ้วนของคีย์คำแปลทุกภาษาถูกตรวจสอบอัตโนมัติโดย `tests/locales.test.mjs`
