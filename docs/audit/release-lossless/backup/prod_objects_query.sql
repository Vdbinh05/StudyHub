select jsonb_build_object(
  'captured_at', now(),
  'sync_study_set_question_count_def', (select pg_get_functiondef(p.oid) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='sync_study_set_question_count' limit 1),
  'sync_fns', (select jsonb_agg(jsonb_build_object('fn', p.oid::regprocedure::text, 'def', pg_get_functiondef(p.oid)) order by p.proname) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'sync_study_set_question_count%'),
  'triggers', (select jsonb_agg(jsonb_build_object('table', c.relname, 'trigger', t.tgname, 'md5', md5(pg_get_triggerdef(t.oid)), 'tgenabled', t.tgenabled, 'def', pg_get_triggerdef(t.oid)) order by c.relname, t.tgname) from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and not t.tgisinternal),
  'functions', (select jsonb_agg(jsonb_build_object('fn', p.proname||'('||pg_get_function_identity_arguments(p.oid)||')', 'md5', md5(pg_get_functiondef(p.oid)), 'secdef', p.prosecdef, 'config', p.proconfig) order by p.proname, pg_get_function_identity_arguments(p.oid)) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f'),
  'public_indexes', (select jsonb_agg(jsonb_build_object('table', tablename, 'name', indexname, 'md5', md5(indexdef), 'def', indexdef) order by tablename, indexname) from pg_indexes where schemaname='public')
) as objects;
