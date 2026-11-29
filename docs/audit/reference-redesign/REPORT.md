# StudyHub reference-driven product redesign

Implemented 2026-11-29–30 from the supplied master brief, on top of the existing uncommitted product work. No existing edits were reset. Original logo, primary Blue `#3458db`, Navy `#1d2f7a`, deterministic learning, data/API contracts and prior import/draft fixes are preserved. No dependency, database migration, backend/auth boundary or service-worker change was introduced.

## Design and interaction

The application now uses cool Slate reading surfaces, neutral navigation and secondary controls, brand-selected states, clearer sans-serif hierarchy and deliberate Blue/Navy depth. Authenticated screens received the primary attention: dashboard material covers, a library cover grid, set study launchpad, a larger focused flashcard stage, quieter confidence/recall controls, editor/import hierarchy and cohesive settings/statistics. Landing and authentication carry the same identity. Decorative category rainbows, repeated badges and competing containers were reduced; real grading/error/warning semantics remain recognizable through text/icons.

Flashcards mount one readable face, with an interruptible 280ms shallow flip and immediate state updates. The native flip button retains focus. Recall ratings share one neutral rail; deck settings remain reachable in a labeled disclosure. Media, audio, hints, explanations, swapping, shuffling, shortcuts, notes, editing, progress and persistence remain supported. Write/Spell no longer wait for exit animations. Shared press, menu, dialog, sheet and tab feedback honors both account and OS reduced motion, with no animation-driven navigation lock.

