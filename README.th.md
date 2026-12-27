<div align="center">

<h1>MintSet Studio</h1>

<img src="https://img.shields.io/badge/license-AGPL--3.0-green.svg" alt="AGPL 3.0 License"/>
<img src="https://img.shields.io/badge/Next.js-15-black.svg" alt="Next.js 15"/>
<img src="https://img.shields.io/badge/Node.js-20.12%2B%20(%2024%20recommended%20)-339933.svg" alt="Node.js"/>

**สตูดิโอสมัยใหม่สำหรับสร้าง คัดกรอง และประเมินผลชุดข้อมูล (Dataset) สำหรับ Fine-tune โมเดล LLM**

[English](./README.md) | [ภาษาไทย](./README.th.md)

[ฟีเจอร์](#ฟีเจอร์หลัก) • [เริ่มต้นใช้งาน](#เริ่มต้นใช้งาน) • [Docker](#docker-compose) • [สถาปัตยกรรม](./ARCHITECTURE.th.md) • [License](#license)

</div>

> **MintSet Studio** เป็น fork อิสระที่ต่อยอดจาก [ConardLi/easy-dataset](https://github.com/ConardLi/easy-dataset) (AGPL-3.0) โดยมุ่งเน้นการใช้งานแบบ Web / Self-hosted (ถอด Electron ออกแล้ว) ระบบสิทธิ์ Multi-user และการทำงานกับชุดข้อมูลภาษาไทย/หลายภาษา

---

## ฟีเจอร์หลัก

- **ประมวลผลและแบ่งเอกสาร**: รองรับ PDF, Markdown, DOCX, EPUB และ TXT พร้อมการแบ่งข้อความแบบอิงโครงสร้าง, recursive, ความยาวคงที่ และตัวคั่นกำหนดเอง
- **สร้างชุดข้อมูลหลากหลายรูปแบบ**: Single-turn QA, Multi-turn Dialogue, Image QA (โฟลเดอร์/PDF/ZIP), Data Distillation จากหัวข้อ และ GA (Genre–Audience) Pairs
- **Tag Tree & Custom Prompts**: สร้างต้นไม้ป้ายกำกับอัตโนมัติและปรับแต่ง prompt รายโปรเจคพร้อมควบคุมภาษาผลลัพธ์
- **ออโต้ไพลอต**: ลากไฟล์มาวาง หรือพิมพ์หัวข้อให้ AI หาหน้าเว็บเอง แล้วกดเริ่มครั้งเดียว ระบบจะตัดข้อความ เขียนคำถามและคำตอบ แล้วตรวจให้ หรือจะให้ตรวจชุดข้อมูลที่มีอยู่ก็ได้ โมเดลผู้ตรวจ 2 ตัวเทียบทุกคำตอบกับเนื้อหาต้นฉบับ โมเดลผู้เขียนแก้ข้อที่ไม่ผ่าน และคัดข้อที่ยังผิดทิ้ง ก่อนเริ่มผู้ตรวจต้องสอบผ่านด้วยคำตอบที่จงใจทำผิด มีเพดานจำนวนครั้งที่ใช้ AI ไว้คุมค่าใช้จ่าย และเลือกส่งออกเฉพาะข้อที่พร้อมใช้ได้
- **ประเมินผลและ Blind Test**: สร้างชุดข้อสอบ (ถูก/ผิด, ตัวเลือก, ตอบสั้น, ปลายเปิด) ประเมินอัตโนมัติด้วย LLM-as-a-judge และเปรียบเทียบโมเดลแบบปิดชื่อ
- **Monitoring & Playground**: บันทึกการใช้ token, เวลาตอบสนอง (latency) และเปรียบเทียบผลจากหลายโมเดลพร้อมกัน
- **Export & Integration**: ส่งออกเป็น Alpaca, ShareGPT และ Multilingual-Thinking (JSON/JSONL), คู่คำตอบสำหรับ DPO จากข้อที่ออโต้ไพลอตแก้, Export แบบสมดุลตาม tag, สร้าง config ของ LLaMA Factory และอัปโหลดขึ้น Hugging Face Hub
- **ระบบสิทธิ์และ Multi-user**: รหัสตั้งค่าครั้งแรก (Setup Token), Login/Session, แชร์โปรเจค, API Keys แยกตามสมาชิก (ไม่ส่งกลับ browser) และการตรวจสิทธิ์ 2 ชั้น
- **รองรับหลายภาษา**: ไทย, อังกฤษ, จีน, ตุรกี, อิตาลี และโปรตุเกส (`locales/`)

---

## เริ่มต้นใช้งาน

### รันด้วย Node.js

ความต้องการระบบ: **Node.js 20.12+** (แนะนำ **Node 24** ตาม `.nvmrc`; การรัน `npm test` ต้องใช้ **Node 22.15+**)

```bash
git clone https://github.com/deepinbubblegum/MintSet-Studio.git
cd MintSet-Studio

npm install
npm run build
npm run start
```

สำหรับโหมดพัฒนา (Hot Reload):

```bash
npm run dev
```

เปิดเบราว์เซอร์ไปที่ `http://localhost:1717` ในการเปิดใช้งานครั้งแรก terminal จะแสดง **Setup Token** สำหรับสร้างบัญชีผู้ดูแลระบบคนแรกที่หน้า `/setup`

> **สำคัญ:** ต้องสตาร์ทแอปผ่าน `npm run dev` หรือ `npm run start` เสมอ (เรียก `scripts/start.cjs` → `server/launcher.cjs`) ห้ามรัน `next start` ตรง ๆ

### Docker Compose

`docker-compose.yml` จะ build image จากโค้ดในโฟลเดอร์ปัจจุบัน:

```bash
git clone https://github.com/deepinbubblegum/MintSet-Studio.git
cd MintSet-Studio

docker compose up -d --build
```

ดู Setup Token จาก log ของ container:

```bash
docker logs mintset-studio
```

ข้อมูลจะถูกเก็บไว้ใน `./prisma` และ `./local-db`

### ให้ AI หาข้อมูลจากเว็บ (ไม่บังคับ)

ออโต้ไพลอตหาข้อมูลเองได้ ถ้าไม่ตั้งค่าอะไรจะค้นจาก Wikipedia โปรแกรมฟรี 2 ตัวบน Docker ช่วยให้ทำได้มากขึ้น:

- **SearXNG** ค้นได้ทั้งเว็บ (ดาวน์โหลดราว 100 MB)
- **Crawl4AI** อ่านหน้าเว็บที่ต้องใช้เบราว์เซอร์ถึงจะมีเนื้อหา (ดาวน์โหลดราว 2.3 GB และใช้แรมได้ถึง 4 GB) ถ้าไม่ใช้ ให้ตัด 2 บรรทัดของมันกับ `--profile crawl` ออก

ใส่ที่อยู่ใน `.env.local` ซึ่ง Git ไม่เก็บ เปิดโปรแกรม แล้วรีสตาร์ตแอป:

```ini
# .env.local
SEARXNG_URL=http://localhost:8888
CRAWL4AI_URL=http://localhost:11235
CRAWL4AI_API_TOKEN=ข้อความสุ่มยาว ๆ
```

```bash
docker compose --env-file .env.local --profile search --profile crawl up -d searxng crawl4ai
```

ถ้ารัน MintSet Studio ใน Docker ด้วย ให้ใช้ที่อยู่ `http://searxng:8080` และ `http://crawl4ai:11235` แล้วเปิดทั้งหมดพร้อมกัน:

```bash
docker compose --env-file .env.local --profile search --profile crawl up -d --build
```

ทั้งสองตัวเข้าถึงได้จากเครื่องนี้เท่านั้น ควรอัปเดต Crawl4AI เสมอ เพราะมันเปิดหน้าเว็บของคนอื่น และควรตรวจว่าคุณมีสิทธิ์ใช้เนื้อหาที่หามาได้

---

## Environment Variables

| ตัวแปร | คำอธิบาย |
| :--- | :--- |
| `PORT` | พอร์ตสำหรับ `npm run start` และ `npm run dev` (ค่าเริ่มต้น `1717`) บน Docker ให้แก้การ map พอร์ตใน `docker-compose.yml` |
| `DATABASE_URL` | ที่อยู่ฐานข้อมูล SQLite (ค่าเริ่มต้น `file:./db.sqlite` ภายในโฟลเดอร์ `prisma/`) |
| `ADMIN_USERNAME` | (ไม่บังคับ) สร้างบัญชีผู้ดูแลคนแรกอัตโนมัติเมื่อเริ่มระบบครั้งแรก (ใช้คู่กับ `ADMIN_PASSWORD`) |
| `ADMIN_PASSWORD` | (ไม่บังคับ) รหัสผ่านผู้ดูแลคนแรก (8–128 ตัวอักษร) จะถูกข้ามหากมีบัญชีอยู่แล้ว |
| `TRUST_PROXY` | ตั้งเป็น `1` (ค่าอื่นไม่มีผล) เมื่อวางแอปไว้หลัง Reverse Proxy เพื่อให้อ่าน IP และ protocol จริงของ client ได้ |
| `SEARXNG_URL` | ไม่บังคับ ที่อยู่ของ SearXNG ที่ตอบเป็น JSON สำหรับออโต้ไพลอต |
| `CRAWL4AI_URL`, `CRAWL4AI_API_TOKEN` | ไม่บังคับ ที่อยู่และ token ของ Crawl4AI สำหรับหน้าเว็บที่ต้องใช้เบราว์เซอร์ |
| `COOKIE_SECURE` | `true` หรือ `false`: กำหนดค่า `Secure` ของ session cookie เอง ถ้าไม่ตั้ง จะเปิดเมื่อเข้าผ่าน HTTPS |

---

## การอัปเดตและสำรองข้อมูล

ควรสำรองโฟลเดอร์ `prisma/` (ฐานข้อมูล SQLite) และ `local-db/` (ไฟล์อัปโหลดและไฟล์ผลลัพธ์) ทุกครั้งก่อนอัปเดต:

- **Node.js**: หยุดแอป → สำรอง `prisma/` และ `local-db/` → `git pull` → `npm install` → `npm run build` → `npm run start`
- **Docker Compose**: หยุด container → สำรอง `prisma/` และ `local-db/` → `git pull` → `docker compose up -d --build`

### รีเซ็ตรหัสผ่าน

```bash
# Node.js
npm run reset-password -- <username>

# Docker
docker exec mintset-studio npm run reset-password -- <username>
```

---

## การทดสอบและตรวจ Lint

```bash
npm test          # Unit tests (ต้องใช้ Node 22.15+)
npm run lint      # ตรวจ ESLint
npm run test:e2e  # ทดสอบ E2E บนฐานข้อมูลชั่วคราว (หยุดแอปที่รันอยู่ก่อน)
```

---

## เอกสารเพิ่มเติม

- [คู่มือสำหรับ Agent (AGENTS.th.md)](./AGENTS.th.md) | [English (AGENTS.md)](./AGENTS.md)
- [ภาพรวมสถาปัตยกรรม (ARCHITECTURE.th.md)](./ARCHITECTURE.th.md) | [English (ARCHITECTURE.md)](./ARCHITECTURE.md)

---

## กิตติกรรมประกาศและอ้างอิง

MintSet Studio ต่อยอดจากโปรเจคโอเพนซอร์ส [ConardLi/easy-dataset](https://github.com/ConardLi/easy-dataset) เปเปอร์อ้างอิงต้นฉบับ: [arXiv:2507.04009](https://arxiv.org/abs/2507.04009)

## License

เผยแพร่ภายใต้สัญญาอนุญาต **AGPL-3.0** ดูรายละเอียดในไฟล์ [LICENSE](./LICENSE)
