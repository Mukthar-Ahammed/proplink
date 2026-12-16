import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => {
  const db = {
    siteVisit: { findFirst: vi.fn() },
    mandate: { findFirst: vi.fn() },
    landlordListing: { findFirst: vi.fn() },
    profile: { findUnique: vi.fn() },
    uploadedFile: { findUnique: vi.fn() },
    agentPropertyReport: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      upsert: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    agentReportCondition: { deleteMany: vi.fn(), createMany: vi.fn() },
    agentReportBudgetItem: {
      deleteMany: vi.fn(),
      createMany: vi.fn(),
      findMany: vi.fn(),
    },
    agentReportComparable: {
      deleteMany: vi.fn(),
      createMany: vi.fn(),
      findMany: vi.fn(),
    },
    agentReportFile: {
      groupBy: vi.fn(),
      upsert: vi.fn(),
      delete: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    agentPropertyReportVersion: { create: vi.fn() },
    // ADR-111: illustrative pictures.
    agentReportIllustration: { findMany: vi.fn(), count: vi.fn(), deleteMany: vi.fn() },
    $transaction: vi.fn(),
  };
  db.$transaction.mockImplementation(async (arg: unknown) =>
    typeof arg === "function" ? (arg as (tx: typeof db) => unknown)(db) : arg,
  );
  return { db };
});
vi.mock("@/services/admin/audit", () => ({ writeAudit: vi.fn() }));
vi.mock("@/services/landlord/priceAgreement", () => ({ checkValuationGap: vi.fn() }));
vi.mock("@/services/auth/supabaseAuthService", () => ({ consumeRateLimits: vi.fn() }));
vi.mock("@/services/email/mailer", () => ({ sendAgentReportEmail: vi.fn() }));
vi.mock("@/services/ai/listingAssistant", () => ({ draftReportWithAi: vi.fn() }));
vi.mock("@/services/uploads/pipeline", () => ({
  createDownloadLink: vi.fn(async (_a: unknown, id: string) => ({
    ok: true,
    url: `/own/${id}`,
  })),
  createGrantedDownloadLink: vi.fn(async (viewer: string, id: string) => ({
    ok: true,
    url: `/granted/${viewer}/${id}`,
  })),
}));
vi.mock("@/services/landlord/marketplace", async (original) => ({
  ...(await original<typeof import("@/services/landlord/marketplace")>()),
  isVerifiedAgent: vi.fn(),
  notifyProfile: vi.fn(),
}));

import { KycStatus, Role } from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { writeAudit } from "@/services/admin/audit";
import { checkValuationGap } from "@/services/landlord/priceAgreement";
import { draftReportWithAi } from "@/services/ai/listingAssistant";
import { consumeRateLimits } from "@/services/auth/supabaseAuthService";
import { isVerifiedAgent, notifyProfile } from "@/services/landlord/marketplace";
import {
  attachReportFile,
  investorReportView,
  listReportsForOwner,
  missingForReport,
  saveReport,
  submitReport,
  writeReportDescription,
  type ReportSnapshot,
} from "@/services/landlord/propertyReports";

