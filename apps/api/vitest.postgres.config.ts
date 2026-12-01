import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['integration/session.postgres.test.ts'],
    setupFiles: ['./test/setup.ts'],
    hookTimeout: 15_000,
    testTimeout: 15_000,
  },
});
