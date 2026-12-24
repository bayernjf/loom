import { defineConfig } from 'vitest/config';

// Integration suites share one PostgreSQL database and swap global scene routes /
// config rows in beforeAll/afterAll; running files in parallel causes cross-file
// interference on those global rows.
export default defineConfig({
  test: {
    fileParallelism: false,
  },
});
