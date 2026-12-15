/**
 * CNC Studio MCP server (stdio). The Claude desktop app starts this program and
 * calls its tools; every change is written to the project file and the open
 * CNC Studio app shows it live.
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { StudioSession } from './studio';
import { renderDesign, renderHeightMap, simulateAll } from './render';
import { computeRelief } from '../core/relief';

const INTRO = `CNC Studio: design signs and 3D reliefs and make GRBL G-code for the user's CNC router.
Conventions: all lengths are INCHES. X right, Y up, (0,0) = lower-left corner of the stock.
Depths are positive numbers = inches below the stock top. Text "size" = capital-letter height.
Most add_* tools take center_x/center_y (default: centre of the stock) and return the
object's id and bounding box, so you can lay things out precisely.
Typical sign: create_project -> add_text / add_shape / add_border -> add_toolpath (vcarve for
lettering, profile 'outside' for the cut-out with tabs, pocket, drill) -> run_checks -> preview -> export_gcode.
Typical relief: shapes -> add_relief (round/angled/flat, add/subtract/merge) -> add_smoothing ->
add_toolpath rough3d + finish3d. Always run_checks and look at preview before export_gcode.
The user keeps pictures and SVG files in an image library (list_images): use import_svg for SVG, trace_image for pictures.\nEverything you change appears live in the CNC Studio app if it is open.`;

export function buildServer(session = new StudioSession()): McpServer {
  const server = new McpServer({ name: 'cnc-studio', version: '1.0.0' }, { instructions: INTRO });
  const json = (v: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(v, null, 2) }] });
  const wrap = <A>(f: (a: A) => unknown | Promise<unknown>) => async (a: A) => {
    try {
      return json(await f(a));
    } catch (e) {
      return { content: [{ type: 'text' as const, text: 'Error: ' + (e as Error).message }], isError: true };
    }
  };
  const xy = { center_x: z.number().optional().describe('inches from the left edge of the stock (default: centre)'), center_y: z.number().optional().describe('inches from the bottom edge of the stock (default: centre)') };

  server.registerTool('list_projects', { description: 'List CNC Studio projects.', inputSchema: {} }, wrap(() => session.listProjects()));
  server.registerTool(
    'create_project',
    {
      description: 'Create a new project (a piece of stock) and open it in the app.',
      inputSchema: {
        name: z.string(), width: z.number().positive().describe('stock X size, inches'), height: z.number().positive().describe('stock Y size, inches'), thickness: z.number().positive().describe('stock thickness, inches'),
        material: z.string().optional(), zero_xy: z.enum(['lower-left', 'lower-right', 'upper-left', 'upper-right', 'center']).optional(), zero_z: z.enum(['top', 'bottom']).optional(),
        machine: z.string().optional().describe('machine name (default: first machine)'), overwrite: z.boolean().optional(),
      },
    },
    wrap((a: any) => session.createProject({ ...a, zeroXY: a.zero_xy, zeroZ: a.zero_z })),
  );
  server.registerTool('open_project', { description: 'Open an existing project (the app switches to it).', inputSchema: { name: z.string() } }, wrap((a: any) => session.openProject(a.name)));
  server.registerTool('get_project', { description: 'Everything in the current project: stock, machine, vectors with ids and bounding boxes, 3D components, toolpaths, tools.', inputSchema: {} }, wrap(() => session.summary()));
  server.registerTool(
    'set_stock',
    { description: 'Change the stock size, material, or machine zero.', inputSchema: { width: z.number().positive().optional(), height: z.number().positive().optional(), thickness: z.number().positive().optional(), material: z.string().optional(), zero_xy: z.enum(['lower-left', 'lower-right', 'upper-left', 'upper-right', 'center']).optional(), zero_z: z.enum(['top', 'bottom']).optional() } },
    wrap((a: any) => session.setStock({ width: a.width, height: a.height, thickness: a.thickness, material: a.material, zeroXY: a.zero_xy, zeroZ: a.zero_z })),
  );
  server.registerTool('list_fonts', { description: 'Fonts available on this computer (family + styles).', inputSchema: {} }, wrap(() => session.listFonts()));
  server.registerTool(
    'add_text',
    {
      description: 'Add text. size = capital letter height in inches. Positioned so the text block is centred on center_x/center_y. Give width instead of size to fit the text to a width.',
      inputSchema: { text: z.string().describe('use \\n for new lines'), font: z.string().optional().describe('font family, default Roboto'), style: z.string().optional().describe('e.g. Regular, Bold'), size: z.number().positive(), width: z.number().positive().optional().describe('scale the text to exactly this width'), align: z.enum(['left', 'center', 'right']).optional(), letter_spacing: z.number().optional(), line_spacing: z.number().optional(), rotation: z.number().optional(), name: z.string().optional(), ...xy },
    },
    wrap((a: any) => session.addText(a)),
  );
  server.registerTool(
    'add_shape',
    {
      description: 'Add a shape: rectangle (width, height, corner_radius), circle (radius), ellipse (width, height), polygon (radius, sides), star (radius, sides, inner_ratio), line (points [[x,y],...], closed), path (d = SVG path in inches, Y up).',
      inputSchema: { shape: z.enum(['rectangle', 'circle', 'ellipse', 'polygon', 'star', 'line', 'path']), width: z.number().positive().optional(), height: z.number().positive().optional(), radius: z.number().positive().optional(), corner_radius: z.number().min(0).optional(), sides: z.number().int().min(3).optional(), inner_ratio: z.number().min(0.05).max(0.95).optional(), points: z.array(z.tuple([z.number(), z.number()])).optional(), closed: z.boolean().optional(), d: z.string().optional(), rotation: z.number().optional(), name: z.string().optional(), ...xy },
    },
    wrap((a: any) => session.addShape(a)),
  );
  server.registerTool(
    'add_border',
    { description: 'Add a decorative border inset from the stock edges.', inputSchema: { inset: z.number().min(0).optional().describe('distance from the stock edge, default 0.5'), style: z.enum(['plain', 'rounded', 'chamfered', 'notched', 'scalloped']).optional(), corner: z.number().min(0).optional().describe('corner size, inches'), double_gap: z.number().min(0).optional().describe('add a second line this far inside'), name: z.string().optional() } },
    wrap((a: any) => session.addBorder(a)),
  );
  server.registerTool(
    'trace_image',
    { description: 'Trace a PNG/JPEG picture into vector shapes, scaled to width inches. source = image-library name (see list_images), file path on this computer, http(s) URL, or data: URL. For SVG files use import_svg instead.', inputSchema: { source: z.string(), width: z.number().positive(), threshold: z.number().min(1).max(255).optional().describe('default: automatic'), invert: z.boolean().optional().describe('trace the light parts'), smooth: z.boolean().optional(), detail: z.number().min(0.5).max(4).optional().describe('simplification in pixels, default 1'), keep_reference: z.boolean().optional(), ...xy } },
    wrap((a: any) => session.traceImage(a)),
  );
  server.registerTool('list_images', { description: "The user's image library (pictures and SVG files kept on disk). The names can be used as `source` in trace_image, import_svg and add_heightmap.", inputSchema: {} }, wrap(() => session.listImages()));
  server.registerTool('save_image', { description: 'Copy a picture or SVG (file path, URL or data URL) into the image library so it can be reused later.', inputSchema: { source: z.string(), name: z.string().optional() } }, wrap((a: any) => session.saveImage(a)));
  server.registerTool(
    'import_svg',
    { description: 'Import an SVG as real editable shapes (curves stay curves; far better than trace_image for vector art). source = image-library name (see list_images), file path, URL or data URL. Text inside the SVG is not imported. Without width/height, a file with a real-world size keeps it (if it fits), otherwise it is fitted to 80% of the stock.', inputSchema: { source: z.string(), width: z.number().positive().optional(), height: z.number().positive().optional(), ...xy } },
    wrap((a: any) => session.importSvg(a)),
  );
  server.registerTool('move_objects', { description: 'Move vectors by dx/dy, or so their combined box is centred on center_x/center_y.', inputSchema: { ids: z.array(z.string()), dx: z.number().optional(), dy: z.number().optional(), ...xy } }, wrap((a: any) => session.moveObjects(a)));
  server.registerTool('resize_object', { description: 'Resize a vector to width and/or height (keeps proportions if only one is given).', inputSchema: { id: z.string(), width: z.number().positive().optional(), height: z.number().positive().optional() } }, wrap((a: any) => session.resizeObject(a)));
  server.registerTool('update_object', { description: 'Change fields of a vector, toolpath, 3D component or tool by id (fields as in DESIGN_FORMAT.md, e.g. {"text":"OPEN"} or {"depth":0.3}).', inputSchema: { id: z.string(), changes: z.record(z.string(), z.any()) } }, wrap((a: any) => session.updateObject(a)));
  server.registerTool('delete_objects', { description: 'Delete vectors, toolpaths, 3D components or pictures by id.', inputSchema: { ids: z.array(z.string()) } }, wrap((a: any) => session.deleteObjects(a)));
  server.registerTool('undo', { description: 'Undo the last change made through Claude.', inputSchema: {} }, wrap(() => session.undo()));

  server.registerTool(
    'add_relief',
    { description: 'Turn closed vectors into a sculpted 3D relief component.', inputSchema: { vector_ids: z.array(z.string()).min(1), profile: z.enum(['round', 'angled', 'flat']).optional(), angle: z.number().min(1).max(90).optional().describe('round: start angle (90 = full dome); angled: slope'), height_mode: z.enum(['natural', 'limit', 'scale']).optional(), height: z.number().positive().optional(), base: z.number().min(0).optional(), mode: z.enum(['add', 'subtract', 'merge']).optional(), soften: z.number().min(0).optional(), name: z.string().optional() } },
    wrap((a: any) => session.addRelief(a)),
  );
  server.registerTool('add_heightmap', { description: 'Add a grayscale picture as relief (white = max_height).', inputSchema: { source: z.string(), width: z.number().positive(), max_height: z.number().positive().optional(), invert: z.boolean().optional(), mode: z.enum(['add', 'subtract', 'merge']).optional(), name: z.string().optional(), ...xy } }, wrap((a: any) => session.addHeightmap(a)));
  server.registerTool('add_smoothing', { description: 'Smooth the 3D model (inside vector_ids, or everywhere) to blend joints.', inputSchema: { vector_ids: z.array(z.string()).optional(), radius: z.number().positive().optional(), name: z.string().optional() } }, wrap((a: any) => session.addSmoothing(a)));

  server.registerTool('list_tools', { description: 'Cutting tools in this project and in the tool library.', inputSchema: {} }, wrap(() => session.listTools()));
  server.registerTool(
    'add_tool',
    { description: 'Add a bit (feeds are suggested automatically).', inputSchema: { type: z.enum(['flat', 'ball', 'vbit']), diameter: z.number().positive(), angle: z.number().optional(), flutes: z.number().int().optional(), flute_length: z.number().positive().optional(), material: z.enum(['softwood', 'hardwood', 'mdf', 'plastic', 'foam']).optional(), name: z.string().optional(), save_to_library: z.boolean().optional() } },
    wrap((a: any) => session.addTool(a)),
  );
  server.registerTool('list_machines', { description: 'Machine profiles.', inputSchema: {} }, wrap(() => session.machines().map((m) => ({ id: m.id, name: m.name, travel: [m.workX, m.workY, m.workZ], spindle: m.spindle }))));
  server.registerTool('set_machine', { description: 'Choose which machine this project will be cut on.', inputSchema: { machine: z.string() } }, wrap((a: any) => session.setMachine(a)));
  server.registerTool(
    'add_toolpath',
    {
      description: 'Add a machining operation. vcarve (V-bit, lettering), profile (side outside = cut-out with tabs, inside = hole, on = engrave the line), pocket, drill, rough3d / finish3d (3D model; vector_ids optional boundary). tool = id or description like \'60 v-bit\' or \'1/4 flat\'.',
      inputSchema: { type: z.enum(['profile', 'pocket', 'vcarve', 'drill', 'rough3d', 'finish3d']), vector_ids: z.array(z.string()).optional(), tool: z.string().optional(), name: z.string().optional(), depth: z.number().positive().optional().describe('inches below the top; profile default = through the stock'), side: z.enum(['outside', 'inside', 'on']).optional(), tabs: z.boolean().optional(), tab_count: z.number().int().min(1).optional(), ramp: z.boolean().optional(), stepdown: z.number().positive().optional(), stepover: z.number().positive().max(0.9).optional().describe('fraction of the bit diameter'), max_depth: z.number().positive().optional().describe('vcarve: flat-bottom depth'), clear_tool: z.string().optional().describe('vcarve: flat end mill for flat bottoms'), allowance: z.number().min(0).optional(), direction: z.enum(['x', 'y', 'both']).optional(), peck: z.number().min(0).optional(), feed: z.number().positive().optional() },
    },
    wrap((a: any) => session.addToolpath(a)),
  );
  server.registerTool('run_checks', { description: 'Calculate all toolpaths and run the safety checks (blocking errors + warnings + run time).', inputSchema: {} }, wrap(() => session.runChecks()));
  server.registerTool(
    'preview',
    { description: 'Picture of the project. view "design" = top view with shapes and toolpaths; "result" = shaded view of the simulated machined stock; "model" = shaded 3D relief model.', inputSchema: { view: z.enum(['design', 'result', 'model']).optional() } },
    async (a: any) => {
      try {
        const view = a.view ?? 'design';
        let png: Buffer;
        if (view === 'design') {
          const { d, results } = session.check();
          png = renderDesign(d, session.fonts, results);
        } else if (view === 'result') {
          const { d, results } = session.check();
          png = renderHeightMap(d, simulateAll(d, results));
        } else {
          const d = session.load();
          if (!d.components.length) throw new Error('This project has no 3D model.');
          const map = computeRelief(d, { fonts: session.fonts, images: (session as any).images }, 800_000).map;
          const dep = d.relief?.depth ?? map.max;
          const zz = new Float32Array(map.h.length);
          for (let i = 0; i < zz.length; i++) zz[i] = Math.min(0, map.h[i] - dep);
          png = renderHeightMap(d, { nx: map.nx, ny: map.ny, cell: map.cell, x0: map.x0, y0: map.y0, z: zz, thickness: d.stock.thickness });
        }
        return { content: [{ type: 'image' as const, data: png.toString('base64'), mimeType: 'image/png' }] };
      } catch (e) {
        return { content: [{ type: 'text' as const, text: 'Error: ' + (e as Error).message }], isError: true };
      }
    },
  );
  server.registerTool('export_gcode', { description: 'Write verified G-code (one file per bit). Refuses if any safety check fails.', inputSchema: {} }, wrap(() => session.exportGcode()));
  return server;
}

export async function main(): Promise<void> {
  const server = buildServer();
  await server.connect(new StdioServerTransport());
  // never print to stdout here: it's the MCP channel
  console.error('[cnc-studio] MCP server ready');
}