Real browser inspection of [studyhub.world](https://studyhub.world) observed centered public type hierarchy, contained menus, ambient depth, 150–200ms control feedback, theme continuity and responsive navigation. Its palette, assets, AI features and Pro marketing were not adopted. Its authenticated learning product was not accessible without an account and was not claimed as observed. Details: [reference inventory](REFERENCE.md).

## Rendered evidence

Equivalent routes, study content, viewports, themes and languages were captured before and after, then inspected side by side. These are actual screenshots, not mockups:

- [Dashboard](comparisons/dashboard.png) · [Library](comparisons/library.png) · [Flashcards mobile](comparisons/flashcards.png) · [Landing](comparisons/landing.png).
- [Short mobile interaction recording](after/flashcard-interactions.webm).
- [Browser checks and limitations](QA.md) · [Responsive matrix](after/responsive-matrix.json).

The layout checks covered 320/360/375/390/430/768/1024/1440px, vi/en and light/dark, with no observed overflow, overlapping header controls, wrong locale/theme or console/page exceptions. These are emulated layouts, not physical-device tests or a WCAG certification. Review found and fixed a 320px header overlap, public theme-menu keyboard focus and swapped-card face labels. Keyboard focus, rapid repeated flips/navigation and both reduced-motion preferences were exercised.

## Performance and verification

Fresh local production-build Chromium lab, 390×844, same disposable data, warm cache, five samples per interaction. Native DOM click → second animation-frame opportunity is a controlled render measurement, not hardware latency or field INP.

| Measured median | Before | After |
| --- | ---: | ---: |
| Flashcard flip, CPU 1× | 31.4ms | 30.7ms |
| Flashcard flip, CPU 4× | 33.0ms | 33.0ms |
| Library filter, CPU 1× | 28.5ms | 26.3ms |
| Library filter, CPU 4× | 49.0ms | 41.6ms |
| Library LCP / CLS | 376ms / 0.0562 | 132ms / 0.0417 |
| Flashcard LCP / CLS | 400ms / 0 | 436ms / 0 |
| Library decoded JavaScript | 1,030,259B | 1,030,200B |
| Flashcards decoded JavaScript | 1,127,408B | 1,124,604B |

Interaction response stayed stable or improved in this lab; this is not a universal speedup claim. Flashcard LCP increased 36ms. CPU 4× traces still include loading/select-opening long tasks: 7→9 tasks over 50ms, maximum 141.0→156.8ms across the full trace, while layout work fell 117.1→81.7ms. This does not establish a hardware input queue or field CWV. Additional mobile CPU 4×/150ms latency/1.6Mbps checks verified actual flips and rapid navigation without errors or overflow. [Measured comparison](performance-comparison.json), [throttled check](after/throttled-mobile.json). Real-user p75 INP/LCP/CLS remain unmeasured.

Actual production-network observations use three sequential samples per route/viewport, the same disposable data and warm browser cache. They are lab observations, not field percentiles or a universal speedup:

| Production LCP median | Before | After |
| --- | ---: | ---: |
| Library, 390px | 516ms | 428ms |
| Flashcards, 390px | 748ms | 832ms |
| Landing, 390px | 228ms | 420ms |
| Library, 1440px | 380ms | 780ms |
| Flashcards, 1440px | 564ms | 700ms |
| Landing, 1440px | 272ms | 252ms |

Loading medians are mixed. Network/server timing varied; for example phone landing TTFB rose about 192→320ms. Library CLS improved 0.0562→0.0417 on mobile and 0.0233→0.0183 on desktop; flashcards stayed zero. Production decoded JavaScript stayed essentially unchanged or decreased. Initial measurements are retained rather than replaced by follow-up runs. [Before](production-before/performance-report.json) · [After](production-after/performance-report.json).

A [desktop-library follow-up](production-after/lcp-attribution.json) attributed the new LCP to a real set-description paragraph rendered from API data: samples 788/1200/608ms, with TTFB 315–417ms and sets API 220–303ms. The old LCP element was not captured. A contribution from the changed composition and network/data timing is therefore an inference; a causally equivalent loading speedup is not established.

Fresh quality gates:

- `npm run typecheck`: exit 0.
- `npm run lint`: exit 0, no errors or warnings.
- `npm run test`: exit 0; 80 files, 639 passed and one optional HTTP security test skipped because its URL was unset. That HTTP security case was then explicitly executed with `LIVE_API_BASE_URL=http://localhost:3053`: exit 0, one passed (the other ten tests were excluded by the name filter and had already passed in the full run).
- `npm run build`: exit 0; Next.js 16.4.6, 67 generated static pages.
- [35 distinct browser cases passed](browser-verification.json): core authenticated journeys and batch imports, public/security/responsive checks, all six V3 full-stack scenarios, eight authoring/import/draft/filter workflows and three focused motion/focus cases. Results are aggregated across runs, not represented as one command. Earlier failed runs are retained under `runs/`; obsolete headline/disclosure selectors were updated to the intentionally redesigned interface and rerun. No unresolved functional failure remains.
- Independent read-only reviews found no remaining actionable regression. Credential scan of audit text/gzipped traces and client static output found no copied server secret, shared QA password or auth-cookie values. The master skill validator passed.

The full suite retains an inherited non-failing Vite config-loader advisory. Existing semantic controls, stable option IDs, confidence-neutral grading, exam search restrictions, immutable snapshots and account-scoped offline behavior were preserved; real negative security/12-type/offline workflows were executed against the local production app with live Supabase and disposable accounts. No production learner data was used as test material.

## Skill and release

Updated [master skill](../../../.agents/skills/studyhub-design-engineering/SKILL.md), its design-system reference and [project design system](../../DESIGN_SYSTEM.md) with brand-derived color hierarchy, composition standards, motion tokens, immediate input, paired evidence and honest performance claims. Reused the existing inspected source manifest; did not repeat the 44-repository research or install upstream tooling.

Published through the existing Vercel CLI workflow: production `dpl_51uvbmYADZRvFHDHo68eZEvTGucw`, [deployment](https://studyhub-6soquwncb-binhs-projects-438b34e8.vercel.app), [Vercel build](https://vercel.com/binhs-projects-438b34e8/studyhub/51uvbmYADZRvFHDHo68eZEvTGucw). The custom alias [studyhub.bynh.id.vn](https://studyhub.bynh.id.vn) resolves to this exact READY deployment; new rendered content was verified. Health and service-worker endpoints return 200, the worker retains no-store headers, and HSTS is present.

[Production smoke](production-after/smoke-report.json) passed 48 route/viewport/theme/language checks and five interaction groups, including actual new content, rapid flips/navigation, dropdown/sheet focus and preference persistence through refresh, with zero observed console/page errors or failed API responses. The previous production `dpl_FWxR1UjWjueHEzPoBah8hoVcHfMF` remains the rollback anchor. [Shared fixture cleanup](cleanup.json) verified the exact account/marker, deleted only that disposable account, confirmed a subsequent 404 lookup and removed local credential files. Production learner data/configuration remain untouched. Workspace changes remain uncommitted.
