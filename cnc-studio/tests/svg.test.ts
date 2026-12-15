import { describe, expect, it } from 'vitest';
import { parsePathData } from '../src/core/pathdata';
import { flattenPath } from '../src/core/pathdata';
import { parseSvg, svgToVectors } from '../src/core/svg';
import { bboxOfContours, signedArea } from '../src/core/geom';
import { vectorBBox, vectorContours } from '../src/core/shapes';
import { selectionGeometry } from '../src/core/cam/regions';
import { createDesign } from '../src/core/design';
import { regionArea } from '../src/core/clip';

const area = (d: string) => flattenPath(parsePathData(d), 0.0005).reduce((s, c) => s + signedArea(c.points), 0);
const svg = (inner: string, attrs = 'width="96" height="96" viewBox="0 0 96 96"') => `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}>${inner}</svg>`;
const bb = (s: ReturnType<typeof parseSvg>) => s.bbox;

describe('SVG path data: arcs and smooth curves', () => {
  it('a semicircle arc has every point on the circle and passes through the right side', () => {
    const cs = flattenPath(parsePathData('M 0 0 A 1 1 0 0 1 2 0'), 0.0005)[0].points;
    for (const [x, y] of cs) expect(Math.abs(Math.hypot(x - 1, y) - 1)).toBeLessThan(0.0006);
    expect(cs.some(([x, y]) => Math.abs(x - 1) < 0.01 && Math.abs(y + 1) < 0.01)).toBe(true); // sweep=1 goes via (1,-1)
    const other = flattenPath(parsePathData('M 0 0 A 1 1 0 0 0 2 0'), 0.0005)[0].points;
    expect(other.some(([x, y]) => Math.abs(x - 1) < 0.01 && Math.abs(y - 1) < 0.01)).toBe(true);
  });
  it('two arcs make a circle of exactly pi r^2; a too-small radius is scaled up like browsers do', () => {
    expect(area('M 3 0 A 3 3 0 1 1 -3 0 A 3 3 0 1 1 3 0 Z')).toBeCloseTo(Math.PI * 9, 2);
    const c = flattenPath(parsePathData('M 0 0 A 0.1 0.1 0 0 1 2 0'), 0.0005)[0].points;
    for (const [x, y] of c) expect(Math.abs(Math.hypot(x - 1, y) - 1)).toBeLessThan(0.0006); // radius became 1
  });
  it('rotated ellipse arc stays on the ellipse', () => {
    // the two end points are opposite points of an ellipse with semi-axes 2 and 1, turned 30 degrees
    const cs = flattenPath(parsePathData('M 1.7320508 1 A 2 1 30 1 1 -1.7320508 -1 A 2 1 30 1 1 1.7320508 1 Z'), 0.0005);
    expect(Math.abs(cs.reduce((s, c) => s + signedArea(c.points), 0))).toBeCloseTo(Math.PI * 2 * 1, 2);
  });
  it('compact flags (a1 1 0 011 1) and implicit repeats parse', () => {
    const cmds = parsePathData('M0 0a1 1 0 011 1 1 1 0 01-1 1');
    const ends = cmds.filter((c) => c.c === 'C');
    expect(ends.length).toBe(2);
    const last = cmds[cmds.length - 1] as any;
    expect(last.p[0]).toBeCloseTo(0, 9); expect(last.p[1]).toBeCloseTo(2, 9);
  });
  it('S and T reflect the previous control point', () => {
    const c = parsePathData('M 0 0 C 0 1 1 1 1 0 S 2 -1 2 0');
    expect((c[2] as any).c1).toEqual([1, -1]);
    const q = parsePathData('M 0 0 Q 1 1 2 0 T 4 0');
    expect((q[2] as any).c1).toEqual([3, -1]);
  });
  it('still rejects garbage', () => {
    expect(() => parsePathData('M 1')).toThrow();
    expect(() => parsePathData('X 1 2')).toThrow();
    expect(() => parsePathData('M 0 0 A 1 1 0 2 0 1 1')).toThrow();
  });
});

