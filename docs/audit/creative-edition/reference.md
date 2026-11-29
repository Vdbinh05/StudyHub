# Reference inspection and previous design

On November 30, 2026 (Bangkok), headed Chromium 159.0.8154.6 opened the public reference and production site. The desktop session used 1440 × 900. The mobile session used 390 × 844 with touch emulation. Recordings include page load, so early frames can show a theme or font settling. [Reference desktop](evidence/reference-desktop.webm) · [Reference mobile](evidence/reference-mobile.webm) · [Measured animation samples](evidence/reference-observations.json)

| Direct observation | Interaction and timing | Application to StudyHub |
| --- | --- | --- |
| Public hero | The reference sets the desktop display heading at 72px with 72px line height. Its CTA and supporting text sit centrally, with open foreground space around them. The hero-rise keyframes move from 16px below to rest over 500ms, opacity 0 to 1, with 100ms between sampled siblings. | Give the artwork, title and primary action a deliberate reading order. Keep the heading legible during initial rendering. |
| Ambient depth | Background layers translate vertically on a 30s loop and rotate on 20–40s loops, independent of foreground controls. | Use restrained blue depth behind public content and quiet surfaces behind study content. |
| Pointer and press | Desktop CTA hover targets –2px vertical translation and 1.02 scale over 300ms ease-out. Pressing produced a sampled 0.982 scale under the pointer with a 100ms transform transition. Dragging outside and releasing returned control without navigation. | Have press immediately acknowledge intent and allow interruption. Limit hover embellishment to fine pointers. |
| Section rhythm | During scrolling, sibling items rose 12px and faded to full opacity over 200ms ease-out at 60ms intervals. The same stagger appeared on mobile. | Apply coordinated movement within related elements. Essential content and controls should already be available. |
| Desktop navigation and FAQ | Clicking Study opened a two-column menu. Its indicator rotated to 180° over 200ms. Clicking outside dismissed it. Clicking a visible FAQ row expanded the answer in place and rotated its caret. | Preserve origin and focus when a menu opens. Use disclosure feedback tied to the control being operated. |
| Touch navigation | Tapping the menu opened a left drawer with a 500ms horizontal arrival from –100%. A separate overlay faded over 150ms. The dimmer remained on screen while the drawer settled. | Coordinate the backdrop and sheet while preserving immediate keyboard and touch response. |
| Theme and sign-in | Cycling the theme changed the full surface palette. The public sign-in route split the artwork and form, with 300ms, 10px upward fade-in keyframes. | Preserve a recognizable branded frame through sign-in and across light and dark modes. |

