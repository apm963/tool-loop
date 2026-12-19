import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.mjs'],
      // index.mjs only wires the handler to AWS; it is exercised by deploying.
      exclude: ['src/index.mjs'],
      thresholds: { lines: 90, branches: 85, functions: 90, statements: 90 },
    },
  },
});
