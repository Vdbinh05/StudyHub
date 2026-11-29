# Reference observation — 2026-11-29

Inspected `https://studyhub.world/` and its public `/auth` route with installed Playwright Chromium 159.0.8154.6 at 1440×1000 and 390×844. Used actual theme, navigation dropdown, sign-in, mobile drawer, FAQ, hover and scroll interactions. Screenshots, a browser video, and measured computed-style/animation evidence are in [reference](reference/). No reference account was created; authenticated learning, flashcards, exams and private screens were not observed.

| Directly observed effect | Trigger and purpose | Measured/visible behavior | StudyHub decision and cost/accessibility implications |
|---|---|---|---|
| Public hero hierarchy | Landing navigation | Two-line centered title, Lato 72px/72px desktop; 36px/45px mobile; one prominent CTA | Borrow clear composition and type hierarchy; preserve local fonts/logo/Blue-Navy. Keep learning headings proportional and readable. |
| Ambient background | Landing render | Low-contrast diagonal capsule shapes plus radial lighting; computed continuous transforms at 20–40 seconds | Adapt to restrained brand-derived atmosphere on public pages only. Do not replicate expensive full-screen blur/mix layers or pointer-following cursor. Stop decorative motion for reduced motion and touch contexts. |
| Control press/hover feedback | Pointer hover/press | Most buttons use 150–200ms transitions; some press scales to0.98; CTA has a lit edge and gradient | Adapt transform feedback with immediate state changes and small displacement. Focus must be equally visible; no hover-only access. |
| Broad navigation dropdown | Click Study in desktop navigation | Two-column floating menu on contained elevated surface; current trigger has filled selected treatment | Borrow grouping, surface hierarchy and active affordance. Use installed Radix focus/Escape behavior and short entrance, not reference content or assets. |
| Navigation entrance | Initial render |300ms ease-out (`cubic-bezier(0,0,0.2,1)`) opacity/vertical movement | Confine optional short entrance to public atmosphere. Never delay app content or intercept interaction. |
| Scroll reveal | Scrolling public sections | Some content starts opacity0 and fades over1200ms; first full-page capture leaves below-fold sections unrevealed until scrolling | Borrow progressive visual emphasis only where useful. Do not borrow long hidden-content waits; essential material is visible immediately. |
| Authentication composition | Click Sign In | Public `/auth` has broad branded left panel and right form; form appears through300ms opacity/10px translation | Adapt distinct branded frame and focused form while keeping existing auth behavior. No copied slogan, AI claims, or proprietary illustrations. |
| Theme cycle | Click theme button | Dark→light updates entire surface palette; header/CTA identity remains consistent | Preserve StudyHub’s own paired tokens and preference persistence. Contrast requires testing in both themes. |
| FAQ disclosure | Click question | Answer expands within its existing row | Reuse existing semantic disclosure where needed; no new feature implied. |
| Mobile navigation |390px rendering and Open menu | Compact header, bottom navigation, overlay left drawer | Borrow reachable controls and contained mobile navigation. Existing StudyHub destinations and safe-area/focus behavior stay authoritative. |

The observed reference has violet branding, AI features and Pro marketing. None is a design or runtime dependency for StudyHub. All transferred ideas are proposals adapted to local requirements; they are not claims about reference implementation quality or performance.

Reference screenshots were captured after finite animations settle, while continuous atmosphere remains active. Recording includes real loading/transitions and therefore contains intermediate frames. This is browser emulation, not physical-device testing or a usability study.