const mockDb = vi.mocked(db, true);
const AGENT = {
  profileId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  legacyUserId: "agent-1",
  role: Role.AGENT,
};
const LANDLORD = {
  profileId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  legacyUserId: "landlord-1",
  role: Role.LANDLORD,
  kycStatus: KycStatus.APPROVED,
};
const INVESTOR = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const LISTING = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const FILE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const REPORT = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const LISTING_ROW = {
  id: LISTING,
  title: "Terrace",
  ownerId: LANDLORD.profileId,
  addressLine1: "12 Mill Lane",
  postcode: "LS6 2AB",
  city: "Leeds",
  propertyKind: "PROPERTY",
  propertyType: "Terraced house",
};
const AREAS = [
  "ROOF",
  "STRUCTURE",
  "DAMP",
  "WINDOWS",
  "ELECTRICS",
  "HEATING_PLUMBING",
  "KITCHEN",
  "BATHROOM",
  "EXTERIOR",
];
const COMPLETE = {
  id: REPORT,
  version: 0,
  title: "Three-bed terrace needing refurbishment",
  description:
    "A solid Victorian terrace with a sound structure that needs a full refurbishment inside, with a new roof covering.",
  descriptionSource: "AGENT",
  bedrooms: 3,
  bathrooms: 1,
  receptions: 2,
  floorAreaSqm: 92,
  plotAreaSqm: null,
  tenure: "FREEHOLD",
  leaseYears: null,
  epcRating: "E",
  councilTaxBand: "B",
  yearBuilt: 1900,
  parking: false,
  garden: true,
  worksLowGBP: BigInt(2_800_000),
  worksHighGBP: BigInt(3_500_000),
  worksNotes: "Roof £8,000",
  valueNowGBP: BigInt(15_000_000),
  valueAfterWorksGBP: BigInt(21_000_000),
  conditions: AREAS.map((area) => ({
    area,
    rating: area === "ROOF" ? "POOR" : "FAIR",
    note: null,
  })),
  files: [
    { fileId: FILE, kind: "PHOTO", label: "Front", isCover: true },
    { fileId: "f2", kind: "PHOTO", label: "Kitchen", isCover: false },
    { fileId: "f3", kind: "PHOTO", label: null, isCover: false },
    { fileId: "f4", kind: "EPC_CERTIFICATE", label: "EPC", isCover: false },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(consumeRateLimits).mockResolvedValue(true);
  vi.mocked(isVerifiedAgent).mockResolvedValue(true);
  mockDb.siteVisit.findFirst.mockResolvedValue({
    id: "visit",
    confirmedSlot: new Date("2026-12-03T10:00:00Z"),
  } as never);
  mockDb.mandate.findFirst.mockResolvedValue(null);
  mockDb.landlordListing.findFirst.mockResolvedValue(LISTING_ROW as never);
  mockDb.agentReportBudgetItem.findMany.mockResolvedValue([] as never);
  mockDb.agentReportComparable.findMany.mockResolvedValue([] as never);
  mockDb.agentReportIllustration.findMany.mockResolvedValue([] as never);
  mockDb.agentReportIllustration.count.mockResolvedValue(0 as never);
  mockDb.agentPropertyReport.findUnique.mockResolvedValue({
    id: REPORT,
    description: null,
    descriptionSource: null,
  } as never);
  mockDb.agentPropertyReport.updateMany.mockResolvedValue({ count: 1 });
  mockDb.profile.findUnique.mockResolvedValue({
    name: "A",
    companyCheck: null,
    legacyUser: { agentProfiles: [{ agencyName: "Smith Estates" }] },
  } as never);
});

describe("access (OD-39)", () => {
  it("needs a completed visit or the mandate", async () => {
    mockDb.siteVisit.findFirst.mockResolvedValue(null);
    expect(await saveReport(AGENT, LISTING, {})).toMatchObject({
      ok: false,
      status: 403,
    });
    mockDb.mandate.findFirst.mockResolvedValue({ id: "m" } as never);
    expect(await saveReport(AGENT, LISTING, {})).toMatchObject({ ok: true });
    // Scoped to this Agent.
    expect(mockDb.siteVisit.findFirst.mock.calls[0][0]).toMatchObject({
      where: { listingId: LISTING, agentId: AGENT.profileId, status: "COMPLETED" },
    });
  });

  it("checks the rate limit and the agent's verification", async () => {
    vi.mocked(consumeRateLimits).mockResolvedValueOnce(false);
    expect(await saveReport(AGENT, LISTING, {})).toMatchObject({ status: 429 });
    vi.mocked(isVerifiedAgent).mockResolvedValueOnce(false);
    expect(await saveReport(AGENT, LISTING, {})).toMatchObject({ status: 403 });
  });
});

