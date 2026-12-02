# Safari energy and authentication release

## Production baseline

The production domain served Vercel deployment `dpl_DvPCa7kksF2JYokaZDAK4BCkHgf2`, built from `a7cdbb2`. The health endpoint returned HTTP 200 with Supabase configured. The project uses Supabase Auth, `@supabase/ssr` and PKCE. The Supabase Auth user UUID is the key for the profile and associated learning data. Public Auth settings confirmed email sign-up and confirmation are enabled, with Google, Facebook and Apple disabled.

The provider integration uses the existing Supabase session and database authorization model. The service stores provider identity separately from profile data. The profile trigger can store an empty email when a provider supplies none and uses a fallback display name when provider metadata omits it. [Profile schema](../../../supabase/migrations/0001_initial_schema.sql) · [Profile trigger](../../../supabase/migrations/0005_v2_custom_exams_and_coverage.sql).

## Energy measurements

The baseline rendered the full Match grid every tenth of a second during a round, including when the learner hid the clock. The exam timer updated its UI in hidden tabs and kept ticking after expiry. Resuming an authenticated page also made PWA sync update the provider and rescan IndexedDB even when the queue was empty.

The Match clock now updates inside its own component while visible and enabled. The exam timer schedules only its deadline while hidden and reconciles elapsed time after visibility or browser restoration. PWA sync deduplicates simultaneous resumes, shows progress when it has work to send and checks visibility and account identity before sending each batch.

The sync client attaches the account UUID of its IndexedDB partition. The sync API verifies this against the current Supabase session before it reads or applies the batch. A mismatch pauses that queue and preserves its events. An open tab running older code may need to reload and use **Sync now** after signing into the original account.

Windows Playwright Chromium, 1440px, median of three matched samples. Idle windows were three seconds. Renderer tasks and scripting are trace durations. The hidden scenario dispatched a visibility change with a simulated hidden document to isolate the application's scheduling behavior.

| Scenario | Renderer main-thread tasks (ms) | Scripting (ms) | Clock callbacks |
| --- | ---: | ---: | ---: |
| Match with clock off | 37.9 → 3.6 | 28.7 → 0.1 | 30 → 0 |
| Match with clock on | 54.5 → 47.9 | 29.9 → 13.7 | 30 → 30 |
| Match in simulated hidden tab | 53.5 → 1.2 | 30.0 → 0 | 30 → 0 |
| Library resume with empty sync queue | 8.9 → 1.7 | See trace evidence | 0 → 0 |

The empty Library resume used four IndexedDB transactions before and one after, two layouts before and zero after, and zero network requests in both builds. Flashcard and quiz click-to-second-frame medians were 31.3 → 30.7 ms and 31.4 → 30.5 ms, respectively. The quiz's two requests were the answer and checkpoint writes. The login, dashboard, library, set detail, 900-question detail and 900-question review Chromium idle windows showed zero recurring requests and animation activity.

The hidden exam countdown went from three countdown layouts to zero and from 7.8 to 0.3 ms of renderer tasks per three seconds. Returning to the tab resumed the countdown. In a 12-link same-document navigation sample, post-GC JavaScript heap at links 4, 8 and 12 was 7.225, 7.419 and 7.565 MB before and 7.210, 7.408 and 7.546 MB after. A long-run leak test remains outstanding.

Windows Playwright WebKit 27.2 at 390 × 844 recorded 26 rows per build with no page errors or horizontal overflow. Two matched two-second samples per scenario reproduced the reduction from 19 to zero Match callbacks with the clock disabled or the tab simulated hidden, and from four to one IndexedDB transactions on empty Library resume. WebKit click-to-second-frame samples ranged from 27–40 to 44–50 ms for flashcards and from 26–87 to 76–99 ms for quiz interaction. The small WebKit sample leaves the responsiveness impact unverified. Real Safari, process-level CPU and GPU, physical temperature and battery drain remain unverified. [Repeatable profiling harness](../../../tests/support/measure-safari-idle.mjs).

## Provider setup

