import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { as, fundedProject } from "../helpers/project-flow";
import { person, retirePeople } from "../helpers/project-fixtures";
import { assertSafeIntegrationDatabase } from "../helpers/test-database-safety";

vi.mock("server-only", () => ({}));
vi.mock("@/services/auth/supabaseAuthService", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/auth/supabaseAuthService")>();
  return { ...actual, consumeRateLimits: vi.fn().mockResolvedValue(true) };
});
vi.mock("@/services/email/mailer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/services/email/mailer")>();
  return Object.fromEntries(
    Object.entries(actual).map(([key, value]) => [
      key,
      typeof value === "function" && key.startsWith("send")
        ? vi.fn().mockResolvedValue({ sent: true })
        : value,
    ]),
  );
});

import { Role } from "@/generated/prisma/enums";
import {
  clientAccountView,
  myClientAccount,
  recordClientPayment,
  recordSourceOfFundsCheck,
  voidClientPayment,
} from "@/services/projects/clientAccount";
import { solicitorDashboard } from "@/services/projects/solicitorDashboard";
import { recordFundStatus } from "@/services/projects/works";

/**
 * The Solicitor's client-account view (ADR-102, migration 20261215050000;
 * Brief §6): funds in, source-of-funds checks, payments out. Tracking only.
 */
const hasDb = assertSafeIntegrationDatabase(process.env.DATABASE_URL);
let client: Client;

beforeAll(async () => {
  if (!hasDb) return;
  client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
});

afterAll(async () => {
  if (!hasDb) return;
  await retirePeople(client);
  await client.end();
});