describe("saveReport", () => {
  it("stores pence and conditions, and keeps contact details out", async () => {
    const result = await saveReport(AGENT, LISTING, {
      title: "Terrace",
      description: "Call 07700 900123 for keys",
      bedrooms: "3",
      worksLow: "28,000",
      worksHigh: "35000",
      valueNow: "£150,000",
      tenure: "FREEHOLD",
      parking: "no",
      conditions: [
        { area: "ROOF", rating: "POOR", note: "Slipped tiles" },
        { area: "DAMP", rating: "", note: "" },
      ],
    });
    expect(result).toEqual({ ok: true });
    const data = mockDb.agentPropertyReport.update.mock.calls[0][0].data;
    expect(data).toMatchObject({
      bedrooms: 3,
      worksLowGBP: BigInt(2_800_000),
      worksHighGBP: BigInt(3_500_000),
      valueNowGBP: BigInt(15_000_000),
      parking: false,
      description: "Call [removed] for keys",
      descriptionSource: "AGENT",
    });
    expect(mockDb.agentReportCondition.createMany.mock.calls[0][0]).toEqual({
      data: [{ reportId: REPORT, area: "ROOF", rating: "POOR", note: "Slipped tiles" }],
    });
  });

  it.each([
    [{ title: "On Mill Lane" }, /street and full postcode/],
    [{ description: "Located at LS6 2AB" }, /street and full postcode/],
    [
      { conditions: [{ area: "ROOF", rating: "POOR", note: "12 mill lane roof" }] },
      /street/,
    ],
    [{ worksLow: "5000", worksHigh: "100" }, /low works estimate/],
    [{ leaseYears: "80", tenure: "FREEHOLD" }, /leasehold/],
    [{ worksLow: "lots" }, /pounds/],
    [{ bedrooms: "99" }, /./],
    [{ councilTaxBand: "Z" }, /band/],
    [{ agentId: "someone" }, /./],
  ])("refuses %j", async (input, error) => {
    const result = await saveReport(AGENT, LISTING, input);
    expect(result).toMatchObject({ ok: false });
    expect(result.ok ? "" : result.error).toMatch(error);
    expect(mockDb.agentPropertyReport.update).not.toHaveBeenCalled();
  });
});

describe("attachReportFile", () => {
  beforeEach(() => {
    mockDb.agentReportFile.groupBy.mockResolvedValue([] as never);
  });

  it("attaches the agent's own clean upload; the first photo is the cover", async () => {
    mockDb.uploadedFile.findUnique.mockResolvedValue({
      ownerId: AGENT.profileId,
      status: "AVAILABLE",
      previewable: true,
    } as never);
    expect(await attachReportFile(AGENT, LISTING, FILE, "PHOTO", "Kitchen")).toEqual({
      ok: true,
    });
    expect(mockDb.agentReportFile.upsert.mock.calls[0][0].create).toMatchObject({
      reportId: REPORT,
      fileId: FILE,
      kind: "PHOTO",
      label: "Kitchen",
      isCover: true,
    });
  });

  it("refuses someone else's file, a non-image photo, and too many photos", async () => {
    mockDb.uploadedFile.findUnique.mockResolvedValueOnce({
      ownerId: "x",
      status: "AVAILABLE",
      previewable: true,
    } as never);
    expect(await attachReportFile(AGENT, LISTING, FILE, "PHOTO", "")).toMatchObject({
      status: 404,
    });
    mockDb.uploadedFile.findUnique.mockResolvedValue({
      ownerId: AGENT.profileId,
      status: "AVAILABLE",
      previewable: false,
    } as never);
    expect(await attachReportFile(AGENT, LISTING, FILE, "PHOTO", "")).toMatchObject({
      ok: false,
    });
    mockDb.uploadedFile.findUnique.mockResolvedValue({
      ownerId: AGENT.profileId,
      status: "AVAILABLE",
      previewable: true,
    } as never);
    mockDb.agentReportFile.groupBy.mockResolvedValue([
      { kind: "PHOTO", _count: { _all: 40 } },
    ] as never);
    expect(await attachReportFile(AGENT, LISTING, FILE, "PHOTO", "")).toMatchObject({
      error: "Up to 40 photos",
    });
    expect(
      await attachReportFile(AGENT, LISTING, FILE, "PHOTO", "12 Mill Lane front"),
    ).toMatchObject({ ok: false });
    expect(mockDb.agentReportFile.upsert).not.toHaveBeenCalled();
  });
});

