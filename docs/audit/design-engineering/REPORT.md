# StudyHub design engineering — 2026-11-29

Scope: implement the comprehensive UI/UX brief attached to this task while preserving deterministic learning, API contracts, authentication, user data, and Vietnamese/English content handling.

## Plan and ownership

1. Inspect the existing production build and capture comparable baseline screenshots and laboratory measurements.
2. Research the requested skill sources without installing or executing third-party code; synthesize `.agents/skills/studyhub-design-engineering` with a source manifest.
3. Fix evidenced interaction and accessibility defects, simplify information hierarchy, and consolidate existing components and tokens.
4. Verify real learning/import/exam/editor flows using disposable test accounts; check responsive layouts, themes, languages, keyboard use, console errors, and production performance.
5. Run typecheck, lint, all tests, production build, review the diff, and use the existing authorized deployment workflow only after its quality gates pass.

The coordinator owns shared primitives, tokens, navigation, dashboard, exam accessibility, final verification, and deployment. The UX specialist owns the library, study-set hub, and editor. The performance specialist owns a new browser fixture and baseline/after verification. The research specialist owns the project skill and source manifest. No production path has concurrent owners.

## Baseline

- Starting revision: `1fda1ae` (clean working tree).
- Unchanged production build: `npm run build`, exit 0; Next.js 16.4.6, 67 generated static pages.
- Local production server: port 3040. This server continues serving the baseline build while source changes are prepared.
- Initial rendered login check: 1440 × 1000, zero document horizontal overflow; screenshot captured before changes.

## Findings driving implementation

| Finding | Severity / impact | Routes | Risk / response |
| --- | --- | --- | --- |
| Client-only filters use an RSC navigation before updating selection/data | High: slow visible feedback on authenticated network roundtrips | Library, statistics | Low: supported native history integration, keep URL state and data queries |
| Mobile exam confidence/flag buttons hide their only accessible names | High: unnamed controls for screen-reader users | Active exams | Low: explicit localized names, preserve behavior |
| Confidence choices advertise radio behavior but allow deselection and have no radio keyboard model | Medium: misleading accessibility semantics | Learning, exams | Low: native toggle buttons in a named group, preserve optional calibration |
| Dashboard continue action always routes to practice, including flashcard sets | Medium: wrong next activity | Dashboard | Low: use the set's existing type |
| Nested question/list/option cards and repeated metadata badges compete with question content | Medium: scan effort and mobile space | Study-set hub | Medium: simplify surfaces while preserving content, media, answers and actions |
| Fast study action is visually icon-only; bulk editor controls lack persistent accessible names | Medium: discoverability / accessibility | Library, editor | Low: visible action text, localized field names |
| Repeated blue surfaces, borders, shadows and small metadata reduce hierarchy | Medium: consistency/readability | Shared shell, dashboard, forms | Medium: retain logo and primary colors; use quiet slate surfaces and consistent typography |
| Production optimization removes the import worker's message listener | High: real paste/file imports wait indefinitely after the API succeeds | Import wizard | Low: replace the compile-time `typeof window` guard with a runtime global capability check; retain deterministic analysis and fallback |

## Implemented changes

- Kept the logo, primary Blue/Navy identity and existing Inter font; refined reading surfaces to Slate. Shared cards/buttons no longer add resting shadows. Opaque navigation bars remove unnecessary blur. Small shared buttons use readable 14px labels.
- Dashboard sets use compact rows and the continuation action respects flashcard sets. Library makes direct Study visible, retains Open and every menu action, and uses plain metadata instead of repeated pills.
- Question-bank previews use one question surface, readable option rows, and plain metadata. Media, correct-answer indicators, pagination, permissions, and editing actions remain.
- Client-only library filters, settings tabs, and statistics ranges use Next.js native history integration, preserving other query parameters and hashes without RSC navigation.
- Named mobile confidence/flag buttons and bulk-edit fields. Optional confidence uses native toggle buttons with pressed state and full labels rather than incomplete radio semantics.
- Unsaved imports and set-creation drafts receive Cancel-first leave dialogs and native refresh/close protection. Exam defaults remain available in a disclosure during creation. No draft content is written to shared browser storage.
- Added the project skill, progressive references, upstream source/license manifest, and additive AGENTS integration. No runtime dependency, API, database migration, auth policy, grading logic, or service-worker cache rule changed.
- Full journey verification uncovered an inherited production worker failure in starting revision `1fda1ae`. The API parse returned 200, but the compiled worker had no `addEventListener`/`postMessage` handler because Next.js folded away its `typeof window` environment guard. A focused browser test reproduced the indefinitely pending analysis (15s timeout). The worker now checks the actual global object's document capability, preserving the message handler in the optimized bundle. The interrupted failing run cleaned up both exact disposable accounts; no existing data was touched.

