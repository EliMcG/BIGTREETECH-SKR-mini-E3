# CNC Studio

A personal CNC design + CAM app for signs and 3D reliefs, made for a
**Genmitsu PROVerXL 6050 Plus (GRBL)**. It runs in Chrome on your own computer
and works in **inches**.

> Status: **Stage 1 is done** (drawing, text, picture tracing, save/load, live reload).
> Toolpaths and G-code come in Stage 2. See [PROGRESS.md](PROGRESS.md).

## Run it on your laptop / shop PC

You only need to do steps 1–3 once.

1. **Install Node.js** (the engine the app runs on): go to <https://nodejs.org>,
   download the **LTS** version, and install it with the default options.
2. **Install Git**: <https://git-scm.com/downloads> (default options are fine).
3. **Get the app.** Open a terminal (Windows: press Start, type `cmd`, press Enter.
   Mac: open *Terminal*) and paste these lines one at a time:
   ```
   git clone https://github.com/EliMcG/BIGTREETECH-SKR-mini-E3.git
   cd BIGTREETECH-SKR-mini-E3
   git checkout claude/cnc-design-cam-app-cyv7jh
   cd cnc-studio
   npm install
   ```
4. **Start it** (every time):
   ```
   cd BIGTREETECH-SKR-mini-E3/cnc-studio
   npm start
   ```
   Chrome opens at <http://127.0.0.1:5178>. If it doesn't, open that address yourself.
   Leave the terminal window open while you work. Close it (or press Ctrl+C) to stop the app.

**To get updates later:** in the `cnc-studio` folder run `git pull` and then `npm install`.

## Where your projects are saved

In `cnc-studio/projects/` as `.cnc.json` files. Autosave is on by default.
The format is documented in [DESIGN_FORMAT.md](DESIGN_FORMAT.md).
To use another folder, start the app with the `CNC_PROJECTS_DIR` environment
variable set to that folder.

## Fonts

The app comes with Roboto, Roboto Slab, Oswald, Lobster and Bebas Neue, and
also finds every font installed on your computer. To add a font just for the
app, drop the `.ttf` or `.otf` file into `cnc-studio/fonts/` and choose
**⋯ → Re-scan fonts**. (`.ttc` font collections are not supported yet.)

## Quick guide

| Key | Tool / action |
|---|---|
| V | Select / move / resize (drag the corner squares) |
| R / C / P | Rectangle / Circle / Polygon or star |
| L | Line (click points, double-click or Enter to finish) |
| B | Curve (click = corner, click-drag = smooth point) |
| T | Text (click where the text starts) |
| H or Space-drag | Pan · mouse wheel = zoom · F = zoom to stock |
| Ctrl+V | Paste a copied picture → trace it to vectors |
| Delete · Ctrl+D · Ctrl+Z / Ctrl+Y · Ctrl+S | Delete · duplicate · undo / redo · save |
| Arrow keys | Nudge 1/16" (hold Shift for 1/4") |

Every size box accepts `1 1/2`, `3/4`, `19mm` and similar, and converts to inches.

## For developers / checking the work

```
npm test          # geometry, text, tracing, file-format unit tests
npm run test:ui   # drives the real app in a headless browser (run "npx playwright install chromium" once first)
npm run typecheck
```
Code layout: `src/core/` holds the pure geometry, CAM and file-format logic (no
browser needed, fully tested). `src/server/` is the local back-end (files,
fonts, file watching). `src/app/` is the browser UI.
