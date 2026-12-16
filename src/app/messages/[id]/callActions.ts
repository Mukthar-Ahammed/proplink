"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { auth } from "@/lib/auth";
import {
  acceptCall,
  declineOrCancelCall,
  joinCall,
  markCallDecision,
  postCallSummary,
  proposeCallTime,
  requestCall,
} from "@/services/calls/calls";

export type CallFormState = { message: string | null; ok?: boolean };

/**
 * Booked calls from the chat page (ADR-105). Thin: read the session, call
 * the service, report back. Every rule (participant, open chat, time, join
 * window, monthly allowance) is in the service and the database.
 */
export async function callAction(
  _previous: CallFormState,
  formData: FormData,
): Promise<CallFormState> {
  const session = await auth();
  if (!session?.user) return { message: "Sign in to continue" };
  const viewer = { profileId: session.user.authUserId, role: session.user.role };
  const threadId = String(formData.get("threadId") ?? "");
  const callId = String(formData.get("callId") ?? "");
  const intent = String(formData.get("intent") ?? "");
  const time = {
    startsAt: String(formData.get("startsAt") ?? ""),
    durationMinutes: String(formData.get("durationMinutes") ?? "30"),
  };

  let joinUrl: string | null = null;
  let done = "Done";
  if (intent === "request") {
    const result = await requestCall(viewer, threadId, time);
    if (!result.ok) return { message: result.error };
    done = "Call requested. The other person will accept or propose another time.";
  } else if (intent === "propose") {
    const result = await proposeCallTime(viewer, callId, time);
    if (!result.ok) return { message: result.error };
    done = "New time proposed.";
  } else if (intent === "accept") {
    const result = await acceptCall(viewer, callId);
    if (!result.ok) return { message: result.error };
    done = "Call booked.";
  } else if (intent === "decline") {
    const result = await declineOrCancelCall(viewer, callId);
    if (!result.ok) return { message: result.error };
    done = "Call closed.";
  } else if (intent === "join") {
    const result = await joinCall(viewer, callId);
    if (!result.ok) return { message: result.error };
    joinUrl = result.url;
  } else if (intent === "decision_yes" || intent === "decision_no") {
    const result = await markCallDecision(viewer, callId, intent === "decision_yes");
    if (!result.ok) return { message: result.error };
    done = "Recorded.";
  } else if (intent === "summary") {
    const result = await postCallSummary(viewer, callId, formData.get("summary"));
    if (!result.ok) return { message: result.error };
    done = "Summary posted to the chat.";
  } else {
    return { message: "Unknown action" };
  }
  if (joinUrl) redirect(joinUrl);
  if (threadId) revalidatePath(`/messages/${threadId}`);
  return { message: done, ok: true };
}
