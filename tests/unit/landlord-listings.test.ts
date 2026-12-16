import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({
  db: {
    landlordListing: {
      create: vi.fn(),
      findFirst: vi.fn(),
      findMany: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    landlordListingFile: { upsert: vi.fn(), deleteMany: vi.fn() },
    uploadedFile: { findUnique: vi.fn() },
    profile: { findFirst: vi.fn() },
    auditLog: { create: vi.fn() },
  },
}));
vi.mock("@/services/maps/postcodeLookup", () => ({ lookupPostcodeForUser: vi.fn() }));
vi.mock("@/services/ai/listingAssistant", () => ({ draftListingWithAi: vi.fn() }));
vi.mock("@/services/landlord/siteVisits", () => ({ cancelOpenVisits: vi.fn() }));

import {
  KycStatus,
  LandlordListingFileKind,
  LandlordListingStatus,
  Role,
  UploadStatus,
} from "@/generated/prisma/enums";
import { db } from "@/lib/db";
import { draftListingWithAi } from "@/services/ai/listingAssistant";
import {
  attachFile,
  CONFIRM_DETAILS_MESSAGE,
  createDraft,
  createOnBehalf,
  deleteOwnDraft,
  getOwnListing,
  KYC_REQUIRED_MESSAGE,
  missingForSubmission,
  regenerateOwnListingText,
  submitOwnListing,
  updateOwnListing,
  withdrawOwnListing,
  type LandlordActor,
} from "@/services/landlord/listings";
import { lookupPostcodeForUser } from "@/services/maps/postcodeLookup";

const mockDb = vi.mocked(db, true);
const mockLookup = vi.mocked(lookupPostcodeForUser);
const mockAi = vi.mocked(draftListingWithAi);
const LEEDS = {
  status: "found" as const,
  location: {
    postcode: "LS1 1AA",
    adminDistrict: "Leeds",
    region: "Yorkshire and The Humber",
    latitude: 53.8,
    longitude: -1.55,
  },
};
const CONFIRMED = { detailsConfirmed: true };

const LANDLORD: LandlordActor = {
  profileId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  legacyUserId: "landlord-1",
  role: Role.LANDLORD,
  kycStatus: KycStatus.APPROVED,
};
const ADMIN = {
  profileId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  legacyUserId: "admin-1",
};
const LISTING = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const FILE = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

const complete = {
  id: LISTING,
  ownerId: LANDLORD.profileId,
  createdBy: LANDLORD.profileId,
  status: LandlordListingStatus.DRAFT,
  title: "Victorian terrace",
  addressLine1: "1 High St",
  city: "Leeds",
  postcode: "LS1 1AA",
  propertyKind: "PROPERTY",
  description: "Needs work",
  requiredWork: "Full refurbishment",
  landAreaSqm: null,
  desiredOutcome: "REFURBISHMENT",
  submittedAt: null,
  files: [{ fileId: FILE, kind: LandlordListingFileKind.OWNERSHIP_DOCUMENT }],
};

/** A saved short-form listing (ADR-083). */
const saved = {
  ...complete,
  title: "Terraced house in Leeds needing refurbishment",
  addressLine1: "12 Mill Lane",
  propertyType: "Terraced house",
  defects: null,
  conditionTags: ["ROOF"],
  conditionNote: null,
  postcodeCheckedAt: new Date("2026-11-26T00:00:00Z"),
  textSource: "TEMPLATE",
};

const QUICK = {
  postcode: "ls11aa",
  addressLine1: "12 Mill Lane",
  city: "",
  propertyKind: "PROPERTY",
  propertyType: "Terraced house",
  conditionTags: ["ROOF", "DAMP", "FULL_REFURBISHMENT"],
  conditionNote: "Boiler broken",
  desiredOutcome: "REFURBISHMENT",
};

