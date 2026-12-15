# Control CNC Studio from the Claude desktop app

Once this is set up you can type (or say) to Claude something like *"Make me a 16 by 8
inch pine sign that says Smith Family, Est. 2026 underneath, with a border, V-carve the
letters and cut it out with tabs"* and watch it appear in CNC Studio with the toolpaths ready.

It runs on your Claude **Pro** plan through the Claude desktop app: no API key, no extra charges.
Everything stays on your computer. Claude edits your project files through a small helper program
(an "MCP server") that comes with CNC Studio.

## One-time setup (Windows)

1. **Install the Claude desktop app:** <https://claude.ai/download>. Sign in with your Pro account.
2. **Connect CNC Studio:** in CNC Studio click **⚙ Settings → Claude → Connect to Claude**. (The
   installer also offers this at the end. Developer install: `npm run setup-claude` in the `cnc-studio` folder.)
   It adds CNC Studio to `%APPDATA%\Claude\claude_desktop_config.json`, keeping your other
   settings plus a `.backup` copy.
3. **Restart Claude completely:** right-click the Claude icon near the clock → **Quit**, then open
   Claude again. Closing the window is not enough.
4. **Check it's connected:** in a new chat, click the **+** / tools button under the message box.
   You should see **cnc-studio** with its tools (create_project, add_text, ...).

## Use it

1. Start CNC Studio (the **CNC Studio** icon) so you can watch the changes live.
2. In Claude, describe what you want. For example:
   * *"Make a new 18 by 10 by 3/4 inch pine sign called smith-sign. 'Smith Family' in Lobster,
     2 inches tall, 'EST. 2026' in Oswald under it, a rounded border, V-carve the text with the
     60 degree bit and cut out a 16 by 8 rounded rectangle with tabs. Show me a preview and run the checks."*
   * *"Make the title a bit bigger and move it up half an inch."*
   * *"Import deer.svg from my image library 6 inches wide and V-carve it."* (Or give a file path such as
     `C:\Users\me\Pictures\deer.png` and ask it to trace it. Pictures pasted into Claude can't be passed to
     CNC Studio: add them to your image library with the 🖼 Images button first.)
   * *"Make a 3D relief: a domed star on a pillow oval, rough with the 1/4 flat and finish with the ball nose."*
   * *"Export the G-code."*
3. Claude will ask to use each tool the first time. Click **Allow** (or "Always allow" for CNC Studio).
4. Every change shows up in CNC Studio right away. Ctrl+Z in the app undoes it, or ask Claude to *undo*.
5. Claude runs the same **safety checks** as the app: G-code is never written if a cut is too deep,
   outside the stock, too big for the machine, or the bit is too short. Always look at the
   **Simulate in 3D** view in the app before you cut.

## What Claude can do (tools)

| Tool | What it does |
|---|---|
| `create_project`, `open_project`, `list_projects`, `get_project`, `set_stock` | projects and stock (the app switches to the project) |
| `add_text`, `list_fonts`, `add_shape`, `add_border`, `trace_image`, `import_svg` | design: text in your fonts, shapes, borders, picture tracing, SVG import (real curves) |
| `list_images`, `save_image` | your image library: use a library file by name as the `source` of `import_svg`, `trace_image` or `add_heightmap` |
| `move_objects`, `resize_object`, `update_object`, `delete_objects`, `undo` | editing |
| `add_relief`, `add_heightmap`, `add_smoothing` | 3D relief modelling |
| `list_tools`, `add_tool`, `list_machines`, `set_machine` | bits and machines |
| `add_toolpath` | V-carve, profile/cut-out (tabs, ramps), pocket, drill, 3D rough, 3D finish |
| `run_checks`, `preview`, `export_gcode` | safety checks, pictures of the design / simulated result / 3D model, verified G-code |

## If it doesn't show up

* Run **Update CNC Studio** again and answer yes to the Claude question; read what it prints.
* Make sure you **quit** Claude (tray icon → Quit), not just closed the window.
* Claude's logs: `%APPDATA%\Claude\logs\mcp-server-cnc-studio.log`.
* Test the helper on its own: in the program folder (`%LOCALAPPDATA%\Programs\CNC Studio`) run
  `node mcp.mjs`. It should print `[cnc-studio] MCP server ready` and wait (Ctrl+C to stop).

## Mac / Linux

Same steps. The config file is `~/Library/Application Support/Claude/claude_desktop_config.json`
on a Mac or `~/.config/Claude/claude_desktop_config.json` on Linux (Claude desktop for Linux is in
beta for Ubuntu/Debian). `npm run setup-claude` finds the right one. On other Linux systems use
Claude Code instead: `claude mcp add cnc-studio -- node /path/to/cnc-studio/mcp.mjs`.

## Manual setup (if you prefer)

Claude → Settings → Developer → Edit Config, and add (with your own paths; on Windows double every backslash):
```json
{
  "mcpServers": {
    "cnc-studio": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["C:\\Users\\YOU\\BIGTREETECH-SKR-mini-E3\\cnc-studio\\mcp.mjs"]
    }
  }
}
```
