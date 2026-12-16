import { randomUUID } from "node:crypto";
import { deflateSync } from "node:zlib";

import { expect, test } from "@playwright/test";

import { createAccount, PASSWORD, retireAccount, type Account } from "./helpers/accounts";
import { closeDb, hasDb, q } from "./helpers/db";
import { login } from "./helpers/login";
import { checkPages } from "./helpers/pageChecks";
import { runId } from "./helpers/runId";

/**
 * ADR-111 (Brief v3.0 §4 step 5, V3-2 task 8) against the development
 * database, with the mock AI service: the seeded Agent, holding a mandate,
 * uploads a photo to their property report and makes an illustrative
 * "after" picture. The picture shows beside its photo with the
 * "Illustrative" label, and the page passes the accessibility checks. A
 * version is then recorded directly (filling in the whole report form is
 * covered elsewhere) and the Landlord sees the pair on their listing, on a
 * desktop and at phone width. The database suite covers submitReport itself
 * and the investors' view. Report versions are append-only, so each run
 * leaves one version behind in the development database.
 */
test.skip(!hasDb, "requires the development database");
test.describe.configure({ mode: "serial" });
test.use({ bypassCSP: true });

const RUN = runId("illus").replace(/[^a-z0-9-]/gi, "");
let landlord: Account;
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
  landlord = await createAccount("LANDLORD", RUN);
  await q(
    `INSERT INTO public.landlord_listings
       (id, "ownerId", "createdBy", status, title, "addressLine1", city, postcode,
        "submittedAt", "reviewedAt", "reviewedBy", "updatedAt")
     VALUES ($1, $2, $2, 'APPROVED', $3, '4 Quiet Row', 'Leeds', 'LS6 2AB', now(), now(), $4, now())`,
    [LISTING_ID, landlord.profileId, `Illustration listing ${RUN}`, admin.id],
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
  if (landlord) await retireAccount(landlord);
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

test("the Landlord sees the pair on the submitted report, desktop and phone", async ({
  page,
}) => {
  test.setTimeout(240_000);
  // A minimal submitted version, built the way submitReport builds one,
  // from the files and pictures on the Agent's working copy.
  const [report] = await q<{ id: string }>(
    `SELECT id FROM public.agent_property_reports WHERE "listingId" = $1`,
    [LISTING_ID],
  );
  expect(report, "the Agent's working copy").toBeTruthy();
  await q(
    `WITH files AS (
       SELECT coalesce(jsonb_agg(jsonb_build_object('fileId', "fileId", 'kind', kind,
         'label', label, 'isCover', "isCover") ORDER BY "sortOrder", "createdAt"), '[]'::jsonb) AS v
       FROM public.agent_report_files WHERE "reportId" = $1
     ), pictures AS (
       SELECT coalesce(jsonb_agg(jsonb_build_object('beforeFileId', "beforeFileId",
         'afterFileId', "afterFileId", 'brief', brief) ORDER BY "createdAt"), '[]'::jsonb) AS v
       FROM public.agent_report_illustrations WHERE "reportId" = $1
     ), bumped AS (
       UPDATE public.agent_property_reports SET version = version + 1, "submittedAt" = now()
       WHERE id = $1 RETURNING version
     )
     INSERT INTO public.agent_property_report_versions ("reportId", version, snapshot)
     SELECT $1, bumped.version, jsonb_build_object(
       'title', 'Two-bed terrace with a tired kitchen',
       'description', 'Sound structure; the kitchen and floors need replacing.',
       'descriptionSource', null,
       'facts', jsonb_build_object('bedrooms', 2, 'bathrooms', 1, 'receptions', 1,
         'floorAreaSqm', null, 'plotAreaSqm', null, 'tenure', null, 'leaseYears', null,
         'epcRating', null, 'councilTaxBand', null, 'yearBuilt', null, 'parking', null,
         'garden', null),
       'conditions', '[]'::jsonb,
       'works', jsonb_build_object('lowGBP', null, 'highGBP', null, 'notes', null),
       'valuation', jsonb_build_object('nowGBP', null, 'afterWorksGBP', null),
       'files', files.v, 'illustrations', pictures.v, 'visitedAt', null)
     FROM bumped, files, pictures`,
    [report.id],
  );

  const route = `/landlord/listings/${LISTING_ID}?tab=reports`;
  await login(page, landlord.email, PASSWORD);
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 900 });
    await page.goto(route);
    const panel = page.getByTestId("report-illustrations");
    await expect(panel).toBeVisible({ timeout: 60_000 });
    await expect(panel).toContainText("Illustrative only");
    await expect(panel).toContainText("new kitchen, oak floor");
    const after = panel.getByAltText(/^After 1: illustrative AI picture/);
    await expect
      .poll(() => after.evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBe(640);
    await expect
      .poll(() =>
        panel
          .getByAltText(/^Before 1:/)
          .evaluate((img: HTMLImageElement) => img.naturalWidth),
      )
      .toBe(64);
    expect(await checkPages(page, [route]), `${width}px`).toEqual([]);
  }
});