The recorded scope covers public landing, menus, FAQ, theme and sign-in. Authenticated reference study, results, private navigation and tab transitions were unavailable. The flashcard turn, directional navigation and book composition in our product are local design decisions. [Reference website](https://studyhub.world)

## Why the previous redesign felt familiar

Production already has a centered two-line hero. Its desk photograph sits below in its own rectangular panel, outside the headline and CTA composition. On the dashboard the blue horizontal banner, adjacent white goal card and repeated white tiles still occupy the same visual positions as the previous iteration. In the earlier mobile video, the question and answer share a white rectangle, central word and small flip button. At rest, only the label and answer text distinguish the two sides. These observations informed the new prototypes. [Previous comparisons](../reference-redesign/comparisons/) · [Previous mobile recording](../reference-redesign/after/flashcard-interactions.webm) · [Current production](https://studyhub.bynh.id.vn)

The current-production captures used the repository's dedicated disposable learner and the same two seeded study sets used for preview. Network, rendering and animation remain visible in the videos. [Landing entrance and scroll](evidence/production-landing.webm) · [Dashboard menu and library navigation](evidence/production-dashboard.webm) · [Mobile navigation, flip and rapid previous/next](evidence/production-study-mobile.webm)

## Implementation mapping

The deployed reference stagger led to a shorter StudyHub sequence. The first title line rises 0.45em over 420ms, its second line follows after 35ms, and the actions begin after 65ms. The relief illustration settles from a 1.045 scale over 950ms while the controls are already usable. The reference CTA's press translates into a 0.975 scale here. The import-format section uses viewport-linked movement where the browser supports it. Each effect respects reduced motion.

The mobile navigation marker tracks the selected destination. On the flashcard desk, the binding and controls remain stationary. The readable face changes immediately and Web Animations turns its surface through ±18° over 300ms. A second flip can begin at the currently painted angle. Next and previous prompts arrive from opposite sides over 205ms. These deck movements were developed for StudyHub's learning flow.

## Browser and performance evidence

The [review gallery](evidence/index.html) contains all 14 priority screens and three synchronized-start pairs of recordings. The desktop pairs use Vietnamese and light mode at 1440 × 900. The public three-way comparison uses English and light mode at the same size. The mobile examples use touch emulation. Two captures of a live learner can differ in their relative time labels or shuffled option order. The questions, sets and exam result come from the same disposable account.

The timing build ran on local port 3090. The final functional matrix ran on 3091 after a settings hydration fix. The lab used Chromium 159.0.8154.6, a 390 × 844 viewport, 4× CPU emulation and local production builds. Interaction medians cover five native DOM clicks through the second animation frame. Navigation medians cover three samples. The baseline and first preview measured choosing an item in an already open select. The final preview exposes those choices directly as radios. Each sample alternated between all sets and multiple choice. The final sampler verified both checked state and URL at the measured frame. A transient stale checked state in an intermediate build was caught by that check and corrected.

| Measure | Local build before | First preview | Final preview |
| --- | ---: | ---: | ---: |
| Flashcard flip, median ms | 29.9 | 25.4 | 31.7 |
| Library filter, median ms | 48.7 | 68 | 38.6 |
| Flashcard LCP, warm ms | 704 | 756 | 672 |
| Library LCP, warm ms | 512 | 224 | 204 |
| Landing LCP, cache disabled ms | 728 | 496 | 520 |
| Landing image transfers, bytes | 127928 | 50130 | 50130 |
| Flashcard decoded scripts, bytes | 1124604 | 1126648 | 1126636 |
| Library decoded scripts, bytes | 1030200 | 1030590 | 1030946 |
| Main-thread tasks over 50ms | 12 | 10 | 3 |
| Largest main-thread task, ms | 299.3 | 289.3 | 89.7 |
| Layout time across trace, ms | 100.9 | 128.6 | 116.3 |
| DrawFrame trace events | 148 | 147 | 111 |
| DroppedFrame trace events | 41 | 59 | 5 |
| Layer tree activation events | 211 | 202 | 148 |

LayerTree emitted zero layer-census updates, so an absolute composited-layer count is unavailable. The frame and main-thread markers include navigation, control opening where applicable, and selection. Requests to live Supabase and host load influence these results. Real-user p75 INP, LCP and CLS remain unmeasured. [Before trace](evidence/baseline-cpu4.trace.json.gz) · [Final trace](evidence/preview-cpu4.trace.json.gz) · [Before samples](evidence/baseline-performance.json) · [First preview](evidence/first-preview-performance.json) · [Final samples](evidence/preview-performance.json)

A focused trace instrumented 12 alternating selections for each implementation on deployed production and local preview. The earlier select-based preview spent more time in script and style recalculation than production. With the final radio controls, the measured selection medians were 1.8ms / 14ms for dispatch, 18.7ms / 1.6ms for style recalculation, 1.4ms / 3.9ms for layout and 43.7ms / 29.1ms to the second frame. The timings overlap. The control and its update path both changed, which limits causal attribution. [Initial filter diagnosis](evidence/first-filter-attribution.json) · [Final attribution](evidence/filter-attribution.json)

All 42 preview route checks loaded at the expected locale and theme with zero horizontal overflow, console errors or page exceptions. The matrix covered 1440px VI/light, 360px VI/light and 390px EN/dark. Seven axe-core scans covering five representative routes returned zero violations for the enabled WCAG A/AA rules. The initial scan identified insufficient text contrast during scroll reveals and control names that obscured their visible labels. Focus return, rapid navigation, keyboard flips and both reduced-motion preferences passed. The final remote preview rendered the landing page, authenticated dashboard and all four native type choices. In two fresh signed-in contexts, selecting light before delivery of the real account profile survived hydration, a 200 save, and reload. The disposable account was then deleted with an exact identity check and a verified 404 lookup. [Matrix and accessibility scans](evidence/preview-matrix.json) · [Keyboard and motion](evidence/preview-keyboard-motion.json) · [Additional learning checks](evidence/learning-cases/report.json) · [Remote landing recording](evidence/remote-preview-landing.webm) · [Remote dashboard](evidence/remote-preview-dashboard.png)
