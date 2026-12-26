# Login and sharing: decisions and open points

Copied from the work log. Branch feature/login-and-sharing, 692fa00..10090ad.

## Rulings I made

- Ruling R1: Task 7 drops both tokens from PUT tasks, Task 8 routes them to saveUserTokens — the helper does not exist in 7 — costs nothing, tokens already unusable between 5 and 8.
- Ruling R2: Task 7 validates `note` ids and file names but still accepts legacy modelInfo and note.vsionModel; Task 9 replaces them with ids — loader arrives in 8 — a forgotten legacy field would keep a key in Task, Task 9 tests cover it.
- Ruling R3: background tasks may not run between Task 8 and Task 9 — processors change in 9 — only the unshipped branch is affected.
- Ruling R4: no browser test framework is installed and none may be added; Task 6 tests the 401 rule as a plain function and checks the screens in a real browser — costs automated UI coverage.
- Ruling R5: packaging in Task 13 runs with a scratch DATABASE_URL.
- Ruling R6: commit trailer names the model that wrote the commit (Sonnet here) — it is what that agent's harness requires and is accurate — cosmetic.
- Ruling R7: Task 1 implementer used web-fetch twice against the no-subagent rule — read-only public pages, no project data — no effect on the code.
- Ruling R8 (Task 2): the brief's "failing statement keeps the backup" is replaced: run the statements once in a transaction that is always rolled back BEFORE the backup, so an upgrade that cannot succeed throws without writing a backup — endless backups under Docker's restart policy can fill the disk, and a rolled-back failure leaves the database unchanged, so no backup is needed for it — if wrong: a failure that appears only in the second run still writes one backup per start.
- Ruling R8 WITHDRAWN before use: the approved spec's test list requires a usable backup after a failed statement. Replaced by R8b (Task 2): VACUUM INTO a unique temporary name, compare with the newest db-backup-*.sqlite, reuse that one and drop our own temporary file when identical, else rename to the final name — one backup per database state, nothing the user has is deleted, no "unchanged" marker to get wrong — costs reading both files once per upgrade.
- Ruling R9 (Task 3): scrypt N=32768 r=8 p=3 and cookie name easy_dataset_session — the spec names neither; the parameters are an OWASP-listed setting at 32 MiB per hash — parameters live in the stored hash, so they can change later.
- Ruling R10 (Task 3): rotateSession gets an optional third parameter `tx`, like createSession — the password route (Task 5) must save the new hash and end old sessions atomically — additive, no cost.
- Ruling R11 (Task 4): no second listener to stop a program taking 127.0.0.1:PORT after start — anything able to do that already runs on this machine, where it can usually read the database and process memory, and an accidental late clash is rare — if wrong: a local program from another OS user on Windows could capture the per-run secret and call internal routes until restart. Put before the final reviewer.
- Ruling R12: Task 7 is split into parts A, B, C (task-7-split.md), each with its own implementer and review — 95 routes do not fit one context — costs two more reviews.
- Ruling R13: POST images is scope project plus an admin check in the route — scope admin alone skips the project access check — accepted.
- Ruling R14: GA default model (review finding 3) is a written requirement of Part 7B, not fixed in 7A — its routes get a `user` only when 7B wraps them — GA stays broken for one part on an unshipped branch.
- Ruling R15: deleting a file keeps deleting an old foreign question that uses its chunk — required key, no wrapped route can create such a row — an odd old row loses one question.
- Ruling R16: batch answer generation keeping a deleted question selected is deferred as Minor — valid questions still run and the list reloads — a stale tick until the next action.
- Ruling R17: blind test names in API answers stay as before this branch — the spec asks nothing here, my review prompt worded it too widely, the voting screen hides them and the list card shows the pair on purpose — a voter who opens developer tools can peek at their own test.
- Ruling R18: replacing keys in provider error text stays in Task 9 step 3 (central, in LLMClient) — unshipped branch, same code changes there anyway — must be verified in Task 9 for evaluation errorMessage, task note/detail, stepInfo and monitoring failureReason.
- Ruling R19: in Task 8, routes that create a Task accept modelConfigId (or model.id), load the model on the server and store it in modelInfo as processors expect today; Task 9 removes the key from the row — keeps background tasks working between 8 and 9, so R3 is no longer needed — key stays in Task rows for one more task, publicTask hides it.
- Ruling R20: Ollama stays out of the vision model choice, as before this branch — making it work is a feature nobody asked for.
- Ruling R21: successful relay answers are redacted only for keys of 8 or more characters; error answers always — a short dummy key is no secret — a real key under 8 characters could reach the server log through pdf2md-js.
- Ruling R22: the multi-turn rerun reading `conversations` instead of `data` is fixed now although older — a stop now makes reruns normal and each repeat costs the person money.
- Ruling R23: Minor 1 (a key saved at the moment of removal can stay) is fixed as the first commit of Task 12 and reviewed there, not deferred — the spec says the key is deleted — saves one review seat.
- Ruling R24: an empty answer counts as failed and allows no vote — nothing to compare — a model that always answers with nothing blocks that question, stopping is the way out.
- Ruling R25: @hyzyla/pdfium stays undeclared; NODE_PATH solves it in the image, npm install works — the approved plan forbids new packages — source installs with pnpm keep the older fault; put to the user at the end.
- Ruling R26: README.tr.md gets one short warning line only; updating the Turkish documents is out of scope.
- Ruling R27: the five new README minors go into Task 14's first commit and are reviewed in the final review.
- Ruling R28: the one final fix wave takes both Important, minors 1-4 and a README warning about Next 14; dead older code and all "later" items stay out — small and tied to data or money, the rest is not — the "later" list stays open.