function actions(): string[] {
  return mockDb.auditLog.create.mock.calls.map(
    (call) => (call[0] as { data: { action: string } }).data.action,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockDb.landlordListing.updateMany.mockResolvedValue({ count: 1 });
  mockLookup.mockResolvedValue(LEEDS);
  mockAi.mockResolvedValue({ ok: false, reason: "disabled", error: "off" });
});

describe("createDraft (short form, ADR-083)", () => {
  it("creates a private draft with the area looked up and the text written", async () => {
    const result = await createDraft(LANDLORD, QUICK);
    expect(result.ok).toBe(true);
    expect(mockLookup).toHaveBeenCalledWith(LANDLORD.profileId, "LS11AA");
    const data = mockDb.landlordListing.create.mock.calls[0][0].data;
    expect(data).toMatchObject({
      ownerId: LANDLORD.profileId,
      createdBy: LANDLORD.profileId,
      postcode: "LS1 1AA",
      city: "Leeds",
      adminDistrict: "Leeds",
      region: "Yorkshire and The Humber",
      conditionTags: ["ROOF", "DAMP", "FULL_REFURBISHMENT"],
      textSource: "TEMPLATE",
      title: "Terraced house in Leeds needing refurbishment",
    });
    expect(data.description).toMatch(/Leeds \(LS1\)/);
    expect(data.defects).toMatch(/roof/i);
    expect(data).not.toHaveProperty("status");
    expect(actions()).toEqual(["LANDLORD_LISTING_CREATED"]);
  });

  it("never puts the street or full postcode in the written text", async () => {
    mockAi.mockResolvedValueOnce({
      ok: true,
      draft: {
        description: "A house on Mill Lane, LS1 1AA, needing work.",
        defects: "Roof at 12 Mill Lane leaks.",
        requiredWork: "",
      },
    });
    await createDraft(LANDLORD, QUICK);
    const data = mockDb.landlordListing.create.mock.calls[0][0].data;
    expect(data.textSource).toBe("AI");
    for (const field of [data.title, data.description, data.defects, data.requiredWork]) {
      expect(String(field)).not.toMatch(/Mill Lane|LS1 1AA/i);
    }
    // The AI is given the town and district only.
    expect(mockAi.mock.calls[0][1]).toMatchObject({ location: "Leeds (LS1)" });
    expect(JSON.stringify(mockAi.mock.calls[0][1])).not.toMatch(/Mill Lane|1AA/);
  });

  it("keeps the typed town and still saves when the lookup is down", async () => {
    mockLookup.mockResolvedValueOnce({ status: "unavailable" });
    await expect(
      createDraft(LANDLORD, { ...QUICK, city: "Headingley" }),
    ).resolves.toMatchObject({ ok: true });
    expect(mockDb.landlordListing.create.mock.calls[0][0].data).toMatchObject({
      postcode: "LS1 1AA",
      city: "Headingley",
      adminDistrict: null,
      postcodeCheckedAt: null,
    });
  });

  it("asks for the town when the lookup is down and none was typed", async () => {
    mockLookup.mockResolvedValueOnce({ status: "unavailable" });
    await expect(createDraft(LANDLORD, QUICK)).resolves.toMatchObject({ ok: false });
    expect(mockDb.landlordListing.create).not.toHaveBeenCalled();
  });

  it("refuses unknown postcodes and rate-limited lookups", async () => {
    mockLookup.mockResolvedValueOnce({ status: "not_found" });
    await expect(createDraft(LANDLORD, QUICK)).resolves.toMatchObject({ ok: false });
    mockLookup.mockResolvedValueOnce({ status: "rate_limited" });
    await expect(createDraft(LANDLORD, QUICK)).resolves.toMatchObject({
      ok: false,
      status: 429,
    });
    expect(mockDb.landlordListing.create).not.toHaveBeenCalled();
  });

  it("refuses non-Landlords and bad input", async () => {
    await expect(
      createDraft({ ...LANDLORD, role: Role.AGENT }, QUICK),
    ).resolves.toMatchObject({ ok: false, status: 403 });
    for (const bad of [
      { ...QUICK, postcode: "NOT A POSTCODE" },
      { ...QUICK, addressLine1: "" },
      { ...QUICK, propertyKind: "CASTLE" },
      { ...QUICK, desiredOutcome: undefined },
      { ...QUICK, conditionTags: ["NOT_A_TAG"] },
      { ...QUICK, conditionNote: "x".repeat(301) },
      { ...QUICK, conditionNote: "Next to 12 Mill Lane" },
      { ...QUICK, conditionNote: "It is at LS1 1AA" },
      { ...QUICK, ownerId: "someone-else" },
      { ...QUICK, status: "APPROVED" },
      { ...QUICK, latitude: 51 },
    ]) {
      await expect(createDraft(LANDLORD, bad)).resolves.toMatchObject({ ok: false });
    }
    expect(mockDb.landlordListing.create).not.toHaveBeenCalled();
  });
});