describe("missingForReport", () => {
  it("lists what a property report still needs", () => {
    expect(missingForReport(COMPLETE as never, "PROPERTY")).toEqual([]);
    const gaps = missingForReport(
      {
        ...COMPLETE,
        bedrooms: null,
        conditions: [],
        files: [],
        worksLowGBP: null,
      } as never,
      "PROPERTY",
    );
    expect(gaps).toEqual(
      expect.arrayContaining(["Bedrooms", "Works estimate", "At least 3 photos"]),
    );
    expect(gaps.join()).toMatch(/Condition: roof/);
  });

  it("asks less of land", () => {
    expect(
      missingForReport(
        {
          ...COMPLETE,
          bedrooms: null,
          bathrooms: null,
          floorAreaSqm: null,
          plotAreaSqm: 1200,
          conditions: [{ area: "EXTERIOR", rating: "FAIR", note: null }],
          files: [{ kind: "PHOTO" }],
        } as never,
        "LAND",
      ),
    ).toEqual([]);
  });
});

describe("submitReport", () => {
  it("snapshots a version, audits and tells the landlord", async () => {
    mockDb.agentPropertyReport.findUnique.mockResolvedValue(COMPLETE as never);
    const result = await submitReport(AGENT, LISTING, new Date("2026-12-04T09:00:00Z"));
    expect(result).toEqual({ ok: true, data: { version: 1 } });
    expect(mockDb.agentPropertyReport.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: REPORT, version: 0 },
      data: { version: 1 },
    });
    const snapshot = mockDb.agentPropertyReportVersion.create.mock.calls[0][0].data
      .snapshot as ReportSnapshot;
    expect(snapshot).toMatchObject({
      title: COMPLETE.title,
      works: { lowGBP: "2800000", highGBP: "3500000" },
      valuation: { nowGBP: "15000000" },
      visitedAt: "2026-12-03T10:00:00.000Z",
    });
    expect(snapshot.files).toHaveLength(4);
    expect(vi.mocked(writeAudit).mock.calls[0][0].action).toBe("AGENT_REPORT_SUBMITTED");
    // ADR-093: the new version is checked against the asking price.
    expect(checkValuationGap).toHaveBeenCalledWith(REPORT, 1, "agent-1");
    expect(notifyProfile).toHaveBeenCalledWith(
      LANDLORD.profileId,
      "report.submitted",
      expect.any(Function),
    );
  });

  it("refuses an incomplete report and a lost race", async () => {
    mockDb.agentPropertyReport.findUnique.mockResolvedValueOnce({
      ...COMPLETE,
      files: [],
    } as never);
    expect(await submitReport(AGENT, LISTING)).toMatchObject({
      error: expect.stringMatching(/photos/),
    });
    mockDb.agentPropertyReport.findUnique.mockResolvedValueOnce(COMPLETE as never);
    mockDb.agentPropertyReport.updateMany.mockResolvedValueOnce({ count: 0 });
    expect(await submitReport(AGENT, LISTING)).toMatchObject({ status: 409 });
    expect(mockDb.agentPropertyReportVersion.create).not.toHaveBeenCalled();
  });
});

describe("writeReportDescription", () => {
  it("uses AI when it works, never sending the address, and strips any it writes", async () => {
    mockDb.agentPropertyReport.findUnique.mockResolvedValue(COMPLETE as never);
    vi.mocked(draftReportWithAi).mockResolvedValueOnce({
      ok: true,
      draft: { description: "Lovely home on Mill Lane.", defects: "", requiredWork: "" },
    });
    expect(await writeReportDescription(AGENT, LISTING)).toEqual({
      ok: true,
      data: { source: "AI" },
    });
    expect(JSON.stringify(vi.mocked(draftReportWithAi).mock.calls[0][1])).not.toMatch(
      /Mill Lane|2AB|150,000|15000000/,
    );
    const data = mockDb.agentPropertyReport.update.mock.calls[0][0].data;
    expect(data.description).not.toMatch(/Mill Lane/);
  });

  it("falls back to the template", async () => {
    mockDb.agentPropertyReport.findUnique.mockResolvedValue(COMPLETE as never);
    vi.mocked(draftReportWithAi).mockResolvedValueOnce({
      ok: false,
      reason: "disabled",
      error: "",
    });
    expect(await writeReportDescription(AGENT, LISTING)).toEqual({
      ok: true,
      data: { source: "TEMPLATE" },
    });
    const text = mockDb.agentPropertyReport.update.mock.calls[0][0].data.description;
    expect(text).toMatch(/3-bedroom terraced house in Leeds \(LS6\)/);
    expect(text).toMatch(/roof \(poor\)/);
    expect(text).not.toMatch(/150,000/); // never the valuation
  });
});