All three providers are currently disabled on the hosted Auth project. Before enabling one, verify the identity linking policy in an isolated environment. The documented hosted Supabase default automatically attaches new OAuth identities when a verified email matches and retains that behavior when you enable explicit signed-in linking. Clients can initiate an enabled provider directly through the Supabase Auth endpoint, so enforcement belongs at the Auth service as well as the StudyHub UI. [Supabase identity linking](https://supabase.com/docs/guides/auth/auth-identity-linking).

| Setting | Value |
| --- | --- |
| Public site and authorized web origin | `https://studyhub.bynh.id.vn` |
| Provider callback registered in Google, Meta and Apple | `https://cuoaifyupfmkstqhcjwy.supabase.co/auth/v1/callback` |
| Supabase redirect allowlist for the app's OAuth callback | `https://studyhub.bynh.id.vn/auth/oauth/callback` |
| Existing email confirmation and recovery callback | `https://studyhub.bynh.id.vn/auth/callback`, with `?next=/reset-password` for recovery |
| Supabase Auth dashboard | [StudyHub Authentication](https://supabase.com/dashboard/project/cuoaifyupfmkstqhcjwy/auth/providers) |

The server reads `STUDYHUB_SOCIAL_AUTH_PROVIDERS` as a comma-separated list of `google`, `facebook` and `apple`. Leave `STUDYHUB_SOCIAL_IDENTITY_POLICY_VERIFIED` unset on the current hosted project. A value of `true` records verification of an Auth backend policy that prevents implicit linking by email. The application also checks that each selected provider is enabled in Supabase Auth. Store the credentials in Supabase Auth. For manual linking, enable it in the isolated Auth configuration and verify both an explicit signed-in link and a same-email public sign-in before any production enablement.

- **Google.** Create a Web application OAuth client in Google Auth Platform. Configure the consent screen, authorized domain, support contact and public privacy policy. Register the origin and redirect URI in the table. For an external audience, publish the app and complete branding or domain verification if Google requests it. Use basic `openid`, `email` and `profile`. Store the client ID and secret in Supabase Auth, where the configuration fields are `external_google_client_id` and `external_google_secret`. [Google setup for Supabase](https://supabase.com/docs/guides/auth/social-sign-in/auth-google).
- **Facebook.** Create a Meta app with Facebook Login, register the redirect URI under Valid OAuth Redirect URIs and set the app domain. Publish the privacy policy and data deletion URL or instructions and complete any Meta review required for the target audience. Test in development mode with app roles, then use Live mode for general access. Use only basic public profile and email access. Store the App ID and App Secret in Supabase Auth as `external_facebook_client_id` and `external_facebook_secret`. Test an account that withholds email and confirm recovery behavior before enabling email-optional accounts. [Facebook setup for Supabase](https://supabase.com/docs/guides/auth/social-sign-in/auth-facebook).
- **Apple.** With an existing Apple Developer Program membership, enable Sign in with Apple on a primary App ID. Create an associated Services ID and register the Supabase callback host and complete return URL. Record the Team ID and Key ID and securely store the `.p8` signing key. Generate a client-secret JWT using the Services ID and enter the Services ID and JWT in Supabase Auth as `external_apple_client_id` and `external_apple_secret`. Apple limits a web secret to six months. Rotate it in Supabase ahead of expiry and verify a real sign-in after each rotation. Register the sending domain if delivery to Apple private relay is needed. Apple's cross-site form POST goes to Supabase Auth. The application receives the subsequent PKCE redirect. Hosted Supabase's web redirect flow does not expose Apple's one-time full name to the application. Users can set a display name in their StudyHub profile. [Apple web configuration](https://developer.apple.com/help/account/capabilities/configure-sign-in-with-apple-for-the-web/) · [Apple setup for Supabase](https://supabase.com/docs/guides/auth/social-sign-in/auth-apple).

## Email delivery and throttling

Before the change, the browser called Supabase Auth directly for sign-up. StudyHub's callback and confirmation handlers shared a 20-request/15-minute bucket. The registration form mapped both upstream Auth 429 responses and several message substrings to the same Vietnamese speed warning. In Chromium and Playwright WebKit, injecting a GoTrue `over_email_send_rate_limit` response reproduced the warning and left the submit button available immediately.

Hosted Supabase's default SMTP service permits only team addresses and documents a shared budget of two messages per hour. A valid sign-up, recovery request or resend can exceed the upstream budget even when the app permits the request. The public Auth settings do not report which SMTP transport the project uses. Verify the transport and the `over_email_send_rate_limit` events in Supabase before attributing a specific incident to that budget. [Supabase SMTP behavior](https://supabase.com/docs/guides/auth/auth-smtp) · [Supabase Auth rate limits](https://supabase.com/docs/guides/auth/rate-limits).

For regular public registration, configure an authorized transactional SMTP relay under Supabase Authentication email settings, verify its sending domain and then test sign-up, reset and resend using opted-in disposable inboxes. Set an email-sending limit appropriate to the relay's capacity. The app limits complement the Auth service limits because Supabase's publishable Auth endpoints also have their own request controls.

The new policies separate each operation and use the project's distributed limiter. The IP limit covers all request bodies and uses Vercel's trusted forwarding information. The account limit runs after server validation. Password sign-in uses a combined IP and email bucket to constrain guessing on one network while allowing the user to sign in from another. Email requests have recipient limits that apply across networks.

| Operation | Per-IP limit | Valid target limit |
| --- | --- | --- |
| Registration | 40 per 5 minutes | 6 per 10 minutes per IP and email |
| Password sign-in | 120 per 5 minutes | 12 per 2 minutes per IP and email |
| Password reset request | 45 per 5 minutes | 4 per 10 minutes per recipient |
| Verification email resend | 45 per 5 minutes | 4 per 10 minutes per recipient |
| OAuth start | 40 per 5 minutes | 12 per 5 minutes for a signed-in link |
| Email confirmation, email callback and OAuth callback | 80 each per 5 minutes | Separate verified callback or one-time code checks |

With IP forwarding unverified, the Vercel route checks same-origin, schema and StudyHub limits, then the browser completes the request with the Supabase SDK. This preserves Supabase's access to each browser's IP and avoids pooling users behind one Vercel egress. The application performs the operation directly on the server when forwarding is verified. Enable `STUDYHUB_SUPABASE_IP_FORWARDING` only after enabling IP Address Forwarding in Supabase Auth, verifying the resulting Auth logs and confirming a modern server-only `SUPABASE_SECRET_KEY` is available. [Supabase Auth rate limits and IP forwarding](https://supabase.com/docs/guides/auth/rate-limits).

The forms preserve input and prevent concurrent submits. The client displays delivery and request limits only for applicable responses, honors a supplied `Retry-After` and restores the action with one scheduled wake-up or on page resume. Recovery and resend use an account-neutral outcome for errors tied to a specific recipient.

## Deployment and rollback

Create the candidate from a clean source snapshot and retain the current deployment for rollback. Stage a production build with `vercel deploy --prod --skip-domain`, inspect the result and promote the verified deployment. If a critical post-promotion smoke check fails, restore `dpl_DvPCa7kksF2JYokaZDAK4BCkHgf2` with the Vercel rollback flow. [Vercel promotion and rollback](https://vercel.com/docs/deployments/promoting-a-deployment).
