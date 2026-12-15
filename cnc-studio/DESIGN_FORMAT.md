# CNC Studio design file format (`*.cnc.json`)

Every project is one plain-text JSON file. You (or Claude) can open it in any
text editor. **While CNC Studio is open, saving the file in another program
makes the app reload it right away.** If the edited file has a mistake, the app
says so in the status bar and keeps showing the last good version.

Files live in the projects folder (default `cnc-studio/projects/`; set the
`CNC_PROJECTS_DIR` environment variable to use another folder).

## Units and coordinates

* **Every length is in inches.** Angles are in degrees.
* **X** goes right and **Y** goes up. `(0, 0)` is the **lower-left corner of the stock**.
* **Z**: `0` is the **top of the stock**, and negative numbers go down into the material
  (used from Stage 2 on).
* The machine zero you pick (`stock.zeroXY`, `stock.zeroZ`) **never moves the
  design**. It only changes the numbers written into the G-code. For example,
  with `"zeroXY": "center"` on a 12 × 8 stock, design point (6, 4) becomes X0 Y0
  in the G-code.

## Top level

```json
{
  "format": "cnc-studio-design",
  "version": 1,
  "name": "Welcome sign",
  "units": "in",
  "stock": { ... },
  "vectors": [ ... ],
  "images": [ ... ],
  "components": [],
  "tools": [],
  "toolpaths": [],
  "notes": "optional free text"
}
```

| field | meaning |
|---|---|
| `format` | always `"cnc-studio-design"` |
| `version` | file format version (currently `1`) |
| `name` | project title |
| `units` | always `"in"` |
| `stock` | the material blank (see below) |
| `vectors` | 2D shapes and text, drawn in list order (last = on top) |
| `images` | reference pictures (guides only, never cut) |
| `components` | 3D relief components, applied in list order |
| `relief` | relief model settings |
| `tools` | cutting tools available to this design |
| `toolpaths` | machining operations, cut in list order |
| `cam` | machining settings (safe height etc.) |
| `machine` | the machine this design will be cut on (a copy of a profile from `projects/machines.json`) |

A hand-written file only needs `stock`. Every other field gets a default when
the file is loaded.

## `stock`

```json
"stock": { "width": 16, "height": 8, "thickness": 0.75, "material": "Pine",
           "zeroXY": "lower-left", "zeroZ": "top" }
```

| field | meaning |
|---|---|
| `width` | size along X (inches, > 0) |
| `height` | size along Y (inches, > 0) |
| `thickness` | size along Z (inches, > 0) |
| `material` | free text, e.g. `"Pine"`, `"MDF"`, `"Foam"` |
| `zeroXY` | where you touch off X/Y: `lower-left`, `lower-right`, `upper-left`, `upper-right`, `center` |
| `zeroZ` | where you touch off Z: `top` (top of stock) or `bottom` (spoilboard) |

The app warns when the stock is bigger than the machine's travel
(23.62 × 19.69 × 4.53 in on the PROVerXL 6050 Plus).

## `vectors`

Every vector has:

| field | meaning |
|---|---|
| `id` | unique text id (any string, must be unique within the file) |
| `type` | one of the types below |
| `name` | optional label shown in the Objects list |
| `rotation` | optional, degrees counter-clockwise, about the centre of the shape's un-rotated bounding box |
| `hidden` | optional `true` to hide |
| `locked` | optional `true` to stop it being moved by accident |

### `rect`: rectangle
```json
{ "id": "r1", "type": "rect", "x": 1, "y": 1, "width": 6, "height": 3, "cornerRadius": 0.25 }
```
`x, y` = lower-left corner. `cornerRadius` is optional (0 = square corners).

### `ellipse`: circle or ellipse
```json
{ "id": "c1", "type": "ellipse", "cx": 4, "cy": 4, "rx": 1.5, "ry": 1.5 }
```
A circle has `rx = ry` (= the radius).

### `polygon`: regular polygon or star
```json
{ "id": "p1", "type": "polygon", "cx": 3, "cy": 3, "r": 1, "sides": 6 }
{ "id": "s1", "type": "polygon", "cx": 3, "cy": 3, "r": 1, "sides": 5, "starInner": 0.42 }
```
`r` = distance from centre to a corner. The first corner points straight up.
`starInner` (between 0 and 1) turns it into a star whose inner corners sit at `r × starInner`.

