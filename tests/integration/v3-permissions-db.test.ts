import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { person, retirePeople, type Person } from "../helpers/project-fixtures";
import { assertSafeIntegrationDatabase } from "../helpers/test-database-safety";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/services/auth/supabaseAuthService", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/services/auth/supabaseAuthService")>();
  return { ...actual, consumeRateLimits: vi.fn().mockResolvedValue(true) };
});
vi.mock("@/services/email/mailer", () => ({
  sendProjectEmail: vi.fn().mockResolvedValue(undefined),
  sendCallEmail: vi.fn().mockResolvedValue(undefined),
  sendNewChatMessageEmail: vi.fn().mockResolvedValue(undefined),
}));

import { Role } from "@/generated/prisma/enums";
import { startAgreementDraft } from "@/services/agreementDrafts/drafts";
import { joinCall, requestCall } from "@/services/calls/calls";
import { shortlistAgent } from "@/services/landlord/agentCompetition";
import {
  recordClientPayment,
  recordSourceOfFundsCheck,
  voidClientPayment,
} from "@/services/projects/clientAccount";
import {
  decideCoInvestorProof,
  excludeCoInvestorOffer,
  submitCoInvestorOffer,
  withdrawCoInvestorOffer,
} from "@/services/projects/coInvestorCompetition";
import {
  confirmLead,
  declineLead,
  decideProof,
  overrideLeadWinner,
  submitLeadProposal,
  withdrawLeadProposal,
} from "@/services/projects/leadCompetition";
import {
  appointSolicitorWinner,
  excludeSolicitorWinner,
  overrideSolicitorWinner,
  raiseSolicitorConflict,
  submitSolicitorBid,
  withdrawSolicitorBid,
} from "@/services/projects/solicitorCompetition";
import { decideReviewAppeal } from "@/services/reviews/appeals";
import { moderateReview, resolveReport } from "@/services/reviews/reviews";
import { updatePlatformSettings } from "@/services/scoring/platformSettings";
import { decideAppeal, overrideRun } from "@/services/scoring/runs";

/**
 * V3-7 task 1: the permission matrix for every action Brief v3.0 added
 * (phases V3-0 to V3-6), checked on the real database.
 *
 * Each action is called as each of the six roles against a record that does
 * not exist. A role outside `allowed` must be refused (403 or 404) and must
 * never succeed. A role inside `allowed` must get past the role gate: it may
 * stop at "not found", "not open" or a validation message, but never at 403.
 * Where an action answers "not found" to everyone (it hides whether the
 * record exists), `allowed` is empty and the row proves nobody gets through
 * without the record; the positive path is in that feature's own test.
 *
 * The matching table-level rule (every v3.0 table is server-only) is the
 * second test here and the general audit in rls-audit-db.test.ts.
 */
const hasDb = assertSafeIntegrationDatabase(process.env.DATABASE_URL);
let client: Client;

const ROLES = [
  Role.LANDLORD,
  Role.AGENT,
  Role.INVESTOR,
  Role.BUYER,
  Role.SOLICITOR,
  Role.ADMIN,
] as const;
type MatrixRole = (typeof ROLES)[number];
type Actor = Person & { role: MatrixRole };
type Outcome = { ok: boolean; status?: number };

const people = new Map<MatrixRole, Actor>();

beforeAll(async () => {
  if (!hasDb) return;
  client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  for (const role of ROLES) {
    // A non-Admin holds no Admin permission; the Admin holds them all.
    people.set(role, { ...(await person(client, role)), role });
  }
});

afterAll(async () => {
  if (hasDb) await retirePeople(client);
  if (hasDb) await client.end();
});

const NOWHERE = () => randomUUID();
const REASON = "Permission matrix check: this record does not exist.";

