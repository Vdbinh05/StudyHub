import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

// Run with Node's test runner and PGlite installed in a scratch directory.
const runtime = process.env.STUDYHUB_TEST_PGLITE_ENTRY;
const { PGlite } = await import(runtime ? pathToFileURL(runtime).href : "@electric-sql/pglite");
const migration = new URL(
  "../../supabase/migrations/0023_v3_3_google_native_identity_guard.sql",
  import.meta.url,
);

const fixture = `
  create role anon;
  create role authenticated;
  create role service_role;
  create role supabase_auth_admin;
  create schema auth;
  create table auth.users (
    id uuid primary key,
    email text,
    email_confirmed_at timestamptz,
    confirmed_at timestamptz generated always as (email_confirmed_at) stored,
    encrypted_password text,
    raw_app_meta_data jsonb not null,
    is_sso_user boolean not null default false,
    deleted_at timestamptz
  );
  create unique index users_email_partial_key on auth.users (email) where not is_sso_user;
  create table auth.identities (
    id uuid primary key default gen_random_uuid(),
    user_id uuid not null references auth.users(id) on delete cascade,
    provider text not null,
    provider_id text not null,
    identity_data jsonb not null,
    email text generated always as (lower(identity_data ->> 'email')) stored,
    last_sign_in_at timestamptz,
    updated_at timestamptz,
    unique (provider, provider_id)
  );
  grant usage on schema auth to supabase_auth_admin;
  grant select, insert, update, delete on auth.users, auth.identities to supabase_auth_admin;

  create table public.profiles (id uuid primary key references auth.users(id), progress integer default 0);
  create function public.create_fixture_profile() returns trigger
    language plpgsql security definer set search_path = '' as $$
    begin
      insert into public.profiles (id) values (new.id);
      return new;
    end;
    $$;
  create trigger on_auth_user_created after insert on auth.users
    for each row execute function public.create_fixture_profile();
`;

const rejected = { code: "23514", message: "Google identity rejected by StudyHub policy" };

async function createUser(client, email, { confirmed = true, provider = "email", sso = false } = {}) {
  const id = randomUUID();
  await client.query(`
    insert into auth.users (id, email, email_confirmed_at, encrypted_password, raw_app_meta_data, is_sso_user)
    values ($1, $2, case when $3::boolean then now() end, $4, $5::jsonb, $6)
  `, [id, email, confirmed, provider === "email" ? "fixture-password" : null, JSON.stringify({ provider }), sso]);
  if (provider === "email") {
    await client.query(`
      insert into auth.identities (user_id, provider, provider_id, identity_data)
      values ($1, 'email', $1::uuid::text, $2::jsonb)
    `, [id, JSON.stringify({ email, email_verified: confirmed, sub: id })]);
  }
  return id;
}

async function createGoogleIdentity(client, id, email, claims = {}, subject = randomUUID()) {
  await client.query(`
    insert into auth.identities (user_id, provider, provider_id, identity_data)
    values ($1, 'google', $2, $3::jsonb)
  `, [id, subject, JSON.stringify({
    email, email_verified: true, sub: subject, iss: "https://accounts.google.com", ...claims,
  })]);
  return subject;
}

async function providers(client, id) {
  const { rows } = await client.query("select provider from auth.identities where user_id = $1 order by provider", [id]);
  return rows.map(({ provider }) => provider);
}

async function priorVerification(client, id, email) {
  await client.query("insert into studyhub_google_auth.verified_password_emails (user_id, email) values ($1, $2)", [id, email]);
}

async function authWrite(db, write) {
  return db.transaction(async (tx) => {
    await tx.exec("set local role supabase_auth_admin");
    return write(tx);
  });
}

async function accountState(client, id) {
  return (await client.query(`
    select u.email, u.email_confirmed_at, u.encrypted_password, u.raw_app_meta_data, p.progress
    from auth.users u join public.profiles p on p.id = u.id
    where u.id = $1
  `, [id])).rows;
}

const suppliedWorkspace = {
  iss: "https://accounts.google.com",
  custom_claims: { hd: "campus.test" },
};

