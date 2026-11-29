# StudyHub reference-driven redesign implementation plan

**Goal:** Make the working learning application visibly more cohesive, fluid and distinctive while preserving its Blue/Navy identity, real data and deterministic behavior.

**Architecture:** Preserve Next.js 16 App Router, existing query/API contracts, security boundaries and lazy subsystem imports. Evolve presentation through existing primitives, CSS tokens and colocated styles. No runtime dependency or database migration.

**Spec:** User-supplied StudyHub Master Goal, 2026-11-29. Its instruction to begin implementation and deploy supplies execution authorization; use the existing workspace because it contains the current unreleased work. Preserve all inherited edits.

## Design decision

Use a cool Slate/white workspace, original Blue `#3458db` and Navy `#1d2f7a`, clear sans-serif application typography, restrained blue depth and neutral secondary controls. Keep semantic colors for actual outcomes. Reworking composition and hierarchy is required; token-only restyling cannot satisfy this brief. Reference effects are adopted only after rendered browser observation; its palette and assets are excluded.

## Ownership and tasks

- [x] QA specialist: real reference browser inspection; frozen production-build baseline, equivalent real disposable data, screenshots, recordings, repeated lab samples and traces. Own new reference-redesign tests/support files and audit evidence only.
- [x] Coordinator: foundation tokens, shell/navigation, dashboard/statistics, shared control/overlay motion, design skill updates and documentation. Preserve instant filters, draft protection, upload worker, data/auth and exam restrictions.
- [x] Learning specialist: flashcard composition, interruptible flip/navigation, neutral learning controls, practice/exam/result continuity. Own learning and exam components only.
- [x] Frontend specialist: library/material workspace, set launchpad, landing/auth, editor/import hierarchy. Own assigned library/auth/editor/import components only.
- [x] Inspect rendered results, refine meaningful weaknesses, verify light/dark, vi/en, 320–1440px, keyboard and both reduced-motion preferences. Test rapid repeated input without animation locks.
- [x] Run typecheck, lint, complete Vitest suite and production build. Run applicable real-browser critical workflows and security regression checks. Review inherited plus new deployment contents.
- [x] Deploy via linked Vercel workflow after checks pass. Verify served release and production smoke tests; retain previous deployment for rollback without database changes.

## Evidence and acceptance

Compare equivalent routes, data, themes, language and viewport. Report lab samples separately from field CWV (field INP unavailable until measured). Inspect screenshots and recordings rather than counting artifacts as proof. Preserve functional controls and do not fabricate product content, stats or performance. Final report links representative evidence, exact checks, limitations, skill updates and verified production URL.
