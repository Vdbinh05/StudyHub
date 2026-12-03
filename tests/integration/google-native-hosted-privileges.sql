-- Run read-only after migrations on the confirmed staging project.
WITH tables AS (
  SELECT c.oid, c.relname, c.relrowsecurity, c.relforcerowsecurity, c.relowner, n.nspname
  FROM pg_catalog.pg_class AS c
  JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  WHERE n.nspname IN ('public', 'studyhub_google_auth') AND c.relkind IN ('r', 'p')
),
api_roles AS (
  SELECT oid, rolname FROM pg_catalog.pg_roles
  WHERE rolname IN ('anon', 'authenticated', 'service_role', 'supabase_auth_admin')
),
guard_functions AS (
  SELECT p.oid, p.proname, p.prosecdef, p.proconfig, p.proowner
  FROM pg_catalog.pg_proc AS p
  JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
  WHERE n.nspname = 'studyhub_google_auth'
),
guard_triggers AS (
  SELECT t.tgname, t.tgenabled, t.tgdeferrable, t.tginitdeferred,
         pg_catalog.pg_get_triggerdef(t.oid) AS definition
  FROM pg_catalog.pg_trigger AS t
  WHERE NOT t.tgisinternal
    AND (t.tgfoid IN (SELECT oid FROM guard_functions)
      OR (t.tgrelid = 'auth.users'::regclass AND t.tgname = 'on_auth_user_created'))
)
SELECT jsonb_build_object(
  'public_table_count', (SELECT count(*) FROM tables WHERE nspname = 'public'),
  'public_tables_without_rls', ARRAY(
    SELECT relname FROM tables WHERE nspname = 'public' AND NOT relrowsecurity ORDER BY relname
  ),
  'private_table_count', (SELECT count(*) FROM tables WHERE nspname = 'studyhub_google_auth'),
  'private_tables_with_rls_and_owner_access', (SELECT count(*) FROM tables
    WHERE nspname = 'studyhub_google_auth' AND relrowsecurity AND NOT relforcerowsecurity
    AND relowner IN (SELECT proowner FROM guard_functions)),
  'private_policies', (SELECT count(*) FROM pg_catalog.pg_policies WHERE schemaname = 'studyhub_google_auth'),
  'private_role_exceptions', ARRAY(
    SELECT role.rolname FROM api_roles AS role
    WHERE has_schema_privilege(role.oid, 'studyhub_google_auth', 'USAGE,CREATE')
      OR EXISTS (SELECT FROM tables AS t WHERE t.nspname = 'studyhub_google_auth' AND (
        has_table_privilege(role.oid, t.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
        OR has_any_column_privilege(role.oid, t.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
      ))
      OR EXISTS (SELECT FROM guard_functions AS f WHERE has_function_privilege(role.oid, f.oid, 'EXECUTE'))
    ORDER BY role.rolname
  ),
  'hardened_trigger_functions', (SELECT count(*) FROM guard_functions
    WHERE prosecdef AND proconfig @> ARRAY['search_path=""']),
  'triggers', (SELECT jsonb_agg(to_jsonb(t) ORDER BY t.tgname) FROM guard_triggers AS t),
  'anonymous_study_set_read', has_table_privilege('anon', 'public.study_sets', 'SELECT'),
  'authenticated_study_set_write', has_table_privilege('authenticated', 'public.study_sets', 'INSERT'),
  'authenticated_preferences_read', has_table_privilege('authenticated', 'public.user_preferences', 'SELECT'),
  'authenticated_folders_read', has_table_privilege('authenticated', 'public.folders', 'SELECT'),
  'authenticated_profile_email_read', has_column_privilege('authenticated', 'public.profiles', 'email', 'SELECT'),
  'authenticated_grading_column_read', has_column_privilege('authenticated', 'public.exam_attempt_questions', 'correct_option_ids', 'SELECT'),
  'authenticated_rate_limit_table_read', has_table_privilege('authenticated', 'public.api_rate_limits', 'SELECT'),
  'service_rate_limit_function', has_function_privilege('service_role', 'public.check_and_increment_rate_limit(text,integer,integer)', 'EXECUTE'),
  'authenticated_rate_limit_function', has_function_privilege('authenticated', 'public.check_and_increment_rate_limit(text,integer,integer)', 'EXECUTE')
) AS staging_privileges;
