import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const path = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@": path("./src"),
      // Throws outside a React Server Components build.
      "server-only": path("./tests/helpers/empty.ts"),
    },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    globalSetup: "./tests/helpers/global-setup.ts",
    setupFiles: "./tests/helpers/setup.ts",
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
