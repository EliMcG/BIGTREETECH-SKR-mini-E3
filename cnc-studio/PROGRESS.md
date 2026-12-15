# CNC Studio: progress log

Read this first when picking the project up in a new session.

## The plan (agreed)

| Stage | Scope | Status |
|---|---|---|
| 1 | App shell, stock setup, vector drawing (rect / circle / polygon / line / bezier), text from fonts, image paste + trace, JSON save/load + file watch | ✅ done |
| 2 | Sign toolpaths: profile (in/out/on, tabs, ramps), pocket, V-carve, drill; tool library with feeds/speeds; GRBL G-code (G20 G90); 2D/3D preview with material removal; safety checks that block export; run-time estimate; G-code parse-back verification; test sign for scrap | ✅ done (waiting for the user's scrap test) |
| 3 | 3D relief modelling: closed vector → component (Round / Angled / Flat, start angle, height limit / scale-to-height), Add / Subtract / Merge-highest, smoothing, grayscale height-map import, shaded 3D preview | ✅ done |
| 4 | 3D roughing (flat end mill, stock allowance) + finishing (ball nose, raster 0/90°, stepover) + simulation; test relief for foam | ✅ done (+ machine profiles, tool library) |
| 5 | MCP server for the Claude desktop app (create/open project, stock, text, shapes/borders, trace, relief components, toolpaths, safety checks, preview, export G-code), live in the app; connection instructions; end-to-end test | ✅ done (waiting for the user's real test in Claude Desktop on Windows) |

## Machine facts (from the user)

* Genmitsu PROVerXL 6050 Plus, GRBL, 300 W spindle. **No spindle speed control** (user, session 1): the machine profile uses `spindle: 'manual'`, so the G-code pauses with M0 and an instruction to set ~RPM by hand.
* The user has **many bits of various sizes** (tool library + New tool + Suggest feeds) and will use **1–2 more CNC machines** (machine profiles in projects/machines.json, chosen per design).
* Shop PC operating system: **Windows** (confirmed; an earlier "Linux" was background noise from voice input). Windows comes first in the instructions. The user dictates by voice, so read odd fragments with care.
* 1/4" end mill flute length confirmed by the user: **1"**.
* Work area 23.62 × 19.69 × 4.53 in. Everything in inches.
* Bits: 1/4" flat end mill, 1/8" flat end mill, 1/8" ball nose, 60° and 90° V-bits.
* Zero: X0Y0 lower-left of stock, Z0 top of stock by default. Selectable in the app (`stock.zeroXY` / `zeroZ`), applied only at G-code export (`src/core/zero.ts`).

## Architecture decisions

* `cnc-studio/` subfolder of this repo. The old BIGTREETECH SKR 3D-printer files (firmware/, hardware/, .github/) were **deleted from this branch at the user's request** (session 1). The repo is a GitHub fork named BIGTREETECH-SKR-mini-E3; `master` still has the old printer files. Branch: `claude/cnc-design-cam-app-cyv7jh`.
* TypeScript + Vite 8, Three.js. One command: `npm start`. Node ≥ 20.
* **The design file is the single source of truth.** The app autosaves (600 ms debounce) to `projects/<name>.cnc.json`. The Vite plugin `src/server/studioPlugin.ts` watches the folder with chokidar and pushes `studio:file-changed` to the browser when a change didn't come from the app (content hash compare in `ProjectStore`). The browser reloads it, keeping undo history. **Stage 5's MCP server should just edit the file through `src/core` + `ProjectStore`, and the app picks the change up automatically.**
* `src/core/` = pure TS (no DOM, no fs): units, geometry, path data, shapes, text layout, tracing, design model/validation, machine zero. It runs in the browser and in Node (tests, future MCP server).
* Fonts: the `FontProvider` interface. Browser = `src/app/fontsClient.ts` (fetches `/api/font`). Node = `src/server/nodeFonts.ts`. `src/server/fontScan.ts` scans bundled @fontsource WOFFs + `cnc-studio/fonts/` + system font folders, reading names straight from the sfnt name table (fast), cached in `.font-cache.json`.
* opentype.js pinned to **1.3.4**. 2.0.0 crashed on GSUB lookups with Roboto.
* Text `size` = cap height (height of "H"). Alignment uses the visible ink box, so centred text really is centred.
* Tracing (`src/core/trace.ts`): threshold (Otsu auto) → crack-following boundary loops → edge midpoints → RDP (default 1.0 px) → least-squares line refinement that snaps corners to line intersections → optional corner-aware Catmull-Rom curves. Measured accuracy: square within 0.05 px, a 30° rotated square comes back as exactly 4 corners, circles within 0.5 px.
* Rotation is a per-vector `rotation` field (about the un-rotated bbox centre). Moves and resizes edit the parameters directly. A non-uniform resize of a regular polygon converts it to a path.

## Stage 2 CAM design (src/core/cam/)

* `clip.ts` wraps **clipper-lib 6.4.2** (scale 1e5, ARC_TOL 0.0002"). Regions = rings, outer CCW, holes CW.
* `regions.ts`: text uses the **non-zero** fill rule (welds overlapping script letters), everything else **even-odd**.
* `profile.ts`: `LoopWalker` (arc-length parameterisation) handles tabs (raised intervals on passes below the tab top; interval = tab width + bit diameter) and ramps (descend over L = dz/tan(angle), then one full lap at depth). Conventional milling = natural Clipper orientation for inside/pocket, reversed for outside.
* `pocket.ts`: offset levels in a containment tree, cut post-order (centre outwards). Links between loops stay down only if the straight hop stays inside the tool-centre zone, otherwise the tool retracts.
* `vcarve.ts`: constant-depth level loops every 0.005" of inset. A loop portion is kept only where the next level isn't within step + 0.3·step (provably exact everywhere except a hair-thin spine ridge ≤ 2·step/tan). Max depth → flat area cleared by `clearToolId` or by the V-bit. **Stay-down linking** between pieces when the hop lies inside the region eroded to the link depth's cut radius (no gouge). This took the test sign's V-carve from 1 h 32 min to about 12 min.
* `checks.ts`: blocking errors for outside stock, machine travel, depth > thickness + 0.03, flute/cone too short, shape too small for the bit, broken toolpaths, rpm > 10000. Warnings for narrow details, gaps narrower than the bit, part of the bit past the stock edge, etc.
* `gcode.ts`: one file per tool (GRBL has no tool change), G20 G90 G17 G94, S M3 + G4 dwell, only G0/G1, M5, G0 X0 Y0, M30. `verifyGcode` re-parses and compares every move (4-decimal rounding mirrored exactly).
* `sim.ts`: height-map stamping of the real tool shapes. It's used by the 3D preview (in `camWorker.ts`) and by the tests to prove pockets are fully cleared, nothing outside is touched, tabs have the right size, and V-carves never exceed the ideal V.
* UI: CAM runs in a Web Worker (`src/app/camWorker.ts`), debounced 250 ms after each edit. Toolpaths tab = `toolpathPanel.ts`, drawing overlay = `toolpathOverlay.ts`, simulated surface in `view3d.ts`.

## Stage 3 relief design (src/core/relief.ts)

* Model = height map on a grid (default 0.01" cells, capped at 2M cells), `ReliefMap`.
* `shape` components: rasterize the region (even-odd scanline), then `outlineDistance()` = distance transform WITH nearest-site tracking, then the exact distance to outline segments bucketed near that site. That makes stair-free domes (≤ 0.002" error vs ~0.007" for a pixel EDT, tested). Round profile = circular arc with start angle θ reaching slope 0 at each connected piece's max inset D (R = D/sinθ). Angled = d·tanθ. Then limit / scale / base / soften.
* `heightmap`: bilinear grayscale sample (image row 0 = top), alpha = 0 height. `smooth`: Gaussian blur blended by a feathered mask.
* Combine add / subtract / merge in list order; clamp ≥ 0. Placement: Z = M − depth (default depth = max height → top at stock top).
* UI: "3D Relief" tab (`src/app/reliefPanel.ts`). The relief is computed in the worker (`kind: 'relief'`, which decodes heightmap PNGs with OffscreenCanvas) and shown in `view3d.ts` (block-averaged display mesh).
* Example: `examples/relief-demo.cnc.json` (pillow plaque + domed star + raised ring + subtracted dimples + smoothing).
* Not yet: Node-side PNG decoding of heightmap components (needed by the Stage 5 MCP server; will add `pngjs`).

## Stage 4 design (src/core/cam/relief3d.ts, machines, tools)

* Target surface S = relief height − depth (≤ 0). Roughing: T = maxDisc(S, r + allowance) + allowance (exact disc max filter via per-row sliding-window max, tested against brute force). Z levels: mask T ≤ z → `maskToRegion` (crack tracing) → shrink by ½ cell → `clearLevels` (the shared pocket engine) at that level.
* Finishing: raster X / Y / both at stepover. **Drop cutter at the exact XY position** (LUT on d² for the tool shape) → 3D RDP 0.0005" → zigzag with stay-down drop-cutter links. Optional boundary = selected closed vectors.
* The simulator now stamps the tool at exact XY (no snapping to the nearest cell). That removed a false 0.004" "gouge" on 45° slopes and made every sim-based test stricter.
* Machines: `src/core/machine.ts` (`MachineProfile`, `machineOf(d)`), `/api/machines` (projects/machines.json), `machinesDialog.ts`. G-code spindle modes: pwm `S M3` + G4, onoff `M3` + G4 (speed in a comment), manual `M0` with "START THE SPINDLE BY HAND at about N RPM". The verifier accepts M0 as the spindle start for manual machines.
* Tools: `suggestFeeds()` (chip-load table by diameter × material factor, feed clamped 10–120 in/min, stepdown = diameter × material depth factor), `makeTool()`. UI: + New tool, Add from library, Save to library, Suggest feeds.
* Examples: `examples/foam-relief.cnc.json` + `TEST-RELIEF.md` (6×4×1 XPS, 0.45" model, 8 + 24 min).

## Stage 5 design (src/mcp/)

* `mcp.mjs` (launcher: tsx register → `src/mcp/server.ts`) is started by Claude Desktop over stdio. Never write to stdout in the server (stdout is the MCP channel).
* `studio.ts` `StudioSession`: load → modify → `parseDesign(serializeDesign())` validate → atomic save via `ProjectStore`, with a per-project undo stack. The running app reloads through its existing file watcher. `create_project` / `open_project` write `projects/.studio-control.json`; the Vite plugin turns that into a `studio:open` event and the app opens the project.
* Placement API for Claude: `center_x/center_y` (default = stock centre), every add returns the id + bbox. Tools are resolved by id or by a description ("60 v-bit", "1/4 flat", "ball").
* `render.ts`: PNG previews without a browser. "design" = stock + filled shapes + toolpaths; "result" = shaded simulated stock; "model" = shaded relief. Images go back to Claude as MCP image content.
* `src/server/images.ts`: pngjs / jpeg-js decode, own PNG encoder, picture sources = file path / http(s) / data URL (downscaled to ≤ 1000 px). Heightmap components now decode in Node.
* `scripts/setup-claude.mjs` (`npm run setup-claude`): merges `mcpServers["cnc-studio"] = { command: <node.exe full path>, args: [<abs mcp.mjs>] }` into claude_desktop_config.json (Windows %APPDATA%\Claude, plus a Microsoft Store package folder if present; Mac; Linux), with a .backup. Docs: `CLAUDE_SETUP.md`.

## Installer (session 1, after Stage 5)

* `installer/CNC-Studio-Setup.bat` (CRLF) downloads and runs `installer/windows/install.ps1` from raw.githubusercontent (the .bat, install.ps1 and install.sh try `master` first, then fall back to the development branch, so they work before and after the PR is merged; update `$Repo`/REPO if the GitHub repo is renamed). install.ps1: Node ≥ 20 via winget, else the nodejs.org MSI → download the branch zip from codeload → robocopy /MIR to `%LOCALAPPDATA%\Programs\CNC Studio`, keeping node_modules, projects and cnc-studio.config.json → `node installer/setup.mjs`.
* `installer/setup.mjs` (all OS, tested): projects folder = Documents/CNC Studio, written to `cnc-studio.config.json` and read by `projectsDirFromEnv` (env > config > app/projects); migrates an old app/projects; npm install; icons (Windows .lnk via WScript.Shell → `installer/windows/start.cmd`, plus "Update CNC Studio"; Mac `.command`; Linux `.desktop`); optional `setup-claude`.
* `scripts/start.mjs` = `npm start` and the icon: if CNC Studio already answers on :5178 (checks for the projectsDir JSON) it just opens the browser; otherwise it starts Vite, opens the browser when ready, and kills Vite when it is closed.
* `installer/install.sh` for Mac/Linux (curl | bash). App setting **⋯ → Projects folder…** (PUT /api/settings) for a shared OneDrive folder.
* **install.ps1 has NOT been run on real Windows** (no PowerShell in the cloud sandbox). Everything after the file copy is in setup.mjs, which is tested. Ask the user how the first Windows install went.

## UI/launcher round 2 (session 1, after the first Windows run)

* **Reported bug:** "after a 3D preview I can't get back to the design window". Cause (reproduced): the 2D button worked, but the **Design tab** and the drawing tools did not leave the 3D view. Fix: Design tab / tools / tool hotkeys / Esc / a big **← Back to design** button all return to 2D. `Store.emit` now isolates listener failures so one broken panel can never block the 2D/3D switch. Regression tests in `scripts/ui-smoke.mjs`.
* **Settings dialog** (`src/app/settings.ts`, `toolsManager.ts`, `prefs.ts`): Bits library manager (auto-save to `tool-library.json`, import/export), Machines, Folders (projects folder + **G-code folder**, Open-folder buttons via `/api/open-folder`), Preferences (`<projects>/settings.json`), Claude connect (`/api/claude/status|connect` spawn `scripts/setup-claude.mjs --status|--json`), Fonts (user fonts live in `<projects>/fonts`, uploaded via `/api/fonts/upload`; this survives installer updates, unlike the old `cnc-studio/fonts`). Server endpoints are in `studioPlugin.ts`; `projectStore.ts` has `readPrefs/writePrefs/gcodeOutputDir`. `CNC_CONFIG_DIR` env moves `cnc-studio.config.json` (tests use it so they never touch the real settings).
* **Standalone app window:** `node scripts/start.mjs --app` (also `npm run app`) opens `--app=URL` in Chrome/Edge/Chromium/Brave with its own `--user-data-dir` (`%LOCALAPPDATA%\CNC Studio\browser-profile`), logs to `cnc-studio.log`, shows a message box on errors, and stops the server when the window closes (if the browser hands off and exits within `CNC_HANDOFF_MS`, it waits for `/api/ping` heartbeats to stop). Windows icons call `wscript.exe installer\windows\launch.vbs "<node.exe>"` so no console window shows; a visible "(with log window)" Start-menu entry remains for troubleshooting. **Not run on real Windows**: the `.vbs` + shortcut creation; the launcher logic itself is tested on Linux with a fake browser. A true Electron .exe was considered and NOT done (about 150 MB, unsigned-exe warnings, can't build/test Windows here).

## Image library + SVG import (session 1, round 3)

* User asked for a place to keep images (SVG, JPEG ...) on disk to import and trace. Built: `<projects>/images` library (`projectStore.ts`: `libraryDir/listLibrary/saveToLibrary/libraryFile/sanitizeImageName`; endpoints `/api/library`, `/api/library/file` GET/PUT/DELETE, `/api/library/rename`; files are served with a sandbox CSP so a hostile SVG can't run scripts), the **🖼 Images** dialog (`src/app/imageLibrary.ts`: thumbnails, search, drag-drop, paste, rename, delete, open folder, and per-picture actions trace / import SVG / reference picture / height map), and a "save a copy in my library" tick-box (default on) in the trace and SVG windows.
* **True SVG import** (`src/core/svg.ts`, no DOM): paths, rect (rounded), circle, ellipse, line, polyline, polygon, groups, all transforms, viewBox + real units (96 px/in for plain numbers), fill/display from attributes, `style=""` and simple `<style>` classes; filled shapes are closed, stroke-only ones stay open lines. Skipped with warnings: text, image, use, clipPath, mask. `parsePathData` (`pathdata.ts`) now handles every SVG path command incl. smooth curves S/T and arcs A (with compact flags). `svgToVectors` scales to an exact width and centres on the stock.
* Entry points: Import picture / drag-drop / pasted SVG text all open the SVG window for SVG files. MCP: `list_images`, `save_image`, `import_svg`; `trace_image` / `add_heightmap` / `import_svg` accept a library name as `source` (`readSource` in `src/server/images.ts`); `trace_image` on an SVG tells Claude to use `import_svg`.
* Not done / ideas: subfolders in the library, server-side thumbnails (big JPEGs load full-size), SVG text → outlines, `<use>` support.
* The user also said (this session): the browser-based UI "feels awkward" but is fine for testing; **leave the Electron .exe idea until the bugs and changes are done**.

## Testing

* `npm test`: 92 unit tests (the 63 from Stage 1 plus CAM, the test-sign example and a V-carve close-up render; see below). Stage 1 covers: (units parsing, path parse/serialize, exact shape dimensions/areas, borders incl. true offset of double borders, text height/alignment/kerning/multiline, tracing accuracy, design validation, machine zero, font scanning).
* `npm run test:ui`: `scripts/ui-smoke.mjs` starts the app on a temp projects folder and drives headless Chromium. It draws rect / circle / line / bezier / text, types "4 1/2" into width, drags, undo/redo, checks autosave on disk, makes an outside edit to the file (must reload), writes a broken file (must be rejected with a message), pastes an image and traces it (checks shape count and inches), and opens the 3D view. Screenshots go to `test-output/`.
* Stage 2 tests (`tests/cam.test.ts`, `tests/example.test.ts`): exact profile offsets, tab size/height via simulation, ramp slope, pocket full coverage / no gouge / islands, V-carve vs ideal surface (gouge < grid size), clearance-tool split into a second file, real text V-carve, drill pecks, G-code round trip and tamper detection, zero shifting, every blocking check, run-time maths, and the full test sign (layout, checks, 2 verified files, simulated depths).
* Stage 3 tests (`tests/relief.test.ts`): distance transform exactness, hemisphere/cone/plateau profiles against exact formulas, 30° start angle top height and edge slope, limit/scale/base, wide-vs-thin heights, add/subtract/merge semantics, smoothing (blends the step, leaves far areas alone), heightmap linearity + invert, file round trip/validation, too-tall warning, relief demo features, exact outline distance vs pixel EDT.
* Stage 4 tests (`tests/relief3d.test.ts` + spindle/feeds tests in `cam.test.ts`): disc max filter vs brute force; finishing on a dome never gouges (< 0.0015") and is within 0.012" wherever the ball can reach; both directions ≤ one direction; roughing never cuts into the allowance and lands exactly on target + allowance on flat background; rough + finish verifies; boundary limits; no-model error; foam example (checks, 2 verified files with the manual-spindle pause, < 1 h, gouge < 0.0015"); spindle modes; feeds suggestion.
* Stage 5 tests (`tests/mcp.test.ts`): spawns `mcp.mjs` exactly as Claude Desktop does and drives it with the MCP client: tool list; the full "Smith Family" sign from a description (centring, sizes, tool lookup, tabs, checks, design / result previews, 2 exported files parsed); refusals (missing font, unknown ids, too-deep cut blocks export, invalid edits rejected, undo); a 3D relief with rough + finish; tracing a PNG file to the right size; add_tool → library; the setup-claude script on a fake home (keeps other servers, makes a backup).
* The UI smoke test also covers Stage 5 (the MCP server creates a project → the open app switches to it; text, border and toolpath added by Claude appear live, checks pass) and Stage 4 (foam relief checks / simulation / export with the M0 pause, + New tool → library, second machine profile, 2D refit after a 3D open) and Stage 3 (open relief demo, model height, 3D screenshot, Make 3D shape) and Stage 2: creating a cut-out through the UI, opening the test sign, all checks passing, 3D simulation, export (files on disk), and a too-deep cut blocking export.
* In the cloud sandbox Playwright must use `executablePath: '/opt/pw-browsers/chromium'` (the script does this automatically).

## Known limits / to do later

* V-carve spine leaves a ridge ≤ 0.017" (60° bit) along stroke centres. Invisible in wood. Could add a true medial-axis pass later.
* Pocket uses offset loops only (no raster). Open lines can't be ramped (they plunge).

* No node editing of existing paths yet (you can redraw, resize, rotate, or convert to path). Possible add-on later.
* `.ttc` font collections are skipped.
* Vite prints a harmless warning about `configLoader: 'native'` at startup.

## Session log

* **Session 1 (2026-11-27):** Plan agreed. Stage 1 built and tested: 63 unit tests + 20 UI checks pass. Bugs found and fixed by the tests: double-scalloped-border inner line wasn't a true offset; centred text was off by 0.07" (now aligns on the visible letters); trace corners were half a pixel off (added line-fit refinement); the textarea didn't show its text; bundled font weights were mis-grouped; font scan sped up 16× (a big Windows font folder would have taken ~15 s).
* **Session 1, continued:** Stage 2 built and tested: 92 unit tests + 26 UI checks pass. Found and fixed: the 1/4" bit's default flute length (0.75") was too short to cut through 3/4" stock (now 1.0"; ask the user to measure); the G-code verifier's rounding didn't mirror the writer; V-carve made 3000+ fragments with a lift + plunge each (1 h 32 min). Fixed with a noise margin and safe stay-down linking (about 12 min).
* **Session 1, continued:** Stage 3 built and tested: 111 unit tests + 28 UI checks. Found and fixed: Escape didn't close dialogs unless they had focus; thin relief shapes had pixel-step jaggies (now exact outline distance + averaged display mesh); stale "Writing G-code…" status.
* **Session 1, continued:** Stage 4 + machines + tool library built and tested: 127 unit tests + 35 UI checks. Found and fixed: the foam relief was too tall for the 1/8" ball nose's flutes (the check caught it); the simulator's cell snapping gave false gouges on steep slopes; the 2D view lost its zoom when a project was opened in the 3D view.
* **Session 1, continued:** Stage 5 built and tested: 133 unit tests + 38 UI checks. The user confirmed the shop PC runs Windows and the SKR printer files are to be ignored. Waiting on the user to run `npm run setup-claude` and try it in Claude Desktop.
* **Session 1, continued:** one-click installer (Windows .bat → PowerShell; Mac/Linux install.sh), Desktop / Start-menu icons, an Update shortcut, projects moved to Documents\CNC Studio, a Projects-folder setting for OneDrive sharing, and a start script that won't start twice. The user wants it on their girlfriend's computer too.
* **Session 1, continued:** at the user's request, deleted the old 3D-printer files (firmware/, hardware/, .github/, about 110 MB, 3,594 files) from this branch, and replaced the top-level README and .gitignore with CNC Studio ones.
* **Session 1, continued (round 2):** fixed the 3D→design navigation trap, added the Settings dialog (bits, machines, folders incl. G-code folder, preferences, Claude, fonts) and the app-window launcher. Needs a real-Windows check of the icon/launch.vbs.
* **Session 1, continued (round 3):** image library, SVG import, MCP image tools. The user asked to leave the standalone .exe for later.
