# Independent Zero-Trust Verification Report — Lossless Question Import & Non-Destructive Recovery (`V3.3`)

- **Auditor:** `independent-verifier` (Independent Zero-Trust Swarm Auditor)
- **Workspace:** `d:\Code Web\StudyHub`
- **Verification Timestamp:** `2026-12-05T13:30:17+07:00` – `2026-12-05T13:50:00+07:00`
- **Final Verdict:** **PASS** *(Ready for user-approved Git commit, Migration `0022` push, and production release)*

---

## 0. Independent Auditor Safety & Zero-Touch Attestation

1. **Strict Read-Only Source Enforcement:** `independent-verifier` edited **zero** files under `src/*`, `supabase/*`, or `tests/*`. Only this report (`docs/audit/import-lossless-recovery/INDEPENDENT_VERIFICATION_REPORT.md`) and disposable read-only inspection scripts in `<appDataDir>/brain/a93cc348-86e6-4b22-9632-c1a3eb9f62aa/scratch/` were written.
2. **Zero Touch to Real User Data & Zero Production Deployment:**
   - **Zero DDL** executed against live Supabase Cloud (`cuoaifyupfmkstqhcjwy`).
   - **Zero production deployment** triggered to Vercel (`https://studyhub.bynh.id.vn`).
   - **Zero raw secrets** printed, logged, or persisted from `.env.local`.
   - **Real User Study Sets 100% Preserved:** Independent post-run read-only verification against `public.study_sets` confirmed all 6 affected user study sets remain completely untouched (`updated_at` unchanged from `2026-12-03`):
     - `c21cf863-b32b-42f5-b95b-46b7e2cf0755` (`question_count = 898`, `updated_at = 2026-12-03T12:44:27.072753+00:00`)
     - `9f0537fd-ad66-4d45-9a14-e14ffa6f9ea4` (`question_count = 898`, `updated_at = 2026-12-03T06:08:56.899396+00:00`)
     - `f543a185-856e-447e-944f-8538b3feb566` (`question_count = 898`, `updated_at = 2026-12-03T05:42:13.554176+00:00`)
     - `236a9e81-042f-4c77-8f6c-dd6770ea0e2b` (`question_count = 898`, `updated_at = 2026-12-03T05:27:42.661534+00:00`)
     - `f3893df8-aee7-4c23-a08a-e1534a186985` (`question_count = 898`, `updated_at = 2026-12-03T05:08:38.755267+00:00`)
     - `b20f26fa-0cd5-4e53-8ced-aaf28b5a5c47` (`question_count = 493`, `updated_at = 2026-12-03T05:55:52.337817+00:00`)
   - **Zero Leftover Ephemeral QA State:** Independent post-run audit caught 1 stranded ephemeral user (`4d41d71e-a941-4360-9a60-1ed9c8d80f46`) and 1 empty 0-question study set (`3f10b3d3-084e-4075-843d-bd414559d672`) from an earlier interrupted `06:11:14Z` QA run (`#25`), demanded cleanup from `@qa-regression` (`#26`), and independently re-verified:
     - `ephemeralUsersLeftover = 0`
     - `ephemeralQaSetsLeftover = 0`
     - `ephemeralQaJobsLeftover = 0`
     - `PORT_3022_LISTENING = False` (`PID 23976` cleanly terminated in `finally`)

---

## 1. Scope, Anti-Hardcode & Non-Negotiable Mandates Audit

