# Cyanotype Atlas · owner preview

The owner-approved design is live at [StudyHub](https://studyhub.bynh.id.vn). Source commit `a7cdbb2` contains the design and flashcard refinements. Production deployment `dpl_DvPCa7kksF2JYokaZDAK4BCkHgf2` reached READY and was verified through the custom domain. The earlier [Vercel preview](https://studyhub-8npdaq3w3-binhs-projects-438b34e8.vercel.app) remains available for comparison.

## Direction

Two interactive studies covered landing, dashboard and flashcards. Cyanotype Atlas pairs an original blue paper-relief illustration with the existing Spectral typeface and a ruled reading surface. Index Room used a light modular grid and a geometric stamp. Atlas gave the landing page a recognizable subject and gave progress a consistent location beside the learning material. Both use the original StudyHub logo. [Desktop and mobile studies](directions/README.md)

Headed Chromium showed a 500 ms upward hero entrance with staggered siblings, a contained desktop menu, a separately animated mobile drawer and overlay, and quick button compression on studyhub.world. StudyHub adapts that sequencing for its heading, cover and controls. The hinged flashcard and its directional navigation were developed for StudyHub. Only public areas of the reference were accessible. [Reference inventory and production diagnosis](reference.md)

## What to try

| Surface | Interaction |
| --- | --- |
| Landing and authentication | Watch the illustrated cover settle as the headline and actions arrive. Scroll to the mode index and open an entry. The mobile composition puts the landscape below the introduction. Sign-in pairs a cropped plate with the form. |
| Dashboard, library and study set | Open a saved session from the dashboard folio. Scan the folder index and type-specific shelf marks, filter the catalogue, then launch a mode from the set’s title page. |
| Flashcards | Press Space to turn the page, then use the arrow keys or swipe across a card. The counter and question update immediately. The folio keeps one readable face and preserves focused controls. Long text grows with the page. |
| Practice, adaptive learning, exams and results | Open a practice cover, follow the adaptive question-stage indicator, and compare the quiet exam margin with the score plate after submission. |
| Editor, import, statistics and settings | Use the ruled question list and filter column. On desktop the import steps stay beside the working area. Statistics lead with accuracy and its denominator. Use arrow keys on the three theme previews in Settings. |
| Mobile navigation | Move between tabs to follow the active marker. Open Personal, navigate its index, and return focus to the trigger with Escape. |

Motion uses CSS and a cancellable Web Animations API turn. The project already contains Motion for existing interactions. No new runtime dependency, external asset request, model call or database migration was introduced.

## Visual review

[Open the gallery of fourteen paired screens and three side-by-side films](evidence/index.html).

On the hosted preview, a signed-in reviewer opened the dashboard and filtered the library. Two fresh browser sessions selected Light while the account preferences were loading. Both kept the selection after loading, saved it to the account, and showed Light after a reload. The disposable review account was removed and a subsequent lookup returned 404. [Remote landing recording](evidence/remote-preview-landing.webm) · [Remote dashboard](evidence/remote-preview-dashboard.png) · [Remote browser checks](evidence/remote-preview.json) · [Fixture cleanup](evidence/cleanup.json)

Local captures used the same disposable study sets as the production captures. [Production landing](evidence/production-landing.webm) · [Preview landing](evidence/preview-landing.webm) · [Production dashboard and navigation](evidence/production-dashboard.webm) · [Preview dashboard and navigation](evidence/preview-dashboard.webm) · [Production mobile study](evidence/production-study-mobile.webm) · [Preview mobile study](evidence/preview-study-mobile.webm)

The final visual pass moved the featured count away from a bright mountain, gave the mobile sign-in link a contrast surface and rebuilt the Personal sheet with a navy title area and ruled links. The public hero serves a 36,808-byte image on smaller screens. Responsive testing used emulated viewports. The owner approved production deployment on November 30.

## Performance

Chromium 159, 390 × 844 emulation, same disposable sets. Interaction medians cover five native DOM clicks at 4× CPU from click to the second animation frame. Loading medians cover three navigations. These are lab measurements; field Core Web Vitals remain unmeasured.

| Measurement | Previous local production build | First redesigned filter | Final design |
| --- | ---: | ---: | ---: |
| Flashcard flip | 29.9 ms | 25.4 ms | 31.7 ms |
| Library filter | 48.7 ms | 68.0 ms | 38.6 ms |
| Warm library LCP | 512 ms | 224 ms | 204 ms |
| Warm flashcard LCP | 704 ms | 756 ms | 672 ms |
| Cold landing LCP | 728 ms | 496 ms | 520 ms |
| Trace main-thread tasks over 50 ms | 12 | 10 | 3 |
| Trace dropped-frame markers | 41 | 59 | 5 |
| Trace layout time | 100.9 ms | 128.6 ms | 116.3 ms |

Earlier reported 4× medians were 33.0 ms for flipping and 41.6 ms for filtering. The initial redesigned dropdown was slower in the matched test. The final library exposes four set types directly. All five measured selections changed the checked state and the URL by the second frame. A separate twelve-click follow-up measured 43.65 → 29.15 ms, including 18.68 → 1.62 ms in style recalculation. The original interaction required opening the menu before selecting. Frame markers cover the full trace and the layout total remains higher than baseline. [Original samples](evidence/baseline-performance.json) · [First redesign](evidence/first-preview-performance.json) · [Final samples](evidence/preview-performance.json) · [Filter follow-up](evidence/filter-attribution.json) · [Landing samples](evidence/preview-landing-layers.json)

## Browser and accessibility checks

The final route matrix covered fourteen screens at 1440 px in Vietnamese/light, 390 px in English/dark, and 360 px in Vietnamese/light. All 42 matched the expected language and theme and fit the viewport. Seven automated accessibility scans passed after fixing contrast in an offscreen reveal and accessible names for search and the mode picker. Keyboard checks covered selection, focus return and rapid navigation. Long flashcards retained one readable face from 320 to 1440 px. A timed account response reproduced an early theme edit being overwritten. The corrected preference flow preserved the selected swatch and saved it across a refresh. [Matrix](evidence/preview-matrix.json) · [Keyboard and reduced motion](evidence/preview-keyboard-motion.json) · [Long flashcard checks](evidence/learning-cases/report.json)

## Workspace and release

Local checkpoint `a08d989407bf86984a01e3d6eeda99bdc9f16df0` retains the pre-existing tracked and nonignored untracked workspace. The checkpoint uses a separate Git index. Preview deployment `dpl_2kpAwMtKdrwRhCaNdmadMdCC8m8q` uses the linked Vercel project. The owner explicitly approved committing and deploying the refined design on November 30, 2026.

## Final verification

| Check | Result |
| --- | --- |
| `npm run typecheck` and `npm run lint` | Both exited 0. |
| `npm run build` on Vercel | 67 of 67 pages generated. Deployment reached `READY` as a preview. |
| Vitest with `--no-file-parallelism` and `LIVE_API_BASE_URL` set | 80 files passed, 640 of 640 tests passed in 252.30 seconds. This includes the HTTP security check. |
| Live browser journeys | 24 of 24 passed. Covered authenticated study, all twelve exam types, grading, imports, export, offline and account isolation. Both disposable test accounts were deleted. |
| Additional Playwright cases | 12 of 12 passed in 2.4 minutes. Covered editing and drafts, import retry, URL and filter state, theme hydration, focus return, reduced motion and rapid card navigation. |

The release checks above are recorded in the approval run. Earlier run outputs are retained for comparison. [Final exit codes](verification/approval-gates.json) · [Critical browser cases](verification/approval-browser/critical-flow-results.json)

## Flashcard motion refinement · November 30

Owner feedback identified an automatic blue Good button and abrupt motion. Revealing the answer previously changed Good to the primary button variant even before a recall rating was chosen. All four ratings now share the same resting appearance on both faces. Choosing a rating still saves the learning result and moves to the next card.

The turn now eases from a tilted page to rest in one movement. Repeated turns resume from the currently painted angle and opacity. Directional question movement uses a slower deceleration. Shared buttons ease background, text and border colors over 180 ms. Pressing uses an 80 ms transform while preserving the color transition timing.

The new regression case failed against the earlier build, observing two rating background colors after revealing an answer. The corrected build passed five browser cases, including intermediate painted hover colors, rapid turns, keyboard focus, mobile English/dark, Vietnamese/light and both reduced-motion preferences. Fresh typecheck, lint and build exited 0. Vitest passed 639 cases in 80 files, with the optional live HTTP case skipped in this run. The earlier approval run enabled and passed that case.

Deployment `dpl_GByfDzEEKzUZg4DTZdbV6r5XAR5x` reached READY as a preview. A signed-in remote browser verified neutral ratings and rapid navigation without page errors. Its disposable account was removed. [Motion recording](evidence/motion-refinement/hover-and-flip.mp4) · [Desktop](evidence/motion-refinement/desktop.png) · [English dark mobile](evidence/motion-refinement/mobile-dark-en.png) · [Remote checks](evidence/motion-refinement/remote.json)

## Production release · November 30

After explicit approval, source commit `a7cdbb2` was deployed with the existing Vercel production workflow. The custom domain resolved to READY production deployment `dpl_DvPCa7kksF2JYokaZDAK4BCkHgf2`. Fresh pre-release typecheck, lint and build exited 0. Vitest passed 639 cases in 80 files in 230.85 seconds, with one optional live HTTP case skipped.

Production Chromium verified twelve route, viewport, language and theme combinations across dashboard, library, set, flashcards, settings and statistics. All fit their viewports and retained the expected language and theme. Revealing a flashcard left all four recall choices neutral. Four rapid next-card commands reached the expected question. Page errors were empty, health returned 200, and the worker retained `no-cache, no-store, must-revalidate`. The disposable account was removed after verification. [Production checks](production/smoke.json) · [Live landing capture](production/landing.png) · [Live flashcard capture](production/flashcards.png)
