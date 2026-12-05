select jsonb_build_object(
  'captured_at', now(),
  'counts_and_checksums', jsonb_build_object(
    'questions', (select jsonb_build_object('count', count(*), 'md5', md5(coalesce(string_agg(md5(t::text), '' order by t.id), ''))) from public.questions t),
    'question_options', (select jsonb_build_object('count', count(*), 'md5', md5(coalesce(string_agg(md5(t::text), '' order by t.id), ''))) from public.question_options t),
    'question_accepted_answers', (select jsonb_build_object('count', count(*), 'md5', md5(coalesce(string_agg(md5(t::text), '' order by t.id), ''))) from public.question_accepted_answers t),
    'question_tags', (select jsonb_build_object('count', count(*), 'md5', md5(coalesce(string_agg(md5(t::text), '' order by t::text), ''))) from public.question_tags t),
    'study_sets', (select jsonb_build_object('count', count(*), 'md5', md5(coalesce(string_agg(md5(t::text), '' order by t.id), ''))) from public.study_sets t),
    'user_question_progress', (select jsonb_build_object('count', count(*), 'md5', md5(coalesce(string_agg(md5(t::text), '' order by t::text), ''))) from public.user_question_progress t),
    'exam_attempts', (select jsonb_build_object('count', count(*), 'md5', md5(coalesce(string_agg(md5(t::text), '' order by t.id), ''))) from public.exam_attempts t),
    'exam_attempt_questions', (select jsonb_build_object('count', count(*), 'md5', md5(coalesce(string_agg(md5(t::text), '' order by t::text), ''))) from public.exam_attempt_questions t),
    'media_assets', (select jsonb_build_object('count', count(*), 'md5', md5(coalesce(string_agg(md5(t::text), '' order by t.id), ''))) from public.media_assets t),
    'content_media_relations', (select jsonb_build_object('count', count(*), 'md5', md5(coalesce(string_agg(md5(t::text), '' order by t::text), ''))) from public.content_media_relations t),
    'tags', (select jsonb_build_object('count', count(*), 'md5', md5(coalesce(string_agg(md5(t::text), '' order by t.id), ''))) from public.tags t)
  ),
  'study_sets_question_count_drift', (select count(*) from public.study_sets s where s.question_count is distinct from (select count(*) from public.questions q where q.study_set_id = s.id)),
  'questions_indexes', (select jsonb_agg(jsonb_build_object('name', indexname, 'def', indexdef) order by indexname) from pg_indexes where schemaname='public' and tablename='questions'),
  'questions_policies', (select jsonb_agg(jsonb_build_object('name', policyname, 'cmd', cmd, 'roles', roles, 'qual', qual, 'with_check', with_check) order by policyname) from pg_policies where schemaname='public' and tablename='questions'),
  'questions_triggers', (select jsonb_agg(jsonb_build_object('name', tgname, 'def', pg_get_triggerdef(oid)) order by tgname) from pg_trigger where tgrelid='public.questions'::regclass and not tgisinternal),
  'questions_constraints', (select jsonb_agg(jsonb_build_object('name', conname, 'def', pg_get_constraintdef(oid)) order by conname) from pg_constraint where conrelid='public.questions'::regclass),
  'storage_buckets_study_temp', (select to_jsonb(b) - 'owner' - 'owner_id' from storage.buckets b where id='study-temp'),
  'study_temp_allowed_mime_types_literal', (select quote_literal(allowed_mime_types::text) from storage.buckets where id='study-temp'),
  'public_table_count', (select count(*) from pg_tables where schemaname='public'),
  'public_rls_disabled', (select coalesce(jsonb_agg(tablename), '[]'::jsonb) from pg_tables where schemaname='public' and not rowsecurity),
  'schema_migrations', (select jsonb_agg(jsonb_build_object('version', version, 'name', name) order by version) from supabase_migrations.schema_migrations),
  'questions_with_session_meta', (select jsonb_agg(jsonb_build_object('id', id, 'study_set_id', study_set_id, 'import_session_id', source_metadata->>'import_session_id', 'occurrence_id', source_metadata->>'occurrence_id', 'created_at', created_at)) from public.questions where source_metadata ? 'import_session_id' or source_metadata ? 'occurrence_id')
) as baseline;
