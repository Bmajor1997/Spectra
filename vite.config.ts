import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { spectra_dev_bridge } from './dev/devBridge.ts';

// Tauri expects a fixed port and does not need Vite's own HTTPS.
export default defineConfig({
  plugins: [react(), spectra_dev_bridge()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: '127.0.0.1',
    watch: { ignored: ['**/src-tauri/**'] },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 4000,
    // Guardian's authorization window (src/guardian) and detached panels (src/panel) are separate pages.
    rollupOptions: { input: { main: 'index.html', guardian: 'guardian.html', panel: 'panel.html' } },
  },
  worker: { format: 'es' },
  // Tauri APIs are imported lazily; pre-bundle them so the dev server does not
  // re-optimise and reload mid-start (which would drop the startup repository).
  optimizeDeps: { include: ['@tauri-apps/api/core', '@tauri-apps/api/event'] },
  test: {
    include: ['src/**/*.test.ts', 'dev/**/*.test.ts'],
    environment: 'node',
    coverage: {
      provider: 'v8',
      // Every source file counts, so code with no test shows as uncovered.
      include: ['src/**/*.{ts,tsx}'],
      exclude: ['src/**/*.test.ts'],
      reporter: ['text-summary', 'json-summary'],
      // A floor, not a goal: raise it when coverage rises, never lower it to pass.
      thresholds: { statements: 30, branches: 25, functions: 20, lines: 30 },
    },
  },
});
