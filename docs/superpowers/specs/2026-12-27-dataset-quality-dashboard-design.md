# Dataset Quality & Health Dashboard — Design Spec

Date: 2026-12-27  
Project: MintSet Studio  
Status: Draft (awaiting approval)

## Intent & Why

MintSet Studio aims to stand out from the original Easy Dataset across three pillars: easier/smarter UX, higher-quality training data, and better team collaboration. This is **Project 1 of 3**: a **Dataset Quality & Health Dashboard** that gives creators an immediate, deterministic, zero-API-cost picture of how healthy a project's dataset is before training or exporting.

It builds directly on the existing `Datasets` model (no Prisma schema changes required) and applies the quality and safety lessons learned from the duplicate question detection review.

## Goals

- Provide a dedicated project page at `/projects/[projectId]/quality` showing:
  - **Overall Health Score (0–100)** with clear, documented deterministic weighting.
  - **Issue Breakdown Cards** (clickable to filter the issue list):
    - `empty_answer`: blank or whitespace-only answer
    - `short_answer`: `text` answer shorter than a configurable threshold (default `< 20` characters after trimming)
    - `missing_cot`: empty `cot` field (informational / warning, configurable in view)
    - `invalid_json`: `answerType === 'custom_format'` whose `answer` is not valid JSON
    - `exact_duplicate`: identical normalized `(question, answer)` pair (no auto-delete!)
    - `conflicting_answer`: identical normalized `question` with different non-empty answers; a warning, and not for questions made from a template, which ask the same about every chunk
    - `text_artifact`: suspicious text artifacts (invisible characters like `\u200B`, `\uFEFF`, but not the joiners of emoji, Persian and Hindi, replacement char `\uFFFD`, or broken Thai combining sequences where a combining vowel/tone mark has no base consonant)
    - `unconfirmed`: `confirmed === false` (readiness metric, informational)
    - `low_score`: `score > 0 && score < 3` (based on existing 0–5 rating/AI evaluation score)
  - **Distribution Charts** (using existing `recharts` dependency):
    - Score distribution histogram (`unscored`, `1`, `2`, `3`, `4`, `5`)
    - Label/tag distribution bar chart highlighting category imbalance
  - **Paginated Issue List** (server-side pagination, default 20 items/page) so projects with 10,000+ datasets stay responsive. Each row links straight to the existing editor `/projects/[projectId]/datasets/[datasetId]`.
  - **Export Readiness Summary** showing how many datasets pass all blocking checks (`empty_answer`, `invalid_json`, `text_artifact`, `exact_duplicate`) and linking to the Datasets page / export dialog.
- Add entry point button ("Dataset Health" / "สุขภาพ Dataset") on the Datasets page header (`/projects/[projectId]/datasets`) and optionally in the project navbar menu.
- Complete translations in all 6 locales (`en`, `th`, `zh-CN`, `tr`, `pt-BR`, `it`).

## Non-Goals

- No LLM API calls (100% deterministic, zero cost, fast).
- No Prisma schema changes or database migrations.
- No automatic deletion or silent mutation of datasets.
- No semantic / embedding-based similarity in v1.
- No multi-user assignment or edit history (those belong to Project 2).

## Anti-Goals (Must Avoid)

- **Never silently delete or pre-select datasets for deletion.** This page is for inspection, filtering, and navigating to edit.
- **Never strip meaningful symbols** (such as `++`, `#`, `<`, `>`, math operators) when normalizing for exact duplicate detection — only apply Unicode `NFC`, lowercase, collapse whitespace, and strip standard trailing/wrapping punctuation.
- **Never freeze the browser with thousands of rows.** All summary counts, charts, and paginated issue rows are computed server-side and returned in bounded pages.
- **Never leak cross-project data.** Every API call must verify project membership via `withAuth({ scope: 'project' })` and be registered in `tests/e2e/isolation.e2e.mjs`.
- **Never touch the live `DATABASE_URL` during testing.** Tests use isolated temporary SQLite databases.

## Constraints

- Reuse existing stack: Next.js 15 App Router, React 19, MUI v5, `recharts`, `axios`, `sonner`, `react-i18next`.
- Use MintSet Studio's mint-teal palette (`#0D9488` / `#10B981`) and work cleanly in both light and dark mode.
- Follow Conventional Commits on a dedicated feature branch (e.g., `feature/dataset-quality-dashboard`).
- Pass `tests/locales.test.mjs`, `tests/route-policy.test.mjs`, new unit tests, `npm test`, `npm run lint`, and `tests/e2e/isolation.e2e.mjs`.

## Approaches Considered

