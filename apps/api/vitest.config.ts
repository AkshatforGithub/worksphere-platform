import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globalSetup: ["./src/test/global-setup.ts"],
    // Test files share one database, so run them one at a time.
    fileParallelism: false,
    env: {
      NODE_ENV: "test",
      DATABASE_URL: process.env.DATABASE_URL_TEST ?? "postgres://worksphere:worksphere@127.0.0.1:5433/worksphere_test",
      SESSION_SECRET: "test-secret-0123456789-abcdefghijklmnop",
      AI_PROVIDER: "fake",
      LOG_LEVEL: "silent",
      DEMO_LOGIN: "true",
    },
  },
});
