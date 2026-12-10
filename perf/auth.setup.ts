import { mkdirSync } from "node:fs";
import { expect, test as setup } from "@playwright/test";
import { authFile, cacheDir, email } from "./config";

// Signs the seeded admin in once and keeps the session for the tests that need it, through the dev sign-in the server
// perf/run.ts starts is given (DEV_AUTH=1). Setup, not a measurement: this project may retry.

setup("sign in as the seeded admin", async ({ page }) => {
  const response = await page.request.post("/api/auth/dev-login", { data: { email, name: "Perf Admin" } });
  expect(response.ok(), `dev sign-in answered ${response.status()}`).toBe(true);
  mkdirSync(cacheDir, { recursive: true });
  await page.context().storageState({ path: authFile });
});
