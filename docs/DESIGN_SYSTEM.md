# StudyHub V1.0 — Design System & Accessibility Specification

> **Aesthetic Direction:** A focused learning workspace. Original StudyHub Blue/Navy anchors cool Slate surfaces, clear sans-serif hierarchy, distinct material covers and a quiet content-first study player. Reference craftsmanship informs depth and interaction; its identity is not copied.
> **Anti-Patterns (STRICTLY FORBIDDEN):** Neon glows, loud multi-stop background gradients, glassmorphism blur abuse over text, decorative AI sparkles, emoji characters used as UI icons (always use `lucide-react`).

---

## 1. Color System & CSS Variables (Light & Dark Mode)

Defined in `src/app/globals.css` and switched via `next-themes` (`class="dark"` on `<html>`). The logo-derived Blue/Navy palette and cool reading surfaces below were synchronized on 2026-11-29. Text/surface pairings must meet **WCAG 2.2 AA** contrast (`>= 4.5:1` for normal text, `>= 3:1` for large text and meaningful UI boundaries). Decorative dividers are distinct from control outlines. Neutral controls and brand-selected states replace arbitrary decorative mode/category colors. Semantic colors remain reserved for genuine outcomes/status.

### 1.1 Semantic Palette Tokens

| Token | Role | Light Mode (Hex / Slate-Indigo) | Dark Mode (Hex / Slate-Indigo) |
| --- | --- | --- | --- |
| `--background` | Page canvas | `#F5F7FB` | `#0E1522` |
| `--sidebar` | Navigation surface | `#FFFFFF` | `#121C2C` |
| `--card` | Content panel | `#FFFFFF` | `#172131` |
| `--muted` / `--secondary` | Secondary container / hover | `#EDF1F7` | `#222F42` |
| `--foreground` | Primary ink | `#192840` | `#EDF2FA` |
| `--muted-foreground` | Secondary metadata ink | `#526176` | `#A6B5CA` |
| `--border` | Decorative divider | `#DDE4EF` | `#334155` |
| `--input` | Form / outline-button boundary | `#728197` | `#8294AF` |
| `--primary` | StudyHub primary action / link | `#3458DB` | `#6B96FF` |
| `--primary-hover` | Primary hover | `#2545BE` | `#82A7FF` |
| `--primary-foreground` | Text on primary | `#FFFFFF` | `#09132B` |
| `--accent` | Selected surface | `#E6F1FF` | `#182952` |
| `--accent-foreground` | Text on selected surface | `#1D2F7A` | `#A9D2FF` |
| `--success` | Correct answer / mastered | `#157F54` | `#34D399` |
| `--success-subtle` | Correct banner fill | `#ECFDF5` | `#0C2C23` |
| `--destructive` | Wrong answer / danger | `#DC2626` | `#DC2626` |
| `--destructive-subtle` | Wrong banner fill | `#FEF2F2` | `#3B1219` |
| `--warning` | Flagged / import warning | `#9A5B00` | `#F3C64C` |
| `--warning-subtle` | Warning banner fill | `#FEF8E6` | `#2E230D` |
| `--ring` | Focus-visible outline | `#3458DB` | `#74A3FF` |

> **Color-Blind Safety:** Never convey Correct / Wrong / Flagged state by color alone. Always pair with an explicit `lucide-react` icon (`CheckCircle2`, `XCircle`, `Flag`, `AlertTriangle`) and text label.

---

## 2. Typography (Vietnamese-First Legibility)

Vietnamese diacritics (e.g., `ệ`, `ữ`, `ắ`, `ở`) require crisp rendering and generous line-height to avoid clipping.

- **Application headings** use the existing Inter sans-serif stack at weight 650 and proportional sizes. The compatibility class `notebook-title` now applies this hierarchy; it no longer imposes serif styling throughout the product. The existing locally served Spectral asset and license are preserved for any deliberate public display use.
- **Primary Font:** `Inter` loaded via `next/font/google` with `subsets: ['latin', 'vietnamese']`, `display: 'swap'`, variable `--font-inter`.
- **Fallback Stack:** `var(--font-inter), 'Geist', system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif`.
- **Monospace (timers, code snippets, numeric scores):** `ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace` with `font-variant-numeric: tabular-nums` so countdown timers and progress counters NEVER jitter horizontally!

