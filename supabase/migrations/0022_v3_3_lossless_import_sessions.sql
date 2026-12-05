-- ============================================================================
-- StudyHub V3.3 — Migration 0022: Lossless Import Sessions & Occurrence Ledger
--   1. New table `public.import_sessions` (per-session mode, baseline count,
--      one-time replace wipe guard, reconciliation tracking).
--   2. New table `public.import_session_occurrences` (immutable
--      (study_set_id, import_session_id, occurrence_id) idempotency & accounting
--      ledger across persisted / excluded / consolidated / pending_correction /
--      failed outcomes + retained temp media paths).
--   3. Partial unique index on `public.questions` enforcing per-(session,
--      occurrence_id) insert uniqueness while permitting distinct occurrences
--      or separate sessions with identical content.
--   4. Atomic SECURITY DEFINER RPC `public.commit_import_occurrences` (fast-path
--      batch insert with savepoint fallback ONLY on batch error, IDOR-safe
--      `merge_into`, live PG COUNT(*) reconciliation, content_version bump).
--   5. SECURITY DEFINER RPC `public.get_import_session_status` for resume & live
--      reconciliation inspection.
-- ============================================================================
-- 100% additive & idempotent, PG 17.12 & Supabase-MCP-safe.
-- NEVER modifies 0001–0021. ZERO DROP POLICY, ZERO DROP TRIGGER, ZERO DROP TABLE,
-- ZERO CREATE TEMP TABLE.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Table: public.import_sessions
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.import_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  study_set_id uuid NOT NULL REFERENCES public.study_sets(id) ON DELETE CASCADE,
  import_session_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  import_job_id uuid REFERENCES public.import_jobs(id) ON DELETE SET NULL,
  mode text NOT NULL DEFAULT 'append' CHECK (mode IN ('append', 'replace')),
  initial_study_set_count integer NOT NULL DEFAULT 0 CHECK (initial_study_set_count >= 0),
  deleted_existing_records integer NOT NULL DEFAULT 0 CHECK (deleted_existing_records >= 0),
  replace_applied_at timestamptz,
  total_detected integer NOT NULL DEFAULT 0 CHECK (total_detected >= 0),
  updated_existing_records integer NOT NULL DEFAULT 0 CHECK (updated_existing_records >= 0),
  diagnostics jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'partial_failure')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_import_sessions_set_session UNIQUE (study_set_id, import_session_id)
);

CREATE INDEX IF NOT EXISTS idx_import_sessions_user_id
  ON public.import_sessions (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_import_sessions_import_job_id
  ON public.import_sessions (import_job_id) WHERE import_job_id IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_set_updated_at_import_sessions'
      AND tgrelid = 'public.import_sessions'::regclass
  ) THEN
    CREATE TRIGGER trg_set_updated_at_import_sessions
      BEFORE UPDATE ON public.import_sessions
      FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
  END IF;
END $$;

ALTER TABLE public.import_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.import_sessions FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.import_sessions TO authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'import_sessions'
      AND policyname = 'import_sessions_select_editable'
  ) THEN
    CREATE POLICY "import_sessions_select_editable"
      ON public.import_sessions FOR SELECT
      TO authenticated
      USING (public.can_edit_study_set(study_set_id, (SELECT auth.uid())));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'import_sessions'
      AND policyname = 'import_sessions_insert_editable'
  ) THEN
    CREATE POLICY "import_sessions_insert_editable"
      ON public.import_sessions FOR INSERT
      TO authenticated
      WITH CHECK (
        user_id = (SELECT auth.uid())
        AND public.can_edit_study_set(study_set_id, (SELECT auth.uid()))
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'import_sessions'
      AND policyname = 'import_sessions_update_editable'
  ) THEN
    CREATE POLICY "import_sessions_update_editable"
      ON public.import_sessions FOR UPDATE
      TO authenticated
      USING (public.can_edit_study_set(study_set_id, (SELECT auth.uid())))
      WITH CHECK (
        user_id = (SELECT auth.uid())
        AND public.can_edit_study_set(study_set_id, (SELECT auth.uid()))
      );
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'import_sessions'
      AND policyname = 'import_sessions_delete_editable'
  ) THEN
    CREATE POLICY "import_sessions_delete_editable"
      ON public.import_sessions FOR DELETE
      TO authenticated
      USING (public.can_edit_study_set(study_set_id, (SELECT auth.uid())));
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 2. Table: public.import_session_occurrences
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.import_session_occurrences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  import_session_row_id uuid NOT NULL REFERENCES public.import_sessions(id) ON DELETE CASCADE,
  study_set_id uuid NOT NULL REFERENCES public.study_sets(id) ON DELETE CASCADE,
  import_session_id uuid NOT NULL,
  occurrence_id uuid NOT NULL,
  occurrence_index integer NOT NULL DEFAULT 0 CHECK (occurrence_index >= 0),
  chunk_index integer NOT NULL DEFAULT 0 CHECK (chunk_index >= 0),
  user_decision jsonb NOT NULL DEFAULT '{"action":"keep"}'::jsonb,
  validation_status text NOT NULL DEFAULT 'valid' CHECK (validation_status IN ('valid', 'warning', 'error')),
  persistence_result text NOT NULL CHECK (
    persistence_result IN ('persisted', 'excluded', 'consolidated', 'pending_correction', 'failed')
  ),
  committed_question_id uuid REFERENCES public.questions(id) ON DELETE SET NULL,
  merged_into_question_id uuid REFERENCES public.questions(id) ON DELETE SET NULL,
  error_code text CHECK (error_code IS NULL OR char_length(error_code) <= 64),
  retained_temp_paths text[] NOT NULL DEFAULT '{}'::text[],
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_import_session_occurrences_key UNIQUE (study_set_id, import_session_id, occurrence_id)
);

CREATE INDEX IF NOT EXISTS idx_iso_session_row
  ON public.import_session_occurrences (import_session_row_id, occurrence_index);
CREATE INDEX IF NOT EXISTS idx_iso_committed_question
  ON public.import_session_occurrences (committed_question_id)
  WHERE committed_question_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_iso_merged_target_question
  ON public.import_session_occurrences (merged_into_question_id)
  WHERE merged_into_question_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_iso_session_result
  ON public.import_session_occurrences (study_set_id, import_session_id, persistence_result);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgname = 'trg_set_updated_at_import_session_occurrences'
      AND tgrelid = 'public.import_session_occurrences'::regclass
  ) THEN
    CREATE TRIGGER trg_set_updated_at_import_session_occurrences
      BEFORE UPDATE ON public.import_session_occurrences
      FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
  END IF;
END $$;

ALTER TABLE public.import_session_occurrences ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.import_session_occurrences FROM PUBLIC, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.import_session_occurrences TO authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'import_session_occurrences'
      AND policyname = 'import_session_occurrences_select_editable'
  ) THEN
    CREATE POLICY "import_session_occurrences_select_editable"
      ON public.import_session_occurrences FOR SELECT
      TO authenticated
      USING (public.can_edit_study_set(study_set_id, (SELECT auth.uid())));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'import_session_occurrences'
      AND policyname = 'import_session_occurrences_insert_editable'
  ) THEN
    CREATE POLICY "import_session_occurrences_insert_editable"
      ON public.import_session_occurrences FOR INSERT
      TO authenticated
      WITH CHECK (public.can_edit_study_set(study_set_id, (SELECT auth.uid())));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'import_session_occurrences'
      AND policyname = 'import_session_occurrences_update_editable'
  ) THEN
    CREATE POLICY "import_session_occurrences_update_editable"
      ON public.import_session_occurrences FOR UPDATE
      TO authenticated
      USING (public.can_edit_study_set(study_set_id, (SELECT auth.uid())))
      WITH CHECK (public.can_edit_study_set(study_set_id, (SELECT auth.uid())));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'import_session_occurrences'
      AND policyname = 'import_session_occurrences_delete_editable'
  ) THEN
    CREATE POLICY "import_session_occurrences_delete_editable"
      ON public.import_session_occurrences FOR DELETE
      TO authenticated
      USING (public.can_edit_study_set(study_set_id, (SELECT auth.uid())));
  END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 3. Defense-in-depth unique index on public.questions per (session, occurrence)