### Option A: Modal dialog inside the Datasets page
- Pros: Small diff, fewer files, no new route.
- Cons: Too cramped for score/label charts and paginated issue browsing; doesn't feel like a signature differentiator.

### Option B: Dedicated `/projects/[projectId]/quality` Health Dashboard *(Selected)*
- Pros: Strong signature feature clearly differentiating MintSet Studio from Easy Dataset; plenty of space for charts, KPI cards, and paginated issue exploration; easy to extend later with Project 2 (edit history / review queue) and Project 3 (guided pipeline).
- Cons: Slightly larger scope (adds one page, one API route, isolation test entry, and 6-locale strings).

## Proposed Architecture

1. **Pure Analysis Utility — `lib/util/dataset-quality.js`**
   - `analyzeDatasets(rows, options)`: deterministic single-pass analyzer computing:
     - `total`, `healthScore` (0–100), `readyCount` (rows passing all blocking checks)
     - `issueCounts`: counts per issue code
     - `scoreDistribution`: bucketed counts for `unscored`, `1`–`5`
     - `labelDistribution`: top labels sorted by count descending (with `other` rollup if > 12 labels)
     - `issuesByRow`: array of issue codes per dataset id (blocking vs warning vs info)
   - `normalizeForExactMatch(text)`: `NFC`, lowercase, collapse whitespace, trim standard punctuation while preserving operators/code symbols.
   - `hasTextArtifact(text)`: checks `\u200B`, `\uFEFF`, `\uFFFD`, and stray leading/orphaned Thai combining marks (`[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]`).
   - Clear health score formula: start at `100`, deduct weighted penalties strictly bounded by ratio of affected rows (so score scales fairly for both 10 rows and 10,000 rows, clamped to `[0, 100]`):
     - Blocking issues (`empty_answer`, `invalid_json`): up to 40 pts
     - `exact_duplicate` (excess rows): up to 20 pts
     - `text_artifact`: up to 15 pts
     - `short_answer`: up to 15 pts
     - `low_score`: up to 10 pts
     - The score is never higher than the percentage of rows that are ready

2. **API Endpoint — `app/api/projects/[projectId]/datasets/quality/route.js`**
   - `GET` wrapped with `withAuth({ scope: 'project' })`.
   - Query params:
     - `issue`: optional filter (`all` | `any_issue` | specific issue code)
     - `page`: 1-based page number (default `1`)
     - `pageSize`: clamped `1..100` (default `20`)
     - `minAnswerLength`: clamped `1..200` (default `20`)
   - Selects only lightweight columns from `db.datasets.findMany({ where: { projectId } })`: `id`, `question`, `answer`, `answerType`, `cot`, `score`, `confirmed`, `questionLabel`, `tags`, `createAt`, `updateAt`.
   - Returns `{ summary, scoreDistribution, labelDistribution, items, pagination }` where `items` contains only the requested page of rows (with `issues: string[]` and truncated previews of `question`/`answer`).

3. **UI Page — `app/projects/[projectId]/quality/page.js`**
   - MintSet Studio Health Header with overall score badge/ring, readiness pill, refresh button, and "Back to Datasets" link.
   - Summary KPI cards for each issue category (clicking toggles active filter and resets to page 1).
   - Two responsive `recharts` cards: Score Distribution & Label Balance.
   - Paginated Issue Table with MUI `Pagination`, issue chips, status chips (`confirmed`, `score`), and direct "Edit" button linking to `/projects/[projectId]/datasets/[datasetId]`.
   - Clean empty state when a project has 0 datasets and celebratory state when 0 issues are found.

4. **Entry Points & Tests**
   - Add a "Dataset Health" button linking to `/projects/[projectId]/quality` in `app/projects/[projectId]/datasets/page.js` (and `NavigationTabs` / `MobileDrawer` if clean — left to builder).
   - Add `tests/dataset-quality.test.mjs` covering every issue rule, Thai combining mark edge cases, symbol preservation (`C++`/`C#`), health score bounds, and 10,000-row performance benchmark.
   - Register `GET /api/projects/${projectId}/datasets/quality` in `tests/e2e/isolation.e2e.mjs`.
   - Add `quality.*` translation keys to all 6 locales (`en`, `th`, `zh-CN`, `tr`, `pt-BR`, `it`).

## Left to the Builder

- Exact MUI layout spacing, icons, and chart heights (matching `components/ThemeRegistry.js`).
- Whether to put the navigation link only in the Datasets page header or also inside the project navigation menu (Datasets page header is required).
- Pagination controls and keyboard-accessible focus states on clickable KPI filter cards.
