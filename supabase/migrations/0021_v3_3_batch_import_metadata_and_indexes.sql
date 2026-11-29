-- ============================================================================
-- StudyHub V3.3 — Migration 0021: Batch Import Metadata & Provenance Indexes
--   1. Add optional batch_id & batch_metadata JSONB columns to public.import_jobs
--   2. Partial B-tree index idx_import_jobs_batch_id on public.import_jobs (batch_id)
--   3. Partial B-tree index idx_questions_source_batch_id on public.questions
--      (study_set_id, (source_metadata->>'import_batch_id'))
-- ============================================================================
-- 100% additive & idempotent, PG 17.12 & Supabase-MCP-safe.
-- NEVER modifies 0001–0020. ZERO DROP POLICY, ZERO DROP TRIGGER, ZERO DROP TABLE,
-- ZERO CREATE TEMP TABLE.
-- ============================================================================

ALTER TABLE public.import_jobs
  ADD COLUMN IF NOT EXISTS batch_id uuid,
  ADD COLUMN IF NOT EXISTS batch_metadata jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_import_jobs_batch_id
  ON public.import_jobs (batch_id)
  WHERE batch_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_questions_source_batch_id
  ON public.questions (study_set_id, (source_metadata->>'import_batch_id'))
  WHERE (source_metadata->>'import_batch_id') IS NOT NULL;
