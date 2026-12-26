# MintSet Studio — Architecture Overview

[English](./ARCHITECTURE.md) | [ภาษาไทย](./ARCHITECTURE.th.md)

## Overview

**MintSet Studio** is a full-stack Next.js 15 application backed by SQLite (via Prisma ORM) for generating, curating, evaluating, and exporting LLM fine-tuning datasets.

## High-Level Architecture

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

## Runtime Bootstrap

Every run mode (development, production, and Docker) starts through the shared launcher:

1. `scripts/prepare-db.cjs` checks `DATABASE_URL`, backs up the existing SQLite database if schema changes are pending, and runs `prisma db push`.
2. `scripts/start.cjs` invokes `server/launcher.cjs`, which:
   - Generates `INTERNAL_AUTH_SECRET` and a first-run `SETUP_TOKEN` (when no account exists).
   - Stamps client IP/protocol headers according to `TRUST_PROXY`.
   - Protects internal routes and handles graceful shutdown signals (`SIGINT`/`SIGTERM`).
3. In Docker, `docker-entrypoint.sh` verifies write permissions on `/app/prisma` and `/app/local-db`, initializes or upgrades the database via `scripts/upgrade-db.cjs` (`server/db-upgrade.cjs`), and launches `start.cjs`.

## Core Layers

### 1. Security & Multi-User Access (`lib/auth/`, `middleware.js`)

- **Default-deny middleware**: Rejects unauthenticated requests to protected pages and APIs by delegating session checks to `/api/internal/auth-check`.
- **Route guards**: API routes wrap handlers with `withAuth(scope, handler)` (`public`, `user`, `project`, `owner`, `admin`).
- **Password hashing**: Scrypt-based salted hashes in `server/password.cjs`.
- **Per-member secrets**: Project members store their own LLM API keys and Hugging Face / MinerU tokens, accessed strictly server-side via `lib/services/model-access.js`.

### 2. Document Processing (`lib/file/`)

- Supports PDF, Markdown, DOCX, EPUB, and TXT.
- Multiple splitting strategies: Markdown structure, recursive separators, fixed length, and custom delimiters.
- Stores uploaded files and derived artifacts under `local-db/<projectId>/`.

### 3. LLM Integration (`lib/llm/`)

- `lib/llm/core/index.js` exposes a unified `LLMClient` supporting both standard and streaming responses, reasoning/CoT extraction, vision input, and abort signals.
- Usage metrics (provider, model, tokens, latency, status) are logged asynchronously to `LlmUsageLogs`.
- Prompt templates live in `lib/llm/prompts/` and support project-level overrides (`CustomPrompts`) and language-aware generation (`lib/llm/common/prompt-language.js`).

### 4. Background Tasks & Services (`lib/services/`)

- **Tasks (`lib/services/tasks/`)**: File processing, question generation, answer generation, multi-turn generation, and data distillation with cancellation via `lib/services/task-context.js`.
- **Evaluation (`lib/services/eval/`, `lib/services/evaluation/`)**: Automated LLM-as-a-judge evaluation and scoring rubrics.
- **Blind Test (`lib/services/blind-test.js`)**: Side-by-side human comparison (Arena-style).
- **Images (`lib/services/images/`)**: Image QA datasets and PDF-to-image/ZIP imports.
- **GA Pairs (`lib/services/ga/`)**: Genre–Audience pairs for diverse question generation.

### 5. Data Model (`prisma/schema.prisma`)

Main entity groups:
- **Access**: `Users`, `Sessions`, `Projects`, `ProjectMembers`
- **Content**: `UploadFiles`, `Chunks`, `Tags`, `GaPairs`, `Images`
- **Datasets**: `Questions`, `QuestionTemplates`, `Datasets`, `DatasetConversations`, `ImageDatasets`
- **Evaluation**: `EvalDatasets`, `EvalResults`
- **Operations**: `ModelConfig`, `LlmProviders`, `LlmModels`, `CustomPrompts`, `Task`, `LlmUsageLogs`

## Internationalization

- `locales/` holds 6 translation packs: `en`, `th`, `zh-CN`, `tr`, `it`, `pt-BR`.
- Completeness across all locales is verified by `tests/locales.test.mjs`.
