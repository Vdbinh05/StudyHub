# Rendered direction studies

Open `index.html?direction=atlas#landing` or `index.html?direction=index#landing` from a static server rooted at the repository. The header switches between landing, dashboard and flashcards. The flashcard face flips on click, tap, Enter or Space. Previous/next and arrow keys change the card immediately.

[Desktop board](desktop-directions.webp) · [Mobile board](mobile-directions.webp)

| Criterion | Cyanotype Atlas | Index Room |
|---|---|---|
| First impression and identity | An open atlas rising into mountains gives the existing navy a recognizable subject. The lighter serif line brings out the contrast between the book and the sky. | A ruled page, compact logo and large sans-serif type make the action easy to find. The striped diamond offers less connection to studying. |
| Composition and reading | The dashboard pairs a dark study cover with a light data page. A bound margin holds progress alongside the flashcard prompt. | The dashboard pairs a broad white work area with a blue numerical column. A shallow horizontal index leaves more space for long prompts. |
| Motion | Entrance passes from subject line to headline to action. Changing the flashcard turns within the same spatial frame. | The geometric print slides into the grid. State changes retain the shared baseline for rapid scanning. |
| Responsive use | The photograph moves below the mobile headline. The side binding becomes a narrow progress header. | The illustration reduces to a corner stamp and the horizontal index survives narrow widths. |
| Feasibility | One local raster artwork, an existing display font and transform/opacity motion fit the current product. Contrast on the artwork requires a fixed text scrim at narrow widths. | Type, static geometry and native controls keep rendering inexpensive. More originality would depend on a different centerpiece. |

**Selected for implementation: Cyanotype Atlas.** The open book makes the public image specific to the product, and the cover, ruled measure and bound margin carry that identity into the learning tasks. The production implementation uses its own real API-backed states.

Chromium rendered all three screens in both directions at 1440×900 and 390×844. Card flip, previous/next keyboard navigation and overflow were checked. The six terms come from the existing disposable browser QA vocabulary set. These isolated studies use local artwork and font files. The original relief plate belongs to the prototype.