### `polyline`: straight-line path
```json
{ "id": "l1", "type": "polyline", "points": [[1, 1], [3, 2], [5, 1]], "closed": false }
```

### `path`: any shape with curves
```json
{ "id": "a1", "type": "path", "d": "M 1 1 L 4 1 C 5 1 5 3 4 3 L 1 3 Z" }
```
`d` uses SVG path syntax in **inches with Y up**. The app writes only absolute
commands: `M x y` (move), `L x y` (line), `C x1 y1 x2 y2 x y` (cubic curve),
`Q x1 y1 x y` (quadratic curve), `Z` (close). It also reads relative commands
(`m l c q z`) and `H/V/h/v`. One path can contain several closed loops. Loops
inside other loops are holes, like the middle of an "O" (even-odd rule).
Traced pictures and "convert to path" produce `path` vectors.

### `text`
```json
{ "id": "t1", "type": "text", "text": "Welcome", "font": "Lobster", "style": "Regular",
  "size": 2.25, "x": 8, "y": 3.6, "align": "center", "letterSpacing": 0, "lineSpacing": 1.5 }
```
| field | meaning |
|---|---|
| `text` | the words; use `\n` for a new line |
| `font` | font family name exactly as listed in the app (bundled: Roboto, Roboto Slab, Oswald, Lobster, Bebas Neue, plus every font installed on your computer) |
| `style` | e.g. `Regular`, `Bold`, `Medium`, `Italic` (optional, default Regular) |
| `size` | **height of a capital letter in inches**. "3 inch letters" → `3`. Round letters (O, S) go slightly above and below, as in all fonts |
| `x, y` | `y` = baseline of the first line. `x` = left edge, centre, or right edge of the visible letters, depending on `align` |
| `align` | `left`, `center` or `right` |
| `letterSpacing` | extra gap between letters in inches (can be negative) |
| `lineSpacing` | distance between baselines as a multiple of `size` (default 1.5) |

The text stays editable. If the font isn't installed on a computer, the file
still opens and the app shows a warning on that text. Use "To path" to freeze
text into outlines.

### `border`: decorative frame
```json
{ "id": "b1", "type": "border", "x": 0.5, "y": 0.5, "width": 15, "height": 7,
  "style": "scalloped", "corner": 0.75, "double": 0.25 }
```
| field | meaning |
|---|---|
| `x, y, width, height` | outer box of the border line |
| `style` | `plain`, `rounded` (convex corners of radius `corner`), `chamfered` (45° cut of leg `corner`), `notched` (square step `corner` × `corner`), `scalloped` (concave quarter-circle of radius `corner` centred on each corner) |
| `corner` | size of the corner feature (inches) |
| `double` | optional: adds a second line this far inside. For plain, rounded, chamfered and scalloped this is an exact parallel offset |

## `images`
```json
{ "id": "img-1", "name": "Traced picture", "dataUrl": "data:image/png;base64,....",
  "x": 2, "y": 1, "width": 12, "height": 6, "opacity": 0.4 }
```
A picture shown under the drawing as a guide. It is never machined. The image
data is stored inside the file so the project stays a single file.

## `components` (3D relief)

