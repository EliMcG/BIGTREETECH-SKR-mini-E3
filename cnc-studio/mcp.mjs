#!/usr/bin/env node
// CNC Studio MCP server launcher. The Claude desktop app runs:  node <this folder>/mcp.mjs
// (TypeScript is loaded on the fly with tsx, so no build step is needed.)
import { register } from 'tsx/esm/api';
register();
const { main } = await import('./src/mcp/server.ts');
await main();
