import path from "node:path";
import { defineConfig } from "vitest/config";

// Date-bearing tests bucket by LOCAL calendar day (graph.ts -> toDateKey), so
// the suite must not depend on the runner's timezone. Left to the ambient zone
// it passed on a UTC-8 workstation and failed on a UTC CI runner: an instant
// like 2026-05-11T04:00:00Z is the 10th locally and the 11th in UTC, which
// moves a completion into the next day bucket. Pinning makes the result
// identical everywhere. Production code is unaffected - buildGraph takes
// `today` as an explicit parameter, and the app keeps using real local time.
process.env.TZ = "UTC";

/**
 * Vitest config for the browser-side unit suite (task-test-coverage).
 * Tests the pure logic in src/lib offline - no server, no DOM. Coverage is
 * scoped to the pure-logic modules; the I/O layer (api.ts, store.ts) is
 * covered by the API suite (npm run test:api) and the e2e run instead.
 */
export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(process.cwd(), "src"),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: [
        "src/lib/tasks.ts",
        "src/lib/schema.ts",
        "src/lib/projects.ts",
        "src/lib/stories.ts",
        "src/lib/derived-progress.ts",
        "src/lib/dates.ts",
        "src/lib/ids.ts",
      ],
    },
  },
});