| Audit Gate | Independent Check Performed | Observed Result | Verdict |
| --- | --- | --- | --- |
| **Scope Isolation (`2026-12-05` Swarm Edits)** | `git status --short`, `git diff codex/safari-auth-release`, and file `LastWriteTime >= 2026-12-05` scan across `src/`, `supabase/`, `tests/`, `docs/` | All 29 files touched on `2026-12-05` reside strictly within import/upload/migration/recovery/test paths (`src/app/api/import/*`, `src/app/api/storage/upload-url/route.ts`, `src/components/import/*`, `src/lib/import/*`, `src/lib/security/upload.ts`, `src/types/import.ts`, `supabase/migrations/0022_v3_3_lossless_import_sessions.sql`, `docs/audit/import-lossless-recovery/*`, and import/migration tests). Zero unrelated module refactors. *(Note: pre-existing uncommitted Safari-auth & mobile-energy files from Dec 2–3 remain intact in the working tree.)* | **PASS** |
| **Zero Dataset Hardcoding** | `Select-String` across all files in `src/` and `supabase/` for `METEOROLOGY`, `AIRLAW`, `AIR LAW`, `AIR_LAW` | `0` runtime/conditional hits (`AIRLAW` / `AIR LAW` / `AIR_LAW` = `0` hits; `METEOROLOGY` = 4 pre-existing UI input placeholder examples + 1 code comment in `src/lib/import/duplicate-detector.ts:941`). Zero dataset-specific branching anywhere. | **PASS** |
| **Zero AI / Zero `<Sparkles />` / Zero Monetization** | Inspected `package.json` + scanned `src/` & `supabase/` for `<Sparkles`, `Sparkles`, `openai`, `@google/genai`, `anthropic`, `langchain`, `stripe`, `paddle`, `lemonsqueezy` | `0` hits across all banned packages, endpoints, and icons. `100%` deterministic parsing, duplicate classification, and accounting. | **PASS** |
| **Mobile Import Performance Preservation** | Audited `src/components/import/VirtualizedPreviewList.tsx:4`, `src/lib/import/batch-analysis.worker.ts:82-163`, `src/lib/import/batch-analysis-client.ts:65-160`, `src/lib/import/commit-chunker.ts:12-17,250-342`, plus `[BASELINE_PERF_900Q]` Vitest benchmark | `@tanstack/react-virtual` (`useVirtualizer`) intact; Dedicated Web Worker (`batch-analysis.worker.ts`) with race-safe `requestId` & fallback intact; `MAX_COMMIT_QUESTIONS_PER_CHUNK = 500` and `VERCEL_SAFE_COMMIT_CHUNK_BYTES = 2_500_000` (`2.5 MB`) intact; 900Q benchmark parses in `163.13 ms`, analyzes duplicates against 500 existing rows in `397.18 ms`, classifies/filters in `26.99 ms`, and chunks in `17.41 ms`. | **PASS** |

---

## 2. Business Rules, Confirmation Flow & Result Accounting Code Audit (`src/*`)

1. **Default Keep-All (`"keep_both"`) Across Every Layer (`PASS`):**
   - `src/components/import/ImportWizard.tsx:547-550` (initial state) and `3436-3437` (`handleImportAnother` reset): `duplicatePolicy` defaults to `"keep_both"` and `duplicateChoiceMode` defaults to `"keep_all"`.
   - `src/components/import/StepImportOptionsAndCommit.tsx:105-113, 448-451`: Labels `"Giữ tất cả câu hỏi — mặc định"` / `"Keep all questions — default"` as the default first radio option.
   - `src/app/api/import/commit/route.ts:284-286` & `1415-1427`: `ImportCommitBodySchema` defaults `duplicatePolicy` to `"keep_both"`, and Step 4 (`duplicatePolicy !== "keep_both"`) never runs under `"keep_both"`, inserting 100% of valid non-excluded occurrences.
2. **Step 2 Prominent Duplicate Choice Panel & Dynamic Counter (`PASS`):**
   - `src/components/import/ImportWizard.tsx:3866-3881`: Renders `<Step2DuplicateChoicePanel />` (`data-testid="step2-duplicate-choice-panel"`) **outside** `<details>` (`3903`) whenever `exactDuplicates > 0 || nearDuplicates > 0 || sameTextDifferentImage > 0`.
   - `src/components/import/StepImportOptionsAndCommit.tsx:180-276`: Clearly separates **Câu trùng hoàn toàn** (`exactDuplicates`) from **Câu có nội dung tương tự** (`nearDuplicates + sameTextDifferentImage`), renders the 3 explicit choices (**Giữ tất cả câu hỏi — mặc định**, **Bỏ qua câu trùng lặp** with explicit `"0 câu trùng hoàn toàn bị bỏ"` notice when `exactDuplicates === 0`, and **Xem xét và quyết định từng câu**), plus **Ghi đè câu đã có trong học phần** when `existingQuestionCount > 0`.
   - `src/components/import/ImportWizard.tsx:2043-2081, 3459-3466`: Dynamically updates `"Nhập X câu hỏi"` / `"Import X Question(s)"` to match the exact active choice and per-occurrence decisions.
