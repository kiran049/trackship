import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['ingest/**/*.test.ts', 'server/**/*.test.ts', 'src/**/*.test.ts'] },
});