### Type Scale
| Role | Size | Line Height | Weight | Usage |
| --- | --- | --- | --- | --- |
| Page Title (`h1`) | `1.85rem`–`2.15rem` | `1.25` | `650` | Dashboard, Library, Set Title |
| Section Heading (`h2`) | `1.125rem` (18px) – `1.25rem` (20px) | `1.35` | `600` | Cards, Chapters, Settings groups |
| Question Stem | `1.0625rem` (17px) – `1.25rem` (20px) | `1.6` | `500` | High-readability exam/practice stem |
| Body / Option Text | `0.9375rem` (15px) – `1rem` (16px) | `1.55` | `400` | Answer choices, explanations |
| UI Label / Button | `0.875rem` (14px) | `1.4` | `500` | Controls, sidebar items, badges |
| Metadata / Caption | `0.75rem` (12px) | `1.4` | `500` | Timestamps, counts, shortcut hints |

---

## 3. Spacing, Layout & Responsive Navigation

- **Spacing Scale:** 4px base grid (`4, 8, 12, 16, 20, 24, 32, 48, 64`).
- **Border Radius:** Shared `--radius: 14px`, with smaller control radii and larger study covers. Avoid enclosing every metadata group in another card.
- **Shadows:** Shared `--shadow-soft` and `--shadow-raised` give material covers and genuine layers depth. Use alignment and neutral surface differences for ordinary grouping; do not give every container a competing shadow.
- **Reading Measure:** Question stems and flashcards are constrained to `max-w-3xl` (`768px`) centered to prevent eye fatigue on wide monitors.

### 3.1 Desktop Navigation (`>= 1024px`)
- The neutral navigation surface is 224–240px wide and collapses to a 76px icon rail. Blue selected states, labels and icons preserve orientation. Dashboard and Library come first, followed by study destinations and personal tools.
- The top bar holds search, creation and preference controls.

### 3.2 Mobile One-Hand Navigation

- Four bottom destinations provide direct access to Home, Library, Exam and the Personal sheet. The bar respects the device’s bottom safe area. Active exams and study players use their own focus layout.

- **Minimum Touch Target:** Every interactive button, option card, star icon, and nav item MUST be at least `44x44px` on touch viewports.

### 3.3 Learning & Exam Focus-Mode Layout
Used on `/flashcards`, `/learn`, `/practice`, `/write`, `/match`, `/test`, and active `/review`:
- **Hides main sidebar and bottom nav** to eliminate distractions.
- **Minimal Sticky Header (`56px`):** Exit button (`X` with confirm if unsaved exam), set title + progress bar (`12 / 50`), mode settings gear, timer (in Exam/Match, `tabular-nums`), and Navigator Sheet toggle (mobile).
- **Split Desktop Layout (Practice & Exam):**
  - Left/Center (`flex-1`, `max-w-3xl`): Active question card, option buttons (tall, full-width clickable rows), flag & star controls, Prev/Next/Submit action bar.
  - Right Panel (`280px`, collapsible / drawer on mobile): Virtualized Question Navigator Grid showing color+icon status (Current, Answered, Flagged, Unanswered) and Submit Exam button.

---

## 4. Component Specifications

| Component | Rules & States |
| --- | --- |
| **Buttons** | Variants: `default` (Indigo), `secondary` (Slate subtle), `outline`, `ghost`, `destructive`. Always show crisp `focus-visible` ring (`2px solid var(--ring)` with `2px` offset) and `disabled` loading spinner state when submitting. |
| **Answer Option Card** | Full-row button (`role="radio"` for single choice, `role="checkbox"` for multiple choice). Left letter badge (`A`, `B`, `C`, `D` computed from rendered position, NEVER bound to stale original label). States: Idle, Hover, Selected (Indigo/Blue border + soft fill), Correct (Green + check icon), Wrong (Red + X icon). |
| **Flashcard Surface** | Clean elevated card (`min-h-[300px]` mobile, `min-h-[380px]` desktop), front/back indicator pill, keyboard shortcut footer (`Space: Lật thẻ · 1-4: Đánh giá`), subtle flip animation. |
| **Exam Timer** | Uses `tabular-nums`. Neutral Slate normally; turns Warning Amber at `< 5:00` remaining; turns Destructive Red with `aria-live="polite"` warning toast at `< 1:00` remaining (no frantic blinking). |
| **Empty States** | Every list (Library, Folders, Starred, Review, Shared, Friends, History) renders a clean Lucide icon, clear explanation, and a real primary CTA button (never blank whitespace). |
| **Toast Notifications (`sonner`)** | Concise, non-blocking, positioned bottom-right on desktop / top-center on mobile so it never blocks thumb controls. |

---

## 5. Motion & Animation Rules (`motion/react`)

