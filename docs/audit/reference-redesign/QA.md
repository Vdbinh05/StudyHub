# Browser verification

## Reference inspection

See [observed reference effects](REFERENCE.md). Real public desktop/mobile interactions and computed animation styles were inspected in Chromium 159.0.8154.6. Authenticated reference pages were not inspected.

## Comparable rendered evidence

Before and after captures use the same disposable account and same seeded study sets. Each stage has 32 authenticated screenshots: dashboard, library, set, flashcards, import, editor, exam builder and settings at 390/1440, paired vi/light and en/dark. Four additional landing/login screenshots are paired. Reports record actual metrics/errors. Existing production was separately captured for dashboard/library/flashcards at 390/1440 plus landing.

[Dashboard](comparisons/dashboard.png) · [Library](comparisons/library.png) · [Flashcards mobile](comparisons/flashcards.png) · [Landing](comparisons/landing.png). These are browser-rendered HTML comparison sheets of actual screenshots, not generated mockups. Relative age labels naturally advanced between captures; set content/counts are unchanged. Layout and appearance assessments are subjective; comparison images are the evidence for review.

## Focused interaction regression

`QA_DESIGN_ENGINEERING=1 PLAYWRIGHT_SKIP_WEBSERVER=1 PLAYWRIGHT_BASE_URL=http://localhost:3053 node --env-file=.env.local node_modules/@playwright/test/cli.js test reference-redesign.spec.ts --workers=1`: exit 0, 3 passed, 15.8 seconds.

- Rapid Space flips and Arrow navigation update the active card while motion is ongoing. Only one content face is mounted. The native flip button keeps keyboard focus.
- Account reduced-motion and OS `prefers-reduced-motion` both disable card motion while flips/navigation still work.
- Desktop quick-create dropdown and mobile personal sheet support keyboard opening, Escape, and focus restoration.

The suite creates and verifies/deletes its own disposable account. Its initial RED run intentionally found the in-progress surface contract absent. Two harness issues were corrected: wait for actual loaded content, and hydrate API-updated account preferences through normal app chrome before opening focus routes, which deliberately reuse locally cached preferences. No production preference defect was inferred from those harness failures.

## Responsive/theme/language matrix

[Compact matrix](after/responsive-matrix.json): 320 layout checks passed on local production port 3053. This is 10 routes × 8 widths × 2 languages × 2 themes, not 320 independent end-to-end tests. Widths: 320/360/375/390/430/768/1024/1440. Routes: dashboard, library, set, flashcards, import, editor, exam builder, settings, landing, login.

Zero horizontal viewport overflow, wrong theme/language, console/page exceptions, or pairwise overlapping header controls at 320px were found. Mobile flashcard controls were additionally measured at 390px: all application buttons have at least 44×44px hit areas; Next.js development tooling is excluded. This is browser viewport emulation, not physical-device testing or a WCAG certification.

## Motion recording and performance

[Short mobile interaction recording](after/flashcard-interactions.webm) shows real personal-sheet, flip, rapid-navigation and deck-disclosure operations. Browser videos may include genuine loading/intermediate frames.

Performance results are in `before/performance-report.json` and, when final measurement finishes, `after/performance-report.json`. Compressed CDP traces can be decompressed and opened in browser Performance tools. Native DOM click→second animation-frame opportunity measures a controlled render response; it is neither hardware input latency nor field INP. LCP/CLS observations are lab data. No real-user p75 result or physical-device claim is made.

Five-sample local medians at 390×844, same Chromium, fixture and production-build mode:

| Controlled interaction | Before | After |
|---|---:|---:|
| Flip, normal CPU | 31.4 ms | 30.7 ms |
| Flip, CPU×4 | 33.0 ms | 33.0 ms |
| Library filter selection, normal CPU | 28.5 ms | 26.3 ms |
| Library filter selection, CPU×4 | 49.0 ms | 41.6 ms |
| Library route LCP | 376 ms | 132 ms |
| Flashcards route LCP | 400 ms | 436 ms |
| Library CLS | 0.0562 | 0.0417 |
| Flashcards CLS | 0 | 0 |

Decoded script totals: library 1,030,259→1,030,200 bytes; flashcards 1,127,408→1,124,604 bytes. These totals are route-observed decoded JavaScript, not compressed transfer size or a whole-build bundle total. Existing parser/editor split boundaries remain in place.