3. **Order-Preserving Exact Fingerprint vs Similar Content (`PASS`):**
   - `src/lib/import/duplicate-detector.ts:490-558` (`computeImageAwareFingerprint`): Encodes `orderedOptions` (`0..k-1` sequence index + normalized text + option media tokens, **never sorted**) and `orderedCorrect` (`seqIdx:text`), alongside `questionType`, `typePayload`, `audioMediaId`/`audioUrl`, `passageId`, `diagramId`, and slot media hashes.
   - `src/lib/import/duplicate-detector.ts:903-994` & `src/components/import/import-copy.ts:426-444`: Pass 2 classifies `same_text_different_image`; Pass 2.5 deterministically classifies shuffled options as `near_duplicate` (`subReason: "reordered_options"`) and conflicting answer keys as `near_duplicate` (`subReason: "different_correct_answer"`). None of these are ever skipped by `duplicatePolicy === "skip"`.
   - `src/app/api/import/_existing-fingerprints.ts:163-167, 320-334`: Orders existing DB `question_options` by `position ASC` both in SQL and in memory.
4. **Request Idempotency, Concurrency Lock & Fallback Bug Closure (`W1`, `W2`, `W3`, `B1`, `B2`) (`PASS`):**
   - **Frontend Lock (`ImportWizard.tsx:2106-2107, 3169`):** Synchronous `isSubmittingRef.current` guard blocks rapid double-clicks while preserving `importSessionId` across retries.
   - **Backend Single-Flight & Occurrence Idempotency (`commit/route.ts:396-418, 1123, 1258-1344`):** `withSessionCommitLock` serializes concurrent requests per `(studySetId, importSessionId)`, and `loadSessionCommittedState()` resolves already-committed `(import_session_id, occurrence_id)` and `import_idempotency_key` rows **before** Step 3 (`import_jobs`), Step 4 (`duplicatePolicy`), and `mode === "replace"` deletion (`2269`) — closing `Bug W1` and `Bug B2`.
   - **`merge_into` in `!usedRpc` (`commit/route.ts:2718-2902`):** Updates target `explanation`, `hint`, `source_metadata.consolidated_occurrences`, and `question_tags` with `.eq("study_set_id", body.studySetId)` IDOR protection — closing `Bug W2`.
   - **Multi-Chunk Cumulative Accounting (`commit/route.ts:2941-3014`, `ImportWizard.tsx:2542-2561`):** Aggregates `outcomes` across all chunks (`500 + 400 = 900`) on both server and client — closing `Bug W3`.
   - **Per-Occurrence DB Failure Isolation (`commit/route.ts:2620-2714`):** Rolls back failed bulk parent inserts on row/FK errors (e.g., `23503`) and isolates per-occurrence writes while fast-failing `500` on connection/pool outages (`08xxx`/`53xxx`/`57xxx`/`58xxx`) — closing `Bug B1`.
5. **Step 3 4-Bucket Accounting, Honest Banners & Unimported Controls (`PASS`):**
   - `src/components/import/StepImportOptionsAndCommit.tsx:727-908`: Enforces `Tổng số câu nguồn = Số câu thêm thành công + Số câu ghi đè + Đồng ý bỏ qua + Số câu thất bại` (`buckets.isSumBalanced`).
   - `StepImportOptionsAndCommit.tsx:1185-1231, 1376-1468`: Suppresses the complete-success banner whenever `failedCount > 0`, `persisted + updated !== confirmedImportCount`, or `!isReconciled` / `isBalanced === false`.
   - `StepImportOptionsAndCommit.tsx:939-1121` & `ImportWizard.tsx:3194-3308`: Renders `#sourceIndex`, source file badge, prompt, localized specific reason, colliding question (`Trùng với Câu #N...`), **`Sửa`** (returns to Step 2 focused on `#sourceIndex` with inline editor open, importing only remaining unpersisted items), and **`Nhập lại`** (commits only that single occurrence via `mode: "append"`).

