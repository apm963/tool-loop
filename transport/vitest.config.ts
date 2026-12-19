import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      // These drive the camera, WebRTC and the browser's push machinery; all are exercised in a real browser instead.
      exclude: ['src/index.ts', 'src/scan.ts', 'src/live.ts', 'src/relays.ts', 'src/push.ts'],
      thresholds: { lines: 90, branches: 85, functions: 90, statements: 90 },
    },
  },
});
