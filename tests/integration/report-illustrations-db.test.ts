import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { mandateChain, retirePeople, type Person } from "../helpers/project-fixtures";
import { assertSafeIntegrationDatabase } from "../helpers/test-database-safety";

vi.mock("server-only", () => ({}));
vi.mock("@/services/auth/supabaseAuthService", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/auth/supabaseAuthService")>();
  return { ...actual, consumeRateLimits: vi.fn().mockResolvedValue(true) };
});
vi.mock("@/services/email/mailer", async (original) => {
  const actual = await original<Record<string, unknown>>();
  return Object.fromEntries(
    Object.keys(actual).map((name) => [name, vi.fn().mockResolvedValue(undefined)]),
  );
});

import { Role } from "@/generated/prisma/enums";
import { decodePng, encodePng } from "@/lib/png";
import { MockAiProvider, setAiProviderForTests, type AiProvider } from "@/services/ai";
import {
  attachReportFile,
  investorReportView,
  listReportsForOwner,
  saveReport,
  submitReport,
  updateReportFile,
} from "@/services/landlord/propertyReports";
import {
  agentIllustrations,
  createIllustration,
  MAX_ILLUSTRATIONS,
  removeIllustration,
} from "@/services/landlord/reportIllustrations";
import { MemoryObjectStore } from "@/services/uploads/objectStore";
import {
  readGrantedFileBytes,
  setUploadBackendsForTests,
  uploadFile,
} from "@/services/uploads/pipeline";
import { MockMalwareScanner } from "@/services/uploads/scanner";

/**
 * ADR-111 (Brief v3.0 §4 step 5, V3-2 task 8) on the disposable database:
 * an Agent holding the mandate makes illustrative "after" pictures of their
 * report photos through the mock AI service. The stored picture carries the
 * watermark in its pixels, spends from the daily AI budget, goes into the
 * next submitted version, and reaches the Landlord and investors beside its
 * photo. Limits, refusals and removal are checked too.
 */
const hasDb = assertSafeIntegrationDatabase(process.env.DATABASE_URL);
let client: Client;
const store = new MemoryObjectStore();

beforeAll(async () => {
  if (!hasDb) return;
  client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  setUploadBackendsForTests(store, new MockMalwareScanner());
  setAiProviderForTests(new MockAiProvider());
});

afterAll(async () => {
  setUploadBackendsForTests(null, null);
  setAiProviderForTests(undefined);
  if (hasDb) await retirePeople(client);
  if (hasDb) await client.end();
});

const agentActor = (p: Person) => ({
  profileId: p.profileId,
  legacyUserId: p.legacyUserId,
  role: Role.AGENT,
});

function photoPng(shade: number): Uint8Array {
  const pixels = new Uint8Array(40 * 30 * 3).fill(shade);
  return encodePng({ width: 40, height: 30, pixels });
}

async function uploadPhoto(agent: Person, shade: number): Promise<string> {
  const result = await uploadFile(agent, {
    bytes: photoPng(shade),
    declaredType: "image/png",
    originalName: `photo-${shade}.png`,
    purpose: "document",
  });
  if (!result.ok) throw new Error(result.error);
  return result.fileId;
}

const COMPLETE_REPORT = {
  title: "Three-bed terrace needing works",
  description:
    "A three-bedroom terrace with a tired kitchen and bathroom, sound walls, an older roof and a large garden. It needs a full refurbishment.",
  bedrooms: "3",
  bathrooms: "1",
  floorAreaSqm: "90",
  tenure: "FREEHOLD",
  worksLow: "30000",
  worksHigh: "40000",
  conditions: [
    "ROOF",
    "STRUCTURE",
    "DAMP",
    "WINDOWS",
    "ELECTRICS",
    "HEATING_PLUMBING",
    "KITCHEN",
    "BATHROOM",
    "EXTERIOR",
  ].map((area) => ({ area, rating: "FAIR", note: "" })),
};