const ACTIONS: {
  name: string;
  allowed: readonly MatrixRole[];
  run: (actor: Actor) => Promise<Outcome>;
}[] = [
  // V3-2: Agent competition.
  {
    name: "shortlist an Agent (Landlord)",
    allowed: [Role.LANDLORD],
    run: (a) => shortlistAgent(a as never, NOWHERE()),
  },
  // V3-3: Lead Investor competition.
  {
    name: "send a Lead proposal",
    allowed: [Role.INVESTOR],
    run: (a) => submitLeadProposal(a, NOWHERE(), {}),
  },
  {
    name: "withdraw a Lead proposal",
    allowed: [Role.INVESTOR],
    run: (a) => withdrawLeadProposal(a, NOWHERE()),
  },
  {
    name: "confirm the Lead offer",
    allowed: [Role.INVESTOR],
    run: (a) => confirmLead(a, NOWHERE()),
  },
  {
    name: "decline the Lead offer",
    allowed: [Role.INVESTOR],
    run: (a) => declineLead(a, NOWHERE()),
  },
  {
    name: "decide a Lead's proof of funds",
    allowed: [Role.ADMIN],
    run: (a) => decideProof(a, NOWHERE(), { approve: true }),
  },
  {
    name: "override the Lead winner",
    allowed: [Role.ADMIN],
    run: (a) => overrideLeadWinner(a, NOWHERE(), NOWHERE(), REASON),
  },
  // V3-4: Solicitor competition and client account.
  {
    name: "bid for a Solicitor appointment",
    allowed: [Role.SOLICITOR],
    run: (a) => submitSolicitorBid(a, NOWHERE(), {}),
  },
  {
    name: "withdraw a Solicitor bid",
    allowed: [Role.SOLICITOR],
    run: (a) => withdrawSolicitorBid(a, NOWHERE()),
  },
  {
    name: "raise a Solicitor conflict (the project's Lead or Agent only)",
    allowed: [],
    run: (a) => raiseSolicitorConflict(a, NOWHERE(), { note: REASON }),
  },
  {
    name: "appoint the winning Solicitor",
    allowed: [Role.ADMIN],
    run: (a) => appointSolicitorWinner(a, NOWHERE(), REASON),
  },
  {
    name: "exclude the winning Solicitor",
    allowed: [Role.ADMIN],
    run: (a) => excludeSolicitorWinner(a, NOWHERE(), REASON),
  },
  {
    name: "override the Solicitor winner",
    allowed: [Role.ADMIN],
    run: (a) => overrideSolicitorWinner(a, NOWHERE(), NOWHERE(), REASON),
  },
  {
    name: "record a source-of-funds check (the project's Solicitor only)",
    allowed: [],
    run: (a) => recordSourceOfFundsCheck(a, NOWHERE(), {}),
  },
  {
    name: "record a client-account payment (the project's Solicitor only)",
    allowed: [],
    run: (a) => recordClientPayment(a, NOWHERE(), {}),
  },
  {
    name: "void a client-account payment (the project's Solicitor only)",
    allowed: [],
    run: (a) => voidClientPayment(a, NOWHERE(), REASON),
  },
  // V3-5: Co-Investor competition, reviews, scoring.
  {
    name: "send a Co-Investor offer",
    allowed: [Role.INVESTOR],
    run: (a) => submitCoInvestorOffer(a, NOWHERE(), {}),
  },
  {
    name: "withdraw a Co-Investor offer",
    allowed: [Role.INVESTOR],
    run: (a) => withdrawCoInvestorOffer(a, NOWHERE()),
  },
  {
    name: "exclude a Co-Investor offer",
    allowed: [Role.ADMIN],
    run: (a) => excludeCoInvestorOffer(a, NOWHERE(), REASON),
  },
  {
    name: "decide a Co-Investor's proof of funds",
    allowed: [Role.ADMIN],
    run: (a) => decideCoInvestorProof(a, NOWHERE(), { approve: true }),
  },
  {
    name: "moderate a review",
    allowed: [Role.ADMIN],
    run: (a) => moderateReview(a, NOWHERE(), "publish" as never),
  },
  {
    name: "resolve a review report",
    allowed: [Role.ADMIN],
    run: (a) => resolveReport(a, NOWHERE(), false),
  },
  {
    name: "decide a review appeal",
    allowed: [Role.ADMIN],
    run: (a) => decideReviewAppeal(a, NOWHERE(), false, REASON),
  },
  // V3-0: settings and automated decisions.
  {
    name: "change the platform settings",
    allowed: [Role.ADMIN],
    // Invalid on purpose: the Admin passes the gate and stops at validation,
    // so the shared settings are never changed by this test.
    run: (a) => updatePlatformSettings(a, { notSettings: true }),
  },
  {
    name: "override an automatic result",
    allowed: [Role.ADMIN],
    run: (a) => overrideRun(a, NOWHERE(), {}),
  },
  {
    name: "decide an appeal against an automatic result",
    allowed: [Role.ADMIN],
    run: (a) => decideAppeal(a, NOWHERE(), {}),
  },
  // V3-6: calls and agreement drafting.
  {
    name: "book a call (chat participants only)",
    allowed: [],
    run: (a) =>
      requestCall(a, NOWHERE(), {
        startsAt: new Date(Date.now() + 86_400_000).toISOString(),
      }),
  },
  {
    name: "join a call (the two participants only)",
    allowed: [],
    run: (a) => joinCall(a, NOWHERE()),
  },
  {
    name: "draft an agreement (the project's Solicitor only)",
    allowed: [],
    run: (a) => startAgreementDraft(a, NOWHERE(), { kind: "PROJECT" }),
  },
];