describe('parseSvg: units, size and placement', () => {
  it('real-world units: 2in x 1in file is imported 2 x 1 inches; mm and viewBox scaling work', () => {
    const a = parseSvg(svg('<rect width="200" height="100"/>', 'width="2in" height="1in" viewBox="0 0 200 100"'));
    expect(a.bbox.maxX - a.bbox.minX).toBeCloseTo(2, 9);
    expect(a.bbox.maxY - a.bbox.minY).toBeCloseTo(1, 9);
    expect(a.physical).toEqual({ width: 2, height: 1 });
    const m = parseSvg(svg('<circle cx="25" cy="25" r="25"/>', 'width="50.8mm" height="50.8mm" viewBox="0 0 50 50"'));
    expect(m.bbox.maxX - m.bbox.minX).toBeCloseTo(2 * (50.8 / 25.4) / 2 * 1, 1);
    expect(m.physical!.width).toBeCloseTo(2, 9);
  });
  it('plain pixels are 96 per inch and have no trusted physical size', () => {
    const p = parseSvg(svg('<rect width="96" height="48"/>'));
    expect(p.bbox.maxX - p.bbox.minX).toBeCloseTo(1, 9);
    expect(p.physical).toBeNull();
  });
  it('transforms: translate, scale, rotate(angle cx cy), nested groups', () => {
    const t = parseSvg(svg('<g transform="translate(10,0) scale(2)"><rect x="0" y="0" width="1" height="1"/></g>'));
    expect(bb(t).minX).toBeCloseTo(10 / 96, 9);
    expect(bb(t).maxX - bb(t).minX).toBeCloseTo(2 / 96, 9);
    const r = parseSvg(svg('<g><g transform="rotate(90 50 50)"><rect x="40" y="0" width="20" height="100"/></g></g>'));
    expect(bb(r).maxX - bb(r).minX).toBeCloseTo(100 / 96, 6); // tall bar became wide
    expect(bb(r).maxY - bb(r).minY).toBeCloseTo(20 / 96, 6);
  });
  it('the picture is the right way up (SVG y goes down, CNC Y goes up)', () => {
    const imp = parseSvg(svg('<rect id="top" x="0" y="0" width="10" height="10"/><rect id="bottom" x="0" y="80" width="10" height="10"/>'));
    const top = imp.shapes.find((s) => s.name === 'top')!, bottom = imp.shapes.find((s) => s.name === 'bottom')!;
    const y = (s: typeof top) => bboxOfContours(flattenPath(s.cmds, 0.001)).minY;
    expect(y(top)).toBeGreaterThan(y(bottom));
  });
  it('svgToVectors scales to the requested width and centres it', () => {
    const imp = parseSvg(svg('<path d="M 10 10 L 90 10 L 90 40 L 10 40 Z"/>'));
    const r = svgToVectors(imp, { width: 8, cx: 6, cy: 4 });
    expect(r.width).toBeCloseTo(8, 9);
    expect(r.height).toBeCloseTo(3, 9);
    const b = vectorBBox(r.vectors[0])!;
    expect(b.minX).toBeCloseTo(2, 6); expect(b.maxX).toBeCloseTo(10, 6);
    expect((b.minY + b.maxY) / 2).toBeCloseTo(4, 6);
  });
});

