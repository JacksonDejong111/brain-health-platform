import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@dp/config": r("./packages/config/src/index.ts"),
      "@dp/contracts": r("./packages/contracts/src/index.ts"),
      "@dp/scoring": r("./services/api/scoring/src/index.ts"),
      "@dp/routing": r("./services/api/routing/src/index.ts"),
      "@dp/triage": r("./services/api/triage/src/index.ts"),
      "@dp/conversation": r("./services/api/conversation/src/index.ts"),
      "@dp/adaptive": r("./services/api/adaptive/src/index.ts"),
      "@dp/safety": r("./services/api/safety/src/index.ts"),
      "@dp/db": r("./packages/db/src/index.ts"),
    },
  },
  test: {
    include: ["**/*.test.ts"],
    environment: "node",
    // PGlite boots a WASM Postgres and runs migrations per suite/test; under parallel
    // load that exceeds the 10s default for setup hooks and some tests.
    hookTimeout: 30000,
    testTimeout: 30000,
  },
});
