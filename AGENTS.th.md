# MintSet Studio — คู่มือสำหรับ Agent

[English](./AGENTS.md) | [ภาษาไทย](./AGENTS.th.md)

## ภาพรวมโปรเจค

**MintSet Studio** เป็นเว็บแอปพลิเคชันสำหรับสร้างชุดข้อมูล (Dataset) เพื่อใช้ Fine-tune และประเมินผลโมเดลภาษาขนาดใหญ่ (LLM) ครอบคลุมตั้งแต่การอัปโหลดเอกสาร การแบ่งข้อความ การสร้างคำถาม–คำตอบ การทำ Blind Test การประเมินผลอัตโนมัติ ไปจนถึงการ Export ชุดข้อมูล

> MintSet Studio เป็น fork อิสระที่ต่อยอดจาก [ConardLi/easy-dataset](https://github.com/ConardLi/easy-dataset) (AGPL-3.0)

## Tech Stack

- **Frontend**: Next.js 15 (App Router), React 19, Material-UI v5, Jotai, Recharts, Framer Motion
- **Backend**: Node.js (`.nvmrc`: Node 24), Prisma ORM, SQLite (`prisma/db.sqlite`)
- **AI Integration**: OpenAI-compatible APIs, Ollama, Zhipu AI, OpenRouter, DeepSeek, SiliconFlow, Alibaba Bailian, MiniMax
- **Internationalization**: i18next (`en`, `th`, `zh-CN`, `tr`, `it`, `pt-BR`)
- **Deployment**: Docker / Docker Compose และ Node.js self-hosting *(ถอด Electron ออกแล้ว)*
- **Package Manager**: `npm` (ใช้ `package-lock.json` ตัวเดียวทั้ง local, CI และ Docker)

## สถาปัตยกรรมหลัก

### Data Flow

```text
อัปโหลดเอกสาร → แบ่งข้อความ (Chunks) → สร้างคำถาม → สร้างคำตอบ → ประเมินผล / Blind Test → Export Dataset
```

### โครงสร้างโฟลเดอร์

```text
app/              # หน้าเว็บ Next.js App Router และ API routes (app/api/)
components/       # คอมโพเนนต์ UI แยกตามฟีเจอร์
constant/         # ค่าคงที่และค่าเริ่มต้นที่ใช้ร่วมกัน
hooks/            # React hooks ที่ใช้ร่วมกัน
lib/
  ├── api/        # ตัวช่วยเรียก API ฝั่ง client
  ├── auth/       # Authentication, session, access control, setup, rate limit
  ├── db/         # Prisma data access layer (แยกตาม model)
  ├── file/       # ตัวแปลงเอกสาร (PDF, DOCX, EPUB, MD, TXT) และตัวแบ่งข้อความ
  ├── llm/        # Unified LLMClient, providers, prompts และ usage logger
  ├── services/   # Business logic (tasks, questions, datasets, eval, images, GA, multi-turn)
  └── util/       # ยูทิลิตี้ที่ใช้ร่วมกัน (redact, formatting, CSV, logging)
locales/          # ไฟล์คำแปล i18next
prisma/           # schema.prisma, sql.json, สคริปต์สร้าง template
scripts/          # สคริปต์รันระบบ (start.cjs, prepare-db.cjs, upgrade-db.cjs, reset-password.cjs)
server/           # โมดูลแกนกลางฝั่งเซิร์ฟเวอร์ (launcher.cjs, db-upgrade.cjs, password.cjs)
tests/            # Unit tests (*.test.mjs) และ E2E tests (tests/e2e/)
```

## คำสั่งที่ใช้บ่อยในการพัฒนา

```bash
# ติดตั้ง dependencies
npm install

# เตรียม / push schema ฐานข้อมูล (สำรองไฟล์ DB เดิมอัตโนมัติ)
npm run db:push

# รันโหมดพัฒนา (เรียก prepare-db.cjs + scripts/start.cjs --dev)
npm run dev

# Build และรันโหมด Production
npm run build
npm run start

# ตรวจ lint
npm run lint

# รัน unit tests (ต้องใช้ Node 22.15+; แนะนำ Node 24 ตาม .nvmrc)
npm test

# รัน E2E tests (จะ build .next ใหม่บน DB ชั่วคราว; ควรหยุดแอปที่รันอยู่ก่อน)
npm run test:e2e

# รีเซ็ตรหัสผ่านผู้ใช้
npm run reset-password -- <username>
```

การรันแอปต้องใช้ Node 20.12+ เมื่อเปิดใช้งานครั้งแรก terminal จะแสดง Setup Token สำหรับสร้างบัญชีผู้ดูแลระบบคนแรกที่หน้า `/setup`

## ข้อกำหนดสำคัญ

### Authentication & Security

- **ต้องสตาร์ทผ่าน launcher เสมอ**: ทุกโหมดต้องรันผ่าน `server/launcher.cjs` (ผ่าน `scripts/start.cjs`) เพื่อสร้าง `INTERNAL_AUTH_SECRET` และ Setup Token **ห้าม**รัน `next start` ตรง ๆ
- **เมื่อแก้ `next.config.js`**: ให้รีสตาร์ท `npm run dev` ด้วยตนเอง
- **การตรวจสิทธิ์ 2 ชั้น**:
  1. `middleware.js` ปฏิเสธทุก request เป็นค่าเริ่มต้น (ตรวจสอบผ่าน `/api/internal/auth-check`)
  2. API route ทุกตัวต้องครอบด้วย `withAuth` (`lib/auth/guard.js`) และระบุ scope: `public`, `user`, `project`, `owner` หรือ `admin`
- **API Keys & Tokens**: แยกตามสมาชิกแต่ละคน อ่านผ่าน `lib/services/model-access.js` ห้ามส่งกลับ browser และห้ามเขียนลง log

### การแก้ไขฐานข้อมูล

- เมื่อแก้ schema ต้องอัปเดตทั้ง `prisma/schema.prisma` และ `prisma/sql.json`
- `prisma/sql.json` อนุญาตเฉพาะการเพิ่ม table, column และ index เท่านั้น (ห้ามคำสั่งลบ/ทำลายข้อมูล เช่น `DROP TABLE`)

### มาตรฐานโค้ด

- ใช้ ES6+, `async`/`await`, `try`/`catch` และเขียนแบบ modular
- ใช้ Conventional Commits (`feat:`, `fix:`, `refactor:`, `docs:` ฯลฯ) ตรวจด้วย Husky + commitlint
- รัน `npm test` และ `npm run lint` ก่อน commit

## การรันด้วย Docker

```bash
# Build และรันด้วย Docker Compose
docker compose up -d --build

# ดู Setup Token ใน log
docker logs mintset-studio

# รีเซ็ตรหัสผ่านใน container
docker exec mintset-studio npm run reset-password -- <username>
```

ดูรายละเอียด Environment Variables, การสำรอง และการกู้คืนข้อมูลได้ที่ [README.th.md](./README.th.md) (หรือ [README.md](./README.md))
