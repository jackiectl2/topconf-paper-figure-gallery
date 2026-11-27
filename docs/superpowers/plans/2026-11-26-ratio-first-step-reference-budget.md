# Canvas Ratio in Step 1 and Reference Analysis Budget Implementation Plan

> **For agentic workers:** Execute this plan inline in the current worktree. Step 3 changes and the workflow lock update were explicitly authorized by the owner on 2026-11-26.

**Goal:** Let the paper planner use the chosen canvas ratio before PDF extraction, keep Step 3 synchronized, and increase the reference analysis completion budget for high and xhigh reasoning.

**Architecture:** A single ratio value is shared by a Step 1 selector and a Step 3 selector. The PDF planner receives the selected ratio only for its visual brief; a later ratio change replans that brief from the already extracted summary, without sending the PDF again or replacing user edits. Reference analysis chooses its output ceiling from the visual reasoning level and reports truncation and usage.

**Tech Stack:** Static HTML/JavaScript, Node.js, Playwright browser tests.

**Spec:** Owner's 2026-11-26 instructions in this conversation and `docs/HANDOFF-2026-11-22.md`.

## Global Constraints

- Work only in `codex/upstream-prompts-local-base` on port 8769; leave 8768 and main untouched.
- Keep the default ratio at 16:9, retain the existing 21:9 support, and do not change the editable SVG draft's fixed canvas in this change.
- Never include API keys, `_local`, or private reference data in Git or test output.
- Update and verify `.github/forge-workflow-lock.json` after the authorized Step 3 changes.

---

### Task 1: Canvas ratio before extraction

**Files:** Modify `forge/index.html`; test `scripts/test-ratio-first-step-browser.mjs`.

**Interfaces:** `#paperFigureRatio` in Step 1 and `#figureRatio` in Step 3 share a value. `parserInstruction(target,query,textMode)` incorporates that value into `figurePrompt` instructions only.

- [x] Write a browser test that selects 21:9 before PDF upload and asserts the parser instruction mentions 21:9, while the Step 3 selector matches.
- [x] Run the browser test and confirm it fails on the current page.
- [x] Add the Step 1 white-box selector and synchronize both controls; reject unsupported image settings visibly without silently changing the user's choice.
- [x] Re-run the test and verify the default remains 16:9.

### Task 2: Replan after a ratio change

**Files:** Modify `forge/index.html`; test `scripts/test-ratio-first-step-browser.mjs`.

**Interfaces:** `pdfContext.parsedResult` and `pdfContext.renderedText` retain the last successful extraction. Ratio changes call a text-only planning request using `selectedSections`, title, and abstract; the returned `figurePrompt` replaces only the generated first paragraph if the editor has not been hand-edited.

- [x] Extend the browser test to change ratio after extraction and assert no PDF payload is sent again, sections remain identical, and a manual edit is preserved.
- [x] Run it to confirm the failure.
- [x] Implement text-only replanning with a race guard and visible error handling.
- [x] Re-run the browser test.

### Task 3: Reference analysis output ceiling

**Files:** Modify `forge/index.html`; test `scripts/test-reference-analysis-budget-browser.mjs`.

**Interfaces:** `referenceAnalysisTokenLimit(effort)` returns 16,000 for default/medium, 32,000 for high, and 48,000 for xhigh.

- [x] Write a mocked browser test for high and xhigh request bodies, truncation handling, and usage display.
- [x] Run it to confirm the failure.
- [x] Apply the ceiling in OpenAI-compatible and Anthropic reference analysis requests and report actual token usage when returned.
- [x] Re-run the browser test.

### Task 4: Verify and commit

**Files:** Modify `.github/forge-workflow-lock.json`; include only task files and the existing owner-approved 21:9 files.

- [x] Run targeted browser and dimension tests, then `node scripts/check-forge-workflow-lock.mjs --record` and `node scripts/check-forge-workflow-lock.mjs`.
- [x] Verify 8769 serves the new page and inspect `git diff --check` and staged paths.
- [x] Commit a single new commit on the experiment branch. Do not push.
