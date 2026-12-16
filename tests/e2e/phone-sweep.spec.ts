import { expect, test } from "@playwright/test";

import { loginAsAdmin } from "./helpers/adminSession";
import { closeDb, hasDb } from "./helpers/db";
import { login } from "./helpers/login";
import { checkPages } from "./helpers/pageChecks";

/**
 * The signed-in pages that no other spec opens at phone width, at 375px
 * (the narrowest common phone): each has a heading, no sideways scrolling
 * and no serious axe violation. journeys.spec.ts and v3-pipeline.spec.ts
 * already cover the main pages of each role on the `mobile` project; this
 * fills the gaps, one seeded account per role (admin-a5.spec.ts covers the
 * main Admin pages at 375px).
 */
test.skip(!hasDb, "requires the development database");
test.use({ viewport: { width: 375, height: 812 }, bypassCSP: true });

test.afterAll(async () => {
  await closeDb();
});

const ROLES: { email: string; routes: string[] }[] = [
  {
    email: "agent@proplink.test",
    routes: [
      "/agent/visits",
      "/agent/listings/new",
      "/agent/projects/new",
      "/messages",
      "/account/profile",
      "/account/notifications",
      "/account/reviews",
    ],
  },
  {
    email: "landlord@proplink.test",
    routes: ["/landlord/listings/new", "/messages", "/account/profile"],
  },
  {
    email: "investor@proplink.test",
    routes: [
      "/investor/profile",
      "/investor/saved",
      "/investor/projects/compare",
      "/messages",
    ],
  },
  {
    email: "buyer@proplink.test",
    routes: ["/messages", "/account/profile", "/account/notifications"],
  },
];

for (const role of ROLES) {
  test(`${role.email.split("@")[0]} pages at 375px`, async ({ page }) => {
    test.setTimeout(300_000);
    await login(page, role.email, "Password123!");
    expect(await checkPages(page, role.routes)).toEqual([]);
  });
}

test("Admin pages at 375px", async ({ page }) => {
  test.setTimeout(600_000);
  await loginAsAdmin(page);
  expect(
    await checkPages(page, [
      "/admin/fees",
      "/admin/site-visits",
      "/admin/solicitors",
      "/admin/resales",
      "/admin/announcements",
      "/admin/agents/invites",
      "/admin/agents/companies",
      "/admin/agents/migration",
      "/admin/settings/uploads",
      "/admin/settings/track-record",
      "/admin/landlord-listings/new",
      "/admin/projects/new",
    ]),
  ).toEqual([]);
});
