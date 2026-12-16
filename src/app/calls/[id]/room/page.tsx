import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { auth } from "@/lib/auth";
import { callRoomInfo } from "@/services/calls/calls";
import { mockRoomLinkValid } from "@/services/calls/provider";

export const dynamic = "force-dynamic";
export const metadata = { title: "Call — PropLink UK", robots: { index: false } };

/**
 * The call room for the mock provider (ADR-105). Development and tests
 * only: there is no video here. A live provider (OD-62) replaces this page
 * with its own room. Reached only through a signed link from `joinCall`,
 * which enforces the join window and the monthly allowance.
 */
export default async function MockCallRoomPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ p?: string; e?: string; t?: string }>;
}) {
  const session = await auth();
  if (!session?.user) redirect("/login");
  const { id } = await params;
  const { p, e, t } = await searchParams;
  const info = await callRoomInfo(
    { profileId: session.user.authUserId, role: session.user.role },
    id,
  );
  if (
    !info ||
    info.provider !== "mock" ||
    p !== info.participantKey ||
    !mockRoomLinkValid(id, info.participantKey, Number(e), t)
  ) {
    notFound();
  }
  const when = new Intl.DateTimeFormat("en-GB", {
    dateStyle: "full",
    timeStyle: "short",
    timeZone: "Europe/London",
  }).format(info.startsAt);

  return (
    <main className="mx-auto max-w-xl space-y-4 px-4 py-16 text-center">
      <h1 className="text-2xl font-semibold text-primary">Call room</h1>
      <p className="text-body">
        {when} (UK time) · {info.durationMinutes} minutes
      </p>
      <p className="rounded-xl border border-line bg-surface p-4 text-sm text-muted">
        This is the test call room. Video is not connected in this environment, and
        nothing is recorded. Your join has been noted.
      </p>
      <Link
        href={`/messages/${info.threadId}`}
        className="font-medium text-accent underline"
      >
        Back to the chat
      </Link>
    </main>
  );
}
