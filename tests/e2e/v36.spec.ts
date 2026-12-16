import { test, expect, type Page } from "@playwright/test";

import { loginAsAdmin } from "./helpers/adminSession";
import { hasDb } from "./helpers/db";
import { login } from "./helpers/login";

// V3-6 (ADR-105 to ADR-107): the new screens render. Read-only; uses the seed
// accounts on the development database. The chat checks run only when the
// account already has a chat there.
test.skip(!hasDb, "requires DATABASE_URL/.env.local");

const PASSWORD = "Password123!";

async function open(page: Page, route: string) {
  const errors: string[] = [];
  const onError = (error: Error) => errors.push(error.message);
  page.on("pageerror", onError);
  const response = await page.goto(route);
  await page.waitForLoadState("load");
  expect(response?.status(), `${route} status`).toBeLessThan(400);
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({
    timeout: 30_000,
  });
  await expect(page.getByText(/A server error occurred|Application error/)).toHaveCount(
    0,
  );
  page.off("pageerror", onError);
  expect(errors, `${route} page errors`).toEqual([]);
}

test("Agent: the push switch, and the calls panel and contact warning in a chat", async ({
  page,
}) => {
  await login(page, "agent@proplink.test", PASSWORD);
  await open(page, "/account/notifications");
  await expect(page.getByTestId("push-toggle")).toBeVisible();
  await expect(page.getByTestId("push-toggle")).toContainText(
    "never what it says or who sent it",
  );

  await open(page, "/messages");
  const chat = page.locator('a[href^="/messages/"]').first();
  test.skip((await chat.count()) === 0, "the Agent seed account has no chat");
  await chat.click();
  await expect(page.getByTestId("calls-panel")).toBeVisible({ timeout: 30_000 });
  const box = page.getByRole("textbox").last();
  if (await box.isEditable()) {
    await box.fill("Call me on 07700 900123");
    await box.press("Enter");
    await expect(page.getByTestId("contact-warning")).toBeVisible();
    // Do not send: this check leaves the chat as it found it.
    await page.getByRole("button", { name: "Edit message" }).click();
    await expect(page.getByTestId("contact-warning")).toHaveCount(0);
  }
});

test("Admin: the contact-detail log on the chats page", async ({ page }) => {
  await loginAsAdmin(page);
  await open(page, "/admin/chats");
  await expect(page.getByText(/Contact details typed in chat/)).toBeVisible();
});

test("the mock call room refuses a link that is not signed", async ({ page }) => {
  await login(page, "agent@proplink.test", PASSWORD);
  const response = await page.goto(
    "/calls/00000000-0000-4000-8000-000000000000/room?p=x&e=1&t=bad",
  );
  expect(response?.status()).toBeLessThan(500);
  await expect(page.getByText(/video is not connected/i)).toHaveCount(0);
});