describe("ownership scoping (no IDOR)", () => {
  it("reads and writes only the Landlord's own listing", async () => {
    mockDb.landlordListing.findFirst.mockResolvedValueOnce(null);
    await expect(getOwnListing(LANDLORD.profileId, LISTING)).resolves.toBeNull();
    expect(mockDb.landlordListing.findFirst.mock.calls[0][0]).toMatchObject({
      where: { id: LISTING, ownerId: LANDLORD.profileId },
    });
    await expect(getOwnListing(LANDLORD.profileId, "../x")).resolves.toBeNull();

    mockDb.landlordListing.findFirst.mockResolvedValueOnce(saved as never);
    await updateOwnListing(LANDLORD, LISTING, { title: "New title" });
    expect(mockDb.landlordListing.findFirst.mock.calls[1][0]).toMatchObject({
      where: { id: LISTING, ownerId: LANDLORD.profileId },
    });
    expect(mockDb.landlordListing.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: LISTING, ownerId: LANDLORD.profileId, status: "DRAFT" },
    });
  });

  it("only edits in draft, rejected or awaiting-confirmation states", async () => {
    for (const status of ["SUBMITTED", "APPROVED", "WITHDRAWN"]) {
      mockDb.landlordListing.findFirst.mockResolvedValueOnce({
        ...saved,
        status,
      } as never);
      await expect(
        updateOwnListing(LANDLORD, LISTING, { title: "New title" }),
      ).resolves.toMatchObject({ ok: false, status: 409 });
    }
    mockDb.landlordListing.findFirst.mockResolvedValueOnce(null);
    await expect(
      updateOwnListing(LANDLORD, LISTING, { title: "New title" }),
    ).resolves.toMatchObject({ ok: false, status: 409 });
    expect(mockDb.landlordListing.updateMany).not.toHaveBeenCalled();
  });

  it("refuses a concurrent status change (atomic update)", async () => {
    mockDb.landlordListing.findFirst.mockResolvedValueOnce(saved as never);
    mockDb.landlordListing.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      updateOwnListing(LANDLORD, LISTING, { title: "New title" }),
    ).resolves.toMatchObject({ ok: false, status: 409 });
  });
});

