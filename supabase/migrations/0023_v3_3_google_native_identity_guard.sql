-- Staging only. Verify the hosted GoTrue v2.199.0 callback, claims and privileges
-- against a disposable Auth project before promoting this migration.
-- Keep GoTrue in its default account linking domain.

create schema studyhub_google_auth;
revoke all on schema studyhub_google_auth
  from public, anon, authenticated, service_role, supabase_auth_admin;

-- The database owner records separately verified mailbox proof for an already
-- confirmed password account. There is no automatic backfill or API writer.
create table studyhub_google_auth.verified_password_emails (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text collate pg_catalog."C" not null check (
    email = pg_catalog.lower(email)
    and email ~ '^[!-?A-~]+@[a-z0-9-]+([.][a-z0-9-]+)+$'
  )
);

-- Keep empty until the Workspace organization and its reassignment policy are approved.
create table studyhub_google_auth.approved_workspace_domains (
  domain text collate pg_catalog."C" primary key check (
    domain ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?([.][a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'
  )
);

create table studyhub_google_auth.identity_transactions (
  user_id uuid not null references auth.users(id) on delete cascade,
  transaction_id xid8 not null,
  new_user boolean not null,
  primary key (user_id, transaction_id, new_user)
);

alter table studyhub_google_auth.verified_password_emails enable row level security;
alter table studyhub_google_auth.approved_workspace_domains enable row level security;
alter table studyhub_google_auth.identity_transactions enable row level security;

revoke all on all tables in schema studyhub_google_auth
  from public, anon, authenticated, service_role, supabase_auth_admin;

create function studyhub_google_auth.mark_new_google_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- GoTrue's SignupParams.ToUserModel sets this server-controlled provider
  -- before signupNewUser inserts the account and before createNewIdentity.
  insert into studyhub_google_auth.identity_transactions (user_id, transaction_id, new_user)
  values (new.id, pg_catalog.pg_current_xact_id(), true);
  return new;
end;
$$;

create function studyhub_google_auth.clear_identity_transaction()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from studyhub_google_auth.identity_transactions
  where user_id = new.user_id and transaction_id = new.transaction_id and new_user = new.new_user;
  return null;
end;
$$;

create function studyhub_google_auth.protect_password_account()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- GoTrue can have read an unconfirmed user before this transaction linked a
  -- now-confirmed user. Its unconfirmed-account cleanup must roll back the link.
  if exists (
    select from studyhub_google_auth.identity_transactions as pending
    where pending.user_id = old.id and pending.transaction_id = pg_catalog.pg_current_xact_id()
      and not pending.new_user
  ) then
    raise exception 'Google identity rejected by StudyHub policy' using errcode = '23514';
  end if;

  if pg_catalog.lower(old.email collate pg_catalog."C")
       is distinct from pg_catalog.lower(new.email collate pg_catalog."C")
    or old.email_confirmed_at is distinct from new.email_confirmed_at
    or new.deleted_at is not null
    or nullif(new.encrypted_password, '') is null then
    delete from studyhub_google_auth.verified_password_emails where user_id = old.id;
  end if;
  return new;
end;
$$;

create function studyhub_google_auth.guard_google_identity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  claimed_email text collate pg_catalog."C" := pg_catalog.lower((new.identity_data ->> 'email') collate pg_catalog."C");
  hosted_domain text collate pg_catalog."C" := new.identity_data #>> '{custom_claims,hd}';
  issuer text collate pg_catalog."C" := new.identity_data ->> 'iss';
  email_domain text collate pg_catalog."C" := pg_catalog.split_part(claimed_email, '@', 2);
  target_email text collate pg_catalog."C";
  target_confirmed boolean;
  target_has_password boolean;
begin
  if tg_op = 'UPDATE' then
    -- GoTrue refreshes identity_data for returning subjects. Binding columns
    -- determine which account authenticates even when a Google email changes.
    -- GoTrue's soft-delete path first marks the owner deleted and clears the
    -- claims. It then obfuscates the provider ID with this base64url SHA-256.
    if old.user_id is distinct from new.user_id
      or old.provider is distinct from new.provider
      or (old.provider_id is distinct from new.provider_id and not (
        old.identity_data is not distinct from '{}'::jsonb
        and new.identity_data is not distinct from '{}'::jsonb
        and new.provider_id is not distinct from pg_catalog.translate(
          pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
            old.user_id::text || old.provider || ':' || old.provider_id, 'UTF8'
          )), 'base64'),
          '+/=', '-_'
        )
        and exists (
          select from auth.users as deleted
          where deleted.id = old.user_id and deleted.deleted_at is not null
        )
      )) then
      raise exception 'Google identity rejected by StudyHub policy' using errcode = '23514';
    end if;
    return new;
  end if;

  if new.identity_data -> 'email_verified' is distinct from 'true'::jsonb
    or pg_catalog.jsonb_typeof(new.identity_data -> 'email') is distinct from 'string'
    or claimed_email !~ '^[!-?A-~]+@[a-z0-9-]+([.][a-z0-9-]+)+$'
    or pg_catalog.jsonb_typeof(new.identity_data -> 'sub') is distinct from 'string'
    or nullif(new.provider_id, '') is null
    or (new.identity_data ->> 'sub') collate pg_catalog."C" is distinct from new.provider_id
    or issuer is distinct from 'https://accounts.google.com' then
    raise exception 'Google identity rejected by StudyHub policy' using errcode = '23514';
  end if;

  -- Only the verified OIDC ID-token path in GoTrue populates custom_claims.hd.
  if email_domain <> 'gmail.com' and (
    pg_catalog.jsonb_typeof(new.identity_data #> '{custom_claims,hd}') is distinct from 'string'
    or hosted_domain is distinct from email_domain
    or not exists (
      select from studyhub_google_auth.approved_workspace_domains as approved
      where approved.domain = hosted_domain
      for share
    )
  ) then
    raise exception 'Google identity rejected by StudyHub policy' using errcode = '23514';
  end if;

  -- Lock the target before checking proof. Email, confirmation, password and
  -- deletion writes must finish first or wait until the identity transaction ends.
  select pg_catalog.lower(u.email collate pg_catalog."C"), u.email_confirmed_at is not null,
         nullif(u.encrypted_password, '') is not null
    into target_email, target_confirmed, target_has_password
  from auth.users as u
  where u.id = new.user_id and not u.is_sso_user and u.deleted_at is null
  for no key update;

  if not found or target_email is distinct from claimed_email or exists (
    select from auth.users as other
    where other.id <> new.user_id and pg_catalog.lower(other.email collate pg_catalog."C") = claimed_email
  ) then
    raise exception 'Google identity rejected by StudyHub policy' using errcode = '23514';
  end if;

  if not target_has_password and not target_confirmed then
    delete from studyhub_google_auth.identity_transactions as pending
    where pending.user_id = new.user_id and pending.transaction_id = pg_catalog.pg_current_xact_id()
      and pending.new_user;
    if found then
      return new;
    end if;
  end if;

  if target_has_password and target_confirmed and exists (
    select from studyhub_google_auth.verified_password_emails as proof
    where proof.user_id = new.user_id and proof.email = claimed_email
    for share
  ) and exists (
    select from auth.identities as identity
    where identity.user_id = new.user_id and identity.provider = 'email'
      and pg_catalog.lower((identity.identity_data ->> 'email') collate pg_catalog."C") = claimed_email
  ) then
    insert into studyhub_google_auth.identity_transactions (user_id, transaction_id, new_user)
    values (new.user_id, pg_catalog.pg_current_xact_id(), false)
    on conflict do nothing;
    return new;
  end if;

  raise exception 'Google identity rejected by StudyHub policy' using errcode = '23514';
end;
$$;

revoke all on all functions in schema studyhub_google_auth
  from public, anon, authenticated, service_role, supabase_auth_admin;

create trigger studyhub_mark_new_google_user
  after insert on auth.users
  for each row when (
    new.raw_app_meta_data ->> 'provider' = 'google'
    and nullif(new.encrypted_password, '') is null
    and new.email_confirmed_at is null
    and new.deleted_at is null
    and not new.is_sso_user
  )
  execute function studyhub_google_auth.mark_new_google_user();

create constraint trigger studyhub_clear_identity_transaction
  after insert on studyhub_google_auth.identity_transactions
  deferrable initially deferred
  for each row execute function studyhub_google_auth.clear_identity_transaction();

create trigger studyhub_protect_password_account
  before update of email, email_confirmed_at, encrypted_password, deleted_at on auth.users
  for each row when (
    old.email is distinct from new.email
    or old.email_confirmed_at is distinct from new.email_confirmed_at
    or old.encrypted_password is distinct from new.encrypted_password
    or old.deleted_at is distinct from new.deleted_at
  )
  execute function studyhub_google_auth.protect_password_account();

create trigger studyhub_guard_google_identity
  before insert on auth.identities
  for each row when (new.provider = 'google')
  execute function studyhub_google_auth.guard_google_identity();

create trigger studyhub_preserve_google_binding
  before update of user_id, provider, provider_id on auth.identities
  for each row when (old.provider = 'google' or new.provider = 'google')
  execute function studyhub_google_auth.guard_google_identity();
