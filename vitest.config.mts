import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    globalSetup: ["test/globalSetup.ts"],
    // The database tests share one Postgres database, so test files run one after another
    fileParallelism: false,
  },
});
