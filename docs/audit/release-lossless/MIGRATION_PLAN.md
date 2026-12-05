# Production Migration Plan: `0022_v3_3_lossless_import_sessions`

> **Status:** PREPARED, NOT EXECUTED. Nothing has been written to production. Every production query in this document ran through `supabase db query --read-only`, where `transaction_read_only = on` was verified.
> **Target:** Supabase project `cuoaifyupfmkstqhcjwy` ("StudyHub", ap-northeast-1, PostgreSQL `17.12`).
> **Owner:** `migration-prep`. **Execute only after the coordinator posts GO.**
> **Captured:** 2026-12-05 07:18–07:23 UTC (finalized after `0022` v2 dry-run and RPC matrix at 09:11 UTC).

---

## 1. Production migration history (real, read from `supabase_migrations.schema_migrations`)

There are 39 rows. Versions are **UTC apply timestamps**, and names are the file stems. Files `0005`, `0015`, `0016` and `0019` were each applied as several named parts. Two irregular entries: `0021` was recorded without its `0021_` prefix, and `0015e` was applied before `0015d`.

| # | version | name |
|---|---|---|
| 1 | 20261124111936 | 0001_initial_schema |
| 2 | 20261124112034 | 0002_rls_policies |
| 3 | 20261124112259 | 0003_functions_and_triggers |
| 4 | 20261124112302 | 0004_storage_and_buckets |
| 5 | 20261124112455 | 0005a_v2_security_hardening |
| 6 | 20261124112551 | 0005b_v2_schema_and_rls |
| 7 | 20261124113114 | 0005c_v2_rpcs_part1 |
| 8 | 20261124113118 | 0005d_v2_rpcs_part2 |
| 9 | 20261124113153 | 0005e_v2_restart_coverage |
| 10 | 20261124113204 | 0005f_v2_study_sessions_nullable |
| 11 | 20261124113207 | 0005g_v2_exam_attempts_discarded |
| 12 | 20261124113304 | 0006_v2_1_supabase_cloud_hardening |
| 13 | 20261124113946 | 0007_v2_1_fix_folders_rls_recursion |
| 14 | 20261124114052 | 0008_v2_1_fix_study_sets_insert_returning_rls |
| 15 | 20261124114308 | 0009_v2_1_fix_tags_rls_recursion |
| 16 | 20261124114358 | 0010_v2_1_fix_clone_study_set_window |
| 17 | 20261124114836 | 0011_v2_1_allow_fk_set_null_on_exam_snapshot |
| 18 | 20261124120057 | 0012_v2_1_fix_coverage_delete_cascade |
| 19 | 20261124131349 | 0013_v3_media_richtext_questions_schema |
| 20 | 20261124131608 | 0014_v3_learning_notes_reports_sync_tables |
| 21 | 20261124131612 | 0015a_v3_grading_and_exam_create_save_get |
| 22 | 20261124131819 | 0015b_v3_submit_exam_and_clone_set |
| 23 | 20261124131934 | 0015c_v3_global_search |
| 24 | 20261124131941 | 0015e_v3_sync_offline_events |
| 25 | 20261124132011 | 0015d_v3_reset_learning_progress |
| 26 | 20261124140700 | 0016a_v3_drop_legacy_prompt_checks_and_submit_clone |
| 27 | 20261124140706 | 0016b_v3_sync_offline_guards |
| 28 | 20261124161644 | 0017_v3_production_vercel_hardening |
| 29 | 20261124182902 | 0018_v3_1_performance_rpcs_and_indexes |
| 30 | 20261125143619 | 0019f_v3_2_summary_rpcs |
| 31 | 20261125143831 | 0019g_v3_2_sets_and_questions_page_rpcs |
| 32 | 20261125143836 | 0019h_v3_2_statistics_and_mistakes_rpcs |
| 33 | 20261125143840 | 0019i_v3_2_atomic_mutations_and_search_rpcs |
| 34 | 20261125144049 | 0019j_v3_2_indexes_constraints_autosave_sanitize_detail |
| 35 | 20261125144053 | 0019k_v3_2_learning_progress_and_coverage_progress_rpcs |
| 36 | 20261125144220 | 0019l_v3_2_exam_create_and_coverage_next_exam |
| 37 | 20261125181242 | 0020_v3_2_post_import_multimedia_editor |
| 38 | 20261127183501 | v3_3_batch_import_metadata_and_indexes (file `0021_…`) |
| 39 | **20261203150000** | **0023_v3_3_google_native_identity_guard** |