## Deferred minors

The final reviewer judged that none must be fixed before the merge. Some were settled later.

- Task 1: minor (deferred): server-boundary test never asserts that client roots were found (tests/server-boundary.test.mjs:30)
- Task 1: minor (deferred): server-boundary test misses function-level 'use server' (tests/server-boundary.test.mjs:15)
- Task 1: minor (deferred): package-lock.json gained libc metadata
- Task 2: minor (deferred): prepare-db needs Node 20.12+, no `engines` in package.json (docs, Task 13)
- Task 2: minor (deferred): no foreign_key_list assertion for the edited 1.3.6 entry
- Task 2: minor (deferred): a process killed mid-backup can leave partial-_.sqlite, or an empty db-backup-_ file
- Task 2: minor (deferred): backup reuse compares only the newest-named file; local-time names from another timezone can defeat it (db-upgrade.cjs:60-65) — compare all, size first
- Task 3: minor (deferred): stored hash cost numbers trusted, extra `$` field accepted (needs a damaged DB row)
- Task 3: minor (deferred): a login straddling a window edge refunds the newer window (rate-limit.js:59)
- Task 4: minor (deferred): the 500 fallback keeps headers a handler already set (launcher.cjs:114)
- Task 5: minor (deferred): keys survive in Task.modelInfo that is not a JSON object (setup.js:72); publicTask in Task 9 must filter, final review decides on blanking
- Task 6: minor (deferred): ChangePasswordDialog repeats AuthForm's submit/field code (~20 lines)
- Task 6: minor (deferred): a 401 in flight during a password change can open the login page
- Task 7A: minor (deferred): names like `A: notes.md` stored on Linux/Docker are now refused
- Task 7A: minor (deferred): a project with a stored id like `../outside` answers 404 on DELETE and stays in the list
- Task 7A: minor (deferred): FileUploader reload resets the chosen vision model to the first one (text-split/page.js:283,308)
- Task 7B: minor (deferred): two near-identical withOwnChunk helpers (questions.js:4, evalDatasets.js:4)
- Task 7B: minor (deferred): batch file/image deletes keep a general error; batch answer generation leaves a deleted question selected; export without a selection pages by offset
- Task 7B: minor (deferred): three console.error lines print imageName (image-datasets routes); malformed JSON to datasets/export gives 500 instead of 400; LocalExportTab.js:78 builds an unused ?confirmed= URL
- Task 7C: minor (deferred): policy test fails on the three commits before 29dcc17 (no bisecting there)
- Task 8: minor (deferred): the upload area still needs a model even for splitting that needs none (same as before this branch)
- Task 8: minor (deferred): a judge or blind-test pair with the same provider and model name but different address is refused (as before); file task with some failed files ends as completed (as before)
- Task 8: minor (deferred): the message for a model without an endpoint talks about the key; same-named models look identical in evaluation lists; PdfSettings.js seems never rendered
- Task 9: minor (deferred): redaction with a placeholder key such as `ollama` changes ordinary text; HTML- or double-escaped keys are not caught
- Task 9: minor (deferred): recovery can misjudge a task's age if the clock is set back
- Task 9: minor (deferred): a blind test stopped from elsewhere shows a cut answer with no explanation (carry to 12)
- Task 10: minor (deferred): running multi-turn distillation again makes duplicate conversations; projects with two "Distilled Content" blocks are not repaired; pdf2md-js leaves out a failed page and the task still ends as done (as before)
- Task 10: minor (deferred): tasks/index.js:79 writes a failure reason to note only; publicReason hides only the data folder path
- Task 11: minor (deferred): expected conflicts (repeated invitation, taken name) are logged as prisma errors; pointless spread in accounts.test.mjs:156; shared controller memory not measured on Node 20 / Electron 35
- Task 12: minor (deferred): blue text hard to read in the dark theme; a view-only blind test does not refresh by itself; asking again after one failed answer pays for the good one twice; some older blind-test texts are fixed Chinese or English
- Task 12: minor (deferred): blind-test answer text nearly invisible in the dark theme (github-markdown-light.css, older); the failure alert squeezes the answers in a short window; partial answer can be voted on if a stop request fails (by reading)

- Final fix wave: committed 10090ad, scoped re-review dispatched
- Final fix wave: 6 addressed, 0 open (b88220a..10090ad), 3 new minors: long work on the single connection delays others; a settings save on Windows can answer 500 while the file is read (nothing lost); temp name only by millisecond