describe("readers", () => {
  const snapshot: ReportSnapshot = {
    title: "T",
    description: "D",
    descriptionSource: "AGENT",
    facts: {
      bedrooms: 3,
      bathrooms: 1,
      receptions: 1,
      floorAreaSqm: 90,
      plotAreaSqm: null,
      tenure: "FREEHOLD",
      leaseYears: null,
      epcRating: "E",
      councilTaxBand: "B",
      yearBuilt: 1900,
      parking: null,
      garden: null,
    },
    conditions: [],
    works: { lowGBP: "100", highGBP: "200", notes: null },
    valuation: { nowGBP: "15000000", afterWorksGBP: "21000000" },
    files: [
      { fileId: "p1", kind: "PHOTO", label: null, isCover: false },
      { fileId: "p2", kind: "PHOTO", label: "Front", isCover: true },
      { fileId: "d1", kind: "DOCUMENT", label: "Survey", isCover: false },
    ],
    visitedAt: null,
  };

  it("investors never get the valuation; documents only after KYC", async () => {
    mockDb.agentPropertyReport.findUnique.mockResolvedValue({
      version: 2,
      submittedAt: new Date(),
      versions: [{ snapshot }],
    } as never);
    const view = await investorReportView(INVESTOR, LISTING, AGENT.profileId, {
      kycApproved: false,
    });
    expect(view).not.toHaveProperty("valuation");
    expect(JSON.stringify(view)).not.toMatch(/15000000|21000000/);
    expect(view).toMatchObject({
      agencyName: "Smith Estates",
      documents: [],
      hiddenDocumentCount: 1,
    });
    // Cover first; links are bound to this investor.
    expect(view!.photos[0]).toMatchObject({
      url: `/granted/${INVESTOR}/p2`,
      isCover: true,
    });
    expect(mockDb.agentPropertyReport.findUnique.mock.calls[0][0]).toMatchObject({
      where: { listingId_agentId: { listingId: LISTING, agentId: AGENT.profileId } },
    });
    const approved = await investorReportView(INVESTOR, LISTING, AGENT.profileId, {
      kycApproved: true,
    });
    expect(approved!.documents).toEqual([
      { url: `/granted/${INVESTOR}/d1`, label: "Survey" },
    ]);
  });

  it("shows nothing before a version is submitted", async () => {
    mockDb.agentPropertyReport.findUnique.mockResolvedValue({
      version: 0,
      submittedAt: null,
      versions: [],
    } as never);
    expect(
      await investorReportView(INVESTOR, LISTING, AGENT.profileId, { kycApproved: true }),
    ).toBeNull();
  });

  it("the landlord sees reports on their own listing only, valuation included", async () => {
    mockDb.landlordListing.findFirst.mockResolvedValueOnce(null);
    expect(await listReportsForOwner(LANDLORD, LISTING)).toBeNull();
    expect(
      await listReportsForOwner({ ...LANDLORD, role: Role.AGENT }, LISTING),
    ).toBeNull();
    mockDb.landlordListing.findFirst.mockResolvedValueOnce({ id: LISTING } as never);
    mockDb.agentPropertyReport.findMany.mockResolvedValueOnce([
      {
        id: REPORT,
        agentId: AGENT.profileId,
        version: 1,
        submittedAt: new Date(),
        versions: [{ snapshot }],
      },
    ] as never);
    const reports = await listReportsForOwner(LANDLORD, LISTING);
    expect(mockDb.landlordListing.findFirst.mock.calls[1][0]).toMatchObject({
      where: { id: LISTING, ownerId: LANDLORD.profileId },
    });
    expect(reports![0]).toMatchObject({
      agentName: "Smith Estates",
      snapshot: { valuation: { nowGBP: "15000000" } },
    });
    expect(mockDb.agentPropertyReport.findMany.mock.calls[0][0]).toMatchObject({
      where: { listingId: LISTING, version: { gt: 0 } },
    });
  });
});