## Baseline browser evidence

84 production-mode Chromium captures cover all eight requested widths (320, 360, 375, 390, 430, 768, 1024, 1440), with key routes at 390/1440 in all vi/en and light/dark combinations. Zero captured console/page errors, failed application API responses, or horizontal overflow. The exact disposable account was deleted. [Raw measurements](before/report.json) and twelve reviewed [before screenshots](before/) are retained.

Controlled 1500ms RSC stalls reproduced delayed library selection/statistics URL/settings URL changes before implementation. Separate regression checks require the corrected client state and URL to update within 500–600ms and assert zero RSC requests. These are behavior checks, not field INP. No application hydration mismatch was reproduced in the baseline; no warning suppression was added.

## Verified checks

- `npm run typecheck`: exit 0.
- `npm run lint`: exit 0.
- Final `npm run build`: exit 0; Next.js 16.4.6, 67/67 generated static pages. TypeScript also passed inside the build.
- Focused new unit coverage: 47 tests passed.
- Final complete unit/integration run: **622/622 passed across 79 files**, exit 0, 114.34s. This includes the production-worker change and a new visible-label/accessibility-name regression. The updated settings test retains deep-link and Back/Forward coverage.
- Production UI sweep: **84/84 captures**, zero captured console/page errors, API failures, or horizontal overflow; max observed LCP 1736ms, max observed CLS 0.08413. [After evidence](after/report.json). Two initial focused-test failures were corrected at the test layer: wait for initial prefetch work before monitoring filter requests, and assert one accessible main landmark rather than counting an inactive hidden route tree. Both reruns passed; real draft protection also passed in the browser.
- After the worker change, the 16 nearest batch-engine/duplicate/benchmark unit tests passed. The focused production browser regression passed (10.1s), verifying an actual worker, preview, commit, and database read-back. A second case deliberately rejects one parse with HTTP 503 and verifies retrying the retained file succeeds; both cases passed together (59.0s, including fixture setup and screenshots).
- **All 24 existing production-mode Playwright tests passed**, zero skips, 260.42s: 3 authenticated journeys, 2 batch-import cases, 13 public/security/responsive cases, and 6 complete-learning scenarios. Coverage includes 50-question import, all study modes, all 12 exam types, confidence neutrality, media/PDF, editing, sharing, two-account authorization, diagrams, checkpoints, offline reload/sync, and account isolation. [Exact results](critical-flow-results.json). Teardown verified both created accounts deleted and removed seven objects only under the created account's storage prefix.
- The legacy-file browser assertion was scoped to its inline alert, preserving the error check while avoiding ambiguity with the same message in its toast. No product feedback was removed.
- **Seven focused browser regressions passed on the final build** (1.1m): library/statistics/settings local URL updates, keyboard focus and mobile exam controls at 320/390px, draft navigation/refresh protection, production-worker import, and retained-file retry. With the separate 84-capture test this yields 32 successful browser test cases across the verification runs.
- Final client-asset scan: 259 files checked against the configured actual server secret in memory, **0 exact secret matches**. No secret value was printed or written to the report.

## Research and skill delivery

The [project skill](../../../.agents/skills/studyhub-design-engineering/SKILL.md) is integrated into AGENTS.md and uses focused design-system and performance/QA references. [Source manifest](../../design-engineering-sources.md): all 44 distinct requested GitHub repositories checked, 43 accessible, one unavailable, plus skills.sh; 59 entrypoints reviewed and pinned. Useful concepts were synthesized from Impeccable, Unslop, interface-design, baseline-ui, UX-writing, Emil Kowalski, Vercel React guidance and Web Quality. The local skill-creator/find-skills guidance, installed Next.js docs, project skill, surgical debugging and verification guidance directed implementation.

No upstream installers or runtime dependencies were added. Unavailable `ericgandrade/design-superskills`, unlicensed redistribution, redundant browser tools, marketing-only layouts/entrances, and incompatible font/palette mandates were skipped for the reasons recorded per source.

## Screenshot comparisons

