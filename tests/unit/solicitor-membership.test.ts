import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ db: {} }));

import {
  applicationSchema,
  feeScheduleSchema,
  missingForSubmission,
} from "@/services/solicitorMembership/membership";

const complete = {
  firmName: "Test & Co",
  sraFirmNumber: "123456",
  sraSolicitorId: "654321",
  officeAddress: "1 High Street, Leeds",
  regions: ["North West"],
  experienceYears: 10,
  insurerName: "Insurer",
  insuranceCoverGBP: BigInt(300000000),
  insuranceRenewsOn: new Date("2030-01-01T00:00:00Z"),
  documentKinds: ["SRA_AUTHORISATION", "INSURANCE_CERTIFICATE"] as const,
  hasFeeSchedule: true,
  today: new Date("2026-12-14T12:00:00Z"),
};

describe("solicitor application (ADR-095)", () => {
  it("is ready only with firm details, both documents and a fee schedule", () => {
    expect(
      missingForSubmission({ ...complete, documentKinds: [...complete.documentKinds] }),
    ).toEqual([]);
    expect(
      missingForSubmission({
        ...complete,
        documentKinds: ["SRA_AUTHORISATION"],
        hasFeeSchedule: false,
        regions: [],
      }),
    ).toEqual([
      "At least one region",
      "Professional indemnity insurance certificate",
      "Fixed fee schedule",
    ]);
  });

  it("refuses expired insurance", () => {
    expect(
      missingForSubmission({
        ...complete,
        documentKinds: [...complete.documentKinds],
        insuranceRenewsOn: new Date("2026-12-01T00:00:00Z"),
      }),
    ).toEqual(["Insurance that has not expired"]);
  });

  it("checks SRA numbers and regions from the fixed list", () => {
    expect(applicationSchema.safeParse({ sraFirmNumber: "12a" }).success).toBe(false);
    expect(applicationSchema.safeParse({ regions: ["Mars"] }).success).toBe(false);
    const ok = applicationSchema.safeParse({
      sraFirmNumber: "123456",
      insuranceCover: "1500.50",
    });
    expect(ok.success && ok.data.insuranceCover).toBe(BigInt(150050));
  });

  it("needs at least one fixed fee in a schedule; disbursements alone are not enough", () => {
    expect(
      feeScheduleSchema.safeParse({
        items: [{ kind: "DISBURSEMENT", label: "Search fees", amount: "200" }],
      }).success,
    ).toBe(false);
    expect(
      feeScheduleSchema.safeParse({
        items: [{ kind: "FEE", label: "JV agreement", amount: "1500" }],
      }).success,
    ).toBe(true);
  });
});
