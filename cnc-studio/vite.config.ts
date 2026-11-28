import { defineConfig } from 'vite';
import { studioPlugin } from './src/server/studioPlugin';

export default defineConfig({
  // the back-end plugin (file watching etc.) is not needed while running unit tests
  plugins: process.env.VITEST === 'true' ? [] : [studioPlugin()],
  server: { port: 5178, strictPort: false, host: '127.0.0.1' },
  test: { include: ['tests/**/*.test.ts'], testTimeout: 20000 },
} as any);
