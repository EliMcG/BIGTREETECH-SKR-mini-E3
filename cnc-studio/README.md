# CNC Studio

A personal CNC design + CAM app for signs and 3D reliefs, made for a
**Genmitsu PROVerXL 6050 Plus (GRBL)**. It runs in Chrome on your own computer
and works in **inches**.

> Status: **all 5 stages are done**: drawing, text, picture tracing, save/load, live reload,
> sign toolpaths (profile / pocket / V-carve / drill), 3D relief modelling, 3D roughing and
> finishing, safety checks, material-removal simulation, verified GRBL G-code, machine
> profiles, a shared tool library, and **control from the Claude desktop app**
> ([CLAUDE_SETUP.md](CLAUDE_SETUP.md)).
> See [PROGRESS.md](PROGRESS.md). First cuts: [TEST-SIGN.md](examples/TEST-SIGN.md) (wood) and
> [TEST-RELIEF.md](examples/TEST-RELIEF.md) (foam).

## Run it on your laptop / shop PC

You only need to do steps 1–3 once.

1. **Install Node.js** (the engine the app runs on), version 20 or newer.
   * **Windows / Mac:** go to <https://nodejs.org>, download the **LTS** version, install with the default options.
   * **Linux (Ubuntu, Mint, Debian):** open a terminal and run
     `curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -` and then `sudo apt-get install -y nodejs`.
     (Your distro's own `nodejs` package is often too old. Check with `node -v`.)
2. **Install Git:** Windows/Mac: <https://git-scm.com/downloads> (default options). Linux: `sudo apt-get install -y git`.
3. **Get the app.** Open a terminal (Windows: press Start, type `cmd`, press Enter.
   Mac: open *Terminal*. Linux: Ctrl+Alt+T) and paste these lines one at a time:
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

## Use it from the Claude desktop app

Run `npm run setup-claude` once, restart Claude, and then just describe what you want.
Step-by-step: [CLAUDE_SETUP.md](CLAUDE_SETUP.md).

## Where your projects are saved

In `cnc-studio/projects/` as `.cnc.json` files. Autosave is on by default.
The format is documented in [DESIGN_FORMAT.md](DESIGN_FORMAT.md).
To use another folder, start the app with the `CNC_PROJECTS_DIR` environment
variable set to that folder.

## Making G-code (signs)

1. Draw or open your design. Select the shapes to cut (click, Shift+click, or drag a box).
2. Open the **Toolpaths** tab and pick an operation:
   * **Cut-out / Profile:** cut around the outside (cut-out, with tabs), inside (holes), or on the line (engrave).
   * **Pocket:** clear the inside of shapes to a depth.
   * **V-carve:** carve letters and art with a V-bit.
   * **Drill:** a hole at the centre of each selected shape.
3. Click a toolpath in the list to set the depth, bit and so on. Toolpaths show on the drawing
   (blue = cut, darker = deeper; red dashes = moves in the air).
4. Check the **Checks** list. Anything marked ✖ (cut outside the stock, too deep,
   bit too short, bit can't reach a shape, job bigger than the machine) **blocks export** until fixed.
5. **Simulate in 3D** shows the finished piece. **Export G-code** writes one `.nc` file per bit to
   `projects/<project>-gcode/`, after reading every file back and checking it against the toolpaths.
6. In your G-code sender: zero X/Y where the red/green arrows show on the drawing, zero Z on the
   top of the stock (or the spoilboard if you chose that), and run the files in order.
   Re-zero Z after each bit change.

## 3D reliefs (sculpted carvings)

1. Draw closed shapes (or text) for each part of the carving.
2. Open the **3D Relief** tab, select a shape, and click **Make 3D shape**. Then click the
   component in the list to set:
   * **Profile:** Round (dome), Angled (slope) or Flat (plateau), and its angle.
   * **Height:** Natural (wider = taller, like real carving), Limit to, or Scale to an exact height.
   * **Combine:** Add (stack on top), Subtract (carve in), Merge (keep the higher).
3. **Import height map** turns a grayscale picture into relief (white = high).
4. **Smooth selection / Smooth all** blends the joints between parts.
5. The **3D** view shows the shaded model. Open `relief-demo` for an example.

To machine it: in the **Toolpaths** tab add **3D rough** (flat end mill, removes most of the
material in layers) and then **3D finish** (ball nose, smooth surface).

## Machines and bits

* **Machines:** Design tab → Stock → **Machine** picks which machine a project is for; **⚙** adds or
  edits machines (travel, spindle type, rapid speeds). The safety checks and G-code follow that machine.
  Spindle types: *set by hand* (the G-code pauses so you can switch it on at the right speed),
  *on/off by GRBL*, or *speed controlled by GRBL*.
* **Bits:** Toolpaths tab → Tools. **+ New tool** (type, diameter, flutes, flute length, material:
  the feeds are suggested for you), **Add from library**, **Save to my library**, and
  **Suggest feeds** for any bit. Your library is `projects/tool-library.json` and new projects start
  with it. **Measure the flute length of each bit**: the "tool too short" check depends on it.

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
