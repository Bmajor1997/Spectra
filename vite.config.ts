import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import { spectraDevBridge } from './dev/devBridge';

// Tauri expects a fixed port and does not need Vite's own HTTPS.
export default defineConfig({
  plugins: [react(), spectraDevBridge()],
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: '127.0.0.1',
    watch: { ignored: ['**/src-tauri/**', '**/target/**', '**/crates/**'] },
  },
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  build: {
    target: 'es2022',
    sourcemap: false,
    chunkSizeWarningLimit: 4000,
  },
  worker: { format: 'es' },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
