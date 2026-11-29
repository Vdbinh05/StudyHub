# StudyHub product redesign

The starting point was the previous live design-engineering release, including its uncommitted workspace changes. Its paired screenshots showed fewer borders and badges but preserved the same rail, utility bar and rows of similarly weighted panels. In the mobile editor, filters and management controls filled the viewport before the first readable question. In the learning player, deck controls preceded the card.

## Design and workflows

The new layout treats each set as a field notebook. A navy navigation spine anchors the warm paper canvas. Locally served Spectral headings support Vietnamese diacritics. Inter remains the interface and reading face. The original logo and blue action color carry across both themes. A single 112 KiB WebP still life introduces the visual language on landing and desktop sign-in.

| Screen | Change visible in the comparison |
| --- | --- |
| Landing and authentication | A two-column introduction leads to registration or sign-in. The mode index expands in place. On mobile the authentication form gets the full page width. [Compare entry screens](entry.webp) |
| Dashboard, library and collections | The resume action sits on the most prominent set cover. Due review and the daily goal share its margin. The library and folders present sets as catalog rows with a Study action. Desktop set pages place the mode index beside the question bank. [Compare the workspace](workspace.webp) · [Compare mobile libraries](mobile-library.webp) |
| Creation and editing | Visible type choices replace the dropdown. The workbench separates question content from filters. Small screens keep filters in a disclosure. Image controls and save actions stay within the viewport. [Compare authoring on mobile](authoring.webp) |
| Import and review | Source selection leads to a new or existing set. Counted review filters sit beside document previews on desktop. Students can inspect duplicates, filter image questions and move an illustration to the explanation before saving. [Compare import screens](import.webp) |
| Flashcards, practice and exams | The card or question leads. Session tools move to a margin on wide screens. Progress, flagging, confidence and answer controls stay available during study. [Compare mobile learning](learning.webp) |
| Results, statistics and settings | The score sheet links to answer review. Retakes, export and breakdowns follow the primary feedback. Statistics lead with learning activity and settings gain a desktop section index. [Compare populated results and statistics](results.webp) |

## Observed task changes

- Selecting a nondefault set type takes one activation, down from two. Opening mobile filters now takes an extra tap. Two complete question rows fit in the first 390px editor view, where the previous layout cut off the first prompt.
- On both versions, opening a folder, its set and flashcards from Library took three taps. A six-card deck took 12 flip/rate activations and an eight-question practice session took 16 answer/advance activations. Both sessions reached completion.
- Matched 390×844 and 1440×900 captures used the same seeded set titles, questions and folder. Authenticated workflows used disposable accounts. The scored comparison uses one correct and one incorrect answer, and the document-review comparison uses two duplicate questions with an embedded diagram.
- A second design pass moved mobile folder creation beside folder management, fixed clipped editor tabs and image controls, and corrected rating contrast and accessible control names. The flashcard labels measured 6.30:1 in light mode and 7.76:1 in dark mode.

These are design assessments and scripted Chromium observations. Student preference, assistive-technology behavior outside the checks, and field Web Vitals require separate measurement.

## Performance and accessibility

| Lab measure | Previous release | Redesign |
| --- | ---: | ---: |
| Library filter selection, median of 5 activations | 57 ms | 74 ms |
| Statistics range URL update, median of 5 activations | 52 ms | 48 ms |
| Mobile library LCP, median of 5 warm loads | 164 ms | 400 ms |
| Mobile study-set LCP, median of 5 warm loads | 440 ms | 424 ms |
| Mobile exam-builder LCP, median of 5 warm loads | 144 ms | 148 ms |

The control measurements include browser automation overhead. The five library filter trials ranged from 56–78 ms before and 65–83 ms after. For library LCP, tracing identified a change in which element Chromium measures. Previously it measured the static introductory paragraph. With the shorter mobile header, it measures either the title or the first set’s description once the authenticated API returns. All three routes were measured on local production builds with the hosted backend, no network throttling and a warm Chromium context. Prior LCP trials are from the previous release audit.

The desktop dashboard initially shifted by 0.244 CLS when the display font loaded and the question count moved beside the title. Giving the title a full row kept the count in place. Three final production-build loads measured 0.00041, 0.00041 and 0.00078 CLS. The 26 paired route captures recorded zero horizontal page overflow or browser errors in the completed sweep. Control-level geometry checks separately caught and verified the editor corrections.

The landing page loaded 630,577 decoded script bytes versus 857,977 in the baseline capture. The library measured 1,613,176 versus 1,611,721 bytes. The sum of emitted application chunks increased approximately 2.8%. The font and photograph are static local assets. The 15-screen mobile axe scan found zero violations against the selected WCAG A/AA rules after fixes. Light/dark flashcard checks and mobile keyboard navigation received separate coverage.

[Measurements and dashboard trace summaries](measurements.json) · [Five mobile loads per route](repeated-lab-samples.json)

## Verification

- TypeScript, ESLint, production build and diff checks exited successfully. Next.js generated 67 static pages.
- Vitest passed 630 tests in 79 files, including the live database suites, in 240.23 seconds with one worker.
- Playwright passed 24 existing critical journeys and nine focused cases. They exercised mobile draft protection, real document imports, retry, question editing, learning modes, scoring, sharing, PDF export, and offline account isolation. The final responsive sweep covered eight widths, both themes and both languages, with zero browser errors, failed application API responses or horizontal page overflow.
- The first run overlapped several authenticated suites and encountered hosted database statement and test timeouts. Running the gates separately completed the same checks. The editor regression also caught missing help about supported question types. Restoring the bilingual help cleared that regression.
- The build asset scan found zero matches for configured server secrets across 263 client/static assets. The full journey runner verified removal of its two disposable accounts and their seven test storage objects.

[Sanitized critical-flow results](critical-flow-results.json)

## Release

Vercel reported deployment `dpl_FWxR1UjWjueHEzPoBah8hoVcHfMF` Ready on the primary domain. Fifteen production smoke tests passed, including real import, save and retry. A separate signed-in phone-sized session opened a set from the redesigned Library and flipped a flashcard. The new public heading, expandable mode index, authenticated cover and photograph digest matched the workspace. The project remains uncommitted locally. [Open StudyHub](https://studyhub.bynh.id.vn) · [Vercel release](https://vercel.com/binhs-projects-438b34e8/studyhub/FWxR1UjWjueHEzPoBah8hoVcHfMF)
