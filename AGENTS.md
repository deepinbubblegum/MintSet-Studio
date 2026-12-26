# MintSet Studio — Agent Guide

[English](./AGENTS.md) | [ภาษาไทย](./AGENTS.th.md)

## Project Overview

**MintSet Studio** is a web application for creating fine-tuning and evaluation datasets for Large Language Models (LLMs). It provides an end-to-end workflow from document ingestion and text splitting to question/answer generation, human blind testing, automated evaluation, and dataset export.

> MintSet Studio is an independent fork originally based on [ConardLi/easy-dataset](https://github.com/ConardLi/easy-dataset) (AGPL-3.0).

## Tech Stack

- **Frontend**: Next.js 15 (App Router), React 19, Material-UI v5, Jotai, Recharts, Framer Motion
- **Backend**: Node.js (`.nvmrc`: Node 24), Prisma ORM, SQLite (`prisma/db.sqlite`)
- **AI Integration**: OpenAI-compatible APIs, Ollama, Zhipu AI, OpenRouter, DeepSeek, SiliconFlow, Alibaba Bailian, MiniMax
- **Internationalization**: i18next (`en`, `th`, `zh-CN`, `tr`, `it`, `pt-BR`)
- **Deployment**: Docker / Docker Compose, Node.js self-hosting (Electron has been removed)
- **Package Manager**: `npm` (single lockfile: `package-lock.json`, used across local dev, CI, and Docker)

## Core Architecture

### Data Flow

```text
Document Upload → Text Splitting → Question Generation → Answer Generation → Evaluation / Blind Test → Dataset Export
```

### Directory Structure

```text
app/              # Next.js App Router pages and API routes (app/api/)
components/       # Feature-grouped React UI components
constant/         # Shared constants and defaults
hooks/            # Shared React hooks
lib/
  ├── api/        # Client API helpers
  ├── auth/       # Authentication, sessions, access control, setup, rate limiting
  ├── db/         # Prisma data access layer (one module per model)
  ├── file/       # Document parsers (PDF, DOCX, EPUB, MD, TXT) and text splitters
  ├── llm/        # Unified LLMClient, providers, prompt templates, usage logger
  ├── services/   # Business logic (tasks, questions, datasets, eval, images, GA, multi-turn)
  └── util/       # Shared utilities (redaction, formatting, CSV, logging)
locales/          # i18next translation JSON files
prisma/           # schema.prisma, sql.json, template generator
scripts/          # Operational scripts (start.cjs, prepare-db.cjs, upgrade-db.cjs, reset-password.cjs)
server/           # Shared server modules (launcher.cjs, db-upgrade.cjs, password.cjs)
tests/            # Unit tests (*.test.mjs) and E2E tests (tests/e2e/)
```

## Development Commands

```bash
# Install dependencies
npm install

# Prepare / push database schema (auto-backs up existing DB)
npm run db:push

# Development server (runs prepare-db.cjs + scripts/start.cjs --dev)
npm run dev

# Production build & start
npm run build
npm run start

# Lint
npm run lint

# Unit tests (requires Node 22.15+; Node 24 recommended via .nvmrc)
npm test

# End-to-end tests (rebuilds .next against a temporary DB; stop running app first)
npm run test:e2e

# Reset a user's password
npm run reset-password -- <username>
```

Running the app requires Node 20.12+. On first startup, the terminal prints a setup token used on `/setup` to create the first administrator account.

`npm run dev`, `npm run build`, and `npm run db:push` modify the SQLite database pointed to by `DATABASE_URL` (default: `prisma/db.sqlite`), creating a backup as `prisma/db-backup-*.sqlite` before making schema changes.

## Critical Conventions

### Authentication & Security

- **Always start via launcher**: Every mode starts through `server/launcher.cjs` (via `scripts/start.cjs`). It generates `INTERNAL_AUTH_SECRET` and the first-run setup token. **Do not** run `next start` directly.
- **Config changes**: After editing `next.config.js`, restart `npm run dev` manually.
- **Two-layer access check**:
  1. `middleware.js` denies all requests by default (checks via `/api/internal/auth-check`).
  2. Every API handler must be wrapped with `withAuth` (`lib/auth/guard.js`) and declare its scope: `public`, `user`, `project`, `owner`, or `admin`.
- **Secrets & API keys**: Each member manages their own API keys and tokens, read via `lib/services/model-access.js`. Never return keys to the browser or write them to logs.

### Database Changes

- When modifying the schema, update **both** `prisma/schema.prisma` and `prisma/sql.json`.
- `prisma/sql.json` may only add tables, columns, and indexes (no destructive statements like `DROP TABLE`).

### Code Style

- ES6+ syntax, modular files, `async`/`await`, explicit `try`/`catch` error handling, JSDoc comments where helpful.
- Conventional Commits (`feat:`, `fix:`, `refactor:`, `docs:`, etc.) enforced by Husky + commitlint.
- Use `npm test` and `npm run lint` before committing.

## Common Tasks

- **Add an LLM provider**: Create a provider under `lib/llm/core/providers/`, implement `chat` / `chatStreamAPI`, register it in `lib/llm/core/index.js`, and update UI settings.
- **Add a file format**: Add a processor under `lib/file/file-process/`, wire up format detection and upload validation, and update UI if needed.
- **Customize prompts**: Edit/add templates under `lib/llm/prompts/` (remember to support `lib/llm/common/prompt-language.js` and custom prompts).
- **Add an export format**: Update `components/export/` and format helpers in `lib/util/datasetFormat.js`.
- **Update translations**: Keep all 6 locales (`locales/*/translation.json`) in sync — verified by `tests/locales.test.mjs`.

## Docker Deployment

```bash
# Build and start with Docker Compose
docker compose up -d --build

# View setup token in logs
docker logs mintset-studio

# Reset a user's password inside the container
docker exec mintset-studio npm run reset-password -- <username>
```

For full environment variables, backup, and restore instructions, see [README.md](./README.md) (or [README.th.md](./README.th.md)).