describe.skipIf(!hasDb)("illustrative before/after pictures (ADR-111)", () => {
  it("makes, stamps, budgets, submits and shows a picture beside its photo", async () => {
    const chain = await mandateChain(client);
    const agent = agentActor(chain.agent);
    const photos = [] as string[];
    for (const shade of [60, 120, 180]) {
      const fileId = await uploadPhoto(chain.agent, shade);
      expect(
        await attachReportFile(agent, chain.listingId, fileId, "PHOTO", "Kitchen"),
      ).toEqual({
        ok: true,
      });
      photos.push(fileId);
    }
    expect(await saveReport(agent, chain.listingId, COMPLETE_REPORT)).toEqual({
      ok: true,
    });

    // An address in the brief is refused before any AI spend.
    const listing = await client.query<{ addressLine1: string }>(
      `SELECT "addressLine1" FROM public.landlord_listings WHERE id = $1`,
      [chain.listingId],
    );
    const street = listing.rows[0].addressLine1;
    const withAddress = await createIllustration(
      agent,
      chain.listingId,
      photos[0],
      `new kitchen at ${street}`,
    );
    expect(withAddress.ok).toBe(false);

    const made = await createIllustration(
      agent,
      chain.listingId,
      photos[0],
      "new kitchen, oak floor",
    );
    expect(made.ok).toBe(true);
    if (!made.ok) return;

    // Stored: our own PNG, watermarked, not the provider's bytes.
    const row = await client.query<{
      afterFileId: string;
      brief: string;
      provider: string;
      model: string;
    }>(
      `SELECT "afterFileId", brief, provider, model FROM public.agent_report_illustrations WHERE id = $1`,
      [made.data.id],
    );
    expect(row.rows[0]).toMatchObject({
      brief: "new kitchen, oak floor",
      provider: "mock",
      model: "mock-illustrator",
    });
    const after = await readGrantedFileBytes(row.rows[0].afterFileId);
    const image = decodePng(after!.bytes);
    expect(image?.width).toBe(640);
    const raw = await new MockAiProvider().illustrateRenovation({
      photo: photoPng(60),
      photoType: "image/png",
      brief: "new kitchen, oak floor",
    });
    const plain = decodePng(raw.png)!;
    // The bottom band differs from the unstamped picture; the band is dark.
    const lastRow = (img: { pixels: Uint8Array; width: number; height: number }) =>
      img.pixels.subarray((img.height - 1) * img.width * 3);
    expect(
      Buffer.compare(Buffer.from(lastRow(image!)), Buffer.from(lastRow(plain))),
    ).not.toBe(0);
    expect(lastRow(image!)[0]).toBeLessThan(80);

    // It spent from the daily AI budget.
    const usage = await client.query<{ status: string; outputTokens: number }>(
      `SELECT status, "outputTokens" FROM public.ai_usage WHERE "profileId" = $1 AND feature = 'report_illustration'`,
      [chain.agent.profileId],
    );
    expect(usage.rows).toEqual([{ status: "COMPLETED", outputTokens: 3000 }]);

    // The AI picture cannot be filed as a photo of the property.
    const asPhoto = await attachReportFile(
      agent,
      chain.listingId,
      row.rows[0].afterFileId,
      "PHOTO",
      "",
    );
    expect(asPhoto.ok).toBe(false);
    // Nor used as a "before".
    const fromAfter = await createIllustration(
      agent,
      chain.listingId,
      row.rows[0].afterFileId,
      "x",
    );
    expect(fromAfter.ok).toBe(false);

    const own = await agentIllustrations(agent, (await reportId(chain)) ?? "");
    expect(own).toHaveLength(1);
    expect(own[0].afterUrl).toContain("/api/files/download");

    // Submit: the pair goes into the version and reaches Landlord and investors.
    const sent = await submitReport(agent, chain.listingId);
    expect(sent.ok).toBe(true);
    const owner = await listReportsForOwner(
      {
        profileId: chain.landlord.profileId,
        legacyUserId: chain.landlord.legacyUserId,
        role: Role.LANDLORD,
      } as never,
      chain.listingId,
    );
    expect(owner?.[0].illustrations).toHaveLength(1);
    expect(owner?.[0].illustrations[0].brief).toBe("new kitchen, oak floor");
    const investor = await investorReportView(
      chain.landlord.profileId,
      chain.listingId,
      chain.agent.profileId,
      { kycApproved: true },
    );
    expect(investor?.illustrations).toHaveLength(1);
    expect(investor?.illustrations[0].afterUrl).toContain("/api/files/download");

    // Removing the photo takes its pictures off the working copy; the
    // submitted version keeps its own copy.
    expect(await updateReportFile(agent, chain.listingId, photos[0], "remove")).toEqual({
      ok: true,
    });
    expect(await agentIllustrations(agent, (await reportId(chain))!)).toHaveLength(0);
    const again = await listReportsForOwner(
      {
        profileId: chain.landlord.profileId,
        legacyUserId: chain.landlord.legacyUserId,
        role: Role.LANDLORD,
      } as never,
      chain.listingId,
    );
    expect(again?.[0].illustrations).toHaveLength(1);
  });

  it("holds at most six pictures, and says so when the AI cannot draw", async () => {
    const chain = await mandateChain(client);
    const agent = agentActor(chain.agent);
    const fileId = await uploadPhoto(chain.agent, 90);
    await attachReportFile(agent, chain.listingId, fileId, "PHOTO", "");
    const ids: string[] = [];
    for (let i = 0; i < MAX_ILLUSTRATIONS; i += 1) {
      const made = await createIllustration(
        agent,
        chain.listingId,
        fileId,
        `option ${i}`,
      );
      expect(made.ok).toBe(true);
      if (made.ok) ids.push(made.data.id);
    }
    const seventh = await createIllustration(agent, chain.listingId, fileId, "one more");
    expect(seventh).toMatchObject({ ok: false, status: 409 });

    expect(await removeIllustration(agent, chain.listingId, ids[0])).toEqual({
      ok: true,
    });
    expect(await removeIllustration(agent, chain.listingId, ids[0])).toMatchObject({
      ok: false,
      status: 404,
    });

    // Another Agent cannot remove or make pictures on this report.
    const other = await mandateChain(client);
    expect(
      await removeIllustration(agentActor(other.agent), chain.listingId, ids[1]),
    ).toMatchObject({
      ok: false,
    });

    // A provider without pictures: refused, nothing spent.
    const textOnly: AiProvider = {
      name: "mock",
      model: "text-only",
      maxOutputTokens: 100,
      draftListing: new MockAiProvider().draftListing,
    };
    setAiProviderForTests(textOnly);
    try {
      const refused = await createIllustration(
        agent,
        chain.listingId,
        fileId,
        "new roof",
      );
      expect(refused).toMatchObject({ ok: false, status: 503 });
    } finally {
      setAiProviderForTests(new MockAiProvider());
    }
    // A provider returning a broken picture: refused, but the spend is recorded.
    const broken: AiProvider = {
      ...new MockAiProvider(),
      name: "mock",
      model: "broken",
      maxOutputTokens: 100,
      draftListing: new MockAiProvider().draftListing,
      illustrateRenovation: async () => ({
        png: new Uint8Array([1, 2, 3]),
        model: "broken",
        usage: { inputTokens: 0, outputTokens: 10 },
      }),
    };
    setAiProviderForTests(broken);
    try {
      const failed = await createIllustration(agent, chain.listingId, fileId, "new roof");
      expect(failed).toMatchObject({ ok: false, status: 502 });
    } finally {
      setAiProviderForTests(new MockAiProvider());
    }
    const count = await client.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.agent_report_illustrations i
         JOIN public.agent_property_reports r ON r.id = i."reportId"
       WHERE r."listingId" = $1`,
      [chain.listingId],
    );
    expect(count.rows[0].n).toBe(MAX_ILLUSTRATIONS - 1);
  });

  it("the database refuses a picture that is its own photo", async () => {
    const chain = await mandateChain(client);
    const fileId = await uploadPhoto(chain.agent, 30);
    await attachReportFile(agentActor(chain.agent), chain.listingId, fileId, "PHOTO", "");
    const id = await reportId(chain);
    await expect(
      client.query(
        `INSERT INTO public.agent_report_illustrations (id, "reportId", "beforeFileId", "afterFileId", provider, model)
         VALUES (gen_random_uuid(), $1, $2, $2, 'mock', 'm')`,
        [id, fileId],
      ),
    ).rejects.toThrow(/agent_report_illustrations_fields/);
  });
});

async function reportId(chain: Awaited<ReturnType<typeof mandateChain>>) {
  const rows = await client.query<{ id: string }>(
    `SELECT id FROM public.agent_property_reports WHERE "listingId" = $1 AND "agentId" = $2`,
    [chain.listingId, chain.agent.profileId],
  );
  return rows.rows[0]?.id;
}
