# StudyHub — Multi-AI Release Handoff

> Read this file together with [`AGENTS.md`](AGENTS.md) before touching git, Vercel or Supabase.
> Last updated: 2026-12-05 (swarm `release-git`). Keep it short and current; replace stale sections rather than appending history.

## 1. Current release goal

Ship the **Lossless Import** fix (no silent question loss: 900/900, 500/500) to production **without** regressing the Safari Auth / native Google OAuth / Cyanotype UI work and the 2026-12-05 Write-practice feature.

| Item | Value |
| --- | --- |
| Release branch | `release/lossless-import` (local only until coordinator GO) |
| Release worktree | `D:\Code Web\StudyHub-release-lossless` |
| Base commit | `62c99c3` (`codex/safari-auth-release`, contains `a7cdbb2` Cyanotype UI, `5c85d9a` Safari/auth, `62c99c3` native Google OAuth + migration `0023`) |
| Carried commits | `0bd0dcf` (origin/main, Write typo review + reverse flashcards) cherry-picked as `93bca70` |
| Carried working-tree work | Lossless import fix from `D:\Code Web\StudyHub` (see §4) + migration `0022_v3_3_lossless_import_sessions.sql` |
| Production DB | Supabase `cuoaifyupfmkstqhcjwy` (PG 17); `0023` applied, `0022` **not** applied |
| Production host | Vercel project `studyhub` (`prj_ddcCZOt10qpV0RbMGltVLyNN29fN`), domain `https://studyhub.bynh.id.vn` |

## 2. Production drift finding (2026-12-05) — read before any deploy

- `vercel inspect studyhub.bynh.id.vn` → **`dpl_E8svcDqLazb1ARLnxi9cHcS23ECA`**, `source=git`, `ref=main`, `sha=0bd0dcf` (pushed to GitHub `main` 2026-12-05 01:40 +07, auto-deployed by the Vercel Git integration).
- `0bd0dcf`'s parent is `1fda1ae`; it does **not** contain `a7cdbb2`/`eb9752d` (Cyanotype UI) or `5c85d9a`/`62c99c3` (Safari auth, native Google OAuth). It silently replaced the previous production deployment **`dpl_AiAuWErFZePGRNoV44Y5EPFXf5tq`** (CLI deploy, 2026-12-03 15:31 +07, `62c99c3` era).
- Live evidence: `GET /auth/oauth`, `/auth/login`, `/auth/connections` on production return **404** (routes exist in `62c99c3`).
- Production DB already has `0023_v3_3_google_native_identity_guard` while production code lacks the code that uses it.
- Root cause of drift: release commits (`a7cdbb2`, `eb9752d`, `5c85d9a`…`62c99c3`) were deployed via CLI but **never pushed to `origin/main`**; a later push to `main` from another clone redeployed an older lineage.

## 3. Release rules (all agents)

1. **Never ship from a tree with uncommitted feature work.** Build releases only from a clean worktree at a named commit; `git status` must be empty before `vercel` or push.
2. **Pushing to GitHub `main` deploys PRODUCTION automatically** (Vercel Git integration). Never push `main` without explicit coordinator/user GO. Push only non-`main` branches for previews.
3. After any production release, push the released commit to `origin` (and fast-forward `main` once approved) so the next `main` push cannot regress production.
4. Never commit `.env*` (except `.env.example`), `.vercel/`, keys, tokens, backups containing user data, or scratch/evidence blobs.
5. Gates before `[done]`: `npm run typecheck`, `npm run lint`, `npm run test`, `npm run build` all exit 0 **in the release worktree**.
6. DB: apply migrations to production only after the coordinator posts the RPC + migration gate; never `--include-all` blindly (`0022` is out of order relative to the applied `0023`).

## 4. Ownership (current swarm)

| Worker | Owns |
| --- | --- |
| `coordinator` | Release decisions, GO/NO-GO for push, migration apply, production promotion |
| `release-git` | `AGENTS.md`, `HANDOFF.md`, `docs/PROGRESS.md`, all git ops (branches, worktrees, commits, push) |
| `rpc-staging` | Import code fixes (`src/lib/import/*`, `src/app/api/import/*`) and SQL fixes in `0022`, proven on an isolated DB |
| `migration-prep` | Production migration plan, backup, rollback (`docs/audit/release-lossless/*`) |

Code fixes from `rpc-staging` are ported into `release/lossless-import` by `release-git`.

## 5. What is (and is not) in the release branch

- **In:** lossless import (`src/app/api/import/*` incl. `sessions/[sessionId]` and `X-StudyHub-Commit-Path` header, `src/components/import/*`, `src/lib/import/*` except `batch-analysis-client.ts`, `src/types/import.ts`, `src/types/database.ts`, `src/lib/supabase/rpc.ts`, `src/lib/security/upload.ts`, `src/app/api/storage/upload-url`, `src/app/api/sets/[id]` live count, `src/lib/query-keys.ts` cache invalidation, one-line `useStudySetBundle` invalidation guard, migration `0022` SHA-256 `622dadf927a627cb63b66c557f89bafa192e7ba050f04a5d67b510e52ccd760c`, `tests/integration/lossless-import-rpc.test.ts` & lossless tests, `docs/audit/import-lossless-recovery/*`, `docs/audit/release-lossless/*` migration plan/apply/rollback/metadata-only baseline).
- **Out (intentionally):** 2026-12-03 *Mobile performance / energy* work (15 files listed in `docs/audit/mobile-energy/evidence/production-change-manifest.json` + `tests/unit/performance/*`, `tests/support/*energy*`, `docs/audit/mobile-energy/*`). Reason: preview-only (`dpl_9LnNwEXSo9f57EwW8TdT6yGtj1EN`), never approved for or deployed to production. It still lives uncommitted in `D:\Code Web\StudyHub`; ship it later as its own release.
- **Out:** `docs/audit/safari-auth-release/GOOGLE_NATIVE_POLICY.md` (pre-release draft superseded by `GOOGLE_STAGING_RUNBOOK.md` in `62c99c3`).

## 6. Open risks & next gates

- `0022` RPC path (`commit_import_occurrences`, `get_import_session_status`, SHA-256 `622dadf927a627cb63b66c557f89bafa192e7ba050f04a5d67b510e52ccd760c`) **proved on isolated prod-mirrored PG 17.12** (`8/8` live RPC matrix + RLS + dry-run/rollback; caught & fixed `42501` drift-guard + per-item savepoint position gap, ported to this branch).
- Production migration plan ready: [`docs/audit/release-lossless/MIGRATION_PLAN.md`](docs/audit/release-lossless/MIGRATION_PLAN.md) (`apply_0022.sql` single-txn `lock_timeout='5s'`, rollback verified, pre-0022 baseline `questions=7,208`, `question_options=28,047`, `study_sets=39`, drift=`0`). **NOT yet applied to prod** — awaits coordinator GO after Preview verification.
- Production currently lacks Safari auth / Google OAuth code (§2); promoting this branch restores it — verify `/auth/*` on Preview and re-run auth smoke after promotion.
- `D:\Code Web\StudyHub` (main worktree, `main` @ `eb9752d`, ahead of `origin/main` by 2, behind by `0bd0dcf`) still holds uncommitted mobile-energy + duplicated auth/import edits. Do not deploy from it.
