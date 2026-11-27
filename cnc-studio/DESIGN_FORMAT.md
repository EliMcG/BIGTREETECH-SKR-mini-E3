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
| `components` | 3D relief components (Stage 3) |
| `tools` | tools used by this design (Stage 2) |
| `toolpaths` | machining operations (Stage 2) |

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

## Checking a file

`validateDesign()` in `src/core/design.ts` is the exact rule set. The app runs
it on every load and every save, and the automated tests run it as well.
