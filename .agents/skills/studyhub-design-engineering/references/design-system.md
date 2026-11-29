# StudyHub interface decisions

Use this reference for visual, component, navigation, mobile, accessibility, and copy work. `src/app/globals.css`, the existing primitives, and current product behavior are the implementation authority. Older color/navigation tables in project docs may describe earlier releases; inspect current code before applying them.

## Identity and tokens

StudyHub's existing mark uses Blue/Navy with restrained Gold, Lavender, and Mint accents. Preserve the logo and primary Blue `#3458db` / Navy `#1d2f7a`. The workspace uses cool Slate/white and dark Slate surfaces. Keep logo accents within the mark or a justified detail; learning modes, metadata, icons and controls do not each need a different decorative hue. Read current values from `src/app/globals.css` and `docs/DESIGN_SYSTEM.md`; never duplicate palette values into components.

| Role | Existing token family | Use |
| --- | --- | --- |
| Canvas and content | `background`, `foreground`, `card` | Quiet structure and readable material |
| Primary interaction | `primary`, `primary-hover`, `primary-subtle` | Current destination, primary action, selection |
| Secondary information | `muted`, `muted-foreground`, `border` | Metadata and grouping; preserve contrast |
| Real outcomes | `success`, `destructive`, `warning` and subtle variants | Grading, errors, warnings; always pair meaning with text/icon |
| Brand accents | `brand-*` | A restrained existing brand detail, never a second competing action system |
| Input and focus | `input`, `ring` | Distinguishable controls and immediate keyboard focus |

Maintain corresponding light/dark pairings. Check the colors actually painted, including opacity and underlying surfaces. Normal text needs 4.5:1 contrast; large text and meaningful control boundaries need 3:1 where WCAG applies. Decorative dividers need not be darkened into control outlines.

Keep the existing Inter stack and Vietnamese coverage. Application headings use the sans-serif face with purposeful weight and tighter tracking; a public display face must have a clear purpose. Use page titles about 28–34px, section titles 18–24px, reading stems 17–20px, body/answers 15–16px, controls 14px and metadata 12px. A focused short flashcard prompt may be larger; long content must remain scrollable and readable. Ensure diacritics have enough line height (body about 1.55–1.6) and never clip. Mobile inputs should render at least 16px to avoid input zoom. Use tabular figures for changing timers, scores, and counters.

Use the established 4px spacing grid: 4/8/12 within controls, 12/16/24 within groups, 24/32 between groups. Follow the shared radius scale (`--radius` and derived utilities); small controls should not inherit oversized panel radii. Prefer alignment and restrained surface differences to stacked borders and shadows. Reserve elevation for layers such as dialogs and popovers.

## Remove noise without removing capability

Judge each decoration by whether it conveys information, supports orientation, or expresses the established brand. Remove repeated greeting/eyebrow text, redundant instructional paragraphs, decorative icon tiles, unnecessary status pills, duplicate CTAs, and card-in-card wrappers when they dilute the task. Preserve real status, count, selected state, progress, and disclosure affordances.

Keep the application information dense enough for work. Use lists, separators, and headings for collections where identical cards add no useful boundary. A study prompt, editable item, or separate actionable object may still deserve a card. Avoid redesigning all layouts just to vary their shapes.

Prioritize these existing journeys when in scope:

| Journey | Design question |
| --- | --- |
| Authentication | Are labels, errors, password controls, next step, and theme/language choices clear? |
| Dashboard/library/folders | Can a learner resume or find a set without decoding duplicated navigation? |
| Creation/editing | Can they see the content and save status, retain input, and understand invalid fields? |
| Import | Can they select supported files, review real parsing/duplicate/media issues, fix them, and commit safely? |
| Learning/exams | Does the question lead, can choices be operated by keyboard/touch, and is progress/submission clear? |
| Results/review | Can they find mistakes and next study actions without competing metrics? |
| Settings/offline | Does each preference persist and each sync/download state describe actual work? |

## Component contracts

Use native semantics and the installed `src/components/ui/*` primitives before custom controls. Retain Radix focus handling for dialogs, menus, and sheets. Use `Button` variants and `cn()` rather than repeating competing utility stacks. Navigation uses links; state changes use buttons. Lucide is the existing icon system; hide decorative icons from assistive technology and name icon-only controls.

Design default, hover, pressed, focus, disabled, and pending states as applicable. Data surfaces need real loading, first-use empty, filtered-empty, error/retry, and offline/stale states when supported. A filtered-empty state should let the learner clear filters; an empty library should offer creation/import. Do not replace real data with examples to fill the screen.

Forms keep visible labels, appropriate autocomplete/input mode, field-associated error descriptions, and the user's input on failure. Focus the invalid field or a useful error summary after a failed submit. Keep Vietnamese IME composition guards on Enter shortcuts. Confirm destructive actions using the existing pattern; do not add confirmations to routine reversible work.

Disclosure should reduce distraction without hiding the next necessary step. Keep advanced options reachable and labeled. Mobile sheets/dialogs need a visible close control, contained scrolling, a reachable primary action, Escape support, and focus restoration.

## Mobile and accessibility

Test 320, 360, 375, 390, 430, 768, 1024, and 1440px where the changed layout is relevant. Use `min-width: 0`, `minmax(0, 1fr)`, wrapping action groups, and responsive images to fix overflow at its cause. Do not globally clip overflow to hide a defect. Avoid hover-only actions and duplicate mobile/desktop controls in the accessibility tree.

Keep 44px touch hit areas and sufficient separation without overlapping targets. Respect safe-area insets and fixed navigation when sizing bottom padding. Keep focused controls visible above sticky bars and mobile keyboards. Learning modes retain their focus layout and exam guard; do not reintroduce global chrome into active exams.

Use one main landmark, meaningful heading order, a working skip link, visible focus, and clear selection semantics. Pair success/error colors with labels or icons. Announce useful asynchronous outcomes rather than every timer tick. Test reduced motion, 200% zoom, long titles, and keyboard-only operation. Automated accessibility checks supplement manual checks; neither a score nor a screenshot proves WCAG conformance.

## Copy and motion

Write natural, short Vietnamese first and equivalent English UI strings. Prefer an action plus object: `Lưu thay đổi` / `Save changes`. Errors should identify the failed action and a real recovery route. Show implementation details only where they help the learner decide. Keep user-authored content untouched and avoid invented benefits, numbers, or claims.

Feedback appears immediately; no artificial delay, discrete-click debounce, animation locks or waiting page exits. Prefer CSS for simple interactions and existing motion/react when it adds continuity. Shared tokens: press 80ms, fast 140ms, base 180ms, overlay 220ms, flip 280ms, with `--ease-out`. Animate only `transform` and `opacity`; avoid expensive continuously animated blur and blanket will-change. Public entrances may run 250–450ms when they do not delay LCP or controls; avoid page-wide stagger in the app. Honor both `prefers-reduced-motion` and `user_preferences.reduced_motion`. Hover refinements are optional on touch; rapid flips/navigation must update immediately, without mirrored or hidden duplicate text becoming accessible. Use repeated lab samples/traces to verify rendering cost.
