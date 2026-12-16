import Link from "next/link";

import { AdminPageHeader } from "@/components/admin/AdminPageHeader";
import { Card, CardBody, CardTitle } from "@/components/ui/card";
import { requireAdminPagePermission } from "@/lib/authz";
import { detectContactDetails } from "@/lib/contactDetails";
import { listContactFlags, listOpenReports } from "@/services/chat/messages";
import { listPendingThreads } from "@/services/chat/threads";

import { PendingQueue, ResolveForm, RevokeForm } from "./ChatAdminForms";

export const dynamic = "force-dynamic";
export const metadata = { title: "Admin — Chats | PropLink" };

const PAIR: Record<string, string> = {
  LANDLORD_AGENT: "Landlord ↔ Agent",
  AGENT_INVESTOR: "Agent ↔ Investor",
  LEAD_CO_INVESTOR: "Lead ↔ Co-Investor",
  SOLICITOR_PARTY: "Solicitor ↔ project party",
  BUYER_AGENT: "Buyer ↔ Agent",
};

/**
 * Chats waiting for authorisation and reported chats (Phase 3 Tasks 2, 3
 * and 8; ADR-043; Brief v3.0 §9, ADR-096). Every decision and every Admin
 * read is audited.
 */
export default async function AdminChatsPage() {
  await requireAdminPagePermission("CHAT_AUTHORIZATION");
  const [pending, reports, flags] = await Promise.all([
    listPendingThreads(),
    listOpenReports(),
    listContactFlags(),
  ]);

  return (
    <div className="space-y-6">
      <AdminPageHeader
        title="Chats"
        description="A new chat opens once PropLink authorises it. Sending also needs an active subscription for each side who must pay. Admin can revoke a chat and reviews reported chats."
        badge={
          reports.length > 0
            ? { label: `${reports.length} reported`, tone: "warning" }
            : { label: "No open reports", tone: "success" }
        }
      />
      <Card>
        <CardTitle>Waiting for authorisation ({pending.length})</CardTitle>
        <CardBody>
          {pending.length === 0 ? (
            <p className="text-sm text-muted">No chats waiting.</p>
          ) : (
            <PendingQueue
              rows={pending.map((thread) => ({
                id: thread.id,
                title: thread.title,
                pair: PAIR[thread.pairType],
                a: thread.a.name ?? thread.a.role,
                b: thread.b.name ?? thread.b.role,
                waitingSince: thread.createdAt
                  .toISOString()
                  .slice(0, 16)
                  .replace("T", " "),
                opening: thread.openingMessage,
                // ADR-105: a held first message with a phone number or email.
                openingHasContact: thread.openingMessage
                  ? (() => {
                      const found = detectContactDetails(thread.openingMessage);
                      return found.phones + found.emails > 0;
                    })()
                  : false,
              }))}
            />
          )}
        </CardBody>
      </Card>
      <Card>
        <CardTitle>Reported chats</CardTitle>
        <CardBody>
          {reports.length === 0 ? (
            <p className="text-sm text-muted">No open reports.</p>
          ) : (
            <ul className="space-y-4">
              {reports.map((report) => (
                <li
                  key={report.id}
                  className="space-y-2 rounded-lg border border-line bg-white p-3 text-sm"
                >
                  <p className="text-body">
                    <strong>{report.reporter.name ?? report.reporter.role}</strong>{" "}
                    reported a {PAIR[report.thread.pairType]} chat on{" "}
                    {report.createdAt.toISOString().slice(0, 10)}: “{report.reason}”
                  </p>
                  <Link
                    href={`/admin/chats/${report.thread.id}`}
                    className="font-semibold text-primary underline"
                  >
                    Read the chat (your access is logged)
                  </Link>
                  <ResolveForm reportId={report.id} />
                  {report.thread.status !== "CLOSED" && (
                    <RevokeForm threadId={report.thread.id} />
                  )}
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
      <Card>
        <CardTitle>
          Contact details typed in chat, last 30 days ({flags.length})
        </CardTitle>
        <CardBody>
          <p className="mb-3 text-sm text-muted">
            Senders are warned before sending; messages are not blocked. Only counts are
            kept here. Ask for a report, or open a case, to look further.
          </p>
          {flags.length === 0 ? (
            <p className="text-sm text-muted">None.</p>
          ) : (
            <ul className="divide-y divide-line text-sm">
              {flags.map((flag) => (
                <li key={flag.id} className="flex flex-wrap justify-between gap-2 py-2">
                  <span className="text-body">
                    <strong>{flag.sender.name ?? flag.sender.role}</strong> (
                    {flag.sender.role.toLowerCase()})
                  </span>
                  <span className="text-muted">
                    {[
                      flag.phones > 0 &&
                        `${flag.phones} phone ${flag.phones === 1 ? "number" : "numbers"}`,
                      flag.emails > 0 &&
                        `${flag.emails} email ${flag.emails === 1 ? "address" : "addresses"}`,
                    ]
                      .filter(Boolean)
                      .join(", ")}{" "}
                    · {flag.createdAt.toISOString().slice(0, 16).replace("T", " ")}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
