import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: {} }));

import { Role } from "@/generated/prisma/enums";
import { NOT_YET_AVAILABLE, resolveLegalGates } from "@/env";
import { submitCoInvestorOffer } from "@/services/projects/coInvestorCompetition";
import { submitLeadProposal } from "@/services/projects/leadCompetition";
import { submitSolicitorBid } from "@/services/projects/solicitorCompetition";

/**
 * ADR-109 (Brief §14): features waiting for a lawyer's sign-off are on in
 * development and tests, and off in production until switched on.
 */
const actor = (role: Role) => ({
  profileId: "11111111-1111-4111-8111-111111111111",
  legacyUserId: "legacy-gate",
  role,
});
const PROJECT = "22222222-2222-4222-8222-222222222222";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("legal gates (ADR-109)", () => {
  it("are off in production and on elsewhere when unset", () => {
    expect(resolveLegalGates({}, true)).toEqual({
      LEAD_COMPETITION_ENABLED: false,
      SOLICITOR_COMPETITION_ENABLED: false,
      CO_INVESTOR_OFFERS_ENABLED: false,
    });
    expect(resolveLegalGates({}, false)).toEqual({
      LEAD_COMPETITION_ENABLED: true,
      SOLICITOR_COMPETITION_ENABLED: true,
      CO_INVESTOR_OFFERS_ENABLED: true,
    });
  });

  it("follow an explicit setting in either environment", () => {
    expect(
      resolveLegalGates({ CO_INVESTOR_OFFERS_ENABLED: true }, true)
        .CO_INVESTOR_OFFERS_ENABLED,
    ).toBe(true);
    expect(
      resolveLegalGates({ LEAD_COMPETITION_ENABLED: false }, false)
        .LEAD_COMPETITION_ENABLED,
    ).toBe(false);
  });

  it("refuses a Lead proposal while its switch is off", async () => {
    vi.stubEnv("LEAD_COMPETITION_ENABLED", "false");
    expect(await submitLeadProposal(actor(Role.INVESTOR), PROJECT, {})).toEqual({
      ok: false,
      error: NOT_YET_AVAILABLE,
      status: 403,
    });
  });

  it("refuses a Solicitor bid while its switch is off", async () => {
    vi.stubEnv("SOLICITOR_COMPETITION_ENABLED", "false");
    expect(await submitSolicitorBid(actor(Role.SOLICITOR), PROJECT, {})).toEqual({
      ok: false,
      error: NOT_YET_AVAILABLE,
      status: 403,
    });
  });

  it("refuses a Co-Investor offer while its switch is off", async () => {
    vi.stubEnv("CO_INVESTOR_OFFERS_ENABLED", "false");
    expect(await submitCoInvestorOffer(actor(Role.INVESTOR), PROJECT, {})).toEqual({
      ok: false,
      error: NOT_YET_AVAILABLE,
      status: 403,
    });
  });
});
