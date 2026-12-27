<div align="center">

<h1>MintSet Studio</h1>

<img src="https://img.shields.io/badge/license-AGPL--3.0-green.svg" alt="AGPL 3.0 License"/>
<img src="https://img.shields.io/badge/Next.js-15-black.svg" alt="Next.js 15"/>
<img src="https://img.shields.io/badge/Node.js-20.12%2B%20(%2024%20recommended%20)-339933.svg" alt="Node.js"/>

**A modern dataset studio for creating, curating, and evaluating LLM fine-tuning datasets.**

[English](./README.md) | [ภาษาไทย](./README.th.md)

[Features](#features) • [Quick Start](#quick-start) • [Docker](#docker-compose) • [Architecture](./ARCHITECTURE.md) • [License](#license)

</div>

> **MintSet Studio** is an independent fork originally based on [ConardLi/easy-dataset](https://github.com/ConardLi/easy-dataset) (AGPL-3.0). It focuses on reliable web/self-hosted deployment (with Electron removed), multi-user access control, and strong Thai/multilingual dataset workflows.

---

## Features

- **Document Processing & Splitting**: PDF, Markdown, DOCX, EPUB, and TXT with structure-aware, recursive, fixed-length, and custom delimiter splitting.
- **Dataset Generation**: Single-turn QA, multi-turn dialogues, image QA (folder/PDF/ZIP), data distillation from topics, and GA (Genre–Audience) pairs.
- **Domain Tag Trees & Custom Prompts**: Auto-generated hierarchical tag trees and project-level prompt customization with language-aware output.
- **Autopilot**: Drop files in, or give it a topic and let it find web pages itself, and one run splits them, writes questions and answers, and checks them, or start it on the datasets you have. Two judge models check every answer against its source, a writer model corrects what they object to, and what stays wrong is rejected. The judges first have to notice answers that were made wrong on purpose, and a limit on AI requests keeps the cost known. Exports can take only what is ready.
- **Evaluation & Blind Testing**: Generate evaluation datasets (true/false, single/multiple choice, short answer, open-ended), run automated LLM-as-a-judge evaluations, and compare models via human blind tests.
- **Monitoring & Playground**: Token usage logging, API latency tracking, and side-by-side model comparison.
- **Export & Integration**: Alpaca, ShareGPT, and Multilingual-Thinking formats (JSON/JSONL), DPO pairs from the answers that the autopilot corrected, balanced tag export, LLaMA Factory config generation, and Hugging Face Hub upload.
- **Multi-User Auth & Security**: First-run setup token, login/sessions, project sharing, per-member API keys (never returned to the browser), and two-layer access control.
- **Multi-Language UI**: English, Thai, Chinese, Turkish, Italian, and Portuguese (`locales/`).

---

## Quick Start

### Run with Node.js (Recommended for Development)

Requirements: **Node.js 20.12+** (**Node 24** recommended via `.nvmrc`; `npm test` requires **Node 22.15+**).

```bash
git clone https://github.com/deepinbubblegum/MintSet-Studio.git
cd MintSet-Studio

npm install
npm run build
npm run start
```

For development with hot reload:

```bash
npm run dev
```

Open `http://localhost:1717`. On first start, the terminal displays a **setup token** for creating the first administrator account at `/setup`.

> **Important:** Always start the app via `npm run dev` or `npm run start` (which invoke `scripts/start.cjs` → `server/launcher.cjs`). Do not run `next start` directly.

### Docker Compose

`docker-compose.yml` builds the image from the current source checkout:

```bash
git clone https://github.com/deepinbubblegum/MintSet-Studio.git
cd MintSet-Studio

docker compose up -d --build
```

Check the logs for the first-run setup token:

```bash
docker logs mintset-studio
```

Data is persisted in the mounted `./prisma` and `./local-db` directories.

### Finding sources on the web (optional)

The autopilot can find its sources itself. Without any setup it searches Wikipedia. Two free programs in Docker let it do more:

- **SearXNG** searches the whole web (about 100 MB to download).
- **Crawl4AI** reads pages that show nothing without a browser (about 2.3 GB to download, and up to 4 GB of memory). Leave out its two lines and `--profile crawl` when you do not need it.

Write their addresses into `.env.local`, which Git ignores, start them, and restart the app:

```ini
# .env.local
SEARXNG_URL=http://localhost:8888
CRAWL4AI_URL=http://localhost:11235
CRAWL4AI_API_TOKEN=a long random text
```

```bash
docker compose --env-file .env.local --profile search --profile crawl up -d searxng crawl4ai
```

When MintSet Studio runs in Docker too, use `http://searxng:8080` and `http://crawl4ai:11235` as the addresses, and start everything together:

```bash
docker compose --env-file .env.local --profile search --profile crawl up -d --build
```

Both can only be reached from this computer. Keep Crawl4AI up to date, as it opens pages of strangers. Check whether you may use the texts that are found.

---

## Environment Variables

| Variable | Description |
| :--- | :--- |
| `PORT` | Port for `npm run start` and `npm run dev` (default: `1717`). In Docker Compose, edit the host port mapping in `docker-compose.yml`. |
| `DATABASE_URL` | SQLite database URL (default: `file:./db.sqlite` resolved inside `prisma/`). |
| `ADMIN_USERNAME` | Optional. Creates the initial admin account automatically on first start (when used with `ADMIN_PASSWORD`). |
| `ADMIN_PASSWORD` | Optional. Password for the initial admin account (8–128 characters). Ignored once any account exists. |
| `TRUST_PROXY` | Set to `1` (no other value works) when running behind a reverse proxy, so client IP and protocol headers are respected. |
| `SEARXNG_URL` | Optional. Address of a SearXNG that answers in JSON, for the autopilot. |
| `CRAWL4AI_URL`, `CRAWL4AI_API_TOKEN` | Optional. Address and token of a Crawl4AI server, for pages that need a browser. |
| `COOKIE_SECURE` | `true` or `false`: overrides the `Secure` attribute on session cookies. By default it is set when the request came over HTTPS. |

---

## Updating & Backups

### Back up before updating

Always copy both `prisma/` (SQLite database) and `local-db/` (uploaded files and generated artifacts) to a safe location before updating.

- **Node.js**: Stop the app → back up `prisma/` and `local-db/` → `git pull` → `npm install` → `npm run build` → `npm run start`
- **Docker Compose**: Stop the container → back up `prisma/` and `local-db/` → `git pull` → `docker compose up -d --build`

### Reset a password

```bash
# Node.js
npm run reset-password -- <username>

# Docker
docker exec mintset-studio npm run reset-password -- <username>
```

---

## Testing & Linting

```bash
npm test      # Unit tests (requires Node 22.15+)
npm run lint  # ESLint check
npm run test:e2e  # End-to-end tests against a temporary DB (stop running app first)
```

---

## Documentation

- [English Agent Guide](./AGENTS.md) | [คู่มือภาษาไทย (AGENTS.th.md)](./AGENTS.th.md)
- [English Architecture](./ARCHITECTURE.md) | [สถาปัตยกรรม (ARCHITECTURE.th.md)](./ARCHITECTURE.th.md)

---

## Acknowledgments & Citation

MintSet Studio is built on top of the open-source foundation of [ConardLi/easy-dataset](https://github.com/ConardLi/easy-dataset). Original research paper:

```bibtex
@misc{li2025easydataset,
  title={Easy Dataset: A Unified and Extensible Framework for Synthesizing LLM Fine-Tuning Data from Unstructured Documents},
  author={ConardLi et al.},
  year={2025},
  eprint={2507.04009},
  archivePrefix={arXiv},
  primaryClass={cs.CL},
  url={https://arxiv.org/abs/2507.04009}
}
```

## License

Licensed under **AGPL-3.0**. See [LICENSE](./LICENSE) for details.
