-- ============================================================================
-- StudyHub — ROLLBACK for migration 0022_v3_3_lossless_import_sessions
-- Target: production project cuoaifyupfmkstqhcjwy (PG 17.12)
-- Author: migration-prep (swarm). DO NOT RUN without explicit coordinator GO.
-- ============================================================================
-- What it does (reverse dependency order, single transaction, fail-closed):
--   0. Guards: lock_timeout, refuse to drop a NON-EMPTY import ledger unless
--      the operator explicitly opts in (SET LOCAL studyhub.rollback_allow_ledger_drop = 'on').
--   1. DROP FUNCTION public.get_import_session_status(uuid, uuid)
--   2. DROP FUNCTION public.commit_import_occurrences(uuid, uuid, text, integer, integer, uuid, jsonb)
--   3. DROP INDEX public.uq_questions_import_session_occurrence   (index only — NO row change)
--   4. DROP TABLE public.import_session_occurrences  (its 4 policies, 1 trigger, 4 indexes, FKs go with it)
--   5. DROP TABLE public.import_sessions             (its 4 policies, 1 trigger, 2 indexes, FKs go with it)
--   6. Restore storage.buckets('study-temp').allowed_mime_types to the EXACT
--      pre-0022 array (order preserved), only if it still equals pre-0022 ∪ {markdown}.
--   7. Remove the schema_migrations record named '0022_v3_3_lossless_import_sessions'.
--
-- What it NEVER does: touch rows of questions / question_options /
-- question_accepted_answers / question_tags / tags / content_media_relations /
-- media_assets / study_sets / user_question_progress / exam_attempts.
-- Questions inserted through commit_import_occurrences stay (their
-- source_metadata keeps import_session_id/occurrence_id keys, which are inert
-- without the index). The app's non-RPC fallback path keeps working.
--
-- No CASCADE anywhere: if an unexpected object depends on these, the
-- transaction aborts instead of silently dropping it.
-- ============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

-- To intentionally discard a non-empty ledger, uncomment:
-- SET LOCAL studyhub.rollback_allow_ledger_drop = 'on';

-- 0. Guards ------------------------------------------------------------------
DO $$
DECLARE
  v_sessions bigint := 0;
  v_occurrences bigint := 0;
BEGIN
  IF to_regclass('public.import_sessions') IS NOT NULL THEN
    EXECUTE 'SELECT count(*) FROM public.import_sessions' INTO v_sessions;
  END IF;
  IF to_regclass('public.import_session_occurrences') IS NOT NULL THEN
    EXECUTE 'SELECT count(*) FROM public.import_session_occurrences' INTO v_occurrences;
  END IF;

  RAISE NOTICE 'rollback_0022: import_sessions=% import_session_occurrences=%', v_sessions, v_occurrences;

  IF (v_sessions > 0 OR v_occurrences > 0)
     AND COALESCE(current_setting('studyhub.rollback_allow_ledger_drop', true), 'off') <> 'on' THEN
    RAISE EXCEPTION 'rollback_0022 aborted: import ledger is not empty (sessions=%, occurrences=%). Export it first, then SET LOCAL studyhub.rollback_allow_ledger_drop = ''on''.',
      v_sessions, v_occurrences
      USING ERRCODE = '55000';
  END IF;
END $$;

-- 1-2. RPCs (drop first: plpgsql bodies reference the tables via %ROWTYPE) ----
DROP FUNCTION IF EXISTS public.get_import_session_status(uuid, uuid);
DROP FUNCTION IF EXISTS public.commit_import_occurrences(uuid, uuid, text, integer, integer, uuid, jsonb);

-- 3. Partial unique index on public.questions (metadata only, no row change) --
DROP INDEX IF EXISTS public.uq_questions_import_session_occurrence;

-- 4-5. Ledger tables (child first). Policies, triggers, indexes, FK constraints
--      owned by these tables are dropped with them. RESTRICT is the default.
DROP TABLE IF EXISTS public.import_session_occurrences;
DROP TABLE IF EXISTS public.import_sessions;

-- 6. Restore study-temp MIME allow-list EXACTLY (captured 2026-12-05T07:19Z) -
DO $$
DECLARE
  v_original text[] := ARRAY[
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/pdf',
    'text/csv',
    'text/tab-separated-values',
    'text/plain',
    'application/json',
    'application/octet-stream',
    'image/png',
    'image/jpeg',
    'image/webp',
    'image/gif',
    'audio/mpeg',
    'audio/wav',
    'audio/x-wav',
    'audio/mp4',
    'audio/m4a',
    'audio/x-m4a',
    'audio/aac',
    'audio/webm',
    'audio/ogg'
  ]::text[];
  v_expected_after_0022 text[];
  v_current text[];
  v_rows integer := 0;
BEGIN
  SELECT array_agg(DISTINCT m ORDER BY m)
  INTO v_expected_after_0022
  FROM unnest(v_original || ARRAY['text/markdown', 'text/x-markdown']) AS m;

  SELECT allowed_mime_types INTO v_current
  FROM storage.buckets WHERE id = 'study-temp';

  IF v_current IS NOT DISTINCT FROM v_original THEN
    RAISE NOTICE 'rollback_0022: study-temp MIME list already equals pre-0022 value; no change.';
  ELSIF (SELECT array_agg(DISTINCT m ORDER BY m) FROM unnest(v_current) AS m)
        IS NOT DISTINCT FROM v_expected_after_0022 THEN
    UPDATE storage.buckets
    SET allowed_mime_types = v_original
    WHERE id = 'study-temp';
    GET DIAGNOSTICS v_rows = ROW_COUNT;
    IF v_rows <> 1 THEN
      RAISE EXCEPTION 'rollback_0022: expected to update 1 study-temp row, updated %', v_rows;
    END IF;
    RAISE NOTICE 'rollback_0022: study-temp MIME list restored to exact pre-0022 array (21 entries).';
  ELSE
    RAISE EXCEPTION 'rollback_0022 aborted: study-temp allowed_mime_types was changed after 0022 (current=%); restore manually.', v_current
      USING ERRCODE = '55000';
  END IF;
END $$;

-- 7. Migration history record ------------------------------------------------
DO $$
DECLARE
  v_rows integer := 0;
BEGIN
  DELETE FROM supabase_migrations.schema_migrations
  WHERE name = '0022_v3_3_lossless_import_sessions';
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  IF v_rows > 1 THEN
    RAISE EXCEPTION 'rollback_0022: expected <=1 schema_migrations row, found %', v_rows;
  END IF;
  RAISE NOTICE 'rollback_0022: removed % schema_migrations row(s).', v_rows;
END $$;

-- Post-condition self-check (aborts the whole rollback if anything remains) --
DO $$
BEGIN
  IF to_regclass('public.import_sessions') IS NOT NULL
     OR to_regclass('public.import_session_occurrences') IS NOT NULL
     OR to_regclass('public.uq_questions_import_session_occurrence') IS NOT NULL
     OR EXISTS (
       SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'public'
         AND p.proname IN ('commit_import_occurrences', 'get_import_session_status')
     ) THEN
    RAISE EXCEPTION 'rollback_0022: post-condition failed, 0022 objects still present';
  END IF;
END $$;

COMMIT;
