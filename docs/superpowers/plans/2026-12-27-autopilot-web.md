# Autopilot Web Sources Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans. Steps are test first.

**Goal:** the autopilot finds web pages about a topic, keeps them as documents, and makes datasets from them.

**Architecture:** a guarded page reader, a small search module, and one step `findPages` that runs before `makeDatasets` and keeps its place in `detail.web`.

**Spec:** docs/superpowers/specs/2026-12-27-autopilot-web-design.md

## Global Constraints

- No new dependency. Node 20.12+ must run it.
- No option or variable turns the address guard off.
- Six locales, four prompt languages.

## Tasks

1. **Page reader** `lib/util/web-page.js`: `fetchPublic(url, { accept, isAllowed })` -> `{ url, type, text }`, `htmlToMarkdown(html)` -> `{ title, text }`. Tests `tests/web-page.test.mjs`: private addresses by number, name and redirect; ports; login data in the address; size after unpacking; time; types; TIS-620; main text only.
2. **Search** `lib/services/autopilot/web-search.js`: `searchSearxng(base, query, sites)`, `searchWikipedia(query)`, both -> `{ url, title }[]`; `readSource(url, robots)` -> `{ url, title, text }`. `lib/util/web-sites.js`: `parseSites(text)`, `isOnSites(url, sites)`.
   Crawl4AI reads a page that `fetchPublic` could open and that has fewer than 500 letters. Addresses are server variables.
3. **Finding step** `lib/services/autopilot/find-pages.js`: `findPages({ task, state, save, limit })`. Prompts `searchQueries` and `pageCheck`. Column `sourceUrl`. The file's id is saved in the state before its row. Tests: both sources, every reason to change, stop at every request, budget.
4. **Route and page:** POST `{ topic, maxPages, sites }`; GET adds `hasSearxng`, and looks for files of the last run that has some. Form, status, link in the file list, 6 locales, compose profiles `search` and `crawl`, README.
5. **Checks:** unit, lint, build, e2e, browser script alone, review.

## Review Focus

- A stop during a fetch must stop the task, not count as an unreadable page.
- A run that found nothing must not hide what an earlier run left.
- A page name in Thai must fit in 255 bytes.
- The same page through two addresses gives one document.
- SearXNG that is blocked answers 200 without results.