describe("editing (ADR-083)", () => {
  it("fills location fields only from the server-side lookup", async () => {
    mockDb.landlordListing.findFirst.mockResolvedValueOnce({
      ...saved,
      postcode: "M1 1AE",
    } as never);
    await updateOwnListing(LANDLORD, LISTING, {
      title: "Terraced house",
      postcode: "ls1 1aa",
      city: "",
    });
    expect(mockLookup).toHaveBeenCalledTimes(1);
    expect(mockDb.landlordListing.updateMany.mock.calls[0][0].data).toMatchObject({
      postcode: "LS1 1AA",
      city: "Leeds",
      adminDistrict: "Leeds",
      latitude: 53.8,
    });
  });

  it("does not look up an unchanged, already-checked postcode", async () => {
    mockDb.landlordListing.findFirst.mockResolvedValueOnce(saved as never);
    await updateOwnListing(LANDLORD, LISTING, {
      title: "Terraced house",
      postcode: "LS11AA",
    });
    expect(mockLookup).not.toHaveBeenCalled();
    expect(mockDb.landlordListing.updateMany.mock.calls[0][0].data).toMatchObject({
      postcode: "LS1 1AA",
    });
  });

  it("refuses the street or a full postcode in the listing text", async () => {
    for (const fields of [
      { title: "House on Mill Lane" },
      { title: "House", description: "Find it at LS1 1AA" },
      { title: "House", defects: "12 mill lane has damp" },
    ]) {
      mockDb.landlordListing.findFirst.mockResolvedValueOnce(saved as never);
      await expect(updateOwnListing(LANDLORD, LISTING, fields)).resolves.toMatchObject({
        ok: false,
        error: expect.stringMatching(/street and full postcode/),
      });
    }
    expect(mockDb.landlordListing.updateMany).not.toHaveBeenCalled();
  });

  it("marks the text as the Landlord's once they change it", async () => {
    mockDb.landlordListing.findFirst.mockResolvedValueOnce(saved as never);
    await updateOwnListing(LANDLORD, LISTING, {
      title: saved.title,
      description: "My own words about the house.",
    });
    expect(mockDb.landlordListing.updateMany.mock.calls[0][0].data).toMatchObject({
      textSource: "LANDLORD",
    });
  });

  it("rewrites the text from the saved answers, owner only, while editable", async () => {
    mockDb.landlordListing.findFirst.mockResolvedValueOnce(saved as never);
    await expect(regenerateOwnListingText(LANDLORD, LISTING)).resolves.toEqual({
      ok: true,
    });
    expect(mockDb.landlordListing.updateMany.mock.calls[0][0]).toMatchObject({
      where: { id: LISTING, ownerId: LANDLORD.profileId, status: "DRAFT" },
      data: {
        textSource: "TEMPLATE",
        title: "Terraced house in Leeds needing refurbishment",
      },
    });
    mockDb.landlordListing.findFirst.mockResolvedValueOnce({
      ...saved,
      status: LandlordListingStatus.APPROVED,
    } as never);
    await expect(regenerateOwnListingText(LANDLORD, LISTING)).resolves.toMatchObject({
      status: 409,
    });
    await expect(
      regenerateOwnListingText({ ...LANDLORD, role: Role.AGENT }, LISTING),
    ).resolves.toMatchObject({ status: 403 });
  });
});

describe("files", () => {
  beforeEach(() => {
    mockDb.landlordListing.findFirst.mockResolvedValue({
      status: LandlordListingStatus.DRAFT,
      ownerId: LANDLORD.profileId,
      createdBy: LANDLORD.profileId,
    } as never);
  });

  it("attaches the Landlord's own clean upload", async () => {
    mockDb.uploadedFile.findUnique.mockResolvedValueOnce({
      ownerId: LANDLORD.profileId,
      status: UploadStatus.AVAILABLE,
      previewable: false,
    } as never);
    await expect(
      attachFile(LANDLORD, LISTING, FILE, LandlordListingFileKind.OWNERSHIP_DOCUMENT, {
        ownerId: LANDLORD.profileId,
      }),
    ).resolves.toEqual({ ok: true });
  });

  it.each([
    [
      "someone else's file",
      { ownerId: "x", status: UploadStatus.AVAILABLE, previewable: true },
    ],
    [
      "an unscanned file",
      {
        ownerId: LANDLORD.profileId,
        status: UploadStatus.QUARANTINED,
        previewable: false,
      },
    ],
    ["a missing file", null],
  ])("refuses %s", async (_label, file) => {
    mockDb.uploadedFile.findUnique.mockResolvedValueOnce(file as never);
    await expect(
      attachFile(LANDLORD, LISTING, FILE, LandlordListingFileKind.DOCUMENT, {
        ownerId: LANDLORD.profileId,
      }),
    ).resolves.toMatchObject({ ok: false });
    expect(mockDb.landlordListingFile.upsert).not.toHaveBeenCalled();
  });

  it("requires photos to be verified images", async () => {
    mockDb.uploadedFile.findUnique.mockResolvedValueOnce({
      ownerId: LANDLORD.profileId,
      status: UploadStatus.AVAILABLE,
      previewable: false,
    } as never);
    await expect(
      attachFile(LANDLORD, LISTING, FILE, LandlordListingFileKind.PHOTO, {
        ownerId: LANDLORD.profileId,
      }),
    ).resolves.toMatchObject({ ok: false });
  });
});

