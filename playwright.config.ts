import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests/browser",
  fullyParallel: false,
  workers: 1,
  timeout: 90000,
  webServer: ["courses", "shop", "chat", "board", "site"].map((app, i) => ({
    command: "bun tests/serve.ts " + app + " " + (8890 + i),
    url: "http://127.0.0.1:" + (8890 + i),
    reuseExistingServer: false,
    timeout: 90000,
  })),
});
