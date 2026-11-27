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

## Install (the easy way)

### Windows
1. Download **[CNC-Studio-Setup.bat](https://raw.githubusercontent.com/EliMcG/BIGTREETECH-SKR-mini-E3/refs/heads/claude/cnc-design-cam-app-cyv7jh/cnc-studio/installer/CNC-Studio-Setup.bat)**
   (right-click the link, **Save link as…**, save to Downloads).
2. Double-click it. If Windows says *"Windows protected your PC"*, click **More info**, then **Run anyway**.
   (The file is a plain-text script, so it isn't "signed" like store apps; you can open it in Notepad to read it.)
3. It installs Node.js if needed (click **Yes** if Windows asks), downloads CNC Studio, and asks two
   questions: connect Claude? start now? Press Enter for yes.
4. From then on use the **CNC Studio** icon on the Desktop or in the Start menu.

**Updating:** Start menu → **CNC Studio → Update CNC Studio** (or run the setup file again).
Your projects are never touched.

### Mac / Linux
Install Node.js LTS from <https://nodejs.org>, then in a Terminal:
```
curl -fsSL https://raw.githubusercontent.com/EliMcG/BIGTREETECH-SKR-mini-E3/refs/heads/claude/cnc-design-cam-app-cyv7jh/cnc-studio/installer/install.sh | bash
```
It adds a **CNC Studio** launcher (Mac: on the Desktop; Linux: in the applications menu).

### Where things go
* The program: `%LOCALAPPDATA%\Programs\CNC Studio` (Windows), `~/Applications/CNC Studio` (Mac), `~/.local/share/cnc-studio` (Linux).
* **Your projects, tool library, machines and G-code: `Documents\CNC Studio`.**
  To share designs between two computers, point both at the same synced folder (e.g. OneDrive):
  in the app, **⋯ → Projects folder…**, then restart CNC Studio.

### Using it on a second computer
Run the same setup file there. To bring your designs, bits and machines, copy the
`Documents\CNC Studio` folder across, or use a shared OneDrive folder as above.

## Developer install (git)

Only needed if you want to work on the code.

1. Install **Node.js** 20+ and **Git**.
2. ```
   git clone https://github.com/EliMcG/BIGTREETECH-SKR-mini-E3.git
   cd BIGTREETECH-SKR-mini-E3
   git checkout claude/cnc-design-cam-app-cyv7jh
   cd cnc-studio
   npm install
   npm start
   ```
   `npm start` opens <http://127.0.0.1:5178> (or just opens the browser if it's already running).
   Keep the window open while you work; close it to stop CNC Studio.

## Use it from the Claude desktop app

Run `npm run setup-claude` once, restart Claude, and then just describe what you want.
Step-by-step: [CLAUDE_SETUP.md](CLAUDE_SETUP.md).

## Where your projects are saved

In `Documents\CNC Studio` (installed version) or `cnc-studio/projects/` (developer install), as
`.cnc.json` files. Autosave is on by default. Change it with **⋯ → Projects folder…**.
The format is documented in [DESIGN_FORMAT.md](DESIGN_FORMAT.md).
The folder is stored in `cnc-studio.config.json` in the program folder. The
`CNC_PROJECTS_DIR` environment variable overrides it.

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
