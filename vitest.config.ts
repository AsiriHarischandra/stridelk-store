import path from "node:path";
import { defineConfig } from "vitest/config";

// Unit tests always run. Database tests (tests/db) run only when TEST_DATABASE_URL points at a DISPOSABLE
// Postgres that already has the migrations applied (CI: `prisma migrate deploy` first). Never preview/production.
export default defineConfig({
  resolve: {
    alias: [
      { find: /^@\/lib\/db$/, replacement: path.resolve(__dirname, "tests/support/db.ts") },
      { find: /^@\//, replacement: path.resolve(__dirname, "src") + "/" },
    ],
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    fileParallelism: false, // the database tests share one database
    testTimeout: 20_000,
    env: {
      SWIFTDROP_MODE: "mock",
      SWIFTDROP_WEBHOOK_SECRET: "whsec_test_secret",
      STORE_PICKUP_DISTRICT: "Colombo",
      STORE_PICKUP_PHONE: "+94110000000",
      SWIFTDROP_ORDER_REF_PREFIX: "SLKTEST-",
    },
  },
});