1. **GPU-Composited Properties ONLY:** Animate ONLY `transform` (`x`, `y`, `scale`, `rotateY`) and `opacity`. NEVER animate `width`, `height`, `top`, `left`, `margin`, or `box-shadow` continuously.
2. **Strict Duration Budgets:**
   - **Micro-interactions** (button press, option select, star pop, tab indicator): **`120ms – 200ms`**, easing `[0.2, 0, 0, 1]`.
   - **Dialogs, Sheets, Popovers, Toast enter/exit:** **`150ms – 250ms`**.
   - **Flashcard flip:** **`280ms`** shallow interruptible transform with a single immediately updated readable face. No mirrored text, duplicated hidden media tree or animation-driven input lock.
3. **Reduced Motion Compliance:**
   - Wrap app root in `<MotionConfig reducedMotion="user">` (and honor `user_preferences.reduced_motion`).
   - Honor both `prefers-reduced-motion` and `html[data-reduced-motion="true"]`; remove movement without delaying content updates. Never wait for an exit animation to handle the next action.
4. **No Layout Shift:** Reserve explicit heights for skeletons and progress bars so CLS stays `< 0.05`.

---

## 6. WCAG 2.2 AA Accessibility Checklist

- **Skip Link:** First focusable element in `src/app/layout.tsx` jumps directly to `<main id="main-content">`.
- **Keyboard Operability:** Every feature is 100% usable without a mouse:
  - Flashcards: `Space`/`Enter` flip, `1`–`4` rate, `ArrowLeft`/`ArrowRight` step, `S` star.
  - Practice/Learn/Exam: `1`–`6` or `A`–`F` select option, `Enter` check/next, `ArrowLeft`/`ArrowRight` navigate, `F` flag (disabled automatically when focus is inside `<input>` or `<textarea>`!).
- **Dialog Focus Management:** All modals/sheets use Radix UI primitives (`Dialog`, `AlertDialog`, `Sheet`) providing automatic focus trap, `Esc` dismissal, and focus restoration.
- **Screen Reader Landmarks & Live Regions:** Proper `<header>`, `<nav>`, `<main>`, `<aside>`, `aria-label` on icon-only buttons, `aria-live="polite"` for grading feedback and exam timer warnings.
- **Form Errors:** Every input binds `aria-invalid` and `aria-describedby` to inline Zod validation messages.

---

## 7. StudyHub V2.0–V3.0 UI Patterns & Accessibility Extensions

1. **Wrap-Safe Headers & Responsive Zero Overflow (`PageHeader`, `V3-UX-01`):** `PageHeader` uses wrap-safe flex rows (`min-w-0 basis-72 flex-1`) with an explicit `stackActions` option (used on `/sets/[id]`) so long titles and multi-button action bars never collapse or clip on desktop (`1440px`), tablet (`768px`), or mobile (`360px`/`390px`).
2. **Academic Calm Media, KaTeX & Interactive Diagrams:**
   - `ImageLightbox` and `DiagramEditor`/`DiagramStudyPlayer` implement 2D pan & zoom using Baseline **Pointer Events + CSS `touch-action: none`**, paired with explicit `+`/`-`/`0`/`Esc` buttons and a full keyboard hotspot selector for non-pointer accessibility.
   - `<audio>` controls use lazy loading (`preload="none"` / `"metadata"`), speed controls (`0.75×`–`1.5×`), and post-submit transcript toggles in Listening exams.
   - KaTeX math (`trust: false`) renders crisply inside both Light and Dark mode tokens across Question Editor Preview, Study Set Hub, Practice, Learn, and Live Exam screens.
3. **Confidence Calibration & Metacognitive Visuals:** Confidence chips (`Chắc chắn`, `Phân vân`, `Đoán mò`) pair distinct semantic borders/icons (`lucide-react` exclusively — zero emojis, zero `<Sparkles />`) with clear text labels and never visually imply score penalties during exams.
4. **Global Search (`Ctrl+K`) & Centralized Keyboard Shortcuts (`?`):**
   - `GlobalSearchDialog` uses safe React `<mark>` highlighting (zero `dangerouslySetInnerHTML`), arrow/Enter/Esc navigation across 8 entity tabs, and enforces the **Hard Exam Guard** (zero dialogs inside active `/exams/[attemptId]` or `/sets/[id]/test`).
   - `ShortcutHelpModal` (`?`) documents all 8 study/app contexts and explicitly notes Vietnamese Telex/VNI IME safety (`isComposing`, `keyCode === 229`, 50ms `compositionend` guard).
5. **Offline PWA Indicators:** Top bar & `/offline` / `/settings?tab=offline` show clear online/offline status badges, IndexedDB storage usage meters, download progress, and non-disruptive SW update banners (never interrupting an active exam).
6. **Verified Mobile Ergonomics:** All 6 responsive Playwright viewports (`360×800` through `1920×1080`) and all 16 live mobile `390×844`/`360×800` student route checks pass with **`0px` horizontal overflow** and `>=44px` touch targets.
