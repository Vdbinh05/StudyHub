---
name: studyhub-design-engineering
description: Improve StudyHub interfaces, user journeys, accessibility, responsive behavior, and frontend performance while preserving the existing learning platform and brand. Use for StudyHub UI implementation or browser review; not standalone backend changes or unrelated websites.
---

# StudyHub design engineering

Treat StudyHub as a working study desk: learners should find their material, start studying, understand feedback, and recover from interruptions with little effort. Preserve the existing logo, Vietnamese-first interface, and Blue/Navy identity.

## Brand, reference and motion direction

The original primary Blue `#3458db` and Navy `#1d2f7a` anchor the identity. Read live tokens rather than replacing them with a reference site's palette. Use cool Slate/white or dark Slate reading surfaces, brand actions/selection, and neutral secondary controls. Logo accents are not a requirement to decorate every mode differently. Use success/error/warning only for genuine outcomes or status, paired with an icon or text.

For reference-driven redesign, inspect the rendered site and real interactions on desktop/mobile; label directly observed effects separately from proposals. Borrow hierarchy, depth and interaction craft, never proprietary assets, copy, palette, AI features or monetization. Existing browser evidence is linked in [reference-redesign](../../../docs/audit/reference-redesign/REPORT.md).

Motion follows intent: update state immediately, keep repeated input interruptible, and never lock navigation behind an animation or a waiting exit. Shared tokens cover press 80ms, controls 140–180ms, overlays 220ms and flashcards 280ms. Use transform/opacity for motion, CSS where sufficient, and both OS and account reduced-motion preferences. Public atmosphere may be expressive; learning keeps content dominant and exams remain quiet. Verify actual rendering under CPU throttling; transform/opacity alone do not prove performance.

A substantial redesign must change task hierarchy and composition where needed. Radius, padding, shadows, token swaps or screenshot counts alone do not demonstrate improved UX. Inspect equivalent before/after screens and rapid interactions; refine the important weaknesses before release.

## Establish the contract

Read the repository's `AGENTS.md` and required engineering docs first. This skill supplements them. Inspect the working tree and preserve unrelated changes. Read the installed Next.js guides before changing framework behavior; upstream canary examples may require APIs this project does not have.

Keep deterministic grading, stable option UUIDs, confidence-neutral exam scores, immutable snapshots, exam search restrictions, account-partitioned offline storage, and auth/RLS boundaries intact. Never add runtime AI, payments, fake content, artificial waits, or nonfunctional controls. Translate interface strings through the existing `vi`/`en` dictionaries; never translate learner content.

## Work from evidence

1. Identify the complete learner task and affected routes. Inventory existing components, tokens, data dependencies, and applicable loading, empty, error, offline, and success states.
2. Run the app and capture the current rendered state before editing. For performance work use a production build and record the URL, commit, browser, viewport, cache state, CPU/network conditions, and sample count.
3. Rank concrete findings by task impact and risk. Fix correctness and data safety first, then usability/accessibility, performance, brand consistency, and visual details.
4. State a short design direction and implementation sequence. Use the established brand and this brief to resolve routine decisions; do not restart brand discovery for every component.
5. Implement focused changes, interact with the result in a real browser, and rerun equivalent checks. Report untested paths and unavailable dependencies explicitly.

When specialists are requested or authorized, give independent analysis to focused roles and assign exclusive edit paths. Reconcile their recommendations through one lead. Do not activate every external skill or allow overlapping writes.

## Choose the relevant reference

| Responsibility | Read when needed | Required result |
| --- | --- | --- |
| Anti-slop audit, hierarchy, identity | [Design system](references/design-system.md) | A specific task becomes easier to see or complete; useful affordances remain |
| Navigation, components, mobile, copy, accessibility | [Design system](references/design-system.md) | Existing primitives and tokens express all applicable states |
| Interaction latency, hydration, bundle size | [Performance and QA](references/performance-and-qa.md) | A reproduced cause, measured change, and regression check |
| Browser QA, visual regression, release | [Performance and QA](references/performance-and-qa.md) | Real interactions, comparison screenshots, fresh gate results |
| Attribution, upstream compatibility, skill selection | [Source manifest](../../../docs/design-engineering-sources.md) | Use only inspected, applicable principles; no unreviewed installers |

## The quality floor

- Make the primary learning action obvious. Group related information with alignment, type, and spacing before adding another container, icon, badge, or border.
- Keep headings proportional to the application. Dense navigation and readable learning content serve different needs; neither should resemble a promotional hero.
- Use existing semantic CSS tokens and UI primitives. One component should own repeated control styling and interaction behavior.
- Give clicks immediate feedback without waiting for a network round trip. Preserve honest pending/error states and rollback where the current behavior supports optimistic updates.
- Keep controls keyboard accessible, names explicit, focus visible, touch targets comfortable, and long Vietnamese/English labels wrap-safe.
- Animate only meaningful continuity or feedback. Preserve OS and account reduced-motion preferences; repeated study actions must stay fast.
- Diagnose hydration mismatches at their source. Do not hide application bugs with warning suppression, SSR removal, blanket memoization, or wider caches.

## Finish with proof

Run the repository's `typecheck`, `lint`, `test`, and production `build` gates. Verify changed flows in both languages and themes, keyboard navigation, and representative mobile/desktop sizes. Add meaningful regression coverage for reproduced bugs; keep deterministic core tests mandatory.

Review the diff for functional loss, untranslated strings, secret exposure, unrelated changes, and unnecessary dependencies. Update `docs/PROGRESS.md` through the coordinator/doc owner. Deploy through the existing authorized workflow only after gates pass, then smoke-test safe production interactions. A skipped test or unavailable live service is a limitation, never a pass.

Keep the final handoff concise: changes, actual command results, screenshot/artifact paths, comparable measurements, unresolved issues, and deployment status. Stop polishing once the task's acceptance criteria are met.
