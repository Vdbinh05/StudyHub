# Google OAuth verification in isolated staging

Use a dedicated Supabase project, Google OAuth client and StudyHub deployment with the migration installed. Verify that the deployment, the Google callback URI and the database service target that project before using the test accounts. Use the Google consent screen in a browser with accounts reserved for staging. Keep credentials, callback URLs with codes, cookies and raw identity claims out of evidence.

For each row, save the sanitized database snapshot before and after OAuth. The SQL emits account UUIDs, flags and row counts for the one staged fixture address.

```powershell
psql "service=studyhub-google-qa" -v "fixture_email=qa-fixture@example.test" -f tests/integration/google-native-hosted-state.sql
```

For deletion checks, pass `-v "fixture_user_id=<known fixture UUID>"` to track the row after Auth removes the original email. Use the app to verify that eligible links preserve study set ownership, member access and saved progress.

| Case | Fixture and action | Required evidence |
| --- | --- | --- |
| Verified Gmail on an existing account | Verify the email through the approved password-email proof process. Create a private set, add test progress and sign out. Continue with Google using the same Gmail address. Repeat with email/password. | Google and password sessions reach the same account UUID and can open the private set. One user, one profile, both identities and the same study-data counts. |
| Approved Google Workspace | Repeat with a staged Workspace account from the approved domain that sends a signed `hd` claim. | Same UUID, both identities and signed Workspace claim present. |
| Gmail without prior proof | Prepare an existing confirmed fixture with no prior proof. Continue with Google. | Safe error, no authenticated StudyHub session in the fresh browser context, password identity and app data unchanged. |
| Unconfirmed password account | Sign up using an eligible address and leave confirmation pending. Continue with Google as that address, then return to the password confirmation flow. | No new session or Google identity. Original UUID, password and unconfirmed state survive the attempt. Password confirmation still succeeds independently. |
| Third-party Google email | Use a real staging Google account registered with a non-Gmail, non-Workspace email that has an existing staged password account. Repeat with a separate address with no StudyHub user. | The existing account remains accessible by password and no Google identity is linked. The new address has no user or profile after rejection. |
| Workspace outside allowlist | Use a Google Workspace fixture from a separate domain. | Safe error and no Google identity or session. Existing fixture data stays intact if present. |
| First eligible Google signup and return | In a fresh browser context, continue with an eligible Gmail address with no existing staged user. Sign out and repeat. | First sign-in creates one user, one profile and one Google identity. Both sign-ins reach the same UUID. |
| Simultaneous new sign-in | Complete consent for one unused eligible staged address from two browser contexts. Repeat after the first sign-in has committed. | A single UUID, Google identity and profile. A concurrent failure gives a safe retry path. The returning sign-in uses the existing UUID. |
| Concurrent password confirmation | Run Google consent and normal confirmation or password-reset activity in independent sessions for a staged eligible fixture. Exercise both completion orders, including a pending candidate selected before confirmation completes. | Final snapshots show an intact password credential, the original UUID and no duplicate identities. The pending Google attempt fails safely or a later verified retry succeeds. Check separate hosted Auth transactions and PostgreSQL logs for rollback when reaching the stale-state timing window. |
| Cancelled OAuth | Cancel the Google consent screen in a signed-out browser context. | Return to a safe app error, no app session and identical database snapshots. |
| Direct hosted Google OAuth | Use the staging Supabase client’s Google OAuth operation with the staging test callback. Request `openid` explicitly for a verified Gmail or approved Workspace collision and a third-party or pending collision. Repeat with the hosted client's default scopes to observe which verified claim path is used. | An allowed OIDC collision returns the original UUID. A blocked collision or legacy UserInfo claim without the verified OIDC issuer returns no session and its database snapshot stays intact. |
| Direct Google ID-token sign-in | Use the configured staging client to present a genuine Google ID token issued for the staging audience. Exercise both allowed and blocked collisions. | The allowed account retains its UUID. The blocked account gets no new identity or session. Collect outcomes without saving the ID token. |
| Direct Supabase manual identity link | In a dedicated staging test with manual linking enabled, use a signed-in password fixture to exercise both the browser and ID-token variants of the hosted link API. Try an eligible same-identity link and attempts with unapproved or different addresses. | Eligible linking preserves the account UUID. Rejected linking preserves the caller’s preexisting password session and keeps identities unchanged. Return staging Auth settings to the intended release configuration after the check. |
| Soft and hard deletion | Use disposable staged Google-linked accounts for each deletion mode. Snapshot by original UUID and verify the Auth admin result. | Soft delete marks the original account deleted and frees its Google subject. Hard delete removes the account, profile and associated assignments per existing deletion rules. |

Record any cases that real Google accounts cannot produce, such as malformed or nonboolean verification claims, in the PostgreSQL fixture evidence. Record hosted ID-token or manual link cases that staging cannot exercise as unverified.

Run the PostgreSQL fixture tests independently of staging. Install the pinned test engine outside the app dependency tree and point Node to its entry file.

```powershell
$googleQaRuntime = Join-Path ([IO.Path]::GetTempPath()) 'studyhub-google-qa-postgres'
npm install --prefix $googleQaRuntime --no-save @electric-sql/pglite@0.6.1
$env:STUDYHUB_TEST_PGLITE_ENTRY = Join-Path $googleQaRuntime 'node_modules/@electric-sql/pglite/dist/index.js'
node --test tests/integration/google-native-identity-guard.mjs
```

The fixture suite applies the actual migration to an isolated PostgreSQL schema and checks rollback in one database connection. Real Google claims, Supabase Auth callback behavior, managed role permissions and races across database sessions require the hosted checks above.