describe("submission (KYC + ownership documents)", () => {
  it("lists what is missing, including the ownership document", () => {
    expect(
      missingForSubmission({ ...complete, files: undefined } as never, []),
    ).toContain("Ownership document (title deeds or Land Registry title)");
    // ADR-083: land area and photos are the agent's job now.
    expect(
      missingForSubmission(
        { ...complete, propertyKind: "LAND", landAreaSqm: null } as never,
        complete.files,
      ),
    ).toEqual([]);
    expect(missingForSubmission(complete as never, complete.files)).toEqual([]);
    // Quick condition answers satisfy "what needs doing" without typed work.
    expect(
      missingForSubmission(
        { ...complete, requiredWork: null, conditionTags: ["DAMP"] } as never,
        complete.files,
      ),
    ).toEqual([]);
    expect(
      missingForSubmission(
        {
          ...complete,
          requiredWork: null,
          conditionTags: [],
          conditionNote: null,
        } as never,
        complete.files,
      ),
    ).toEqual(["What needs doing"]);
  });

  it("requires approved KYC (business journey: Complete KYC first)", async () => {
    for (const kycStatus of [
      KycStatus.NOT_STARTED,
      KycStatus.PENDING,
      KycStatus.REJECTED,
    ]) {
      await expect(
        submitOwnListing({ ...LANDLORD, kycStatus }, LISTING, CONFIRMED),
      ).resolves.toEqual({
        ok: false,
        error: KYC_REQUIRED_MESSAGE,
        status: 403,
      });
    }
    expect(mockDb.landlordListing.findFirst).not.toHaveBeenCalled();
  });

  it("requires the Landlord to confirm the details are accurate", async () => {
    await expect(
      submitOwnListing(LANDLORD, LISTING, { detailsConfirmed: false }),
    ).resolves.toEqual({ ok: false, error: CONFIRM_DETAILS_MESSAGE, status: 400 });
    expect(mockDb.landlordListing.updateMany).not.toHaveBeenCalled();
  });

  it("refuses incomplete listings", async () => {
    mockDb.landlordListing.findFirst.mockResolvedValueOnce({
      ...complete,
      files: [],
    } as never);
    await expect(submitOwnListing(LANDLORD, LISTING, CONFIRMED)).resolves.toMatchObject({
      ok: false,
      error: expect.stringMatching(/Ownership document/),
    });
    expect(mockDb.landlordListing.updateMany).not.toHaveBeenCalled();
  });

  it("submits a complete draft into the queue, atomically, audited", async () => {
    mockDb.landlordListing.findFirst.mockResolvedValueOnce(complete as never);
    await expect(submitOwnListing(LANDLORD, LISTING, CONFIRMED)).resolves.toEqual({
      ok: true,
    });
    const call = mockDb.landlordListing.updateMany.mock.calls[0][0];
    expect(call.where).toEqual({
      id: LISTING,
      ownerId: LANDLORD.profileId,
      status: "DRAFT",
    });
    expect(call.data).toMatchObject({ status: "SUBMITTED", rejectionReason: null });
    expect(call.data.detailsConfirmedAt).toBeInstanceOf(Date);
    expect(actions()).toEqual(["LANDLORD_LISTING_SUBMITTED"]);
  });

  it("records the Landlord's confirmation of an Admin-created listing", async () => {
    mockDb.landlordListing.findFirst.mockResolvedValueOnce({
      ...complete,
      status: LandlordListingStatus.AWAITING_LANDLORD_CONFIRMATION,
      createdBy: ADMIN.profileId,
    } as never);
    await submitOwnListing(LANDLORD, LISTING, CONFIRMED);
    expect(actions()).toEqual(["LANDLORD_LISTING_CONFIRMED"]);
  });

  it("refuses an already-submitted listing", async () => {
    mockDb.landlordListing.findFirst.mockResolvedValueOnce({
      ...complete,
      status: LandlordListingStatus.SUBMITTED,
    } as never);
    await expect(submitOwnListing(LANDLORD, LISTING, CONFIRMED)).resolves.toMatchObject({
      status: 409,
    });
  });
});

