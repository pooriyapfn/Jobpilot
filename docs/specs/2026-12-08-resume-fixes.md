# Spec: resume generation fixes (2026-12-08)

Three changes to JobPilot (engine in `packages/engine`, contracts in `packages/contracts`, SwiftUI app in `apps/macos`).

Ground rules
- The working tree already has many uncommitted changes from earlier work. **Do not revert, reformat or "clean up" anything you don't need to touch.**
- Engine runs on Node `--experimental-strip-types`: no TS parameter properties, no `enum`, no namespaces; `.ts` import suffixes.
- Contracts are zod in `packages/contracts/src` (register with `def()`); after changing them run `npm run contracts` to regenerate `schema/*.json` and `apps/macos/JobPilot/Contracts/Generated/Contracts.swift`. Never hand-edit the generated Swift.
- Personal data lives under `config.home` (`$JOBPILOT_HOME`); never write into the repo or the app bundle.
- Must pass at the end: `npm run typecheck`, `npm test`, `npm run macos:test`, `swift build --package-path apps/macos`.

---

## 1. Generating a resume must never run an eligibility/fit gate

### Why jobs disappear today
Clicking **Generate resume** in the app calls `AppStore.generateResume` →
- no application yet → `POST /api/listings/:id/prepare` → `prepareListing` → `prepareJob` (`packages/engine/src/agent/prepare.ts`), which
  1. runs `locationRestriction(form.text)` and, on a hit, calls `markNotEligible(id, …)` and saves status `skipped` → the listing flips to *Not eligible*;
  2. calls `tailorResume(...)` **without** `force`, so the fit gate (`runResumeTailor` → `SkipError`) saves status `skip-fit` → `matchFit` becomes `"SKIP"` → `JobFilter.matches` (`apps/macos/JobPilot/Features/Jobs/JobFilter.swift` ~line 73) hides "Not a fit" jobs → the job vanishes from the list.
- application exists → `regenerateResume` (`packages/engine/src/agent/listing-actions.ts`) throws when the fit gate says skip unless `force`.

### Changes
Engine
- `prepareJob(browser, job, step, scanUrl, opts?)`: add `opts: { gates?: boolean }` (default `true` so the batch CLI `npm run prepare-jobs` keeps its current behaviour). With `gates: false`:
  - skip `locationRestriction` / `markNotEligible` entirely;
  - call `tailorResume(..., force = true)`;
  - a `closed` page still tailors the resume (keep status `closed`, but fill `resumePath`, `fit`, `atsScore`).