- **`0023` is APPLIED** as version `20261203150000`. It was applied through the CLI as `20261203150000_0023_…` (release worktree `docs/PROGRESS.md:216`; `created_by` is null and there are 19 statements). Entries `0020` and `0021` were applied with MCP `apply_migration` (`created_by` = owner email).
- **`0022` is NOT applied.** None of its objects exist in production (see §2).
- `0023` touches only the `auth.*` triggers and the private schema `studyhub_google_auth`. `0022` touches only `public.*` and one `storage.buckets` row. The two are independent and can be applied in either order.

## 2. Production state of the objects `0022` touches (before the migration)

| Object | Exists in prod? |
|---|---|
| `public.import_sessions` | no |
| `public.import_session_occurrences` | no |
| `public.commit_import_occurrences(uuid,uuid,text,integer,integer,uuid,jsonb)` | no |
| `public.get_import_session_status(uuid,uuid)` | no |
| index `public.uq_questions_import_session_occurrence` | no |
| 8 policies and 2 triggers of the new tables | no (0 / 0) |
| Dependencies: `set_updated_at()`, `can_edit_study_set(uuid,uuid)`, `import_jobs`, `profiles`, `media_assets.is_orphaned`, `study_sets.content_version`, `study_sets.question_count`, `questions.source_metadata jsonb`, `tags (owner_id, slug)` unique, `content_media_relations (media_id, entity_type, entity_id, role)` unique | **all present** |
| `storage.buckets` `study-temp` | `public=false`, `file_size_limit=20971520` (20 MB), `allowed_mime_types` has **21 entries in this exact order**: `{application/vnd.openxmlformats-officedocument.wordprocessingml.document, application/vnd.openxmlformats-officedocument.spreadsheetml.sheet, application/pdf, text/csv, text/tab-separated-values, text/plain, application/json, application/octet-stream, image/png, image/jpeg, image/webp, image/gif, audio/mpeg, audio/wav, audio/x-wav, audio/mp4, audio/m4a, audio/x-m4a, audio/aac, audio/webm, audio/ogg}`. No markdown types. |
| Existing `questions` rows with `import_session_id` + `occurrence_id` metadata | 2 rows, set `cc1d30fc…`, written 2026-12-03 03:55Z by a live test of the working-tree code. **0 duplicate (set, session, occurrence) triples**, so the unique index will build without conflict. |
| Live prod app code (`0bd0dcf`, per #34) | Never writes `import_session_id`/`occurrence_id` (`git grep` returns 0 hits), so the new unique index cannot reject any insert from the currently deployed app. |

## 3. Apply method (decision)

### Forbidden: `supabase db push` in any form, including `--include-all`

Local files are versioned `0001`…`0022`, but remote versions are timestamps (`20261124111936`…). `db push` would report all 39 remote versions as "not found locally" and abort. Its suggested fix is `migration repair --status reverted` on 39 rows, which would destroy the history record. With `--include-all` it would try to re-run `0001_initial_schema` onward against production. **Never use `db push` on this project.**

### Chosen: apply exactly one migration atomically, recorded with the project's existing convention (version = UTC apply timestamp, name = file stem)

- **Primary (verified tooling, available now with the existing CLI login):**
  ```powershell
  # in d:\Code Web\StudyHub, ONLY after coordinator GO
  npx supabase db query --remote=cuoaifyupfmkstqhcjwy -f docs/audit/release-lossless/apply_0022.sql --yes
  ```
  [`apply_0022.sql`](./apply_0022.sql) does the following in one transaction (`BEGIN … COMMIT`):
  1. Sets `lock_timeout = 5s` and `statement_timeout = 120s`.
  2. Runs a guard that aborts if `0022` is already recorded.
  3. Runs the 0022 source **byte-for-byte**. Source SHA-256 is `622dadf927a627cb63b66c557f89bafa192e7ba050f04a5d67b510e52ccd760c` (`1,587` lines / `127,602` bytes in `apply_0022.sql`), and the embedded copy was verified identical with `-ceq`.
  4. Runs `INSERT INTO supabase_migrations.schema_migrations (version = to_char(clock_timestamp() UTC,'YYYYMMDDHH24MISS'), name='0022_v3_3_lossless_import_sessions', statements=ARRAY[source], created_by='migration-prep/release-lossless')`.

  Any error rolls everything back, so production is never left half-applied. Multi-statement execution through `db query` was verified read-only (`select 1; select 2` returned the last result with `transaction_read_only=on`).
- **Equivalent alternative (if the coordinator has Supabase MCP signed in):** `apply_migration(project_id="cuoaifyupfmkstqhcjwy", name="0022_v3_3_lossless_import_sessions", query=<exact contents of supabase/migrations/0022_v3_3_lossless_import_sessions.sql>)`. This is how `0001`–`0021` were recorded. It is also atomic, but it does not add the `lock_timeout` guard.

### File name vs. recorded version

On this project, *file version == recorded version* has never been true (no row from `0001` to `0023` matches its 4-digit prefix). The working invariant is **recorded name == file stem**. Decisions:
- **Keep the file name `supabase/migrations/0022_v3_3_lossless_import_sessions.sql`. Do not renumber to `0024`.** There is no collision: the release branch has `0023` but no `0022`, and production has no `0022*` name. On a fresh `supabase db reset`, local order `0021 → 0022 → 0023` is safe because the two migrations are independent (§1). The out-of-order apply in production follows the existing `0015e`-before-`0015d` precedent.
- **@release-git:** carry the file into the release branch **unchanged** (same name, same bytes, SHA above). If the bytes change, regenerate the wrapper with `powershell -ExecutionPolicy Bypass -File docs/audit/release-lossless/build_apply_0022.ps1`. The script self-checks that the embedded copy is byte-identical and prints the new SHA.

## 4. Line-by-line production risk review of `0022`

| Lines | Statement | Effect on existing data | Lock taken on existing tables | Risk |
|---|---|---|---|---|
| 26–48 | `CREATE TABLE IF NOT EXISTS import_sessions` + 2 indexes | none (new table) | `SHARE ROW EXCLUSIVE` on `study_sets`, `profiles`, `import_jobs` for FK creation, only for milliseconds (empty table, no validation scan) | low |
| 50–61 | trigger `trg_set_updated_at_import_sessions` (guarded) | none | new table only | none |
| 63–65 | RLS enable; `REVOKE ALL … FROM PUBLIC, anon`; `GRANT … TO authenticated` | none | — | none. Matches AGENTS.md §2. |
| 67–119 | 4 policies: `can_edit_study_set(study_set_id,(SELECT auth.uid()))`, UPDATE has both USING and WITH CHECK | none | — | none |
| 124–155 | `CREATE TABLE IF NOT EXISTS import_session_occurrences` + 4 indexes; FKs to `import_sessions`, `study_sets` CASCADE, `questions(id)` **ON DELETE SET NULL** | none | brief `SHARE ROW EXCLUSIVE` on `study_sets` and `questions` | low. SET NULL means deleting a question only nulls ledger pointers and never blocks or cascades into learning data. |
| 157–220 | trigger, RLS, revoke/grant, 4 policies | none | — | none |
| **225–232** | **`CREATE UNIQUE INDEX IF NOT EXISTS uq_questions_import_session_occurrence ON questions (study_set_id, (source_metadata->>'import_session_id'), (source_metadata->>'occurrence_id')) WHERE both NOT NULL`** | **no row change.** The partial index covers 2 existing rows, which are verified unique. | **`SHARE` on `public.questions` for the build. Blocks INSERT/UPDATE/DELETE on `questions`; SELECT and all learning/exam reads keep working.** | **medium-low. See §5.** |
| 237–1428 | `CREATE OR REPLACE FUNCTION commit_import_occurrences` (SECURITY DEFINER, `SET search_path=''`, `auth.uid()` + `can_edit_study_set` check, media anti-IDOR), `REVOKE … FROM PUBLIC, anon`, `GRANT EXECUTE TO authenticated` | **none at migration time** (function did not exist, so it is created, not replaced) | — | Runtime only: the function body can `DELETE FROM questions WHERE study_set_id = p_study_set_id` **only when the caller passes `p_mode='replace'`** (once per session, `replace_applied_at` guard). It `UPDATE`s `questions.explanation`/`hint` only when they are empty, and appends `source_metadata.consolidated_occurrences` (merge_into). It also updates `study_sets.content_version`/`question_count` (drift repair now safely catches `insufficient_privilege` / `42501` from `guard_study_set_owner_fields`, setting `v_count_trigger_synced := false` instead of aborting) and `media_assets.is_orphaned=false`. Per-item savepoint fallback advances `v_next_position` only on persisted items to keep positions contiguous. All writes are user-initiated and gated by editor permission. It never touches `user_question_progress` or `exam_attempts*` directly. Replace-mode deletes cascade per the existing FK design, as the current app already does. |
| 1433–1567 | `get_import_session_status` (read-only body), revoke/grant | none | — | none |
| **1573–1586** | **`UPDATE storage.buckets SET allowed_mime_types = (SELECT array_agg(DISTINCT m ORDER BY m) FROM unnest(COALESCE(old,'{}') \|\| '{text/markdown,text/x-markdown}')) WHERE id='study-temp' AND markdown missing`** | 1 row in `storage.buckets` | row lock on 1 row | low. **It appends, not overwrites:** all 21 existing types are kept and 2 are added, for 23 total. The guard makes re-runs a no-op. ⚠ Side effect: `ORDER BY m` **re-sorts the array alphabetically**. That has no effect on Storage (membership check), but the rollback must restore the exact original order, so the rollback stores the 21-element literal. `file_size_limit`, `public` and `updated_at` are untouched. No SVG/HTML types are added. |

**Nothing in `0022` itself changes or deletes rows in `questions`, `question_options`, `user_question_progress`, `exam_attempts` or `study_sets`.** The only data write at migration time is the single `storage.buckets` row. Learning-data writes happen only later, at runtime, through the RPC on explicit user import actions.

Not in the migration: there are no `DROP`, `ALTER TABLE` on existing tables, `TRUNCATE`, `CREATE TEMP TABLE`, or `UPDATE`/`DELETE` on `public.*` rows.

## 5. Lock-duration estimate for the `questions` unique index

- Real size: `questions` has **7,208 rows**, an **8.6 MB heap** (1,074 blocks, all cached) and 19 MB total.
- Read-only `EXPLAIN (ANALYZE, BUFFERS)` of the exact index predicate and expressions on prod: **Seq Scan 687 ms** (planning 18 ms, 2 matching rows, 0 disk reads). The cost is dominated by detoasting `source_metadata` jsonb.
- **Estimated `SHARE` lock hold: about 0.7–1.5 s.** During that time imports and edits that write to `questions` wait. Readers, studying, exams, and `user_question_progress` writes are unaffected.
- **No `CONCURRENTLY`:** it cannot run inside a transaction block (both the wrapper and MCP `apply_migration` are transactional), and at about 1 s it is not worth splitting the migration.
- The real risk is the **lock queue**. If a long-running transaction holds a conflicting lock, `CREATE INDEX` waits and every writer queues behind it. `apply_0022.sql` sets `lock_timeout = 5s`, so in that case the migration fails fast and rolls back cleanly, and you retry later.
- Optional, only if zero write-blocking is required: before the apply, run outside any transaction `CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_questions_import_session_occurrence ON public.questions (...same definition...) WHERE ...;`. The migration's `IF NOT EXISTS` then becomes a no-op. **Not recommended.** It adds a non-atomic step for a gain of about 1 s.

## 6. Dry-run on an isolated DB (with `@rpc-staging`)

See §11. It is filled in from `@rpc-staging` results.

## 7. Pre-migration backup and integrity baseline

There are **no platform backups to rely on**: `supabase backups list` shows `pitr_enabled=false` and `backups=[]`. So a full logical export was taken read-only:

- **Integrity baseline (no user content, safe in git):** [`backup/baseline_pre_0022.json`](./backup/baseline_pre_0022.json). Query used: [`backup/baseline_query.sql`](./backup/baseline_query.sql). It contains the `questions` index, policy, trigger and constraint definitions, the `study-temp` bucket row and exact MIME literal, the full migration list, and these counts and checksums (checksum = `md5(string_agg(md5(row::text) ORDER BY id))`):

| table | count | md5 checksum |
|---|---|---|
| questions | 7,208 | `5311d0ce440c0dd5a99f4f7d041e4544` |
| question_options | 28,047 | `0dcc6045c1911814afe9bff564fce009` |
| question_accepted_answers | 144 | `4a93e4d3a0e51de65e08ff91206aeb7f` |
| question_tags | 4 | `d736518d3d84ae4bb1de0e384b45faf7` |
| tags | 4 | `04bff20b4ded9fa3dd77b42390483dee` |
| study_sets | 39 | `69b5f200c6086850665b48620e464a70` |
| user_question_progress | 479 | `19a7e60e9ef6c719b9b9549ec4dabb4d` |
| exam_attempts | 15 | `91432c046b9500b8368577d71444feb1` |
| exam_attempt_questions | 868 | `93bbfc1d6fc7c932878caaffdf7f7d5a` |
| media_assets | 12 | `057ebb6300b64f00dada75eacbfe38d2` |
| content_media_relations | 28 | `e44c8568d5513aaf192f6266cf4c55cb` |

Also: `study_sets.question_count` drift = 0, public tables = 37, public tables with RLS disabled = none.

- **Full logical data export (contains user data, kept out of git):** `C:\Users\Admin\.gemini\antigravity\brain\b254e966-cfd6-4c0a-a67e-f42217736d59\scratch\prod-backup\`
  - `baseline_full_20261205T0719Z.json`: the baseline plus the 2 session-tagged question ids.
  - `data_20261205\{study_sets,questions,question_options,question_accepted_answers,question_tags,tags,media_assets,content_media_relations,user_question_progress,exam_attempts,exam_attempt_questions,import_jobs}.json`: the full rows as `jsonb_agg(to_jsonb(t))`, about 30 MB. Exported counts equal the baseline counts for every table.

**Post-migration integrity check:** re-run `backup/baseline_query.sql` with `--read-only`. Expected result:
- All 11 counts and checksums are **identical**, unless a user imported or edited during the window. In that case compare the counts against `import_jobs` activity.
- `questions_indexes` has exactly one extra entry, `uq_questions_import_session_occurrence`.
- `public_table_count` goes from 37 to 39.
- `study-temp` has 23 MIME types.
- `schema_migrations` has 40 rows.

## 8. Execution runbook (after GO)

1. **Pre-flight (read-only):**
   ```powershell
   npx supabase db query --remote=cuoaifyupfmkstqhcjwy --read-only "select (select count(*) from supabase_migrations.schema_migrations) as n_mig, (select max(version) from supabase_migrations.schema_migrations) as last_ver, to_regclass('public.import_sessions') as t1, (select count(*) from pg_stat_activity where xact_start < now() - interval '30 seconds' and state <> 'idle') as long_tx"
   ```
   Expected: `n_mig=39`, `last_ver=20261203150000`, `t1=null`, `long_tx=0`. If `long_tx > 0`, wait.
   Also confirm `Get-FileHash supabase/migrations/0022_v3_3_lossless_import_sessions.sql` returns `622DADF927A627CB63B66C557F89BAFA192E7BA050F04A5D67B510E52CCD760C` (matching `apply_0022.sql`).
2. **Apply:** `npx supabase db query --remote=cuoaifyupfmkstqhcjwy -f docs/audit/release-lossless/apply_0022.sql --yes`
3. **Verify (read-only):**
   ```sql
   select
     (select count(*) from pg_tables where schemaname='public' and tablename in ('import_sessions','import_session_occurrences')) as tables,       -- 2
     (select count(*) from pg_tables where schemaname='public' and tablename in ('import_sessions','import_session_occurrences') and rowsecurity) as rls, -- 2
     (select count(*) from pg_policies where schemaname='public' and tablename in ('import_sessions','import_session_occurrences')) as policies,  -- 8
     (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('commit_import_occurrences','get_import_session_status') and p.prosecdef) as rpcs, -- 2
     (select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('commit_import_occurrences','get_import_session_status') and has_function_privilege('anon', p.oid, 'EXECUTE')) as anon_exec, -- 0
     to_regclass('public.uq_questions_import_session_occurrence') is not null as uq_idx,                        -- true
     (select indisvalid from pg_index where indexrelid = to_regclass('public.uq_questions_import_session_occurrence')) as uq_valid, -- true
     (select array_length(allowed_mime_types,1) from storage.buckets where id='study-temp') as mime_n,          -- 23
     (select 'text/markdown' = any(allowed_mime_types) and 'text/x-markdown' = any(allowed_mime_types) from storage.buckets where id='study-temp') as md_ok, -- true
     (select version from supabase_migrations.schema_migrations where name='0022_v3_3_lossless_import_sessions') as v0022;
   ```
   Then re-run `backup/baseline_query.sql` (§7) and run `get_advisors` (security and performance) or `npx supabase db advisors` if it is available.
   Finally reload the PostgREST schema if needed: `NOTIFY pgrst, 'reload schema';`. Supabase does this automatically on DDL.
4. **Deploy order:** applying `0022` first is safe for the currently deployed app (§2). The new tables and RPCs go unused, and the MIME list only grows. Then deploy the lossless-import app build. Its `!usedRpc` fallback also works if the migration is absent, so the two steps are decoupled.

## 9. Rollback

[`rollback_0022.sql`](./rollback_0022.sql) runs in a single transaction with `lock_timeout 5s`, uses no `CASCADE`, and is fail-closed:
1. Guard: **aborts if the import ledger is non-empty**, unless the operator sets `SET LOCAL studyhub.rollback_allow_ledger_drop = 'on'`. If you need that, export the ledger first.
2. Drops `get_import_session_status`, then `commit_import_occurrences`, then index `uq_questions_import_session_occurrence` (index only, no row change), then `import_session_occurrences`, then `import_sessions`. Policies, triggers, indexes and FKs of these tables go with them.
3. Restores `study-temp.allowed_mime_types` to the **exact 21-element pre-0022 array in its original order**, but only if the current set equals pre-0022 plus markdown. Otherwise it aborts.
4. Deletes the `schema_migrations` row named `0022_v3_3_lossless_import_sessions` (at most 1 row).
5. Post-condition self-check: aborts if any `0022` object remains.

It never touches learning tables. Questions created through the RPC stay, with inert metadata keys.

Command (after GO):
```powershell
npx supabase db query --remote=cuoaifyupfmkstqhcjwy -f docs/audit/release-lossless/rollback_0022.sql --yes
```

## 10. Notes for the coordinator

- **Prod and repo schema drift (found by `@rpc-staging`, verified read-only):** production `questions` still has the legacy row trigger `trg_sync_study_set_question_count` (row-level +1/-1). The repo's `0005` drops it. In production it is **DISABLED** (`tgenabled='D'`, the only disabled public trigger), so `question_count` is maintained only by the statement triggers `_ins`/`_del`. That matches drift = 0. Prod also has the extra index `idx_questions_source_metadata_idem_v32`. The full snapshot is in [`backup/prod_objects_pre_0022.json`](./backup/prod_objects_pre_0022.json). **Do not "fix" or enable that trigger as part of this release.** Enabling it would double-count.
- **Latent runtime bugs caught & fixed in `0022` before GO (#43, #47):**
  1. The drift-repair `UPDATE study_sets SET question_count = …` (now lines 1321–1332) previously collided with `guard_study_set_owner_fields()` (`42501 'question_count is maintained automatically'` when `auth.uid()` is set and `pg_trigger_depth() = 1`), turning any pre-drifted set into HTTP 403 (`0` rows persisted). **Fixed** by catching `insufficient_privilege` and setting `v_count_trigger_synced := false`.
  2. The per-item savepoint loop (lines 836, 863, 1059) now advances `v_next_position` only on persisted items so partial failures never leave permanent position gaps.
  3. Both fixes touched only the `commit_import_occurrences` PL/pgSQL body (0 schema/object changes; `rollback_0022.sql` unaffected). `apply_0022.sql` was regenerated and re-verified against the new SHA (`622dadf9…760c`). Prod currently has `question_count` drift = 0.

- Production code drift (#34) does not change this plan: the live app `0bd0dcf` writes no occurrence keys and does not use the new objects.
- The header of `0023` says "Staging only … before promoting", yet it is applied in production (`20261203150000`). It is independent of `0022`. This is flagged for `release-git` and the coordinator to confirm the release branch carries `0023` and its dependent code (#35 item 2).

- **Pre-existing function drift, outside 0022 scope and not blocking:** only 29 of the 69 public functions have prod definitions that are md5-identical to the repo (`@rpc-staging` diff, #41). The exact prod definitions are in [`backup/prod_functiondefs_pre_0022.json`](./backup/prod_functiondefs_pre_0022.json). The repo's `0019` defines `toggle_starred_question(uuid,uuid)` and `save_diagram_patch(uuid,jsonb,jsonb,boolean)`, but production lacks them: only `0019f`..`0019l` were recorded, never `0019a`..`e`. The app calls both (`/api/starred`, `/api/diagrams/[id]`), but each call has an `isMissingRpcError` fallback, so behaviour is non-atomic rather than broken. This is a candidate for a separate follow-up migration and is not part of this release.

## 11. Dry-run & rollback verification (isolated DB, `@rpc-staging`, board #39 & #47)

Environment: local PostgreSQL 17.12 mirrored to production (`0001`..`0021` + `0023`, 69/69 prod function definitions replayed, 32/32 triggers incl. disabled `trg_sync_study_set_question_count`, prod-shaped `study-temp` 21-element MIME literal). Final verified `0022` SHA-256: `622dadf927a627cb63b66c557f89bafa192e7ba050f04a5d67b510e52ccd760c` (`apply_0022.sql` byte-identical, `127,602` bytes).

Logs:
- Dry-run v1 (pre-fix SHA `e7613226…e8c1`): `C:\Users\Admin\.gemini\antigravity\brain\587488ca-d989-4f42-a2d2-cc220f9f223a\scratch\localsb\dryrun_0022.log`
- Dry-run v2 (final SHA `622dadf9…760c`): `C:\Users\Admin\.gemini\antigravity\brain\587488ca-d989-4f42-a2d2-cc220f9f223a\scratch\localsb\dryrun_0022_v2.log`
- Drift probe v2: `C:\Users\Admin\.gemini\antigravity\brain\587488ca-d989-4f42-a2d2-cc220f9f223a\scratch\localsb\drift_probe_v2.log`

| Step (v2, final SHA `622dadf9…760c`) | Result |
|---|---|
| 1. `BEGIN; \i 0022; inventory; ROLLBACK;` | **PASS** (exit 0). Inside txn: tables=2, policies=8, triggers=2, rpcs=2, uq_index=1, mime_n=23, has_md=true. After `ROLLBACK`: 0 objects remain and `study-temp` MIME literal equals original 21. |
| 2. `apply_0022.sql` | **PASS** (`INSERT 0 1`, `COMMIT`, exit 0). Same inventory + `schema_migrations` row `20261205090253 \| 0022_v3_3_lossless_import_sessions`. |
| 3a. `rollback_0022.sql` with non-empty ledger (`+1` `import_sessions` row) | **PASS** (aborts as designed, exit 3): `ERROR: rollback_0022 aborted: import ledger is not empty (sessions=1, occurrences=0)`. All objects intact. |
| 3b. `rollback_0022.sql` with empty ledger (row deleted) | **PASS** (`COMMIT`, exit 0): `study-temp MIME list restored to exact pre-0022 array (21 entries)`, `removed 1 schema_migrations row(s)`. Inventory all 0; `allowed_mime_types::text` equals the exact original 21-element literal. |
| 4. Re-apply `apply_0022.sql` after rollback | **PASS** (`COMMIT`, exit 0). Inventory restored cleanly. |
| 5. Drift probe v2 (cached `3` vs real `2`) | **PASS**. `POST /api/import/commit` returns HTTP 200 (`persisted:1, failed:0, isBalanced:true, dbQuestionCount:3, countTriggerSynced:false`, ledger=1); direct RPC returns `OK countTriggerSynced=false`. |
| 6. Full live RPC matrix (`tests/integration/lossless-import-rpc.test.ts`) | **PASS** (`8/8` scenarios, `28.01s`, `pg_stat_user_functions` confirmed `+16` `commit_import_occurrences` and `+1` `get_import_session_status` calls, RLS + integrity all green). |

Caveat resolved: the CLI-local `schema_migrations` table lacks `created_by`, so the first local run aborted cleanly. **Production does have `created_by`, `idempotency_key` and `rollback`**, verified read-only through `information_schema.columns` (`version, statements, name, created_by, idempotency_key, rollback`). So the prod apply will not hit this.