describe("withdraw and delete (OD-22)", () => {
  it("withdraws from submitted, approved or rejected only", async () => {
    await expect(withdrawOwnListing(LANDLORD, LISTING)).resolves.toEqual({ ok: true });
    const where = mockDb.landlordListing.updateMany.mock.calls[0][0].where as {
      status: { in: string[] };
    };
    expect(where.status.in.sort()).toEqual(["APPROVED", "REJECTED", "SUBMITTED"]);
    expect(actions()).toEqual(["LANDLORD_LISTING_WITHDRAWN"]);
    // ADR-084: open site visits end with the listing.
    const { cancelOpenVisits } = await import("@/services/landlord/siteVisits");
    expect(cancelOpenVisits).toHaveBeenCalledWith(
      LISTING,
      expect.objectContaining({ actorId: LANDLORD.profileId }),
    );
  });

  it("deletes only never-submitted drafts the Landlord wrote", async () => {
    mockDb.landlordListing.deleteMany.mockResolvedValueOnce({ count: 1 });
    await deleteOwnDraft(LANDLORD, LISTING);
    expect(mockDb.landlordListing.deleteMany.mock.calls[0][0]).toMatchObject({
      where: {
        id: LISTING,
        ownerId: LANDLORD.profileId,
        createdBy: LANDLORD.profileId,
        status: "DRAFT",
        submittedAt: null,
      },
    });
  });
});

describe("Admin on a Landlord's behalf (TRD matrix)", () => {
  it("creates an awaiting-confirmation listing owned by the Landlord, audited", async () => {
    mockDb.profile.findFirst.mockResolvedValueOnce({ id: LANDLORD.profileId } as never);
    const result = await createOnBehalf(ADMIN, {
      landlordEmail: " Landlord@Example.com ".trim(),
      fields: { title: "Corner shop" },
    });
    expect(result.ok).toBe(true);
    expect(mockDb.landlordListing.create.mock.calls[0][0].data).toMatchObject({
      ownerId: LANDLORD.profileId,
      createdBy: ADMIN.profileId,
      status: "AWAITING_LANDLORD_CONFIRMATION",
    });
    expect(mockDb.profile.findFirst.mock.calls[0][0]).toMatchObject({
      where: {
        role: "LANDLORD",
        active: true,
        legacyUser: { email: "landlord@example.com" },
      },
    });
    expect(actions()).toEqual(["LANDLORD_LISTING_CREATED_ON_BEHALF"]);
  });

  it("refuses unknown landlords and bad input", async () => {
    mockDb.profile.findFirst.mockResolvedValueOnce(null);
    await expect(
      createOnBehalf(ADMIN, {
        landlordEmail: "nobody@example.com",
        fields: { title: "Shop" },
      }),
    ).resolves.toMatchObject({ ok: false, status: 404 });
    await expect(
      createOnBehalf(ADMIN, { landlordEmail: "not-an-email", fields: { title: "Shop" } }),
    ).resolves.toMatchObject({ ok: false });
    await expect(
      createOnBehalf(ADMIN, {
        landlordEmail: "landlord@example.com",
        fields: {
          title: "Shop",
          addressLine1: "4 Mill Lane",
          description: "On Mill Lane",
        },
      }),
    ).resolves.toMatchObject({ ok: false });
    expect(mockDb.landlordListing.create).not.toHaveBeenCalled();
  });
});
