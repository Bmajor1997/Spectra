import { defineConfig } from 'vitest/config';

// Benchmarks are not part of `npm test`: run them with `npm run bench`.
export default defineConfig({
  test: { include: ['bench/**/*.bench.test.ts'], environment: 'node', testTimeout: 30 * 60_000 },
});