- `prepareListing` and `scanApplyLink` (the app's button paths) call `prepareJob(..., { gates: false })`.
- `regenerateResume`: always `force = true`; remove the `skip` throw (if `tailored.skip` somehow comes back, treat it as an internal error). Keep the `skip-fit → manual` revive. Keep the `force` parameter on the route for compatibility but ignore it.
- Nothing on these paths may change `listings.eligibility` or call `markNotEligible`.

App
- `AppStore.generateResume`: drop the `force:` computation; just call `regenerateResume(id)`.
- `JobFilter.matches`: the "Not a fit stays hidden" rule must not hide a job that already has a resume/application (use `job.resumeReady` or the presence of an application, whichever the listing exposes). A job you just generated a resume for must stay visible.
- `JobFooter.caption(.generateResume)`: remove the "The fit check said this isn't a match" wording; just "Writes a tailored resume." / "Also drafts the form answers."

Tests: add/adjust an engine test proving `regenerateResume`/the regenerate route no longer rejects on a fit skip (mock the tailor or test the route guard as existing tests do in `packages/engine/test/server.test.ts`).

---

## 2. Quick Resume: paste text or screenshots of a job description → resume

Standalone tool. No listing, no application row, no eligibility check, no fit gate.

### Engine
- `tailorResume` (`packages/engine/src/tools/tailor/tailor.ts`): add an optional `outDir` (default `config.resumesDir`) so quick resumes can be written elsewhere. Quick resumes use `force = true`.
- New `packages/engine/src/agent/quick-resume.ts`:
  - `readJobImages(images: { mediaType: string; data: string /* base64 */ }[]): Promise<string>` — sends the images to an OpenRouter vision-capable model and returns the job description as plain text/markdown. Check how `@openrouter/sdk` accepts multimodal message content (image_url with a `data:` URL) in `node_modules/@openrouter/sdk` and in `LLM.ts`; add a small helper in `LLM.ts` rather than duplicating the client. Model: new `agents.tailor.vision` in `packages/engine/agents.config.ts`, `env.TAILOR_VISION_MODEL ?? "google/gemini-2.5-flash"`.
  - `quickResume(input, step)`: JD = text + (OCR'd images joined); if `title`/`company` not given, extract them from the JD with `callLLMJson` (zod `{ title, company }`, fall back to "Role"/"Company"). Write into `<config.home>/data/quick-resumes/` as `<id>.md`, `<id>.docx`, `<id>.pdf` (see §3) plus `<id>.json` meta `{ id, title, company, createdAt }`; `id` = `YYYYMMDD-HHMMSS-<company-slug>`. Also save the JD as `<id>.jd.md`.
  - In-memory task table: `startQuickResume(input) → id`, `getQuickResume(id)`. States `running | done | failed`, with current `step` text and `error`.
- Routes (`packages/engine/src/server/routes.ts`):
  - `POST /api/quick-resumes` body `QuickResumeRequest` → `{ id }` (400 if no text and no images; 400 on missing OPENROUTER key is fine to surface as the task's failure).
  - `GET /api/quick-resumes/:id` → `QuickResumeStatus`.
  - `GET /api/quick-resumes` → recent finished ones from the folder's `*.json` (newest first, max 50) as `QuickResumeStatus[]`.
  - Check the request body size limit in `packages/engine/src/server/http.ts`; screenshots as base64 can be ~10 MB. Raise the limit for this route (e.g. 25 MB) without raising it globally if the code allows.
- Contracts (`packages/contracts/src/quick-resume.ts`, exported from `index.ts`):
  - `QuickResumeRequest { text?: string; images?: { mediaType: string; data: string }[]; title?: string; company?: string }`
  - `QuickResumeStatus { id; state: "running"|"done"|"failed"; step?; error?; title?; company?; createdAt; docxPath?; pdfPath?; mdPath? }`

### App
- New sidebar row **Quick Resume** (symbol `wand.and.stars`) in the Jobs section → new `SidebarSection.quickResume` → `QuickResumeView` (new file `apps/macos/JobPilot/Features/QuickResume/QuickResumeView.swift`), wired in `WorkspaceView`/`RootView` the same way other sections are.
- `QuickResumeView`:
  - Optional Title and Company text fields.
  - A `TextEditor` for the job description text.
  - Screenshot area: thumbnails of added images with remove buttons; add via "Add Screenshots…" (`NSOpenPanel`, png/jpeg/heic, multiple), drag & drop, and ⌘V paste of an image from the clipboard. Convert to PNG/JPEG base64 before sending (downscale anything wider than 2000 px).
  - **Generate Resume** button (disabled when both text and images are empty, or no OpenRouter key — reuse `store.info?.hasOpenrouterKey`). While running, poll `GET /api/quick-resumes/:id` every ~1.5 s and show the step text.
  - Result: file name + **Open**, **Reveal in Finder**, **Save .docx…**, **Save PDF…** (NSSavePanel copy). Show inline QuickLook preview of the docx like `ResumeTabView` does (reuse `QuickLookPreview`).
  - Below: a "Recent" list from `GET /api/quick-resumes` with the same open/save actions.
- `EngineClient`: methods `startQuickResume`, `quickResume(id)`, `quickResumes()`.

---

## 3. Download resume as PDF

### Engine
- New `packages/engine/src/tools/tailor/pdfExport.ts`:
  - `markdownToHtml(markdown): string` — pure, covering the same markdown subset `docxExport.ts` handles (`#`, `##`, `###`, bullets, `**bold**`, `*italic*`, links, plain paragraphs), HTML-escaped, with print CSS that visually matches the docx (name large/bold, `##` uppercase with bottom rule, compact spacing, 10.5–11pt sans font).
  - `markdownToPdf(markdown): Promise<Buffer>` — `launchHeadless()` from `packages/engine/src/browser/session.ts`, `page.setContent(html)`, `page.pdf({ format: process.env.RESUME_PAPER ?? "A4", margin ~ 14mm, printBackground: true })`, always close the browser.
- `tailorResume` writes `<id>.pdf` next to the docx **best-effort**: if PDF fails, log it and still succeed with the docx.
- `POST /api/listings/:id/resume-pdf` → `{ path }`: uses `<id>.pdf` if it exists and is newer than `<id>.md`, otherwise renders it from `<id>.md` (404 if no resume). Same for quick resumes via `POST /api/quick-resumes/:id/pdf`. (This covers resumes generated before this change.)
- Unit test `markdownToHtml` (headings, bullets, escaping, bold).

### App
- `ResumeTabView.fileBar`: next to the existing save button add **Save PDF…** (`doc.richtext` or `arrow.down.doc`): calls the new endpoint, then NSSavePanel with `\(company) – \(title) resume.pdf` and copies the file. Show an alert on failure (e.g. Chrome missing).
- Rename the existing tooltip to "Save a copy of the .docx…" (already) — keep it.
- Optionally also show "PDF" link in the dev page `server/page.ts` — not required.

---

## Done when
- Generate resume on a job never changes its eligibility, never hides it, never refuses because of fit.
- Quick Resume works from text only, screenshots only, or both; nothing is added to Jobs/Applications.
- PDF can be saved for job resumes (old and new) and quick resumes.
- typecheck, `npm test`, `npm run macos:test`, `swift build` pass. `npm run contracts:check` passes.
