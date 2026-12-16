import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";

import { createAccount, PASSWORD, retireAccount, type Account } from "./helpers/accounts";
import { loginAsAdmin } from "./helpers/adminSession";
import { closeDb, hasDb, q } from "./helpers/db";
import { login } from "./helpers/login";
import { checkPages } from "./helpers/pageChecks";
import { runId } from "./helpers/runId";

/**
 * V3-7 task 2: the Brief v3.0 pages on desktop and on a phone (the
 * `chromium` and `mobile` projects), each with a heading, no sideways
 * scrolling and no serious axe violation, plus the automated-decision loop
 * end to end (ADR-108): a member reads how their result was worked out,
 * asks for a review, an Admin decides it, and the member sees the answer.
 *
 * The competitions themselves (opening, sealed entries, scoring, offers)
 * are exercised on the real database in tests/integration; this spec sets up
 * one stored result directly. Scoring runs and appeals are append-only, so
 * each run leaves one decided appeal behind in the development database.
 */
test.skip(!hasDb, "requires the development database");
test.describe.configure({ mode: "serial" });
test.use({ bypassCSP: true });

const RUN = runId("v3pipe")
  .replace(/[^a-z0-9-]/gi, "")
  .toLowerCase();
const RUN_ID = randomUUID();
const MY_ENTRY = randomUUID();
const REASON = `Browser check ${RUN}: my fee was entered correctly but scored as if doubled.`;

let agent: Account;

const factor = (key: string, label: string, weight: number, score: number) => ({
  key,
  label,
  weight,
  value: score,
  score,
  points: (weight * score) / 100,
});

test.beforeAll(async () => {
  agent = await createAccount("AGENT", RUN);
  const mine = [
    factor("reviews", "Reviews", 40, 50),
    factor("fee", "Fee", 30, 60),
    factor("valuation", "Valuation", 20, 80),
    factor("timeline", "Timeline", 10, 100),
  ];
  const other = mine.map((item) => ({ ...item, score: 90, points: item.weight * 0.9 }));
  const winner = randomUUID();
  await q(
    `INSERT INTO public.scoring_runs (id, competition, "contextId", "settingsVersion", weights, entries, results, "winnerEntryId")
     VALUES ($1, 'AGENT', $2, 0, $3::jsonb, '[]'::jsonb, $4::jsonb, $5)`,
    [
      RUN_ID,
      randomUUID(),
      JSON.stringify({ reviews: 40, fee: 30, valuation: 20, timeline: 10 }),
      JSON.stringify([
        {
          id: winner,
          ownerId: null,
          rank: 1,
          total: 90,
          penalised: false,
          tied: false,
          breakdown: other,
        },
        {
          id: MY_ENTRY,
          ownerId: agent.profileId,
          rank: 2,
          total: 64,
          penalised: false,
          tied: false,
          breakdown: mine,
        },
      ]),
      winner,
    ],
  );
});

test.afterAll(async () => {
  if (agent) await retireAccount(agent);
  await closeDb();
});

test("A member reads how their result was worked out and asks for a review", async ({
  page,
}) => {
  test.setTimeout(300_000);
  await login(page, agent.email, PASSWORD);
  await page.goto("/account/results");
  const results = page.getByTestId("scored-results");
  await expect(results).toContainText(
    "You ranked 2 of 2 with a score of 64.00 out of 100",
  );
  await expect(results).toContainText("You were not chosen");
  await expect(results.getByRole("rowheader", { name: /Fee/ })).toBeVisible();
  expect(await checkPages(page, ["/account/results", "/account/notifications"])).toEqual(
    [],
  );
  await page.goto("/account/results");
  await page.getByLabel("Why the result is wrong").fill(REASON);
  await page.getByRole("button", { name: "Ask for a review" }).click();
  await expect(page.getByTestId("appeal-status")).toContainText(
    "You appealed this result",
  );
});

test("An Admin decides the appeal, and the v3.0 Admin pages pass the checks", async ({
  page,
}) => {
  test.setTimeout(420_000);
  await loginAsAdmin(page);
  await page.goto("/admin/lead-competitions");
  const appeal = page
    .getByTestId("open-appeals")
    .getByRole("listitem")
    .filter({ hasText: REASON });
  await expect(appeal).toContainText("Agents ranking");
  const reject = appeal.locator("form").filter({
    has: page.getByRole("button", { name: "Reject" }),
  });
  await reject
    .getByPlaceholder("Note to the member")
    .fill("Checked: the fee was scored as entered.");
  await reject.getByRole("button", { name: "Reject" }).click();
  await expect(
    page.getByTestId("open-appeals").getByRole("listitem").filter({ hasText: REASON }),
  ).toHaveCount(0);
  expect(
    await checkPages(page, [
      "/admin/lead-competitions",
      "/admin/agent-rounds",
      "/admin/co-investor-rounds",
      "/admin/solicitors/competitions",
      "/admin/solicitor-applications",
      "/admin/reviews",
      "/admin/chats",
      "/admin/valuation-gaps",
      "/admin/settings/platform",
    ]),
  ).toEqual([]);
});

test("The member sees the Admin's answer", async ({ page }) => {
  await login(page, agent.email, PASSWORD);
  await page.goto("/account/results");
  await expect(page.getByTestId("appeal-status")).toContainText(
    "Your appeal was not upheld. PropLink said: Checked: the fee was scored as entered.",
  );
});

test("Seeded Agent and Investor: v3.0 pages pass the checks", async ({ page }) => {
  test.setTimeout(420_000);
  await login(page, "agent@proplink.test", PASSWORD);
  expect(
    await checkPages(page, ["/agent/marketplace", "/agent/projects", "/account/results"]),
  ).toEqual([]);
  await page.context().clearCookies();
  await login(page, "investor@proplink.test", PASSWORD);
  expect(
    await checkPages(page, [
      "/investor/projects",
      "/account/results",
      "/account/reviews",
    ]),
  ).toEqual([]);
});

test("Public v3.0 pages: rules, leaderboards, privacy and terms", async ({ page }) => {
  test.setTimeout(300_000);
  await page.addInitScript(() => {
    window.localStorage.setItem("proplink-cookie-consent", "essential");
  });
  expect(
    await checkPages(page, ["/how-scoring-works", "/leaderboards", "/privacy", "/terms"]),
  ).toEqual([]);
  await page.goto("/privacy");
  await expect(page.getByRole("heading", { name: "Automatic decisions" })).toBeVisible();
  await page.goto("/terms");
  await expect(page.getByRole("heading", { name: "Platform fee" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Keeping deals on PropLink" }),
  ).toBeVisible();
});
