import { test, expect } from "@playwright/test";

test.describe("auth pages", () => {
  test("register page offers role selection and GDPR consent", async ({ page }) => {
    await page.goto("/register");

    await expect(
      page.getByRole("heading", { name: /create your account/i }),
    ).toBeVisible();

    // Public sign-up is Landlord, Investor, Buyer and (ADR-095, Brief v3.0 §3)
    // Solicitor, who applies and waits for an Admin. Agent is invite-only;
    // Admin and Advertiser are Admin-created.
    await expect(page.getByRole("radio")).toHaveCount(4);
    await expect(page.getByRole("radio", { name: /solicitor/i })).toBeAttached();
    await expect(page.getByRole("radio", { name: /landlord/i })).toBeAttached();
    await expect(page.getByRole("radio", { name: /investor/i })).toBeAttached();
    await expect(page.getByRole("radio", { name: /buyer/i })).toBeAttached();
    for (const hidden of [/agent/i, /admin/i, /advertiser/i]) {
      await expect(page.getByRole("radio", { name: hidden })).toHaveCount(0);
    }

    await expect(page.getByRole("checkbox")).toBeAttached();
    // Scoped to the form — the global cookie banner also mentions the policy.
    await expect(page.locator("form").getByText(/privacy policy/i)).toBeVisible();
  });

  test("login page renders credentials form", async ({ page }) => {
    await page.goto("/login");

    await expect(page.getByRole("heading", { name: /log in/i })).toBeVisible();
    await expect(page.getByLabel("Email")).toBeVisible();
    await expect(page.getByLabel("Password", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Show password" })).toBeVisible();
    await expect(page.getByRole("button", { name: /log in/i })).toBeVisible();
  });
});