---

## 3. SQL Migration `0022_v3_3_lossless_import_sessions.sql` Safety Audit

Inspected all `1,575` lines of `supabase/migrations/0022_v3_3_lossless_import_sessions.sql`:

| SQL / Supabase Security Rule | Verification in `0022_v3_3_lossless_import_sessions.sql` | Verdict |
| --- | --- | --- |
| **100% Additive & Idempotent (`0` Destructive DDL)** | Uses `CREATE TABLE IF NOT EXISTS`, `CREATE [UNIQUE] INDEX IF NOT EXISTS`, `DO $$ IF NOT EXISTS ... CREATE TRIGGER / CREATE POLICY`, `CREATE OR REPLACE FUNCTION`, and idempotent `UPDATE storage.buckets`. Zero `DROP TABLE`, `DROP POLICY`, `DROP TRIGGER`, or `CREATE TEMP TABLE`. | **PASS** |
| **RLS Enabled & Privileges Scoped** | `ALTER TABLE public.import_sessions ENABLE ROW LEVEL SECURITY;` (`L63`), `ALTER TABLE public.import_session_occurrences ENABLE ROW LEVEL SECURITY;` (`L170`), plus `REVOKE ALL ... FROM PUBLIC, anon;` (`L64`, `L171`) and `GRANT SELECT, INSERT, UPDATE, DELETE ... TO authenticated;` (`L65`, `L172`). | **PASS** |
| **`(SELECT auth.uid())` & `TO authenticated` & `USING` + `WITH CHECK`** | `10/10` `auth.uid()` calls wrapped as `(SELECT auth.uid())`; `0` `auth.role()` calls; all 8 policies specify `TO authenticated`; both `UPDATE` policies (`L99-106`, `L201-208`) enforce both `USING` and `WITH CHECK`. | **PASS** |
| **All Foreign Keys Indexed (`unindexed_foreign_keys = 0`)** | `import_sessions`: `study_set_id` (leading col of `uq_import_sessions_set_session`, `L42`), `user_id` (`idx_import_sessions_user_id`, `L45`), `import_job_id` (`idx_import_sessions_import_job_id`, `L47`). `import_session_occurrences`: `import_session_row_id` (`idx_iso_session_row`, `L146`), `study_set_id` (`uq_import_session_occurrences_key` `L143` + `idx_iso_session_result` `L154`), `committed_question_id` (`idx_iso_committed_question`, `L148`), `merged_into_question_id` (`idx_iso_merged_target_question`, `L151`). | **PASS** |
| **Occurrence-Scoped Unique Index (Never Content Hash)** | `uq_questions_import_session_occurrence` (`L225-232`) scopes uniqueness strictly to `(study_set_id, source_metadata->>'import_session_id', source_metadata->>'occurrence_id')`, allowing unlimited identical-content occurrences. | **PASS** |
| **`SECURITY DEFINER` Hardening & Savepoint Isolation** | Both `commit_import_occurrences` (`L237-1420`) and `get_import_session_status` (`L1424-1556`) set `SECURITY DEFINER`, `SET search_path = ''`, verify `v_caller` + `public.can_edit_study_set`, verify `media_assets` ownership (`L317-348`), isolate per-item failures via `FOR v_item ... BEGIN ... EXCEPTION WHEN OTHERS` (`L834-1101`), and `REVOKE ALL ... FROM PUBLIC, anon` (`L1418`, `L1555`). | **PASS** |
| **`study-temp` Markdown MIME Update** | `L1562-1575` adds `'text/markdown'` and `'text/x-markdown'` to `study-temp` without introducing `image/svg+xml` or `text/html`. | **PASS** |

---

## 4. Visual Playwright Screenshot & Recovery Kit Audit