describe.skipIf(!hasDb)("client-account view (Brief §6)", () => {
  it("tracks funds in, checks and payments out; each party sees only their own", async () => {
    const p = await fundedProject(client);
    const sol = as(p.solicitor, Role.SOLICITOR);
    const [leadPledge, coPledge] = p.pledgeIds;

    // Funds in (ADR-049) before any check: flagged.
    expect(await recordFundStatus(sol, leadPledge, { status: "RECEIVED" })).toEqual({
      ok: true,
    });
    let view = await clientAccountView(sol, p.projectId);
    expect(view?.totals.inGBP).toBe(BigInt(6_000_000));
    expect(view?.pledges.find((row) => row.pledgeId === leadPledge)).toMatchObject({
      receivedBeforeCheck: true,
      sourceOfFunds: null,
    });

    // Checks: a failure needs a reason; the latest counts.
    expect(
      await recordSourceOfFundsCheck(sol, coPledge, { status: "FAILED" }),
    ).toMatchObject({ ok: false });
    expect(
      await recordSourceOfFundsCheck(sol, leadPledge, { status: "IN_PROGRESS" }),
    ).toEqual({ ok: true });
    expect(await recordSourceOfFundsCheck(sol, leadPledge, { status: "PASSED" })).toEqual(
      {
        ok: true,
      },
    );
    view = await clientAccountView(sol, p.projectId);
    expect(view?.pledges.find((row) => row.pledgeId === leadPledge)).toMatchObject({
      receivedBeforeCheck: false,
      sourceOfFunds: { status: "PASSED" },
    });

    // Payments out: to a party, or a named outsider; never both or neither.
    const paid = await recordClientPayment(sol, p.projectId, {
      kind: "WORKS_COSTS",
      payeeName: "Leeds Build Ltd",
      amount: "15000",
      paidOn: "2026-12-01",
      reference: "Invoice 4471",
    });
    expect(paid.ok).toBe(true);
    expect(
      await recordClientPayment(sol, p.projectId, {
        kind: "AGENT_FEE",
        payeeId: p.agent.profileId,
        amount: "2000",
        paidOn: "2026-12-02",
      }),
    ).toMatchObject({ ok: true });
    expect(
      await recordClientPayment(sol, p.projectId, {
        kind: "OTHER",
        amount: "10",
        paidOn: "2026-12-02",
      }),
    ).toMatchObject({ ok: false });
    expect(
      await recordClientPayment(sol, p.projectId, {
        kind: "OTHER",
        amount: "10",
        paidOn: "2099-01-01",
        payeeName: "Someone",
      }),
    ).toMatchObject({ ok: false });
    // The database refuses a payee who is not on the project.
    const outsider = await person(client, "INVESTOR");
    expect(
      await recordClientPayment(sol, p.projectId, {
        kind: "PROFIT_SHARE",
        payeeId: outsider.profileId,
        amount: "10",
        paidOn: "2026-12-02",
      }),
    ).toMatchObject({ ok: false, status: 409 });

    view = await clientAccountView(sol, p.projectId);
    expect(view?.totals).toEqual({
      inGBP: BigInt(6_000_000),
      outGBP: BigInt(1_700_000),
      heldGBP: BigInt(4_300_000),
    });

    // Voided once with a reason, never edited or deleted.
    if (!paid.ok) return;
    expect(await voidClientPayment(sol, paid.data.paymentId, "")).toMatchObject({
      ok: false,
    });
    expect(
      await voidClientPayment(
        sol,
        paid.data.paymentId,
        "Entered against the wrong project",
      ),
    ).toEqual({ ok: true });
    expect(await voidClientPayment(sol, paid.data.paymentId, "Again")).toMatchObject({
      ok: false,
      status: 409,
    });
    await expect(
      client.query(
        `UPDATE public.project_client_payments SET "amountGBP" = 1 WHERE id = $1`,
        [paid.data.paymentId],
      ),
    ).rejects.toThrow();
    await expect(
      client.query(`DELETE FROM public.project_client_payments WHERE id = $1`, [
        paid.data.paymentId,
      ]),
    ).rejects.toThrow();
    await expect(
      client.query(
        `DELETE FROM public.project_source_of_funds_checks WHERE "projectId" = $1`,
        [p.projectId],
      ),
    ).rejects.toThrow();
    view = await clientAccountView(sol, p.projectId);
    expect(view?.totals.outGBP).toBe(BigInt(200_000));

    // Parties: only their own check and payments; nobody else's account.
    expect(await clientAccountView(as(p.lead, Role.INVESTOR), p.projectId)).toBeNull();
    expect(await clientAccountView(as(p.agent, Role.AGENT), p.projectId)).toBeNull();
    expect(await myClientAccount(as(p.lead, Role.INVESTOR), p.projectId)).toMatchObject({
      sourceOfFunds: { status: "PASSED" },
      payments: [],
    });
    const agentView = await myClientAccount(as(p.agent, Role.AGENT), p.projectId);
    expect(agentView?.payments.map((row) => row.amountGBP)).toEqual([BigInt(200_000)]);
    expect(await myClientAccount(as(p.co, Role.INVESTOR), p.projectId)).toBeNull();
    expect(await myClientAccount(as(outsider, Role.INVESTOR), p.projectId)).toBeNull();

    // Only the project's Solicitor records; Admin reads.
    const otherSolicitor = await person(client, "SOLICITOR");
    expect(
      await recordSourceOfFundsCheck(as(otherSolicitor, Role.SOLICITOR), coPledge, {
        status: "PASSED",
      }),
    ).toMatchObject({ ok: false, status: 404 });
    expect(await clientAccountView(as(p.admin, Role.ADMIN), p.projectId)).not.toBeNull();
  }, 180_000);

  it("summarises each project on the Solicitor's dashboard (V3-4 task 10)", async () => {
    const p = await fundedProject(client);
    const sol = as(p.solicitor, Role.SOLICITOR);
    await recordFundStatus(sol, p.pledgeIds[1], { status: "RECEIVED" });
    const rows = await solicitorDashboard(sol);
    const row = rows.find((card) => card.id === p.projectId);
    expect(row).toMatchObject({
      settlement: "NOT_SOLD",
      awaitingSignature: [],
      correctionsAwaitingAdmin: 0,
      unreadMessages: 0,
      clientAccount: { heldGBP: BigInt(4_000_000), awaitingCheck: 1 },
    });
    expect(row?.parties.map((party) => party.role).sort()).toEqual(
      ["Agent", "Co-Investor", "Landlord", "Lead Investor"].sort(),
    );
    // Investors pledge only with approved KYC (fixtures approve them).
    expect(row?.parties.find((party) => party.role === "Co-Investor")?.kycStatus).toBe(
      "APPROVED",
    );
    // Nobody else's projects; nothing for other roles.
    const other = await person(client, "SOLICITOR");
    expect(await solicitorDashboard(as(other, Role.SOLICITOR))).toEqual([]);
    expect(await solicitorDashboard(as(p.agent, Role.AGENT))).toEqual([]);
  }, 180_000);
});
