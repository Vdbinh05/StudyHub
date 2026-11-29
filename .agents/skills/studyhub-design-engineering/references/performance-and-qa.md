# Performance, browser QA, and release

Use for responsiveness, hydration, bundle work, regression testing, and deployment verification. Project security and learning contracts remain authoritative.

## Reproduce and measure

Build and start production code using the existing scripts on an isolated port. Keep the same build mode, route/data, viewport, browser, CPU/network settings, and cache state for before/after comparisons. Record sample count and summarize repeated comparable runs; report a single run as a single observation. Keep desktop and mobile results separate.

Targets from the project brief are LCP ≤2.5s, CLS ≤0.1, and INP ≤200ms where applicable. Lab traces and interaction samples diagnose the build; they are not real-user percentile results. Do not relabel handler time, click-to-paint, or Lighthouse TBT as INP. Field Core Web Vitals require real visits and valid lifecycle measurement. Do not invent scores or claim immediate field improvement after a local change.

Record transferred/compressed JavaScript, request counts, and the route under the same cache conditions. Explain any increase. Preserve the existing parser/editor/analytics lazy boundaries; no unexplained shared-bundle regression or extra runtime dependency is acceptable. Keep the initial heading/content visible rather than delaying LCP behind entrance motion.

## Investigate reported 1–2 second clicks

1. Reproduce the exact interaction and capture console, network timing, React render work, and a browser trace where tooling permits.
2. Separate input queue delay, handler/computation work, render/paint delay, and awaited network work. Observe visible feedback independently from successful persistence.
3. Follow the slow path to its source: duplicate requests, render subscriptions, eagerly imported editors, rerendered long lists, heavy synchronous parsing, repeated layout reads, or a genuine backend dependency.
4. Make one cause-based change. Parallelize independent work, keep state near consumers, split expensive interactive leaves, use existing virtualization/chunking, or defer nonurgent work when the evidence supports it.
5. Repeat the same interaction and verify failure/rollback behavior. A spinner may describe a real wait but does not fix its cause.

Do not add memoization to every component. Do not widen authenticated caches or remove server checks for speed. Do not enable broad route prefetching without checking the existing request-storm history. Treat latest Next.js caching/prefetch skill advice as conditional on installed APIs and measured behavior.

## Diagnose hydration

Capture the warning and identify the mismatched subtree. Compare the server output with the first client render. Check locale/preferences initialized differently, browser-only state, timestamps/random values, invalid HTML nesting, unstable IDs, and conditional structures. Make the first render deterministic and move browser-only reads to the existing post-hydration lifecycle. Validate cold load, reload, and navigation in both languages/themes.

Use `useId()` for per-instance accessibility IDs. Preserve the narrowly justified root handling required by the existing theme provider; do not spread `suppressHydrationWarning` to application content. Disabling SSR or swallowing console output is not a regression fix.

## Browser verification

Use available browser tools or the repository's installed Playwright. Reuse existing tooling before installing a new MCP/CLI. Inspect the rendered result, then interact through visible controls and semantic locators. Wait for meaningful page/application state instead of adding arbitrary sleeps.

| Check | Evidence |
| --- | --- |
| Desktop and mobile | Changed routes at the requested widths; no clipped controls, unintended x-scroll, overlaps, or unreachable actions |
| Theme and language | Light/dark and vi/en; preference persistence after reload; learner content unchanged |
| Keyboard | Tab order, skip link, visible focus, Enter/Space actions, Escape/return focus for overlays, Vietnamese IME |
| Real states | Empty, filtered-empty, pending, error/retry and offline where supported; success reflects actual persistence |
| Critical flows | Auth; find/create/edit set; single/multiple-file import including duplicate/media review; learning; exam submit/results; settings |
| Integrity | Safe test account/data; no active-exam answer leak or search; no cross-account offline leak |
| Runtime quality | Console/hydration exceptions, failed requests, layout-shift attribution, responsiveness samples |

Use dedicated safe accounts and tracked disposable records. Never copy a real user's learning content into reports, snapshots, or third-party tools. If credentials/services are unavailable, verify the public paths and supported failure states, list exactly which live flows remain untested, and preserve the live test gates.

Capture before/after screenshots for the important changed routes with the same viewport, theme, locale, and meaningful data/state. Record artifact paths and inspect images visually. Deterministic visual regressions should cover affected semantic states and representative breakpoints. Freeze irrelevant animation/caret/time in test capture as needed; never hide content/console failures to make snapshots pass. Update goldens only after reviewing intentional changes.

## Quality gates and deployment

Run fresh `npm run typecheck`, `npm run lint`, `npm run test`, and `npm run build`. Run applicable real-browser suites and security checks for touched flows. Record commands, exit codes, counts, failures, and skips. Add focused regression tests for reproduced failures; keep parser/grading/SM-2/security/offline logic under the project's TDD rules.

Review the final diff and document actual results through the coordinator. Keep deployment on the existing authorized environment/workflow. No new credentials, global skill changes, or production data cleanup is implied. Deploy after required gates pass; smoke-test safe navigation/theme/language and permitted read-only paths. Use the existing rollback procedure for a verified critical regression. Report build, live-service, browser, or access limitations explicitly rather than claiming release readiness.