| Page/state | Before | After |
| --- | --- | --- |
| Dashboard desktop | [PNG](before/dashboard-1440-light-vi.png) | [PNG](after/dashboard-1440-light-vi.png) |
| Dashboard mobile | [PNG](before/dashboard-390-light-vi.png) | [PNG](after/dashboard-390-light-vi.png) |
| Library desktop | [PNG](before/library-1440-light-vi.png) | [PNG](after/library-1440-light-vi.png) |
| Library mobile, dark/English | [PNG](before/library-390-dark-en.png) | [PNG](after/library-390-dark-en.png) |
| Question bank | [PNG](before/study-set-1440-light-vi.png) | [PNG](after/study-set-1440-light-vi.png) |
| Import entry, mobile | [PNG](before/import-390-light-vi.png) | [PNG](after/import-390-light-vi.png) |
| Import worker | [Pending indefinitely](before/import-worker-pending.png) | [Preview](after/import-worker-preview.png), [saved](after/import-worker-saved.png) |

Additional retained images cover mobile editing, exam builder at 320/390px, dark settings, Personal-sheet focus, and accessible exam controls. The 84-page visual sweep predates only the worker environment check and accessible-name correction, which do not change those rendered layouts; the affected behaviors were verified again on the final build.

## Performance observations

Local Chromium against production builds, no CPU/network throttling, cache warm within each theme/language context. The sweep has one sample per route/state; baseline capture overlapped some typecheck/lint activity. These are lab observations, not field p75 or INP, and the single sweep's extrema should not be treated as a causal speedup estimate.

| Observation | Before | After |
| --- | --- | --- |
| Library filter visible selection, one local interaction | 242ms | 64ms |
| Statistics range URL update, one local interaction | 130ms | 23ms |
| Largest LCP observed across 84 captures | 4112ms | 1736ms |
| Largest CLS observed across 84 captures | 0.2783 | 0.0841 |
| All generated JS artifacts, uncompressed | 7,149,678 bytes / 182 chunks | 7,210,695 bytes / 184 chunks (+0.85%) |

The new draft-guard/dialog paths and corrected worker handler add a small amount of compiled code. Sampled route script decoded-body sizes in the sweep decreased slightly (library 1,031,052 → 1,028,862 bytes; study-set 1,254,518 → 1,252,234). These resource totals include loaded scripts, differ from compressed transfer sizes, and are retained in the raw reports rather than presented as an initial-bundle score.

Initial after-sweep LCP values varied with navigation/API timing. A separate idle-host check repeated five navigations each at 390×844: library **124–184ms**, median **164ms**, max CLS **0.06381**; study-set **416–488ms**, median **440ms**, max CLS **0.00016**; exam builder **136–156ms**, median **144ms**, max CLS **0.00016**. [Repeated samples and API/TTFB timing](after/repeated-lab-samples.json). No persistent route regression was reproduced. The strongest causal performance evidence is the eliminated filter RSC dependency and the fixed worker's previously unresolved promise.

A separate mobile interaction check used 4× CPU slowdown, 150ms network latency, 1.6Mbps download and 0.75Mbps upload. The selected library filter became visible in **149.5ms**, including automation overhead. [Conditions and observation](after/throttled-interaction.json). This remains a lab interaction sample, not field INP.

## Release state

**Deployed and smoke-tested** on [studyhub.bynh.id.vn](https://studyhub.bynh.id.vn), also aliased to [studyhub-three-mauve.vercel.app](https://studyhub-three-mauve.vercel.app). Existing Vercel CLI source deployment `dpl_5wN1RW7rpRLXYWbpuMdeZxAKNibT` is **READY**, with runtime functions in `hnd1`. [Deployment inspector](https://vercel.com/binhs-projects-438b34e8/studyhub/5wN1RW7rpRLXYWbpuMdeZxAKNibT).

**15/15 live HTTPS production smoke tests passed** (1.4m): real authenticated worker import and database read-back, retained-file retry after a controlled 503, public/auth rendering, security headers, protected-route redirects, VI/EN and theme behavior, reduced motion, and six responsive widths. Production fixtures used only freshly created accounts. A final read-only cleanup audit found **0 remaining accounts with this task's fixture markers**. Existing users were never used as test identities.

The release used the existing linked project and credentials; no new hosting project, database migration, environment change, or Git push was needed. The working-tree source changes remain available for review. The last known-good deployment before this release is `dpl_FHzrMB1dkwEYYz1VJHtgZ2mNmj9D`; the existing runbook's rollback procedure remains available. No critical/high regression remains in the executed checks.

## Practical boundaries

The unsaved-work guard covers ordinary same-origin page links and native document unload. Browser Back/Forward and programmatic SPA navigation cannot be reliably intercepted through the installed public Next.js APIs; no router monkeypatch/history trap was added. Drafts are not persisted across an accepted discard. This boundary is explicit rather than presenting the guard as crash recovery. Browser QA used Chromium; field INP/p75 and a full assistive-technology/cross-browser certification were not measured. No application hydration warning was reproduced in the tested flows.
