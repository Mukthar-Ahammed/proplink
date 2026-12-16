"use client";

import { useEffect } from "react";

/**
 * Sends a fully signed-in Admin to /admin with a full page load.
 *
 * A server `redirect("/admin")` from this page is applied as a soft (client)
 * navigation whenever the page re-renders inside a server action response
 * (e.g. right after the MFA code is verified and the session cookie changes).
 * /admin/login shares app/admin/layout.tsx with the portal, and Next keeps a
 * shared layout across soft navigation, so /admin would render without the
 * AdminShell (no sidebar or header) until a manual refresh.
 */
export function EnterAdmin() {
  useEffect(() => {
    window.location.replace("/admin");
  }, []);

  return (
    <p className="p-8 text-center text-sm text-muted" role="status">
      Signing you in…
    </p>
  );
}
