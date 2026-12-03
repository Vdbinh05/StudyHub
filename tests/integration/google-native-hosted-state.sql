\set ON_ERROR_STOP on
\pset pager off

-- Use a psql service for the isolated project and identify one staging fixture.
-- Prefer its known UUID for deletion checks because Auth may obfuscate emails.
\if :{?fixture_user_id}
\else
\set fixture_user_id ''
\endif
\if :{?fixture_email}
\else
\set fixture_email ''
\endif

BEGIN READ ONLY;

WITH input AS (
  SELECT NULLIF(:'fixture_user_id', '')::uuid AS user_id,
    NULLIF(pg_catalog.lower(:'fixture_email' COLLATE "C"), '') AS email
), fixture_users AS (
  SELECT u.id, u.email_confirmed_at IS NOT NULL AS email_confirmed,
    COALESCE(u.encrypted_password <> '', false) AS has_password,
    u.deleted_at IS NOT NULL AS deleted
  FROM auth.users u CROSS JOIN input i
  WHERE CASE WHEN i.user_id IS NOT NULL THEN u.id = i.user_id
    ELSE pg_catalog.lower(u.email COLLATE "C") = i.email
  END
)
SELECT (SELECT count(*) FROM fixture_users) AS account_count,
  COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'user_id', u.id,
      'email_confirmed', u.email_confirmed,
      'has_password', u.has_password,
      'deleted', u.deleted,
      'providers', COALESCE((
        SELECT jsonb_object_agg(provider, provider_count)
        FROM (
          SELECT i.provider, count(*) AS provider_count
          FROM auth.identities i WHERE i.user_id = u.id GROUP BY i.provider
        ) counts
      ), '{}'::jsonb),
      'google_email_verified', EXISTS (
        SELECT FROM auth.identities i WHERE i.user_id = u.id AND i.provider = 'google'
          AND i.identity_data -> 'email_verified' = 'true'::jsonb
      ),
      'google_workspace_claim_present', EXISTS (
        SELECT FROM auth.identities i WHERE i.user_id = u.id AND i.provider = 'google'
          AND i.identity_data ->> 'iss' = 'https://accounts.google.com'
          AND jsonb_typeof(i.identity_data #> '{custom_claims,hd}') = 'string'
      ),
      'prior_email_proof', EXISTS (
        SELECT FROM studyhub_google_auth.verified_password_emails v WHERE v.user_id = u.id
      ),
      'profiles', (SELECT count(*) FROM public.profiles p WHERE p.id = u.id),
      'preferences', (SELECT count(*) FROM public.user_preferences p WHERE p.user_id = u.id),
      'owned_sets', (SELECT count(*) FROM public.study_sets s WHERE s.owner_id = u.id),
      'memberships', (SELECT count(*) FROM public.study_set_members m WHERE m.user_id = u.id),
      'question_progress', (SELECT count(*) FROM public.user_question_progress p WHERE p.user_id = u.id),
      'exam_attempts', (SELECT count(*) FROM public.exam_attempts a WHERE a.user_id = u.id)
    ) ORDER BY u.id)
    FROM fixture_users u
  ), '[]'::jsonb) AS accounts;

ROLLBACK;
