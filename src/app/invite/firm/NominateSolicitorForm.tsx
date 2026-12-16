"use client";

import { useEffect, useState } from "react";

import {
  AUTH_BUTTON,
  AUTH_INPUT,
  AUTH_LABEL,
  AuthShell,
} from "@/components/auth/AuthShell";

import {
  inspectFirmNominationAction,
  nominateFirmSolicitorAction,
  type FirmNominateResult,
  type FirmNominationView,
} from "./actions";

const UNAVAILABLE =
  "Too many attempts, or the service is temporarily unavailable. Please wait a minute and try again.";

function readToken(): string {
  const params = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  return params.get("token") ?? "";
}

/** ADR-090: the appointed firm names the solicitor who will act. */
export function NominateSolicitorForm() {
  // Read once in the browser; the server render never sees the fragment.
  const [token] = useState(() => (typeof window === "undefined" ? "" : readToken()));
  const [view, setView] = useState<FirmNominationView | { kind: "loading" }>({
    kind: "loading",
  });
  const [form, setForm] = useState({ name: "", email: "" });
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Extract<FirmNominateResult, { kind: "done" }> | null>(
    null,
  );
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    inspectFirmNominationAction(token)
      .then(setView)
      .catch(() => setView({ kind: "problem", message: UNAVAILABLE }));
  }, [token]);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const result = await nominateFirmSolicitorAction({ token, ...form });
      if (result.kind === "done") {
        window.history.replaceState(null, "", window.location.pathname);
        setDone(result);
        return;
      }
      setError(result.message);
    } catch {
      setError(UNAVAILABLE);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthShell
      title="Name your solicitor"
      subtitle="Tell PropLink which solicitor at your firm will act on this project."
    >
      {view.kind === "loading" && (
        <p className="text-sm text-muted">Checking your link…</p>
      )}
      {view.kind === "problem" && (
        <p role="alert" className="rounded-xl bg-danger/10 px-4 py-3 text-sm text-danger">
          {view.message}
        </p>
      )}
      {view.kind === "ready" && done && (
        <div role="status" className="space-y-3 text-sm text-body">
          <p className="font-semibold text-primary">Thank you.</p>
          <p>
            {done.instructed
              ? `${form.name} already has a PropLink solicitor account. The project is waiting in their account for them to accept.`
              : `We have emailed ${form.email} an invitation to create their PropLink solicitor account.`}{" "}
            They confirm they have no conflict of interest when they accept, and must set
            up two-step verification.
          </p>
          {!done.emailed && (
            <p className="text-warning">
              The email could not be sent just now. PropLink will re-send it.
            </p>
          )}
          <p>You can close this page. This link no longer works.</p>
        </div>
      )}
      {view.kind === "ready" && !done && (
        <form onSubmit={onSubmit} className="space-y-4">
          <p className="text-sm text-body">
            Firm: <strong>{view.firmName}</strong>
            <br />
            Project: <strong>{view.projectTitle}</strong>
            <br />
            Link expires: {view.expiresOn}
          </p>
          <label className={AUTH_LABEL}>
            Solicitor&apos;s full name
            <input
              type="text"
              required
              maxLength={100}
              value={form.name}
              onChange={(event) => setForm({ ...form, name: event.target.value })}
              className={AUTH_INPUT}
            />
          </label>
          <label className={AUTH_LABEL}>
            Solicitor&apos;s own work email
            <input
              type="email"
              required
              maxLength={320}
              value={form.email}
              onChange={(event) => setForm({ ...form, email: event.target.value })}
              className={AUTH_INPUT}
            />
          </label>
          <p className="text-xs text-muted">
            This becomes their PropLink sign-in, so use one person&apos;s own address, not
            a shared inbox. If they already use PropLink, use the email they sign in with.
          </p>
          {error && (
            <p
              role="alert"
              className="rounded-xl bg-danger/10 px-4 py-3 text-sm text-danger"
            >
              {error}
            </p>
          )}
          <button type="submit" disabled={submitting} className={AUTH_BUTTON}>
            {submitting ? "Sending…" : "Send their invitation"}
          </button>
        </form>
      )}
    </AuthShell>
  );
}