The relief model is a height map (inches above the model's base) built by
applying the components in list order. Every component has `id`, `name`,
`type`, and optionally `hidden`.

### `shape`: closed vectors become a sculpted 3D form
```json
{ "id": "rc-star", "name": "Domed star", "type": "shape", "vectorIds": ["star"],
  "profile": "round", "angle": 70, "heightMode": "scale", "height": 0.45, "base": 0,
  "mode": "add", "smooth": 0 }
```
| field | meaning |
|---|---|
| `profile` | `round` (dome: circular arc from the edge), `angled` (straight slope), `flat` (plateau at `height`) |
| `angle` | round: start angle at the edge, 1–90° (90 = full dome, lower = softer and flatter). Angled: slope of the sides, 1–89° |
| `heightMode` | `natural`: height comes from the shape's width, so wide parts rise higher, like a real carving. `limit`: same, but capped at `height`. `scale`: stretched so the highest point is exactly `height` |
| `height` | inches (needed for limit / scale / flat) |
| `base` | raise the whole shape on a flat plinth this high |
| `mode` | `add` (stack on top of what's there), `subtract` (carve into it), `merge` (keep whichever is higher) |
| `smooth` | soften this component with a blur of this radius (inches) |

Heights are measured from the exact outline, so domes are smooth. Each
separate piece (e.g. each letter) gets its own dome.

### `heightmap`: grayscale picture
```json
{ "id": "rc-h", "name": "Leaf", "type": "heightmap", "dataUrl": "data:image/png;base64,...",
  "x": 1, "y": 1, "width": 6, "height": 4, "maxHeight": 0.25, "invert": false, "mode": "merge" }
```
White = `maxHeight`, black = 0, transparent = 0. `invert` flips it. `x, y` is the lower-left corner.

### `smooth`: blend joints
```json
{ "id": "rc-s", "name": "Blend", "type": "smooth", "vectorIds": ["blend-area"], "radius": 0.08 }
```
Blurs the model built so far inside the given shapes, fading out at their edges.
An empty `vectorIds` smooths the whole model.

## `relief`
```json
"relief": { "resolution": 0.01, "depth": 0.6 }
```
`resolution` = grid cell size in inches (0.005 fine … 0.04 draft). `depth` =
how far below the stock top the model's base sits. If omitted, it's the model's
own height, so the highest point touches the stock top and the background is
cut down to the base.

## `tools`

```json
{ "id": "em-250", "name": "1/4\" flat end mill", "type": "flat", "diameter": 0.25, "fluteLength": 1,
  "flutes": 2, "rpm": 10000, "feed": 50, "plunge": 15, "stepdown": 0.0625, "stepover": 0.4 }
{ "id": "v-60", "name": "60° V-bit", "type": "vbit", "diameter": 0.5, "angle": 60, "tipDiameter": 0,
  "fluteLength": 0.433, "flutes": 2, "rpm": 10000, "feed": 30, "plunge": 10, "stepdown": 0.1, "stepover": 0.1 }
```
| field | meaning |
|---|---|
| `type` | `flat` (end mill), `ball` (ball nose), `vbit` |
| `diameter` | cutting diameter (for a V-bit, its widest diameter) |
| `angle`, `tipDiameter` | V-bit included angle (degrees) and flat tip (0 = sharp) |
| `fluteLength` | length of the cutting part = the deepest it may cut. **The tool-too-short check uses this, so measure your bits.** For V-bits the cone depth is also a limit |
| `rpm` | spindle speed (S word) |
| `feed`, `plunge` | cutting and plunging speed, in/min |
| `stepdown` | depth per pass |
| `stepover` | pocket stepover as a fraction of the diameter (0.4 = 40%) |

The defaults are conservative for a 300 W spindle in wood. A new design copies
the tool list from `projects/tool-library.json` (the app's "Save as my default
tools" button writes it), or from the built-in list if that file doesn't exist.

## `toolpaths`

All depths are **positive inches below the stock top**. Every toolpath has
`id`, `name`, `type`, `toolId` (a tool in `tools`), and `vectorIds` (the shapes it
cuts). Optional on all types: `enabled` (false = left out of the G-code), and
`feed`, `plunge`, `rpm` to override the tool's values.

### `profile`: cut along the outline
```json
{ "id": "tp-cutout", "name": "Cut out", "type": "profile", "toolId": "em-250", "vectorIds": ["outline"],
  "side": "outside", "depth": 0.77, "stepdown": 0.0625, "direction": "conventional",
  "tabs": { "enabled": true, "count": 4, "width": 0.3, "height": 0.125 },
  "ramp": { "enabled": true, "angle": 10 } }
```
* `side`: `outside` (cut-out: the part keeps its exact size), `inside` (hole), `on` (engrave right on the line; open lines are allowed)
* `tabs`: little bridges left on the last passes so the part doesn't come loose. `count` per shape, `width` = length of material left, `height` = its thickness
* `ramp`: slope into the cut at `angle` degrees instead of plunging straight down
* `direction`: `conventional` (default, kinder to hobby machines) or `climb`
* `allowance`: leave this much extra material on the wall

### `pocket`: clear the inside of shapes
```json
{ "id": "tp-p", "name": "Pocket", "type": "pocket", "toolId": "em-250", "vectorIds": ["a"],
  "depth": 0.125, "stepover": 0.4, "stepdown": 0.0625 }
```
Offset loops from the centre outwards. Islands (holes in the shape) are left
standing. `stepover` overrides the tool's stepover; `ramp` and `direction` work as for profiles.

### `vcarve`
```json
{ "id": "tp-v", "name": "V-carve title", "type": "vcarve", "toolId": "v-60", "vectorIds": ["title"],
  "maxDepth": 0.2, "passDepth": 0.1, "clearToolId": "em-125" }
```
Carves each shape so its depth at every point = distance to the outline ÷ tan(half the bit angle).
* `maxDepth` (optional): flat bottom at this depth. Default = as deep as the bit's cone allows
* `passDepth`: deepest cut per pass
* `clearToolId` (optional): a flat end mill that clears the flat bottoms. It goes into its own G-code file

### `drill`
```json
{ "id": "tp-d", "name": "Holes", "type": "drill", "toolId": "em-250", "vectorIds": ["c1", "c2"], "depth": 0.5, "peck": 0.125 }
```
Drills straight down at the centre of each selected shape, pulling out every `peck`
inches to clear chips (0 = one go). The hole comes out the size of the bit.

### `rough3d`: 3D roughing of the relief
```json
{ "id": "tp-rough", "name": "3D rough", "type": "rough3d", "toolId": "em-250", "vectorIds": [],
  "allowance": 0.02, "stepdown": 0.15, "stepover": 0.45 }
```
Removes the bulk of the material in flat layers (`stepdown` apart) with a flat
end mill, never closer than `allowance` to the model. `vectorIds` = optional
boundary shapes (empty = the whole model).

### `finish3d`: 3D finishing of the relief
```json
{ "id": "tp-finish", "name": "3D finish", "type": "finish3d", "toolId": "bn-125", "vectorIds": [],
  "stepover": 0.12, "direction": "x" }
```
Raster passes with a ball nose. At every point the bit is lowered until it just
touches the model ("drop cutter"), so it can never cut below it. `stepover` is a
fraction of the bit diameter. `direction`: `x` (0°), `y` (90°), or `both`
(0° then 90°, smoothest).

## `machine`
```json
"machine": { "id": "proverxl-6050-plus", "name": "Genmitsu PROVerXL 6050 Plus",
  "workX": 23.62, "workY": 19.69, "workZ": 4.53, "controller": "grbl",
  "spindle": "manual", "spindleMaxRpm": 10000, "spindleMinRpm": 0, "rapidXY": 150, "rapidZ": 60 }
```
| field | meaning |
|---|---|
| `workX/Y/Z` | travel. Jobs bigger than this are blocked |
| `spindle` | `manual` (speed set by hand: the G-code pauses with `M0` and says which speed to set and to switch it on), `onoff` (GRBL switches it with `M3`/`M5`, speed set by hand), `pwm` (GRBL sets the speed with `S`, up to `spindleMaxRpm`) |
| `rapidXY/Z` | rapid speeds, only used for the time estimate |

Your list of machines is kept in `projects/machines.json`. Pick one per project
in **Design → Stock → Machine** (⚙ to add or edit machines).

## `cam`
```json
"cam": { "safeZ": 0.2, "rapidXY": 150, "rapidZ": 60, "spindleDelay": 3 }
```
`safeZ` = travel height above the stock top (keep clamps lower than this).
`rapidXY` / `rapidZ` are only used for the run-time estimate. `spindleDelay` =
seconds to let the spindle spin up (G4 P).

## G-code output

GRBL dialect: `G20 G90 G17 G94`, `G0`/`G1` only (curves become short lines),
`M30`. The spindle commands depend on `machine.spindle`: `S… M3`/`M5` (pwm),
`M3`/`M5` (onoff), or an `M0` pause with instructions (manual). GRBL can't change tools, so **each tool gets its own file**,
numbered in cutting order and saved to `projects/<project>-gcode/`. Coordinates
are relative to the zero you chose in `stock`. Every file is read back and
checked move by move against the toolpaths before it is saved.

## Files next to your projects

* `projects/images/`: your image library (pictures and SVG files). Designs never depend on it: traced or imported shapes are stored inside the design file
* `projects/settings.json`: your preferences
* `projects/fonts/`: fonts you added
* `projects/tool-library.json`: your tool library
* `projects/machines.json`: your machine profiles
* `projects/<name>-gcode/*.nc`: exported G-code
* `projects/.studio-control.json`: written by the Claude (MCP) helper to make the open app switch projects. Safe to delete.

## Checking a file

`validateDesign()` in `src/core/design.ts` is the exact rule set. The app runs
it on every load and every save, and the automated tests run it as well.