-- ----------------------------------------------------------------------------
CREATE UNIQUE INDEX IF NOT EXISTS uq_questions_import_session_occurrence
  ON public.questions (
    study_set_id,
    (source_metadata->>'import_session_id'),
    (source_metadata->>'occurrence_id')
  )
  WHERE (source_metadata->>'import_session_id') IS NOT NULL
    AND (source_metadata->>'occurrence_id') IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 4. Atomic SECURITY DEFINER RPC: public.commit_import_occurrences
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.commit_import_occurrences(
  p_study_set_id uuid,
  p_import_session_id uuid,
  p_mode text DEFAULT 'append',
  p_total_detected integer DEFAULT 0,
  p_chunk_index integer DEFAULT 0,
  p_import_job_id uuid DEFAULT NULL,
  p_occurrences jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller uuid := (SELECT auth.uid());
  v_set_id uuid;
  v_initial_count integer := 0;
  v_session public.import_sessions%ROWTYPE;
  v_deleted_in_chunk integer := 0;
  v_updated_existing_delta integer := 0;
  v_new_persisted_delta integer := 0;
  v_replayed_count integer := 0;
  v_base_position integer := 0;
  v_next_position integer := 0;
  v_occurrences jsonb := '[]'::jsonb;
  v_existing_terminal_ids uuid[] := '{}'::uuid[];
  v_persist_items jsonb := '[]'::jsonb;
  v_active_merge_items jsonb := '[]'::jsonb;
  v_item jsonb;
  v_q_id uuid;
  v_occ_id uuid;
  v_target_qid uuid;
  v_target_occ_id uuid;
  v_target_explanation text;
  v_target_hint text;
  v_media_ids uuid[];
  v_retained_paths text[];
  v_db_question_count integer := 0;
  v_cached_set_count integer := 0;
  v_count_trigger_synced boolean := true;
  v_sess_persisted integer := 0;
  v_sess_excluded integer := 0;
  v_sess_consolidated integer := 0;
  v_sess_pending integer := 0;
  v_sess_failed integer := 0;
  v_sess_detected integer := 0;
  v_outcomes jsonb := '[]'::jsonb;
  v_err_code text;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_study_set_id IS NULL OR p_import_session_id IS NULL THEN
    RAISE EXCEPTION 'Invalid arguments' USING ERRCODE = '22023';
  END IF;

  IF p_mode NOT IN ('append', 'replace') THEN
    RAISE EXCEPTION 'Invalid import mode' USING ERRCODE = '22023';
  END IF;

  IF jsonb_typeof(COALESCE(p_occurrences, '[]'::jsonb)) <> 'array' THEN
    RAISE EXCEPTION 'p_occurrences must be a JSON array' USING ERRCODE = '22023';
  END IF;

  IF NOT public.can_edit_study_set(p_study_set_id, v_caller) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  -- Lock study_sets row before import_sessions to keep a canonical lock order.
  SELECT id INTO v_set_id
  FROM public.study_sets
  WHERE id = p_study_set_id
  FOR UPDATE;

  IF v_set_id IS NULL THEN
    RAISE EXCEPTION 'Study set not found' USING ERRCODE = 'P0002';
  END IF;

  -- Verify every referenced media_id belongs to caller or target study set (anti-IDOR).
  IF EXISTS (
    SELECT 1
    FROM (
      SELECT (elem->'question'->>'audio_media_id')::uuid AS mid
      FROM jsonb_array_elements(COALESCE(p_occurrences, '[]'::jsonb)) elem
      WHERE NULLIF(elem->'question'->>'audio_media_id', '') IS NOT NULL
      UNION ALL
      SELECT (rel->>'media_id')::uuid AS mid
      FROM jsonb_array_elements(COALESCE(p_occurrences, '[]'::jsonb)) elem
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(elem->'media_relations', '[]'::jsonb)) rel
      WHERE NULLIF(rel->>'media_id', '') IS NOT NULL
      UNION ALL
      SELECT (opt->>'media_id')::uuid AS mid
      FROM jsonb_array_elements(COALESCE(p_occurrences, '[]'::jsonb)) elem
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(elem->'options', '[]'::jsonb)) opt
      WHERE NULLIF(opt->>'media_id', '') IS NOT NULL
      UNION ALL
      SELECT (orel->>'media_id')::uuid AS mid
      FROM jsonb_array_elements(COALESCE(p_occurrences, '[]'::jsonb)) elem
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(elem->'options', '[]'::jsonb)) opt
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(opt->'media_relations', '[]'::jsonb)) orel
      WHERE NULLIF(orel->>'media_id', '') IS NOT NULL
    ) refs
    WHERE NOT EXISTS (
      SELECT 1
      FROM public.media_assets ma
      WHERE ma.id = refs.mid
        AND (ma.owner_id = v_caller OR ma.study_set_id = p_study_set_id)
    )
  ) THEN
    RAISE EXCEPTION 'Unauthorized media asset reference' USING ERRCODE = '42501';
  END IF;

  SELECT count(*)::integer INTO v_initial_count
  FROM public.questions
  WHERE study_set_id = p_study_set_id;

  INSERT INTO public.import_sessions (
    study_set_id,
    import_session_id,
    user_id,
    import_job_id,
    mode,
    initial_study_set_count,
    total_detected
  )
  VALUES (
    p_study_set_id,
    p_import_session_id,
    v_caller,
    CASE
      WHEN p_import_job_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.import_jobs j
        WHERE j.id = p_import_job_id
          AND j.user_id = v_caller
          AND (j.study_set_id IS NULL OR j.study_set_id = p_study_set_id)
      ) THEN p_import_job_id
      ELSE NULL
    END,
    p_mode,
    v_initial_count,
    GREATEST(0, COALESCE(p_total_detected, 0))
  )
  ON CONFLICT (study_set_id, import_session_id) DO NOTHING;

  SELECT * INTO v_session
  FROM public.import_sessions
  WHERE study_set_id = p_study_set_id
    AND import_session_id = p_import_session_id
  FOR UPDATE;

  IF p_total_detected > v_session.total_detected THEN
    UPDATE public.import_sessions
    SET total_detected = p_total_detected
    WHERE id = v_session.id;
  END IF;

  IF p_import_job_id IS NOT NULL AND v_session.import_job_id IS NULL THEN
    UPDATE public.import_sessions
    SET import_job_id = p_import_job_id
    WHERE id = v_session.id
      AND EXISTS (
        SELECT 1 FROM public.import_jobs j
        WHERE j.id = p_import_job_id
          AND j.user_id = v_caller
          AND (j.study_set_id IS NULL OR j.study_set_id = p_study_set_id)
      );
  END IF;

  -- One-time replace wipe per importSessionId (never re-runs on chunk 1+ or retries).
  IF v_session.mode = 'replace' AND v_session.replace_applied_at IS NULL THEN
    DELETE FROM public.questions
    WHERE study_set_id = p_study_set_id;
    GET DIAGNOSTICS v_deleted_in_chunk = ROW_COUNT;

    UPDATE public.import_sessions
    SET deleted_existing_records = deleted_existing_records + v_deleted_in_chunk,
        replace_applied_at = now()
    WHERE id = v_session.id;

    SELECT * INTO v_session
    FROM public.import_sessions
    WHERE id = v_session.id;
  END IF;

  -- Deduplicate incoming occurrences within this chunk by occurrence_id while preserving order.
  SELECT COALESCE(jsonb_agg(elem ORDER BY first_ord), '[]'::jsonb)
  INTO v_occurrences
  FROM (
    SELECT DISTINCT ON ((elem->>'occurrence_id')::uuid)
      elem,
      ord AS first_ord
    FROM jsonb_array_elements(COALESCE(p_occurrences, '[]'::jsonb)) WITH ORDINALITY AS t(elem, ord)
    WHERE NULLIF(elem->>'occurrence_id', '') IS NOT NULL
    ORDER BY (elem->>'occurrence_id')::uuid, ord
  ) deduped;

  -- Snapshot pre-existing terminal occurrences so replays never double-write or misreport replayed=false.
  SELECT COALESCE(array_agg(iso.occurrence_id), '{}'::uuid[])
  INTO v_existing_terminal_ids
  FROM public.import_session_occurrences iso
  WHERE iso.study_set_id = p_study_set_id
    AND iso.import_session_id = p_import_session_id
    AND iso.occurrence_id = ANY (
      COALESCE(
        ARRAY(
          SELECT (e->>'occurrence_id')::uuid
          FROM jsonb_array_elements(v_occurrences) e
        ),
        '{}'::uuid[]
      )
    )
    AND iso.persistence_result IN ('persisted', 'excluded', 'consolidated');

  v_replayed_count := COALESCE(array_length(v_existing_terminal_ids, 1), 0);

  -- Record non-persisting deterministic states (exclude, pending_correction, pre-failed).
  INSERT INTO public.import_session_occurrences (
    import_session_row_id,
    study_set_id,
    import_session_id,
    occurrence_id,
    occurrence_index,
    chunk_index,
    user_decision,
    validation_status,
    persistence_result,
    committed_question_id,
    merged_into_question_id,
    error_code,
    retained_temp_paths
  )
  SELECT
    v_session.id,
    p_study_set_id,
    p_import_session_id,
    (elem->>'occurrence_id')::uuid,
    GREATEST(0, COALESCE((elem->>'occurrence_index')::integer, 0)),
    GREATEST(0, COALESCE(p_chunk_index, 0)),
    COALESCE(elem->'user_decision', '{"action":"keep"}'::jsonb),
    CASE
      WHEN (elem->>'validation_status') IN ('valid', 'warning', 'error')
        THEN (elem->>'validation_status')
      ELSE 'valid'
    END,
    CASE
      WHEN (elem->>'action_type') = 'exclude' THEN 'excluded'
      WHEN (elem->>'action_type') = 'pending_correction' THEN 'pending_correction'
      ELSE 'failed'
    END,
    NULL,
    NULL,
    CASE
      WHEN (elem->>'action_type') IN ('exclude', 'pending_correction') THEN NULL
      ELSE LEFT(COALESCE(NULLIF(elem->>'error_code', ''), 'FAILED'), 64)
    END,
    CASE
      WHEN (elem->>'action_type') = 'exclude' THEN '{}'::text[]
      ELSE COALESCE(
        ARRAY(
          SELECT jsonb_array_elements_text(COALESCE(elem->'retained_temp_paths', '[]'::jsonb))
        ),
        '{}'::text[]
      )
    END
  FROM jsonb_array_elements(v_occurrences) elem
  WHERE (elem->>'action_type') IN ('exclude', 'pending_correction', 'failed')
    AND NOT ((elem->>'occurrence_id')::uuid = ANY(v_existing_terminal_ids))
  ON CONFLICT (study_set_id, import_session_id, occurrence_id) DO UPDATE SET
    occurrence_index = EXCLUDED.occurrence_index,
    chunk_index = EXCLUDED.chunk_index,
    user_decision = EXCLUDED.user_decision,
    validation_status = EXCLUDED.validation_status,
    persistence_result = EXCLUDED.persistence_result,
    committed_question_id = NULL,
    merged_into_question_id = NULL,
    error_code = EXCLUDED.error_code,
    retained_temp_paths = EXCLUDED.retained_temp_paths,
    updated_at = now();

  -- Build materialised persist items for active 'persist' occurrences (non-terminal).
  SELECT COALESCE(MAX(position) + 1, 0) INTO v_base_position
  FROM public.questions
  WHERE study_set_id = p_study_set_id;

  SELECT COALESCE(
    jsonb_agg(
      elem || jsonb_build_object(
        'assigned_question_id', gen_random_uuid(),
        'assigned_position', v_base_position + (ord::integer - 1),
        'options', (
          SELECT COALESCE(
            jsonb_agg(
              opt || jsonb_build_object('assigned_option_id', gen_random_uuid())
              ORDER BY opt_ord
            ),
            '[]'::jsonb
          )
          FROM jsonb_array_elements(COALESCE(elem->'options', '[]'::jsonb)) WITH ORDINALITY AS o(opt, opt_ord)
        )
      )
      ORDER BY ord
    ),
    '[]'::jsonb
  )
  INTO v_persist_items
  FROM (
    SELECT elem, row_number() OVER () AS ord
    FROM jsonb_array_elements(v_occurrences) elem
    WHERE (elem->>'action_type') = 'persist'
      AND NOT ((elem->>'occurrence_id')::uuid = ANY(v_existing_terminal_ids))
  ) active_persist;

  -- Fast-path batch insert (1 subtransaction for entire chunk; savepoint fallback ONLY on failure).
  IF jsonb_array_length(v_persist_items) > 0 THEN
    BEGIN
      INSERT INTO public.tags (owner_id, name, slug)
      SELECT DISTINCT
        v_caller,
        LEFT(trim(tag->>'name'), 50),
        LEFT(trim(tag->>'slug'), 80)
      FROM jsonb_array_elements(v_persist_items) elem
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(elem->'tags', '[]'::jsonb)) tag
      WHERE char_length(trim(COALESCE(tag->>'name', ''))) BETWEEN 1 AND 50
        AND char_length(trim(COALESCE(tag->>'slug', ''))) >= 1
      ON CONFLICT (owner_id, slug) DO NOTHING;

      INSERT INTO public.questions (
        id,
        study_set_id,
        question_type,
        position,
        chapter,
        prompt,
        prompt_rich,
        prompt_image_url,
        back_text,
        back_rich,
        back_image_url,
        explanation,
        explanation_rich,
        hint,
        hint_rich,
        audio_media_id,
        audio_url,
        audio_transcript,
        passage_id,
        diagram_id,
        type_payload,
        difficulty,
        source_metadata
      )
      SELECT
        (elem->>'assigned_question_id')::uuid,
        p_study_set_id,
        COALESCE(NULLIF(elem->'question'->>'question_type', ''), 'single_choice'),
        (elem->>'assigned_position')::integer,
        NULLIF(elem->'question'->>'chapter', ''),
        COALESCE(elem->'question'->>'prompt', ''),
        CASE
          WHEN elem->'question' ? 'prompt_rich' AND jsonb_typeof(elem->'question'->'prompt_rich') = 'object'
            THEN elem->'question'->'prompt_rich'
          ELSE NULL
        END,
        NULLIF(elem->'question'->>'prompt_image_url', ''),
        NULLIF(elem->'question'->>'back_text', ''),
        CASE
          WHEN elem->'question' ? 'back_rich' AND jsonb_typeof(elem->'question'->'back_rich') = 'object'
            THEN elem->'question'->'back_rich'
          ELSE NULL
        END,
        NULLIF(elem->'question'->>'back_image_url', ''),
        NULLIF(elem->'question'->>'explanation', ''),
        CASE
          WHEN elem->'question' ? 'explanation_rich' AND jsonb_typeof(elem->'question'->'explanation_rich') = 'object'
            THEN elem->'question'->'explanation_rich'
          ELSE NULL
        END,
        NULLIF(elem->'question'->>'hint', ''),
        CASE
          WHEN elem->'question' ? 'hint_rich' AND jsonb_typeof(elem->'question'->'hint_rich') = 'object'
            THEN elem->'question'->'hint_rich'
          ELSE NULL
        END,
        CASE
          WHEN NULLIF(elem->'question'->>'audio_media_id', '') IS NOT NULL
            THEN (elem->'question'->>'audio_media_id')::uuid
          ELSE NULL
        END,
        NULLIF(elem->'question'->>'audio_url', ''),
        NULLIF(elem->'question'->>'audio_transcript', ''),
        CASE
          WHEN NULLIF(elem->'question'->>'passage_id', '') IS NOT NULL
            THEN (elem->'question'->>'passage_id')::uuid
          ELSE NULL
        END,
        CASE
          WHEN NULLIF(elem->'question'->>'diagram_id', '') IS NOT NULL
            THEN (elem->'question'->>'diagram_id')::uuid
          ELSE NULL
        END,
        CASE
          WHEN elem->'question' ? 'type_payload' AND jsonb_typeof(elem->'question'->'type_payload') = 'object'
            THEN elem->'question'->'type_payload'
          ELSE NULL
        END,
        COALESCE(NULLIF(elem->'question'->>'difficulty', ''), 'medium'),
        COALESCE(elem->'question'->'source_metadata', '{}'::jsonb) || jsonb_build_object(
          'import_session_id', p_import_session_id::text,
          'occurrence_id', elem->>'occurrence_id'
        )
      FROM jsonb_array_elements(v_persist_items) elem;

      INSERT INTO public.question_options (
        id,
        question_id,
        study_set_id,
        position,
        label,
        content,
        content_rich,
        image_url,
        media_id,
        image_alt,
        is_correct
      )
      SELECT
        (opt->>'assigned_option_id')::uuid,
        (elem->>'assigned_question_id')::uuid,
        p_study_set_id,
        GREATEST(0, COALESCE((opt->>'position')::integer, (opt_ord::integer - 1))),
        COALESCE(NULLIF(opt->>'label', ''), 'A'),
        COALESCE(opt->>'content', ''),
        CASE
          WHEN opt ? 'content_rich' AND jsonb_typeof(opt->'content_rich') = 'object'
            THEN opt->'content_rich'
          ELSE NULL
        END,
        NULLIF(opt->>'image_url', ''),
        CASE
          WHEN NULLIF(opt->>'media_id', '') IS NOT NULL
            THEN (opt->>'media_id')::uuid
          ELSE NULL
        END,
        NULLIF(opt->>'image_alt', ''),
        COALESCE((opt->>'is_correct')::boolean, false)
      FROM jsonb_array_elements(v_persist_items) elem
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(elem->'options', '[]'::jsonb)) WITH ORDINALITY AS o(opt, opt_ord);

      INSERT INTO public.question_accepted_answers (
        question_id,
        study_set_id,
        answer_text,
        normalized_answer,
        match_mode
      )
      SELECT
        (elem->>'assigned_question_id')::uuid,
        p_study_set_id,
        acc->>'answer_text',
        COALESCE(acc->>'normalized_answer', lower(trim(acc->>'answer_text'))),
        COALESCE(NULLIF(acc->>'match_mode', ''), 'case_insensitive')
      FROM jsonb_array_elements(v_persist_items) elem
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(elem->'accepted_answers', '[]'::jsonb)) acc
      WHERE char_length(trim(COALESCE(acc->>'answer_text', ''))) >= 1;

      INSERT INTO public.question_tags (question_id, tag_id, study_set_id)
      SELECT DISTINCT
        (elem->>'assigned_question_id')::uuid,
        t.id,
        p_study_set_id
      FROM jsonb_array_elements(v_persist_items) elem
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(elem->'tags', '[]'::jsonb)) tag
      JOIN public.tags t
        ON t.owner_id = v_caller
       AND t.slug = LEFT(trim(tag->>'slug'), 80)
      WHERE char_length(trim(COALESCE(tag->>'slug', ''))) >= 1
      ON CONFLICT DO NOTHING;

      INSERT INTO public.content_media_relations (
        media_id,
        entity_type,
        entity_id,
        role,
        sort_order,
        alt_text
      )
      SELECT
        (rel->>'media_id')::uuid,
        'question',
        (elem->>'assigned_question_id')::uuid,
        rel->>'role',
        GREATEST(0, COALESCE((rel->>'sort_order')::integer, 0)),
        NULLIF(rel->>'alt_text', '')
      FROM jsonb_array_elements(v_persist_items) elem
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(elem->'media_relations', '[]'::jsonb)) rel
      WHERE NULLIF(rel->>'media_id', '') IS NOT NULL
      ON CONFLICT (media_id, entity_type, entity_id, role) DO NOTHING;

      INSERT INTO public.content_media_relations (
        media_id,
        entity_type,
        entity_id,
        role,
        sort_order,
        alt_text
      )
      SELECT
        (orel->>'media_id')::uuid,
        'question_option',
        (opt->>'assigned_option_id')::uuid,
        'option',
        GREATEST(0, COALESCE((orel->>'sort_order')::integer, 0)),
        NULLIF(orel->>'alt_text', '')
      FROM jsonb_array_elements(v_persist_items) elem
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(elem->'options', '[]'::jsonb)) opt
      CROSS JOIN LATERAL jsonb_array_elements(COALESCE(opt->'media_relations', '[]'::jsonb)) orel
      WHERE NULLIF(orel->>'media_id', '') IS NOT NULL
      ON CONFLICT (media_id, entity_type, entity_id, role) DO NOTHING;

      SELECT ARRAY(
        SELECT DISTINCT mid
        FROM (
          SELECT (elem->'question'->>'audio_media_id')::uuid AS mid
          FROM jsonb_array_elements(v_persist_items) elem
          WHERE NULLIF(elem->'question'->>'audio_media_id', '') IS NOT NULL
          UNION ALL
          SELECT (rel->>'media_id')::uuid AS mid
          FROM jsonb_array_elements(v_persist_items) elem
          CROSS JOIN LATERAL jsonb_array_elements(COALESCE(elem->'media_relations', '[]'::jsonb)) rel
          WHERE NULLIF(rel->>'media_id', '') IS NOT NULL
          UNION ALL
          SELECT (orel->>'media_id')::uuid AS mid
          FROM jsonb_array_elements(v_persist_items) elem
          CROSS JOIN LATERAL jsonb_array_elements(COALESCE(elem->'options', '[]'::jsonb)) opt
          CROSS JOIN LATERAL jsonb_array_elements(COALESCE(opt->'media_relations', '[]'::jsonb)) orel
          WHERE NULLIF(orel->>'media_id', '') IS NOT NULL
        ) mids
      ) INTO v_media_ids;

      IF array_length(v_media_ids, 1) IS NOT NULL THEN
        UPDATE public.media_assets
        SET is_orphaned = false
        WHERE id = ANY(v_media_ids)
          AND (owner_id = v_caller OR study_set_id = p_study_set_id)
          AND is_orphaned = true;
      END IF;

      INSERT INTO public.import_session_occurrences (
        import_session_row_id,
        study_set_id,
        import_session_id,
        occurrence_id,
        occurrence_index,
        chunk_index,
        user_decision,
        validation_status,
        persistence_result,
        committed_question_id,
        merged_into_question_id,
        error_code,
        retained_temp_paths
      )
      SELECT
        v_session.id,
        p_study_set_id,
        p_import_session_id,
        (elem->>'occurrence_id')::uuid,
        GREATEST(0, COALESCE((elem->>'occurrence_index')::integer, 0)),
        GREATEST(0, COALESCE(p_chunk_index, 0)),
        COALESCE(elem->'user_decision', '{"action":"keep"}'::jsonb),
        CASE
          WHEN (elem->>'validation_status') IN ('valid', 'warning', 'error')
            THEN (elem->>'validation_status')
          ELSE 'valid'
        END,
        'persisted',
        (elem->>'assigned_question_id')::uuid,
        NULL,
        NULL,
        '{}'::text[]
      FROM jsonb_array_elements(v_persist_items) elem
      ON CONFLICT (study_set_id, import_session_id, occurrence_id) DO UPDATE SET
        occurrence_index = EXCLUDED.occurrence_index,
        chunk_index = EXCLUDED.chunk_index,
        user_decision = EXCLUDED.user_decision,
        validation_status = EXCLUDED.validation_status,
        persistence_result = 'persisted',
        committed_question_id = EXCLUDED.committed_question_id,
        merged_into_question_id = NULL,
        error_code = NULL,
        retained_temp_paths = '{}'::text[],
        updated_at = now();

      v_new_persisted_delta := jsonb_array_length(v_persist_items);
    EXCEPTION WHEN OTHERS THEN
      -- Fast-path failed: isolate failures strictly to offending occurrences via per-item savepoints.
      -- Advance position only on persisted items so failed items never leave position gaps.
      v_next_position := v_base_position;
      FOR v_item IN SELECT value FROM jsonb_array_elements(v_persist_items)
      LOOP
        v_occ_id := (v_item->>'occurrence_id')::uuid;
        v_q_id := (v_item->>'assigned_question_id')::uuid;
        BEGIN
          INSERT INTO public.tags (owner_id, name, slug)
          SELECT DISTINCT
            v_caller,
            LEFT(trim(tag->>'name'), 50),
            LEFT(trim(tag->>'slug'), 80)
          FROM jsonb_array_elements(COALESCE(v_item->'tags', '[]'::jsonb)) tag
          WHERE char_length(trim(COALESCE(tag->>'name', ''))) BETWEEN 1 AND 50
            AND char_length(trim(COALESCE(tag->>'slug', ''))) >= 1
          ON CONFLICT (owner_id, slug) DO NOTHING;

          INSERT INTO public.questions (
            id, study_set_id, question_type, position, chapter, prompt, prompt_rich,
            prompt_image_url, back_text, back_rich, back_image_url, explanation,
            explanation_rich, hint, hint_rich, audio_media_id, audio_url,
            audio_transcript, passage_id, diagram_id, type_payload, difficulty,
            source_metadata
          )
          VALUES (
            v_q_id,
            p_study_set_id,
            COALESCE(NULLIF(v_item->'question'->>'question_type', ''), 'single_choice'),
            v_next_position,
            NULLIF(v_item->'question'->>'chapter', ''),
            COALESCE(v_item->'question'->>'prompt', ''),
            CASE
              WHEN v_item->'question' ? 'prompt_rich' AND jsonb_typeof(v_item->'question'->'prompt_rich') = 'object'
                THEN v_item->'question'->'prompt_rich'
              ELSE NULL
            END,
            NULLIF(v_item->'question'->>'prompt_image_url', ''),
            NULLIF(v_item->'question'->>'back_text', ''),
            CASE
              WHEN v_item->'question' ? 'back_rich' AND jsonb_typeof(v_item->'question'->'back_rich') = 'object'
                THEN v_item->'question'->'back_rich'
              ELSE NULL
            END,
            NULLIF(v_item->'question'->>'back_image_url', ''),
            NULLIF(v_item->'question'->>'explanation', ''),
            CASE
              WHEN v_item->'question' ? 'explanation_rich' AND jsonb_typeof(v_item->'question'->'explanation_rich') = 'object'
                THEN v_item->'question'->'explanation_rich'
              ELSE NULL
            END,
            NULLIF(v_item->'question'->>'hint', ''),
            CASE
              WHEN v_item->'question' ? 'hint_rich' AND jsonb_typeof(v_item->'question'->'hint_rich') = 'object'
                THEN v_item->'question'->'hint_rich'
              ELSE NULL
            END,
            CASE
              WHEN NULLIF(v_item->'question'->>'audio_media_id', '') IS NOT NULL
                THEN (v_item->'question'->>'audio_media_id')::uuid
              ELSE NULL
            END,
            NULLIF(v_item->'question'->>'audio_url', ''),
            NULLIF(v_item->'question'->>'audio_transcript', ''),
            CASE
              WHEN NULLIF(v_item->'question'->>'passage_id', '') IS NOT NULL
                THEN (v_item->'question'->>'passage_id')::uuid
              ELSE NULL
            END,
            CASE
              WHEN NULLIF(v_item->'question'->>'diagram_id', '') IS NOT NULL
                THEN (v_item->'question'->>'diagram_id')::uuid
              ELSE NULL
            END,
            CASE
              WHEN v_item->'question' ? 'type_payload' AND jsonb_typeof(v_item->'question'->'type_payload') = 'object'
                THEN v_item->'question'->'type_payload'
              ELSE NULL
            END,
            COALESCE(NULLIF(v_item->'question'->>'difficulty', ''), 'medium'),
            COALESCE(v_item->'question'->'source_metadata', '{}'::jsonb) || jsonb_build_object(
              'import_session_id', p_import_session_id::text,
              'occurrence_id', v_occ_id::text
            )
          );

          INSERT INTO public.question_options (
            id, question_id, study_set_id, position, label, content, content_rich,
            image_url, media_id, image_alt, is_correct
          )
          SELECT
            (opt->>'assigned_option_id')::uuid,
            v_q_id,
            p_study_set_id,
            GREATEST(0, COALESCE((opt->>'position')::integer, (opt_ord::integer - 1))),
            COALESCE(NULLIF(opt->>'label', ''), 'A'),
            COALESCE(opt->>'content', ''),
            CASE
              WHEN opt ? 'content_rich' AND jsonb_typeof(opt->'content_rich') = 'object'
                THEN opt->'content_rich'
              ELSE NULL
            END,
            NULLIF(opt->>'image_url', ''),
            CASE
              WHEN NULLIF(opt->>'media_id', '') IS NOT NULL
                THEN (opt->>'media_id')::uuid
              ELSE NULL
            END,
            NULLIF(opt->>'image_alt', ''),
            COALESCE((opt->>'is_correct')::boolean, false)
          FROM jsonb_array_elements(COALESCE(v_item->'options', '[]'::jsonb)) WITH ORDINALITY AS o(opt, opt_ord);

          INSERT INTO public.question_accepted_answers (
            question_id, study_set_id, answer_text, normalized_answer, match_mode
          )
          SELECT
            v_q_id,
            p_study_set_id,
            acc->>'answer_text',
            COALESCE(acc->>'normalized_answer', lower(trim(acc->>'answer_text'))),
            COALESCE(NULLIF(acc->>'match_mode', ''), 'case_insensitive')
          FROM jsonb_array_elements(COALESCE(v_item->'accepted_answers', '[]'::jsonb)) acc
          WHERE char_length(trim(COALESCE(acc->>'answer_text', ''))) >= 1;

          INSERT INTO public.question_tags (question_id, tag_id, study_set_id)
          SELECT DISTINCT v_q_id, t.id, p_study_set_id
          FROM jsonb_array_elements(COALESCE(v_item->'tags', '[]'::jsonb)) tag
          JOIN public.tags t
            ON t.owner_id = v_caller
           AND t.slug = LEFT(trim(tag->>'slug'), 80)
          WHERE char_length(trim(COALESCE(tag->>'slug', ''))) >= 1
          ON CONFLICT DO NOTHING;

          INSERT INTO public.content_media_relations (
            media_id, entity_type, entity_id, role, sort_order, alt_text
          )
          SELECT
            (rel->>'media_id')::uuid,
            'question',
            v_q_id,
            rel->>'role',
            GREATEST(0, COALESCE((rel->>'sort_order')::integer, 0)),
            NULLIF(rel->>'alt_text', '')
          FROM jsonb_array_elements(COALESCE(v_item->'media_relations', '[]'::jsonb)) rel
          WHERE NULLIF(rel->>'media_id', '') IS NOT NULL
          ON CONFLICT (media_id, entity_type, entity_id, role) DO NOTHING;

          INSERT INTO public.content_media_relations (
            media_id, entity_type, entity_id, role, sort_order, alt_text
          )
          SELECT
            (orel->>'media_id')::uuid,
            'question_option',
            (opt->>'assigned_option_id')::uuid,
            'option',
            GREATEST(0, COALESCE((orel->>'sort_order')::integer, 0)),
            NULLIF(orel->>'alt_text', '')
          FROM jsonb_array_elements(COALESCE(v_item->'options', '[]'::jsonb)) opt
          CROSS JOIN LATERAL jsonb_array_elements(COALESCE(opt->'media_relations', '[]'::jsonb)) orel
          WHERE NULLIF(orel->>'media_id', '') IS NOT NULL
          ON CONFLICT (media_id, entity_type, entity_id, role) DO NOTHING;

          SELECT ARRAY(
            SELECT DISTINCT mid
            FROM (
              SELECT (v_item->'question'->>'audio_media_id')::uuid AS mid
              WHERE NULLIF(v_item->'question'->>'audio_media_id', '') IS NOT NULL
              UNION ALL
              SELECT (rel->>'media_id')::uuid AS mid
              FROM jsonb_array_elements(COALESCE(v_item->'media_relations', '[]'::jsonb)) rel
              WHERE NULLIF(rel->>'media_id', '') IS NOT NULL
              UNION ALL
              SELECT (orel->>'media_id')::uuid AS mid
              FROM jsonb_array_elements(COALESCE(v_item->'options', '[]'::jsonb)) opt
              CROSS JOIN LATERAL jsonb_array_elements(COALESCE(opt->'media_relations', '[]'::jsonb)) orel
              WHERE NULLIF(orel->>'media_id', '') IS NOT NULL
            ) mids
          ) INTO v_media_ids;

          IF array_length(v_media_ids, 1) IS NOT NULL THEN
            UPDATE public.media_assets
            SET is_orphaned = false
            WHERE id = ANY(v_media_ids)
              AND (owner_id = v_caller OR study_set_id = p_study_set_id)
              AND is_orphaned = true;
          END IF;

          INSERT INTO public.import_session_occurrences (
            import_session_row_id, study_set_id, import_session_id, occurrence_id,
            occurrence_index, chunk_index, user_decision, validation_status,
            persistence_result, committed_question_id, merged_into_question_id,
            error_code, retained_temp_paths
          )
          VALUES (
            v_session.id,
            p_study_set_id,
            p_import_session_id,
            v_occ_id,
            GREATEST(0, COALESCE((v_item->>'occurrence_index')::integer, 0)),
            GREATEST(0, COALESCE(p_chunk_index, 0)),
            COALESCE(v_item->'user_decision', '{"action":"keep"}'::jsonb),
            CASE
              WHEN (v_item->>'validation_status') IN ('valid', 'warning', 'error')
                THEN (v_item->>'validation_status')
              ELSE 'valid'
            END,
            'persisted',
            v_q_id,
            NULL,
            NULL,
            '{}'::text[]
          )
          ON CONFLICT (study_set_id, import_session_id, occurrence_id) DO UPDATE SET
            occurrence_index = EXCLUDED.occurrence_index,
            chunk_index = EXCLUDED.chunk_index,
            user_decision = EXCLUDED.user_decision,
            validation_status = EXCLUDED.validation_status,
            persistence_result = 'persisted',
            committed_question_id = EXCLUDED.committed_question_id,
            merged_into_question_id = NULL,
            error_code = NULL,
            retained_temp_paths = '{}'::text[],
            updated_at = now();

          v_new_persisted_delta := v_new_persisted_delta + 1;
          v_next_position := v_next_position + 1;
        EXCEPTION WHEN OTHERS THEN
          v_err_code := 'DB_' || COALESCE(NULLIF(SQLSTATE, ''), 'ERROR');
          INSERT INTO public.import_session_occurrences (
            import_session_row_id, study_set_id, import_session_id, occurrence_id,
            occurrence_index, chunk_index, user_decision, validation_status,
            persistence_result, committed_question_id, merged_into_question_id,
            error_code, retained_temp_paths
          )
          VALUES (
            v_session.id,
            p_study_set_id,
            p_import_session_id,
            v_occ_id,
            GREATEST(0, COALESCE((v_item->>'occurrence_index')::integer, 0)),
            GREATEST(0, COALESCE(p_chunk_index, 0)),
            COALESCE(v_item->'user_decision', '{"action":"keep"}'::jsonb),
            CASE
              WHEN (v_item->>'validation_status') IN ('valid', 'warning', 'error')
                THEN (v_item->>'validation_status')
              ELSE 'valid'
            END,
            'failed',
            NULL,
            NULL,
            LEFT(v_err_code, 64),
            COALESCE(
              ARRAY(
                SELECT jsonb_array_elements_text(COALESCE(v_item->'retained_temp_paths', '[]'::jsonb))
              ),
              '{}'::text[]
            )
          )
          ON CONFLICT (study_set_id, import_session_id, occurrence_id) DO UPDATE SET
            occurrence_index = EXCLUDED.occurrence_index,
            chunk_index = EXCLUDED.chunk_index,
            user_decision = EXCLUDED.user_decision,
            validation_status = EXCLUDED.validation_status,
            persistence_result = 'failed',
            committed_question_id = NULL,
            merged_into_question_id = NULL,
            error_code = EXCLUDED.error_code,
            retained_temp_paths = EXCLUDED.retained_temp_paths,
            updated_at = now();
        END;
      END LOOP;
    END;
  END IF;

  -- Process 'merge_into' items AFTER 'persist' items so in-chunk targetOccurrenceId resolves cleanly.
  SELECT COALESCE(jsonb_agg(elem), '[]'::jsonb) INTO v_active_merge_items
  FROM jsonb_array_elements(v_occurrences) elem
  WHERE (elem->>'action_type') = 'merge_into'
    AND NOT ((elem->>'occurrence_id')::uuid = ANY(v_existing_terminal_ids));

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_active_merge_items)
  LOOP
    v_occ_id := (v_item->>'occurrence_id')::uuid;
    v_target_qid := NULL;
    v_target_occ_id := NULL;

    IF NULLIF(v_item->>'target_question_id', '') IS NOT NULL THEN
      SELECT id INTO v_target_qid
      FROM public.questions
      WHERE id = (v_item->>'target_question_id')::uuid
        AND study_set_id = p_study_set_id
      FOR UPDATE;
    ELSIF NULLIF(v_item->>'target_occurrence_id', '') IS NOT NULL THEN
      v_target_occ_id := (v_item->>'target_occurrence_id')::uuid;
      SELECT q.id INTO v_target_qid
      FROM public.import_session_occurrences iso
      JOIN public.questions q
        ON q.id = iso.committed_question_id
       AND q.study_set_id = p_study_set_id
      WHERE iso.study_set_id = p_study_set_id
        AND iso.import_session_id = p_import_session_id
        AND iso.occurrence_id = v_target_occ_id
        AND iso.persistence_result = 'persisted'
      FOR UPDATE OF q;
    END IF;

    IF v_target_qid IS NULL THEN
      INSERT INTO public.import_session_occurrences (
        import_session_row_id, study_set_id, import_session_id, occurrence_id,
        occurrence_index, chunk_index, user_decision, validation_status,
        persistence_result, committed_question_id, merged_into_question_id,
        error_code, retained_temp_paths
      )
      VALUES (
        v_session.id,
        p_study_set_id,
        p_import_session_id,
        v_occ_id,
        GREATEST(0, COALESCE((v_item->>'occurrence_index')::integer, 0)),
        GREATEST(0, COALESCE(p_chunk_index, 0)),
        COALESCE(v_item->'user_decision', '{"action":"merge_into"}'::jsonb),
        CASE
          WHEN (v_item->>'validation_status') IN ('valid', 'warning', 'error')
            THEN (v_item->>'validation_status')
          ELSE 'valid'
        END,
        'failed',
        NULL,
        NULL,
        'MERGE_TARGET_UNAVAILABLE',
        COALESCE(
          ARRAY(
            SELECT jsonb_array_elements_text(COALESCE(v_item->'retained_temp_paths', '[]'::jsonb))
          ),
          '{}'::text[]
        )
      )
      ON CONFLICT (study_set_id, import_session_id, occurrence_id) DO UPDATE SET
        persistence_result = 'failed',
        error_code = 'MERGE_TARGET_UNAVAILABLE',
        retained_temp_paths = EXCLUDED.retained_temp_paths,
        updated_at = now();
    ELSE
      BEGIN
        v_target_explanation := NULLIF(v_item->'question'->>'explanation', '');
        v_target_hint := NULLIF(v_item->'question'->>'hint', '');

        INSERT INTO public.tags (owner_id, name, slug)
        SELECT DISTINCT
          v_caller,
          LEFT(trim(tag->>'name'), 50),
          LEFT(trim(tag->>'slug'), 80)
        FROM jsonb_array_elements(COALESCE(v_item->'tags', '[]'::jsonb)) tag
        WHERE char_length(trim(COALESCE(tag->>'name', ''))) BETWEEN 1 AND 50
          AND char_length(trim(COALESCE(tag->>'slug', ''))) >= 1
        ON CONFLICT (owner_id, slug) DO NOTHING;

        INSERT INTO public.question_tags (question_id, tag_id, study_set_id)
        SELECT DISTINCT v_target_qid, t.id, p_study_set_id
        FROM jsonb_array_elements(COALESCE(v_item->'tags', '[]'::jsonb)) tag
        JOIN public.tags t
          ON t.owner_id = v_caller
         AND t.slug = LEFT(trim(tag->>'slug'), 80)
        WHERE char_length(trim(COALESCE(tag->>'slug', ''))) >= 1
        ON CONFLICT DO NOTHING;

        UPDATE public.questions
        SET
          explanation = CASE
            WHEN (explanation IS NULL OR char_length(trim(explanation)) = 0) AND v_target_explanation IS NOT NULL
              THEN v_target_explanation
            ELSE explanation
          END,
          hint = CASE
            WHEN (hint IS NULL OR char_length(trim(hint)) = 0) AND v_target_hint IS NOT NULL
              THEN v_target_hint
            ELSE hint
          END,
          source_metadata = COALESCE(source_metadata, '{}'::jsonb) || jsonb_build_object(
            'consolidated_occurrences',
            COALESCE(source_metadata->'consolidated_occurrences', '[]'::jsonb) || jsonb_build_array(v_occ_id::text)
          ),
          updated_at = now()
        WHERE id = v_target_qid
          AND study_set_id = p_study_set_id;

        INSERT INTO public.import_session_occurrences (
          import_session_row_id, study_set_id, import_session_id, occurrence_id,
          occurrence_index, chunk_index, user_decision, validation_status,
          persistence_result, committed_question_id, merged_into_question_id,
          error_code, retained_temp_paths
        )
        VALUES (
          v_session.id,
          p_study_set_id,
          p_import_session_id,
          v_occ_id,
          GREATEST(0, COALESCE((v_item->>'occurrence_index')::integer, 0)),
          GREATEST(0, COALESCE(p_chunk_index, 0)),
          COALESCE(v_item->'user_decision', '{"action":"merge_into"}'::jsonb),
          CASE
            WHEN (v_item->>'validation_status') IN ('valid', 'warning', 'error')
              THEN (v_item->>'validation_status')
            ELSE 'valid'
          END,
          'consolidated',
          NULL,
          v_target_qid,
          NULL,
          '{}'::text[]
        )
        ON CONFLICT (study_set_id, import_session_id, occurrence_id) DO UPDATE SET
          occurrence_index = EXCLUDED.occurrence_index,
          chunk_index = EXCLUDED.chunk_index,
          user_decision = EXCLUDED.user_decision,
          validation_status = EXCLUDED.validation_status,
          persistence_result = 'consolidated',
          committed_question_id = NULL,
          merged_into_question_id = EXCLUDED.merged_into_question_id,
          error_code = NULL,
          retained_temp_paths = '{}'::text[],
          updated_at = now();

        v_updated_existing_delta := v_updated_existing_delta + 1;
      EXCEPTION WHEN OTHERS THEN
        v_err_code := 'DB_' || COALESCE(NULLIF(SQLSTATE, ''), 'ERROR');
        INSERT INTO public.import_session_occurrences (
          import_session_row_id, study_set_id, import_session_id, occurrence_id,
          occurrence_index, chunk_index, user_decision, validation_status,
          persistence_result, committed_question_id, merged_into_question_id,
          error_code, retained_temp_paths
        )
        VALUES (
          v_session.id,
          p_study_set_id,
          p_import_session_id,
          v_occ_id,
          GREATEST(0, COALESCE((v_item->>'occurrence_index')::integer, 0)),
          GREATEST(0, COALESCE(p_chunk_index, 0)),
          COALESCE(v_item->'user_decision', '{"action":"merge_into"}'::jsonb),
          CASE
            WHEN (v_item->>'validation_status') IN ('valid', 'warning', 'error')
              THEN (v_item->>'validation_status')
            ELSE 'valid'
          END,
          'failed',
          NULL,
          NULL,
          LEFT(v_err_code, 64),
          COALESCE(
            ARRAY(
              SELECT jsonb_array_elements_text(COALESCE(v_item->'retained_temp_paths', '[]'::jsonb))
            ),
            '{}'::text[]
          )
        )
        ON CONFLICT (study_set_id, import_session_id, occurrence_id) DO UPDATE SET
          persistence_result = 'failed',
          error_code = EXCLUDED.error_code,
          retained_temp_paths = EXCLUDED.retained_temp_paths,
          updated_at = now();
      END;
    END IF;
  END LOOP;

  IF v_updated_existing_delta > 0 THEN
    UPDATE public.import_sessions
    SET updated_existing_records = updated_existing_records + v_updated_existing_delta
    WHERE id = v_session.id;
  END IF;

  IF v_new_persisted_delta > 0 OR v_updated_existing_delta > 0 OR v_deleted_in_chunk > 0 THEN
    UPDATE public.study_sets
    SET content_version = COALESCE(content_version, 1) + 1,
        updated_at = now()
    WHERE id = p_study_set_id;
  END IF;

  SELECT count(*)::integer INTO v_db_question_count
  FROM public.questions
  WHERE study_set_id = p_study_set_id;

  SELECT question_count INTO v_cached_set_count
  FROM public.study_sets
  WHERE id = p_study_set_id;

  v_count_trigger_synced := (v_cached_set_count IS NOT DISTINCT FROM v_db_question_count);
  IF NOT v_count_trigger_synced THEN
    BEGIN
      UPDATE public.study_sets
      SET question_count = v_db_question_count
      WHERE id = p_study_set_id;
      v_count_trigger_synced := true;
    EXCEPTION WHEN insufficient_privilege THEN
      -- guard_study_set_owner_fields rejects direct question_count updates when auth.uid() is set
      -- and pg_trigger_depth() = 1; never abort a valid import chunk over pre-existing counter drift.
      v_count_trigger_synced := false;
    END;
  END IF;

  SELECT * INTO v_session
  FROM public.import_sessions
  WHERE id = v_session.id;

  SELECT
    count(*) FILTER (WHERE persistence_result = 'persisted')::integer,
    count(*) FILTER (WHERE persistence_result = 'excluded')::integer,
    count(*) FILTER (WHERE persistence_result = 'consolidated')::integer,
    count(*) FILTER (WHERE persistence_result = 'pending_correction')::integer,
    count(*) FILTER (WHERE persistence_result = 'failed')::integer
  INTO v_sess_persisted, v_sess_excluded, v_sess_consolidated, v_sess_pending, v_sess_failed
  FROM public.import_session_occurrences
  WHERE study_set_id = p_study_set_id
    AND import_session_id = p_import_session_id;

  v_sess_detected := v_sess_persisted + v_sess_excluded + v_sess_consolidated + v_sess_pending + v_sess_failed;

  UPDATE public.import_sessions
  SET status = CASE
    WHEN v_sess_failed > 0 OR v_sess_pending > 0 THEN 'partial_failure'
    WHEN v_sess_detected >= total_detected AND total_detected > 0 THEN 'completed'
    ELSE 'active'
  END
  WHERE id = v_session.id;

  SELECT COALESCE(array_agg(DISTINCT p), '{}'::text[])
  INTO v_retained_paths
  FROM public.import_session_occurrences iso,
       unnest(iso.retained_temp_paths) AS p
  WHERE iso.study_set_id = p_study_set_id
    AND iso.import_session_id = p_import_session_id
    AND iso.persistence_result IN ('pending_correction', 'failed');

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'occurrenceId', iso.occurrence_id::text,
        'occurrenceIndex', iso.occurrence_index,
        'persistenceResult', iso.persistence_result,
        'committedQuestionId', iso.committed_question_id,
        'mergedIntoQuestionId', iso.merged_into_question_id,
        'errorCode', iso.error_code,
        'replayed', (iso.occurrence_id = ANY(v_existing_terminal_ids))
      )
      ORDER BY t.ord
    ),
    '[]'::jsonb
  )
  INTO v_outcomes
  FROM jsonb_array_elements(v_occurrences) WITH ORDINALITY AS t(elem, ord)
  JOIN public.import_session_occurrences iso
    ON iso.study_set_id = p_study_set_id
   AND iso.import_session_id = p_import_session_id
   AND iso.occurrence_id = (elem->>'occurrence_id')::uuid;

  RETURN jsonb_build_object(
    'importSessionId', p_import_session_id::text,
    'studySetId', p_study_set_id::text,
    'newPersistedCount', v_new_persisted_delta,
    'deletedInChunk', v_deleted_in_chunk,
    'updatedExistingDelta', v_updated_existing_delta,
    'replayedCount', v_replayed_count,
    'outcomes', v_outcomes,
    'retainedTempPaths', to_jsonb(COALESCE(v_retained_paths, '{}'::text[])),
    'sessionAccounting', jsonb_build_object(
      'detected', v_sess_detected,
      'persisted', v_sess_persisted,
      'excluded', v_sess_excluded,
      'consolidated', v_sess_consolidated,
      'pendingCorrection', v_sess_pending,
      'failed', v_sess_failed
    ),
    'reconciliation', jsonb_build_object(
      'importSessionId', p_import_session_id::text,
      'initialStudySetCount', v_session.initial_study_set_count,
      'deletedExistingRecords', v_session.deleted_existing_records,
      'expectedNewRecords', (v_sess_persisted + v_sess_failed),
      'actualCommittedNewRecords', v_sess_persisted,
      'updatedExistingRecords', v_session.updated_existing_records,
      'finalVisibleStudySetCount', v_db_question_count,
      'dbQuestionCount', v_db_question_count,
      'countTriggerSynced', v_count_trigger_synced,
      'isReconciled', (
        v_sess_failed = 0
        AND v_db_question_count = (v_session.initial_study_set_count - v_session.deleted_existing_records + v_sess_persisted)
      ),
      'isBalanced', (
        v_sess_failed = 0
        AND v_db_question_count = (v_session.initial_study_set_count - v_session.deleted_existing_records + v_sess_persisted)
      )
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION public.commit_import_occurrences(uuid, uuid, text, integer, integer, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.commit_import_occurrences(uuid, uuid, text, integer, integer, uuid, jsonb) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. SECURITY DEFINER RPC: public.get_import_session_status
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_import_session_status(
  p_study_set_id uuid,
  p_import_session_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_caller uuid := (SELECT auth.uid());
  v_session public.import_sessions%ROWTYPE;
  v_db_question_count integer := 0;
  v_cached_set_count integer := 0;
  v_sess_persisted integer := 0;
  v_sess_excluded integer := 0;
  v_sess_consolidated integer := 0;
  v_sess_pending integer := 0;
  v_sess_failed integer := 0;
  v_sess_detected integer := 0;
  v_retained_paths text[];
  v_outcomes jsonb := '[]'::jsonb;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF p_study_set_id IS NULL OR p_import_session_id IS NULL THEN
    RAISE EXCEPTION 'Invalid arguments' USING ERRCODE = '22023';
  END IF;

  IF NOT public.can_edit_study_set(p_study_set_id, v_caller) THEN
    RAISE EXCEPTION 'Forbidden' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_session
  FROM public.import_sessions
  WHERE study_set_id = p_study_set_id
    AND import_session_id = p_import_session_id;

  IF v_session.id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT count(*)::integer INTO v_db_question_count
  FROM public.questions
  WHERE study_set_id = p_study_set_id;

  SELECT question_count INTO v_cached_set_count
  FROM public.study_sets
  WHERE id = p_study_set_id;

  SELECT
    count(*) FILTER (WHERE persistence_result = 'persisted')::integer,
    count(*) FILTER (WHERE persistence_result = 'excluded')::integer,
    count(*) FILTER (WHERE persistence_result = 'consolidated')::integer,
    count(*) FILTER (WHERE persistence_result = 'pending_correction')::integer,
    count(*) FILTER (WHERE persistence_result = 'failed')::integer
  INTO v_sess_persisted, v_sess_excluded, v_sess_consolidated, v_sess_pending, v_sess_failed
  FROM public.import_session_occurrences
  WHERE study_set_id = p_study_set_id
    AND import_session_id = p_import_session_id;

  v_sess_detected := v_sess_persisted + v_sess_excluded + v_sess_consolidated + v_sess_pending + v_sess_failed;

  SELECT COALESCE(array_agg(DISTINCT p), '{}'::text[])
  INTO v_retained_paths
  FROM public.import_session_occurrences iso,
       unnest(iso.retained_temp_paths) AS p
  WHERE iso.study_set_id = p_study_set_id
    AND iso.import_session_id = p_import_session_id
    AND iso.persistence_result IN ('pending_correction', 'failed');

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'occurrenceId', iso.occurrence_id::text,
        'occurrenceIndex', iso.occurrence_index,
        'persistenceResult', iso.persistence_result,
        'committedQuestionId', iso.committed_question_id,
        'mergedIntoQuestionId', iso.merged_into_question_id,
        'errorCode', iso.error_code
      )
      ORDER BY iso.occurrence_index
    ),
    '[]'::jsonb
  )
  INTO v_outcomes
  FROM public.import_session_occurrences iso
  WHERE iso.study_set_id = p_study_set_id
    AND iso.import_session_id = p_import_session_id;

  RETURN jsonb_build_object(
    'importSessionId', p_import_session_id::text,
    'studySetId', p_study_set_id::text,
    'mode', v_session.mode,
    'status', v_session.status,
    'sessionAccounting', jsonb_build_object(
      'detected', v_sess_detected,
      'persisted', v_sess_persisted,
      'excluded', v_sess_excluded,
      'consolidated', v_sess_consolidated,
      'pendingCorrection', v_sess_pending,
      'failed', v_sess_failed
    ),
    'reconciliation', jsonb_build_object(
      'importSessionId', p_import_session_id::text,
      'initialStudySetCount', v_session.initial_study_set_count,
      'deletedExistingRecords', v_session.deleted_existing_records,
      'expectedNewRecords', (v_sess_persisted + v_sess_failed),
      'actualCommittedNewRecords', v_sess_persisted,
      'updatedExistingRecords', v_session.updated_existing_records,
      'finalVisibleStudySetCount', v_db_question_count,
      'dbQuestionCount', v_db_question_count,
      'countTriggerSynced', (v_cached_set_count IS NOT DISTINCT FROM v_db_question_count),
      'isReconciled', (
        v_sess_failed = 0
        AND v_db_question_count = (v_session.initial_study_set_count - v_session.deleted_existing_records + v_sess_persisted)
      ),
      'isBalanced', (
        v_sess_failed = 0
        AND v_db_question_count = (v_session.initial_study_set_count - v_session.deleted_existing_records + v_sess_persisted)
      )
    ),
    'outcomes', v_outcomes,
    'retainedTempPaths', to_jsonb(COALESCE(v_retained_paths, '{}'::text[])),
    'diagnostics', v_session.diagnostics
  );
END;
$$;

REVOKE ALL ON FUNCTION public.get_import_session_status(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_import_session_status(uuid, uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 5. Allow Markdown (`text/markdown`, `text/x-markdown`) in `study-temp` Bucket
--    so `.md` imports > 3.5 MB up to 15 MB stage cleanly via signed PUT URLs.
-- ----------------------------------------------------------------------------
UPDATE storage.buckets
SET allowed_mime_types = (
  SELECT array_agg(DISTINCT m ORDER BY m)
  FROM unnest(
    COALESCE(allowed_mime_types, ARRAY[]::text[])
    || ARRAY['text/markdown', 'text/x-markdown']
  ) AS m
)
WHERE id = 'study-temp'
  AND (
    allowed_mime_types IS NULL
    OR NOT ('text/markdown' = ANY(allowed_mime_types))
    OR NOT ('text/x-markdown' = ANY(allowed_mime_types))
  );
