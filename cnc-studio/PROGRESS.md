# CNC Studio: progress log

Read this first when picking the project up in a new session.

## The plan (agreed)

| Stage | Scope | Status |
|---|---|---|
| 1 | App shell, stock setup, vector drawing (rect / circle / polygon / line / bezier), text from fonts, image paste + trace, JSON save/load + file watch | ✅ done |
| 2 | Sign toolpaths: profile (in/out/on, tabs, ramps), pocket, V-carve, drill; tool library with feeds/speeds; GRBL G-code (G20 G90); 2D/3D preview with material removal; safety checks that block export; run-time estimate; G-code parse-back verification; test sign for scrap | ⏭ next |
| 3 | 3D relief modelling: closed vector → component (Round / Angled / Flat, start angle, height limit / scale-to-height), Add / Subtract / Merge-highest, smoothing, grayscale height-map import, shaded 3D preview | |
| 4 | 3D roughing (flat end mill, stock allowance) + finishing (ball nose, raster 0/90°, stepover) + simulation; test relief for foam | |
| 5 | MCP server for the Claude desktop app (create/open project, stock, text, shapes/borders, trace, relief components, toolpaths, safety checks, preview, export G-code), live in the app; connection instructions; end-to-end test | |

## Machine facts (from the user)

* Genmitsu PROVerXL 6050 Plus, GRBL, 300 W spindle. S range assumed 0–10000 ($30). **Confirm $30 with the user before Stage 2 G-code goes to the machine.**
* Work area 23.62 × 19.69 × 4.53 in. Everything in inches.
* Bits: 1/4" flat end mill, 1/8" flat end mill, 1/8" ball nose, 60° and 90° V-bits.
* Zero: X0Y0 lower-left of stock, Z0 top of stock by default. Selectable in the app (`stock.zeroXY` / `zeroZ`), applied only at G-code export (`src/core/zero.ts`).

## Architecture decisions

* `cnc-studio/` subfolder of this repo (the repo also holds old printer firmware, which we leave alone). Branch: `claude/cnc-design-cam-app-cyv7jh`.
* TypeScript + Vite 8, Three.js. One command: `npm start`. Node ≥ 20.
* **The design file is the single source of truth.** The app autosaves (600 ms debounce) to `projects/<name>.cnc.json`. The Vite plugin `src/server/studioPlugin.ts` watches the folder with chokidar and pushes `studio:file-changed` to the browser when a change didn't come from the app (content hash compare in `ProjectStore`). The browser reloads it, keeping undo history. **Stage 5's MCP server should just edit the file through `src/core` + `ProjectStore`, and the app picks the change up automatically.**
* `src/core/` = pure TS (no DOM, no fs): units, geometry, path data, shapes, text layout, tracing, design model/validation, machine zero. It runs in the browser and in Node (tests, future MCP server).
* Fonts: the `FontProvider` interface. Browser = `src/app/fontsClient.ts` (fetches `/api/font`). Node = `src/server/nodeFonts.ts`. `src/server/fontScan.ts` scans bundled @fontsource WOFFs + `cnc-studio/fonts/` + system font folders, reading names straight from the sfnt name table (fast), cached in `.font-cache.json`.
* opentype.js pinned to **1.3.4**. 2.0.0 crashed on GSUB lookups with Roboto.
* Text `size` = cap height (height of "H"). Alignment uses the visible ink box, so centred text really is centred.
* Tracing (`src/core/trace.ts`): threshold (Otsu auto) → crack-following boundary loops → edge midpoints → RDP (default 1.0 px) → least-squares line refinement that snaps corners to line intersections → optional corner-aware Catmull-Rom curves. Measured accuracy: square within 0.05 px, a 30° rotated square comes back as exactly 4 corners, circles within 0.5 px.
* Rotation is a per-vector `rotation` field (about the un-rotated bbox centre). Moves and resizes edit the parameters directly. A non-uniform resize of a regular polygon converts it to a path.

## Testing

* `npm test`: 63 unit tests (units parsing, path parse/serialize, exact shape dimensions/areas, borders incl. true offset of double borders, text height/alignment/kerning/multiline, tracing accuracy, design validation, machine zero, font scanning).
* `npm run test:ui`: `scripts/ui-smoke.mjs` starts the app on a temp projects folder and drives headless Chromium. It draws rect / circle / line / bezier / text, types "4 1/2" into width, drags, undo/redo, checks autosave on disk, makes an outside edit to the file (must reload), writes a broken file (must be rejected with a message), pastes an image and traces it (checks shape count and inches), and opens the 3D view. Screenshots go to `test-output/`.
* In the cloud sandbox Playwright must use `executablePath: '/opt/pw-browsers/chromium'` (the script does this automatically).

## Known limits / to do later

* Script fonts (e.g. Lobster) have overlapping letters. **Stage 2 needs a weld/union** (clipper) before pocketing or V-carving text.
* No node editing of existing paths yet (you can redraw, resize, rotate, or convert to path). Possible add-on later.
* `.ttc` font collections are skipped.
* Vite prints a harmless warning about `configLoader: 'native'` at startup.

## Session log

* **Session 1 (2026-11-27):** Plan agreed. Stage 1 built and tested: 63 unit tests + 20 UI checks pass. Bugs found and fixed by the tests: double-scalloped-border inner line wasn't a true offset; centred text was off by 0.07" (now aligns on the visible letters); trace corners were half a pixel off (added line-fit refinement); the textarea didn't show its text; bundled font weights were mis-grouped; font scan sped up 16× (a big Windows font folder would have taken ~15 s).