/** Every table Brief v3.0 added. Server-only: no client role may touch one. */
const V3_TABLES = [
  "platform_settings_versions",
  "scoring_runs",
  "scoring_appeals",
  "agent_competitions",
  "lead_competitions",
  "lead_proposals",
  "solicitor_competitions",
  "solicitor_bids",
  "co_investor_rounds",
  "co_investor_offers",
  "project_client_payments",
  "project_source_of_funds_checks",
  "review_appeals",
  "chat_calls",
  "chat_contact_flags",
  "agreement_drafts",
  "push_subscriptions",
];

describe.skipIf(!hasDb)("v3.0 permission matrix (V3-7 task 1)", () => {
  for (const action of ACTIONS) {
    it(`${action.name}: ${action.allowed.join(", ") || "nobody without the record"}`, async () => {
      for (const role of ROLES) {
        const result = await action.run(people.get(role)!);
        if (action.allowed.includes(role)) {
          if (!result.ok) {
            expect(result.status, `${role} must pass the role gate`).not.toBe(403);
            expect(result.status, `${role} must pass the role gate`).not.toBe(401);
          }
        } else {
          expect(result.ok, `${role} must be refused`).toBe(false);
          expect([403, 404], `${role}: status ${result.status}`).toContain(result.status);
        }
      }
    });
  }

  it("keeps every v3.0 table server-only", async () => {
    const { rows: existing } = await client.query(
      `SELECT c.relname AS t, c.relrowsecurity AS rls
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname = ANY($1)`,
      [V3_TABLES],
    );
    expect(existing.map((row) => row.t).sort()).toEqual([...V3_TABLES].sort());
    expect(existing.filter((row) => !row.rls)).toEqual([]);
    const { rows: grants } = await client.query(
      `SELECT table_name, grantee, privilege_type FROM information_schema.role_table_grants
       WHERE table_schema = 'public' AND table_name = ANY($1)
         AND grantee IN ('anon', 'authenticated', 'PUBLIC')`,
      [V3_TABLES],
    );
    expect(grants).toEqual([]);
    // No policy either: a later grant would still read nothing.
    const { rows: policies } = await client.query(
      `SELECT tablename FROM pg_policies WHERE schemaname = 'public' AND tablename = ANY($1)`,
      [V3_TABLES],
    );
    expect(policies).toEqual([]);
  });

  it("lets no client role run a v3.0 guard function", async () => {
    const { rows } = await client.query(
      `SELECT p.proname, r.rolname
       FROM pg_proc p
       JOIN pg_namespace n ON n.oid = p.pronamespace
       CROSS JOIN (SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')) r
       WHERE n.nspname = 'public' AND p.proname LIKE 'proplink\\_%\\_guard'
         AND has_function_privilege(r.rolname, p.oid, 'EXECUTE')`,
    );
    expect(rows).toEqual([]);
  });
});
