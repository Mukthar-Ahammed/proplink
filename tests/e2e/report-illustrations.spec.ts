import { randomUUID } from "node:crypto";
import { deflateSync } from "node:zlib";

import { expect, test } from "@playwright/test";

import { closeDb, hasDb, q } from "./helpers/db";
import { login } from "./helpers/login";
import { checkPages } from "./helpers/pageChecks";
import { runId } from "./helpers/runId";

/**
 * ADR-111 (Brief v3.0 §4 step 5, V3-2 task 8) against the development
 * database, with the mock AI service: the seeded Agent, holding a mandate,
 * uploads a photo to their property report and makes an illustrative
 * "after" picture. The picture shows beside its photo with the
 * "Illustrative" label, and the page passes the accessibility checks. The
 * Landlord and mandate are set up directly; the database suite covers
 * submitting and what the Landlord and investors see.
 */
test.skip(!hasDb, "requires the development database");
test.use({ bypassCSP: true });

const RUN = runId("illus").replace(/[^a-z0-9-]/gi, "");
const LANDLORD_ID = randomUUID();
const LISTING_ID = randomUUID();
const PROPOSAL_ID = randomUUID();
const MANDATE_ID = randomUUID();

/** A small solid-colour PNG, built by hand so the test needs no image files. */
function photo(): Buffer {
  const width = 64;
  const height = 48;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      raw.set([120, 110, 100], y * (width * 3 + 1) + 1 + x * 3);
    }
  }
  const table = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const chunk = (type: string, body: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length, 0);
    head.write(type, 4, "latin1");
    let c = 0xffffffff;
    for (const b of Buffer.concat([head.subarray(4), body])) {
      c = table[(c ^ b) & 0xff] ^ (c >>> 8);
    }
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE((c ^ 0xffffffff) >>> 0, 0);
    return Buffer.concat([head, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test.beforeAll(async () => {
  const [admin] = await q<{ id: string }>(
    `SELECT p.id FROM public.profiles p JOIN public."User" u ON u.id = p."legacyUserId"
     WHERE u.email = 'admin@proplink.test'`,
  );
  const [agent] = await q<{ id: string }>(
    `SELECT p.id FROM public.profiles p JOIN public."User" u ON u.id = p."legacyUserId"
     WHERE u.email = 'agent@proplink.test'`,
  );
  if (!admin || !agent) throw new Error("Seeded profiles not found");
  await q("INSERT INTO auth.users (id, email) VALUES ($1, $2)", [
    LANDLORD_ID,
    `${RUN}-landlord@proplink.test`,
  ]);
  await q(
    `UPDATE public.profiles SET role = 'LANDLORD', name = $2, "kycStatus" = 'APPROVED' WHERE id = $1`,
    [LANDLORD_ID, `Landlord ${RUN}`],
  );
  await q(
    `INSERT INTO public.landlord_listings
       (id, "ownerId", "createdBy", status, title, "addressLine1", city, postcode,
        "submittedAt", "reviewedAt", "reviewedBy", "updatedAt")
     VALUES ($1, $2, $2, 'APPROVED', $3, '4 Quiet Row', 'Leeds', 'LS6 2AB', now(), now(), $4, now())`,
    [LISTING_ID, LANDLORD_ID, `Illustration listing ${RUN}`, admin.id],
  );
  await q(
    `INSERT INTO public.agent_proposals
       (id, "listingId", "agentId", status, "valuationGBP", "feeType", "feeBasisPoints",
        "contractMonths", terms, pitch, "updatedAt")
     VALUES ($1, $2, $3, 'SELECTED', 18000000, 'PERCENT', 125, 6,
             'Manage the refurbishment and the sale.', 'Specialists in Leeds terraces.', now())`,
    [PROPOSAL_ID, LISTING_ID, agent.id],
  );
  await q(
    `INSERT INTO public.mandates
       (id, "listingId", "agentId", "proposalId", "valuationGBP", "feeType", "feeBasisPoints",
        "contractMonths", terms, "updatedAt")
     VALUES ($1, $2, $3, $4, 18000000, 'PERCENT', 125, 6, 'Manage the refurbishment and the sale.', now())`,
    [MANDATE_ID, LISTING_ID, agent.id, PROPOSAL_ID],
  );
  await q(
    `UPDATE public.mandates SET status = 'ACTIVE', "respondedAt" = now(), "acceptedAt" = now(),
       "endsAt" = now() + interval '6 months' WHERE id = $1`,
    [MANDATE_ID],
  );
});

test.afterAll(async () => {
  // The pictures come off the working copy; the uploaded files stay (as
  // for every other report file).
  await q(
    `DELETE FROM public.agent_report_illustrations WHERE "reportId" IN
       (SELECT id FROM public.agent_property_reports WHERE "listingId" = $1)`,
    [LISTING_ID],
  );
  await closeDb();
});

test("the Agent makes an illustrative after picture of a report photo", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await login(page, "agent@proplink.test", "Password123!");
  await page.goto(`/agent/reports/${LISTING_ID}`);
  const editor = page.getByTestId("report-illustrations-editor");
  await expect(editor).toContainText("Add a photo first.");

  await page.getByLabel("Label (optional)").fill("Kitchen");
  await page
    .getByLabel("Files")
    .setInputFiles({ name: "kitchen.png", mimeType: "image/png", buffer: photo() });
  await expect(editor.getByLabel("Photo")).toBeVisible({ timeout: 60_000 });

  await editor.getByLabel(/The works, in a few words/).fill("new kitchen, oak floor");
  await editor.getByRole("button", { name: "Make an illustrative picture" }).click();
  await expect(editor.getByRole("status")).toContainText("Picture made", {
    timeout: 60_000,
  });
  const after = editor.getByAltText("After 1: illustrative AI picture");
  await expect(after).toBeVisible();
  await expect
    .poll(() => after.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBe(640);
  await expect(editor).toContainText("Illustrative");
  await expect(editor).toContainText("new kitchen, oak floor");

  expect(await checkPages(page, [`/agent/reports/${LISTING_ID}`])).toEqual([]);
});