test("migration 0023 enforces native Google identity policy at the Auth write boundary", async (t) => {
  const db = new PGlite();
  try {
    await db.exec(fixture);
    const { rows: [{ server_version: version }] } = await db.query("show server_version");
    t.diagnostic(`PostgreSQL ${version}`);
    const baseline = process.env.STUDYHUB_TEST_GOOGLE_GUARD_BASELINE === "1";
    if (!baseline) {
      await db.exec(await readFile(migration, "utf8"));
    }

    await t.test("third-party Google email cannot attach to a password account", async () => {
      const email = "owner@third-party.test";
      const id = await createUser(db, email);
      if (!baseline) await priorVerification(db, id, email);
      await assert.rejects(authWrite(db, (tx) => createGoogleIdentity(tx, id, email)), rejected);
      assert.deepEqual(await providers(db, id), ["email"]);
    });

    await t.test("password clearing after Google attachment aborts the entire Auth write", async () => {
      const email = "stale-confirmation@gmail.com";
      const id = await createUser(db, email);
      if (!baseline) await priorVerification(db, id, email);
      const before = await accountState(db, id);
      await assert.rejects(authWrite(db, async (tx) => {
        await createGoogleIdentity(tx, id, email);
        assert.deepEqual(await providers(tx, id), ["email", "google"]);
        await tx.query("update auth.users set encrypted_password = '' where id = $1", [id]);
      }), rejected);
      assert.deepEqual(await accountState(db, id), before);
      assert.deepEqual(await providers(db, id), ["email"]);

      await authWrite(db, (tx) => createGoogleIdentity(tx, id, email));
      await authWrite(db, (tx) => tx.query("update auth.users set encrypted_password = 'reset-password' where id = $1", [id]));
      assert.equal((await accountState(db, id))[0].encrypted_password, "reset-password");
      assert.deepEqual(await providers(db, id), ["email", "google"]);
    });
    if (baseline) return;

    await db.exec("insert into studyhub_google_auth.approved_workspace_domains (domain) values ('campus.test')");

    for (const { label, email, claim, claims } of [
      { label: "verified Gmail permits case-insensitive canonical equality", email: "verified@gmail.com", claim: "Verified@GMAIL.COM" },
      { label: "approved Workspace accepts authenticated domain claims", email: "learner@campus.test", claims: suppliedWorkspace },
    ]) {
      await t.test(label, async () => {
        const id = await createUser(db, email);
        await priorVerification(db, id, email);
        await db.query("update public.profiles set progress = 42 where id = $1", [id]);
        const before = await accountState(db, id);
        await authWrite(db, (tx) => createGoogleIdentity(tx, id, claim ?? email, claims));
        assert.deepEqual(await accountState(db, id), before);
        assert.deepEqual(await providers(db, id), ["email", "google"]);
      });
    }

    for (const { label, email, claim, claims, proof = true } of [
      { label: "confirmation alone does not establish prior verification", email: "no-provenance@gmail.com", proof: false },
      { label: "unverified Google email is rejected", email: "unverified@gmail.com", claims: { email_verified: false } },
      { label: "string Google verification is rejected", email: "string@gmail.com", claims: { email_verified: "true" } },
      { label: "missing Google verification is rejected", email: "missing@gmail.com", claims: { email_verified: undefined } },
      { label: "missing Google issuer is rejected", email: "no-issuer@gmail.com", claims: { iss: undefined } },
      { label: "foreign Google issuer is rejected", email: "bad-issuer@gmail.com", claims: { iss: "https://issuer.test" } },
      { label: "Gmail requires a verified OIDC issuer instead of legacy userinfo", email: "legacy-issuer@gmail.com", claims: { iss: "https://www.googleapis.com/userinfo/v2/me" } },
      { label: "Google subject must match the provider identity", email: "subject@gmail.com", claims: { sub: "wrong-subject" } },
      { label: "Workspace requires a signed hosted-domain claim", email: "missing-hd@campus.test", claims: { iss: suppliedWorkspace.iss } },
      { label: "Workspace rejects a hosted-domain string from userinfo", email: "userinfo@campus.test", claims: { ...suppliedWorkspace, iss: "https://www.googleapis.com/userinfo/v2/me" } },
      { label: "Workspace rejects an unapproved domain", email: "other@other.test", claims: { ...suppliedWorkspace, custom_claims: { hd: "other.test" } } },
      { label: "Workspace hosted domain must equal the email domain", email: "mismatch@other.test", claims: suppliedWorkspace },
      { label: "Gmail plus addresses are not aliases for linking", email: "alias@gmail.com", claim: "alias+tag@gmail.com" },
      { label: "Gmail dots are significant for linking", email: "dotted@gmail.com", claim: "dot.ted@gmail.com" },
      { label: "surrounding email whitespace is rejected", email: "padded@gmail.com", claim: " padded@gmail.com" },
    ]) {
      await t.test(label, async () => {
        const id = await createUser(db, email);
        if (proof) await priorVerification(db, id, email);
        await assert.rejects(authWrite(db, (tx) => createGoogleIdentity(tx, id, claim ?? email, claims)), rejected);
        assert.deepEqual(await providers(db, id), ["email"]);
      });
    }

    await t.test("rejected pending account replacement rolls back account edits and preserves its identity", async () => {
      const email = "pending@gmail.com";
      const id = await createUser(db, email, { confirmed: false });
      await db.query("update public.profiles set progress = 45 where id = $1", [id]);
      const before = await accountState(db, id);
      await assert.rejects(authWrite(db, async (tx) => {
        await tx.query("delete from auth.identities where user_id = $1 and provider = 'email'", [id]);
        await tx.query("update auth.users set email_confirmed_at = now(), encrypted_password = '' where id = $1", [id]);
        await createGoogleIdentity(tx, id, email);
      }), rejected);
      assert.deepEqual(await accountState(db, id), before);
      assert.deepEqual(await providers(db, id), ["email"]);
    });

    await t.test("fresh eligible Google signup keeps one account, profile and provider identity", async () => {
      const email = "first-google@gmail.com";
      const id = await authWrite(db, async (tx) => {
        const userId = await createUser(tx, email, { provider: "google", confirmed: false });
        await createGoogleIdentity(tx, userId, email);
        return userId;
      });
      assert.equal((await accountState(db, id)).length, 1);
      assert.deepEqual(await providers(db, id), ["google"]);
    });

    await t.test("ineligible first Google signup rolls back Auth user and profile", async () => {
      const email = "first-google@third-party.test";
      let id;
      await assert.rejects(authWrite(db, async (tx) => {
        id = await createUser(tx, email, { provider: "google", confirmed: false });
        await createGoogleIdentity(tx, id, email);
      }), rejected);
      assert.ok(id);
      assert.deepEqual(await accountState(db, id), []);
      assert.deepEqual(await providers(db, id), []);
      assert.deepEqual((await db.query("select id from auth.users where id = $1", [id])).rows, []);
    });

    await t.test("unverified collision rolls back the provisional user without affecting the existing account", async () => {
      const email = "existing-unverified-collision@gmail.com";
      const existing = await createUser(db, email);
      await priorVerification(db, existing, email);
      const before = await accountState(db, existing);
      let provisional;
      await assert.rejects(authWrite(db, async (tx) => {
        provisional = await createUser(tx, null, { provider: "google", confirmed: false });
        await createGoogleIdentity(tx, provisional, email, { email_verified: false });
      }), rejected);
      assert.ok(provisional);
      assert.deepEqual((await db.query("select id from auth.users where id = $1", [provisional])).rows, []);
      assert.deepEqual(await accountState(db, existing), before);
      assert.deepEqual(await providers(db, existing), ["email"]);
    });

    await t.test("an earlier user insert cannot authorize a later Google attachment", async () => {
      const email = "old-google@gmail.com";
      const id = await authWrite(db, (tx) => createUser(tx, email, { provider: "google", confirmed: false }));
      await assert.rejects(authWrite(db, (tx) => createGoogleIdentity(tx, id, email)), rejected);
      assert.deepEqual(await providers(db, id), []);
    });

    await t.test("returning Google refresh preserves the same owner and subject after an allowlist edit", async () => {
      const email = "returning@campus.test";
      const id = await createUser(db, email);
      await priorVerification(db, id, email);
      const subject = await authWrite(db, (tx) => createGoogleIdentity(tx, id, email, suppliedWorkspace));
      await db.exec("delete from studyhub_google_auth.approved_workspace_domains where domain = 'campus.test'");
      const updated = await authWrite(db, (tx) => tx.query(`
        update auth.identities
        set identity_data = identity_data || '{"email":"new@elsewhere.test","email_verified":false}'::jsonb,
            last_sign_in_at = now()
        where provider = 'google' and provider_id = $1
        returning user_id, provider_id, email
      `, [subject]));
      assert.deepEqual(updated.rows, [{ user_id: id, provider_id: subject, email: "new@elsewhere.test" }]);
      assert.deepEqual(await providers(db, id), ["email", "google"]);
    });

    await t.test("a Google identity cannot be duplicated, reassigned, renamed, or obtained by changing provider", async () => {
      const sourceEmail = "source@gmail.com";
      const targetEmail = "target@gmail.com";
      const source = await createUser(db, sourceEmail);
      const target = await createUser(db, targetEmail);
      await priorVerification(db, source, sourceEmail);
      await priorVerification(db, target, targetEmail);
      const subject = await authWrite(db, (tx) => createGoogleIdentity(tx, source, sourceEmail));

      await assert.rejects(authWrite(db, (tx) => createGoogleIdentity(tx, target, targetEmail, {}, subject)), { code: "23505" });
      await assert.rejects(authWrite(db, (tx) => tx.query(`
        update auth.identities set user_id = $1 where provider = 'google' and provider_id = $2
      `, [target, subject])), rejected);
      await assert.rejects(authWrite(db, (tx) => tx.query(`
        update auth.identities set provider_id = 'changed' where provider = 'google' and provider_id = $1
      `, [subject])), rejected);
      await assert.rejects(authWrite(db, (tx) => tx.query(`
        update auth.identities set provider = 'google' where provider = 'email' and user_id = $1
      `, [target])), rejected);
      assert.deepEqual(await providers(db, source), ["email", "google"]);
      assert.deepEqual(await providers(db, target), ["email"]);
    });

    await t.test("an SSO user and an ambiguous canonical address cannot accept a new Google identity", async () => {
      const ssoEmail = "sso@gmail.com";
      const sso = await createUser(db, ssoEmail, { sso: true });
      await priorVerification(db, sso, ssoEmail);
      await assert.rejects(authWrite(db, (tx) => createGoogleIdentity(tx, sso, ssoEmail)), rejected);

      const email = "ambiguous@gmail.com";
      const id = await createUser(db, email);
      await priorVerification(db, id, email);
      await createUser(db, "Ambiguous@GMAIL.COM");
      await assert.rejects(authWrite(db, (tx) => createGoogleIdentity(tx, id, email)), rejected);
      assert.deepEqual(await providers(db, sso), ["email"]);
      assert.deepEqual(await providers(db, id), ["email"]);
    });

    await t.test("Auth soft deletion releases the provider subject without allowing arbitrary reassignment", async () => {
      const email = "soft-delete@gmail.com";
      const id = await createUser(db, email);
      await priorVerification(db, id, email);
      const subject = await authWrite(db, (tx) => createGoogleIdentity(tx, id, email));
      const deletedSubject = createHash("sha256").update(`${id}google:${subject}`).digest("base64url");
      await authWrite(db, async (tx) => {
        await tx.query("update auth.users set deleted_at = now() where id = $1", [id]);
        await tx.query("update auth.identities set identity_data = '{}'::jsonb where user_id = $1", [id]);
        await tx.query(`
          update auth.identities set provider_id = $1 where provider = 'google' and provider_id = $2
        `, [deletedSubject, subject]);
      });
      const { rows } = await db.query(`
        select user_id, provider_id from auth.identities where user_id = $1 and provider = 'google'
      `, [id]);
      assert.deepEqual(rows, [{ user_id: id, provider_id: deletedSubject }]);

      await assert.rejects(authWrite(db, (tx) => tx.query(`
        update auth.identities set provider_id = 'arbitrary' where provider = 'google' and provider_id = $1
      `, [deletedSubject])), rejected);
    });

    await t.test("a soft-deleted password account cannot accept a new Google identity", async () => {
      const email = "already-deleted@gmail.com";
      const id = await createUser(db, email);
      await priorVerification(db, id, email);
      await authWrite(db, (tx) => tx.query("update auth.users set deleted_at = now() where id = $1", [id]));
      await assert.rejects(authWrite(db, (tx) => createGoogleIdentity(tx, id, email)), rejected);
      assert.deepEqual(await providers(db, id), ["email"]);
    });

    await t.test("old proof cannot be reused after changing the address and changing it back", async () => {
      const email = "changed@gmail.com";
      const id = await createUser(db, email);
      await priorVerification(db, id, email);
      await authWrite(db, async (tx) => {
        await tx.query("update auth.users set email = 'temporary@gmail.com' where id = $1", [id]);
        await tx.query("update auth.users set email = $1 where id = $2", [email, id]);
      });
      await assert.rejects(authWrite(db, (tx) => createGoogleIdentity(tx, id, email)), rejected);
      assert.deepEqual(await providers(db, id), ["email"]);
    });

    await t.test("API roles and Auth writer cannot grant Workspace approval or password provenance", async () => {
      const id = await createUser(db, "acl@gmail.com");
      for (const role of ["anon", "authenticated", "service_role", "supabase_auth_admin"]) {
        for (const insert of [
          (tx) => priorVerification(tx, id, "acl@gmail.com"),
          (tx) => tx.exec("insert into studyhub_google_auth.approved_workspace_domains (domain) values ('other.test')"),
        ]) {
          await assert.rejects(db.transaction(async (tx) => {
            await tx.exec(`set local role ${role}`);
            await insert(tx);
          }), { code: "42501" });
        }
      }
    });
  } finally {
    await db.close();
  }
});
