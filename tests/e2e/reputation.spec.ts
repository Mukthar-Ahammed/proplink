import { test, expect, type Page } from "@playwright/test";

import { loginAsAdmin } from "./helpers/adminSession";
import { hasDb } from "./helpers/db";
import { login } from "./helpers/login";

// V3-5 tasks 3-9 (ADR-104): the reputation screens render for each role.
// Read-only; uses the seed accounts on the development database.
test.skip(!hasDb, "requires DATABASE_URL/.env.local");

const PASSWORD = "Password123!";

/** Opens each route and fails on an HTTP error, a redirect or a server error. */
async function open(page: Page, route: string) {
  const errors: string[] = [];
  const onError = (error: Error) => errors.push(error.message);
  page.on("pageerror", onError);
  const response = await page.goto(route);
  await page.waitForLoadState("load");
  expect(response?.status(), `${route} status`).toBeLessThan(400);
  expect(new URL(page.url()).pathname, `${route} not redirected`).toBe(route);
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByText(/A server error occurred|Application error/)).toHaveCount(
    0,
  );
  page.off("pageerror", onError);
  expect(errors, `${route} page errors`).toEqual([]);
}

test("the public leaderboards show no contact details", async ({ page }) => {
  await open(page, "/leaderboards");
  const text = await page.locator("main").innerText();
  expect(text).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}/i);
  expect(text).not.toMatch(/(?:\+44|\b0)7\d{3}\s?\d{6}\b/);
});

for (const [role, email, home] of [
  ["Agent", "agent@proplink.test", "/agent"],
  ["Investor", "investor@proplink.test", "/investor"],
  ["Landlord", "landlord@proplink.test", "/landlord"],
] as const) {
  test(`${role}: achievements panel and reviews page`, async ({ page }) => {
    await login(page, email, PASSWORD);
    await open(page, home);
    await expect(page.getByText("Achievements", { exact: true }).first()).toBeVisible();
    await open(page, "/account/reviews");
  });
}

test("Admin: review queue, appeals and platform settings", async ({ page }) => {
  await loginAsAdmin(page);
  await open(page, "/admin/reviews");
  await expect(page.getByText(/^Appeals \(\d+\)$/)).toBeVisible();
  await open(page, "/admin/settings/platform");
  await expect(page.getByText(/Subscribers hear of new rounds early/)).toBeVisible();
});