### A. Visual Inspection of All 6 Playwright PNG Screenshots (`PASS`)
1. `step2_meteorology_900_light_vi_desktop.png` (`1440x900`, Light, VI): Prominent duplicate panel above `<details>`, clear `Câu trùng hoàn toàn: 0 câu` vs `Câu có nội dung tương tự: 66 câu`, `Giữ tất cả câu hỏi — mặc định` selected, `900 / 900 câu hỏi`, CTA `Nhập 900 câu hỏi`, zero clipping/overflow.
2. `step3_skipped_2_of_900_light_vi_desktop.png` (`1440x900`, Light, VI): Crisp 4-bucket summary (`900 = 898 + 0 + 2 + 0`), `Danh sách câu hỏi chưa nhập vào học phần (2 câu)` showing `Câu #1` & `Câu #2`, specific reason, and `Sửa` + `Nhập lại` buttons.
3. `step2_airlaw_500_dark_en_mobile_390.png` (`390x844`, Dark, EN): Clean single-column mobile layout, high-contrast Dark tokens, `Exact duplicates: 7`, `Similar content questions: 17`, `Import 500 Question(s)`, zero horizontal overflow. *(Note: fixed mobile bottom nav appears mid-image due to Playwright `fullPage: true` stitching on tall pages; viewport rendering has zero overlap with interactive controls.)*
4. `step2_airlaw_500_dark_en_mobile_360.png` (`360x800`, Dark, EN): Narrowest `360px` mobile viewport preserves full readability, `>=44px` radio/CTA hit targets, and `0px` horizontal overflow.
5. `step3_airlaw_unimported_7_dark_en_mobile_390.png` (`390x844`, Dark, EN): Accurate `500 = 493 + 0 + 7 + 0` grid and `Questions Not Imported Into Study Set (7)` card (`Question #85`, `Duplicate of Question #52`, `Edit` + `Retry Import`).
6. `step3_partial_db_failure_q3_dark_en_desktop.png` (`1440x900`, Dark, EN): Complete-success banner suppressed (`Import Finished With Attention Required` + red mismatch toast), `5 = 4 + 0 + 0 + 1` accounting, `Question #3` (`Failed`, `Reason: Error code: 23503`), and working `Edit` + `Retry Import`.

### B. Non-Destructive Recovery Kit Audit (`PASS`)
- `docs/audit/import-lossless-recovery/METEOROLOGY_missing_2_StudyHub.txt`: `221` B, SHA-256 `394c5d511faf4a10ce22de86807a7e838a9c7982d5265130369e726892acd596` — exact match to `#5` missing `#535` (`*b) In June`) and `#893` (`*b) 700 hPa.`) with original option sequences preserved.
- `docs/audit/import-lossless-recovery/AIRLAW_missing_7_StudyHub.txt`: `1,612` B, SHA-256 `dd50bbca04738308db0a8d5920cc539db0afcfa9e2087dcd174c4f1215a6e500` — exact match to `#5` missing `#85`, `#456`, `#457`, `#458`, `#459`, `#460`, `#462`.
- `docs/audit/import-lossless-recovery/RECOVERY_PLAN.md`: Accurately documents all 5 `METEOROLOGY` (`898`) and 1 `AIRLAW` (`493`) `study_set_id`s, anchor UUIDs, multiplicity proof, and safe `Append` + `Keep All` instructions.

---

## 5. Fresh Independent Command & Live-Isolated DB Execution Matrix

All commands below were executed fresh by `independent-verifier` in this audit session:

