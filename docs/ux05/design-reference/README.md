# Porkfolio UX-05 design reference v2

Glass redesign of the UX-05 visual design reference. The pink glass material, coin and type come from the dashboard's
"Liquidity balance" card (`frontend/rc1-dashboard/styles.css`, `.balance-card` / `.coin-art`). All values in the
mockups are an illustrative fixture (guide page 25), not live data.

| File | What it is |
| --- | --- |
| `kit.css` | Design tokens and component classes (dark glass, pink glass, buttons, chips, fields, dialogs, charts) |
| `mockups.html`, `mockups.js` | Editable HTML source of all 26 frames; open in Chrome, add `?clean` to hide annotation pins |
| `guide.html` | The 26-page guide (landscape desktop pages, portrait mobile pages) |
| `render.mjs` | `node render.mjs` renders `out/png/` (clean, 2x), `out/png-annotated/`, JPEG copies and the PDF |
| `assets/` | Google Sans Flex (SIL OFL 1.1, licence included) |

`out/` is generated and not committed. Re-render with `node render.mjs` (needs Google Chrome; `sips` on macOS for the
JPEG copies).

Checks behind the guide's claims: the chart palette (#DD5E93, #8473E0, #1E9E76, #BC7E12) passes the dataviz
`validate_palette.js` checks in dark mode on #1A1116; text contrast ratios were computed with the WCAG formula.