describe('parseSvg: shapes and robustness', () => {
  it('rect (rounded), circle, ellipse, line, polyline, polygon have the right sizes', () => {
    const u = 96; // user units are 1/96"
    const get = (inner: string) => parseSvg(svg(inner));
    const rr = get('<rect width="96" height="48" rx="12"/>');
    const area1 = flattenPath(rr.shapes[0].cmds, 0.0005).reduce((s, c) => s + signedArea(c.points), 0);
    expect(Math.abs(area1)).toBeCloseTo(1 * 0.5 - (4 - Math.PI) * (12 / u) ** 2, 2);
    const ci = get('<circle cx="48" cy="48" r="48"/>');
    expect(ci.bbox.maxX - ci.bbox.minX).toBeCloseTo(1, 3); // r = 48 units of 1/96" -> 1" across
    const el = get('<ellipse cx="48" cy="48" rx="48" ry="24"/>');
    expect(el.bbox.maxY - el.bbox.minY).toBeCloseTo(0.5, 3);
    const li = get('<line x1="0" y1="0" x2="96" y2="0" stroke="black"/>');
    expect(flattenPath(li.shapes[0].cmds)[0].closed).toBe(false);
    const pg = get('<polygon points="0,0 96,0 48,96"/>');
    expect(flattenPath(pg.shapes[0].cmds)[0].closed).toBe(true);
    const pl = get('<polyline points="0,0 96,0 96,96" fill="none" stroke="black"/>');
    expect(flattenPath(pl.shapes[0].cmds)[0].closed).toBe(false);
  });
  it('filled open paths are closed (as SVG fills them), unfilled ones stay open lines; CSS classes count', () => {
    const f = parseSvg(svg('<path d="M 0 0 L 90 0 L 90 90"/>'));
    expect(flattenPath(f.shapes[0].cmds)[0].closed).toBe(true);
    const n = parseSvg(svg('<path d="M 0 0 L 90 0 L 90 90" fill="none" stroke="black"/>'));
    expect(flattenPath(n.shapes[0].cmds)[0].closed).toBe(false);
    const st = parseSvg(svg('<path d="M 0 0 L 90 0 L 90 90" style="fill:none;stroke:#000"/>'));
    expect(flattenPath(st.shapes[0].cmds)[0].closed).toBe(false);
    const css = parseSvg(svg('<style>.cls-1{fill:none;stroke:#000;}</style><path class="cls-1" d="M 0 0 L 90 0 L 90 90"/>'));
    expect(flattenPath(css.shapes[0].cmds)[0].closed).toBe(false);
    const grp = parseSvg(svg('<g fill="none"><path d="M 0 0 L 90 0 L 90 90"/></g>'));
    expect(flattenPath(grp.shapes[0].cmds)[0].closed).toBe(false);
  });
  it('skips defs, hidden shapes, text, images, <use>, with readable warnings', () => {
    const r = parseSvg(svg('<defs><rect id="d" width="5" height="5"/></defs><rect width="10" height="10" display="none"/><g style="display:none"><rect width="9" height="9"/></g><text x="1" y="9">Hi</text><image href="x.png" width="4" height="4"/><use href="#d"/><rect id="keep" width="20" height="20"/>'));
    expect(r.shapes.map((s) => s.name)).toEqual(['keep']);
    const w = r.warnings.join(' ');
    expect(w).toMatch(/text/); expect(w).toMatch(/picture/); expect(w).toMatch(/<use>/);
  });
  it('real-world file with xml header, doctype, comments, namespaces, CDATA and single quotes', () => {
    const file = `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">
<!-- Created with Inkscape -->
<svg xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" xmlns="http://www.w3.org/2000/svg" width='4in' height='2in' viewBox='0 0 4 2'>
  <metadata><rdf:RDF><cc:Work/></rdf:RDF></metadata>
  <style type="text/css"><![CDATA[ .a { fill:#000 } ]]></style>
  <g inkscape:label="Layer 1" id="layer1">
    <path id="shape" class="a" inkscape:label="Heart" d="m 2,1.8 c -1,-0.8 -1,-1.6 0,-0.8 1,-0.8 1,0 0,0.8 z"/>
  </g>
</svg>`;
    const r = parseSvg(file);
    expect(r.shapes.length).toBe(1);
    expect(r.shapes[0].name).toBe('shape');
    expect(r.physical).toEqual({ width: 4, height: 2 });
    expect(r.warnings).toEqual([]);
  });
  it('compound paths keep their holes (letter O): area = outer - inner', () => {
    const r = parseSvg(svg('<path fill-rule="evenodd" d="M0 0H60V60H0Z M20 20V40H40V20Z"/>'));
    const out = svgToVectors(r, { width: 60 / 96, cx: 3, cy: 3 });
    const d = createDesign('t');
    d.vectors = out.vectors;
    const g = selectionGeometry(d, [out.vectors[0].id]);
    expect(regionArea(g.region)).toBeCloseTo((3600 - 400) / (96 * 96), 5);
    expect(vectorContours(out.vectors[0])!.length).toBe(2);
  });
  it('refuses files that are not SVG, and survives bad shapes', () => {
    expect(() => parseSvg('hello')).toThrow(/does not look like an SVG/);
    expect(() => parseSvg('<html></html>')).toThrow();
    const r = parseSvg(svg('<path d="M 1 2 Q"/><rect width="10" height="10"/>'));
    expect(r.shapes.length).toBe(1);
    expect(r.warnings.join(' ')).toMatch(/bad path data/);
  });
  it('handles a big file quickly (3000 shapes)', () => {
    const many = Array.from({ length: 3000 }, (_, i) => `<path d="M ${i % 90} ${Math.floor(i / 90)} l 1 0 l 0 1 z"/>`).join('');
    const t0 = Date.now();
    const r = parseSvg(svg(many));
    expect(r.shapes.length).toBe(3000);
    expect(Date.now() - t0).toBeLessThan(3000);
  });
});