| Gate / Suite | Exact Command Executed | Result & Counts | Exit Code |
| --- | --- | --- | --- |
| **TypeScript** | `npm run typecheck` (`tsc --noEmit`) | `0` errors | **`0`** |
| **ESLint** | `npm run lint` (`eslint .`) | `0` errors, `0` React Hooks/Compiler warnings | **`0`** |
| **Full Vitest Suite** | `npm run test` (`vitest run`) | **`97/97` files passed**, **`768` passed**, `1` skipped (`live-rls-security.test.ts` legacy optional 2-account gate), **`0` failed** (`188.40s`) | **`0`** |
| **Production Build** | `npm run build` (`next build`, Next.js `16.4.6` Turbopack) | Compiled in `2.5s`, TS in `4.5s`, **`75/75` routes** generated | **`0`** |
| **Live-Isolated HTTP + PG 17.12 (12 Scenarios)** | `npx next start -p 3022` (`PID 23976`) + `LIVE_API_BASE_URL=http://localhost:3022 npx vitest run tests/integration/lossless-import-live-db.test.ts` | **`11/11` tests (`12/12` scenarios) PASSED LIVE** (`147.53s`): `METEOROLOGY` `900/900` (`3,600` opts), `AIRLAW` `500/500` (`2,000` opts, `7` pairs at multiplicity `2`), `100/100` verbatim, shuffled options & diff answers under `keep_both` & `skip`, diff images (`2/2`), existing set `keep_both`/`skip`/`replace`, manual skip `2/900 -> 898`, single-item FK `23503` isolation `4/5 -> retry 5/5`, double-click/retry idempotency, `.txt`/`.md`/`.docx`/`.xlsx`/`.csv`/paste, and `898->900` + `493->500` recovery kits preserving 100% `user_question_progress` & `exam_attempts` | **`0`** |
| **Live-Isolated Playwright E2E** | `PLAYWRIGHT_BASE_URL=http://localhost:3022 npx playwright test tests/e2e/lossless-import-regression.spec.ts` | **`2/2` browser E2E journeys PASSED** (`1.4m`: `27.7s` + `53.1s`) across Light/Dark, VI/EN, `1440x900`, `390x844`, `360x800` (`0px` overflow, `0` `pageerror`s), `:3022` cleanly stopped in `finally` | **`0`** |

---

## 6. Unverified Boundaries (*"Những giới hạn chưa kiểm chứng"*)

For complete engineering transparency in Section 7 of the final report:

1. **Migration `0022` Primary RPC Execution on Live Supabase Cloud (`PGRST205` Pending User-Approved Migration Push):**
   - Per strict safety rules (`ZERO DDL` on live `cuoaifyupfmkstqhcjwy`), `0022_v3_3_lossless_import_sessions.sql` has **not yet been pushed** to live Supabase Cloud (`public.import_sessions` currently returns `PGRST205`).
   - Consequently, the 12 live HTTP + PostgreSQL `17.12` scenarios (`lossless-import-live-db.test.ts` and `lossless-import-regression.spec.ts`) verified the **hardened `!usedRpc` PostgREST fallback path** end-to-end against real PostgreSQL tables, while `0022`'s `commit_import_occurrences` / `get_import_session_status` SQL RPC path was verified via full line-by-line audit, `supabase-migrations-audit.test.ts`, and simulator unit tests (`p0-lossless-server-phase3.test.ts`).
   - Direct browser-to-`study-temp` signed `PUT` uploads for `.md` files **`> 3.5 MB` up to `15 MB`** also require applying `0022`'s `UPDATE storage.buckets` (`text/markdown`, `text/x-markdown`) on Supabase Cloud (whereas `.md <= 3.5 MB` multipart uploads — such as `METEOROLOGY_900_StudyHub.md` at `201 KB` — already work live end-to-end).
2. **Migration Sequence Number vs `codex/safari-auth-release` (`0022` vs `0023`):**
   - Branch `codex/safari-auth-release` (`62c99c3`) contains `0023_v3_3_google_native_identity_guard.sql` (zero schema conflict with `0022`). If `0023` was already recorded on target Supabase Cloud, `supabase db push --include-all` (or renaming `0022` -> `0024` at release merge time) is needed so Supabase CLI applies it in sequence.
3. **Live Production Deployment & User Study-Set Recovery Pending User Approval:**
   - Live `https://studyhub.bynh.id.vn` has not been redeployed yet, and the user's 6 existing `METEOROLOGY` (`898`) and `AIRLAW` (`493`) study sets remain untouched awaiting user execution of `RECOVERY_PLAN.md` (`METEOROLOGY_missing_2_StudyHub.txt` and `AIRLAW_missing_7_StudyHub.txt`).