CPU×4 trace renderer main-thread tasks over 50 ms increased 7→9 across complete route loads plus interactions; maximum 141.0→156.8 ms. Total recorded layout work decreased 117.1→81.7 ms. Both traces contain five select-opening tasks (largest 141→135 ms); extra after-run tasks occur during page lifecycle/script startup. The evidence supports stable flip response and improved sampled filter response, not a universal speedup or elimination of throttled long tasks. The after run includes an excluded dashboard/fresh-deck warm-up to restore the recording's disposable study position. Ordinary network/cache/run variation remains, particularly for route LCP.

An additional single-run mobile check used CPU×4, 150 ms network latency, 200,000 B/s download and 93,750 B/s upload. Five flips each changed the functional side and reached the second-frame opportunity in 28.5–40.6 ms; rapid next navigation reached the intended card, with no errors or horizontal overflow. See [throttled mobile evidence](after/throttled-mobile.json).

The unchanged production version was measured separately before deployment with three navigations per route/viewport over the actual network: 390 px median LCP library 516 ms, flashcards 748 ms, landing 228 ms; 1440 px 380/564/272 ms respectively. These are additional production lab observations with network variability, not directly interchangeable with localhost results. [Raw production baseline](production-before/performance-report.json) · [Compact local comparison](performance-comparison.json).

## Deployed production verification

New release `dpl_51uvbmYADZRvFHDHo68eZEvTGucw` was checked at `https://studyhub.bynh.id.vn` after the coordinator confirmed its custom-domain alias. The new landing headline, library tile composition and single-face flashcard surface were rendered and visually inspected. See [production smoke results](production-after/smoke-report.json) and representative screenshots in `production-after/`.

The production browser smoke completed 48 route checks: dashboard, library, set hub, flashcards, editor and import at 390/1440 across vi/en and light/dark. Five interaction groups cover public theme/language controls and refresh persistence, authentication, quick-create and mobile personal menus with focus restoration, rapid flip/navigation, and authenticated refresh/preferences. Zero console/page exceptions or failed API responses were observed. Production testing used only the disposable account and did not repeat import/exam mutations; full workflow coverage was executed locally.

Post-deployment actual-network lab medians, three samples per route/viewport:

| Route/viewport | Before LCP | After LCP | Before CLS | After CLS |
|---|---:|---:|---:|---:|
| Library 390 | 516 ms | 428 ms | 0.0562 | 0.0417 |
| Flashcards 390 | 748 ms | 832 ms | 0 | 0 |
| Landing 390 | 228 ms | 420 ms | 0.0020 | 0 |
| Library 1440 | 380 ms | 780 ms | 0.0233 | 0.0183 |
| Flashcards 1440 | 564 ms | 700 ms | 0 | 0 |
| Landing 1440 | 272 ms | 252 ms | 0.0011 | 0 |

These initial samples are retained unchanged. The results vary by route and network; no universal production speedup is claimed. For example mobile landing TTFB changed 192→320 ms. An additional desktop-library attribution run measured 788/1200/608 ms and identified its LCP element as the actual set-description paragraph arriving with API data. Navigation TTFB was 315–417 ms, sets API duration 220–303 ms. The starting LCP element was not recorded, so a change in largest paint target is an inference from the redesigned composition, not proven before/after attribution. [Follow-up details](production-after/lcp-attribution.json). User-visible loading and network variability remain a measurement limitation; current samples do not demonstrate a field p75 result.

## Fixture hygiene

Only dedicated, uniquely marked test accounts are used. An early harness run cleared Playwright's default output directory and removed saved shared fixture credentials. The exact disposable account was recovered by known set ID→owner lookup, verified against its unique email/metadata marker, and its password was rotated. Shared state was kept outside automatically cleared output in gitignored `playwright/.cache/reference-redesign`, never in docs. This was a local QA harness correction.

After production smoke and the coordinator's final credential scan, the exact UUID/email/unique marker were verified again, only that disposable account was deleted, and a post-delete `getUserById` returned 404. Its local account/storage-state files were then removed. [Cleanup proof](cleanup.json). Other users' records were not targeted. The owned baseline server on port 3050 was stopped; port 3053 remains under the coordinator's ownership.
