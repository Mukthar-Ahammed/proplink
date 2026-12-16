import { NominateSolicitorForm } from "./NominateSolicitorForm";

export const dynamic = "force-dynamic";

export const metadata = {
  title: "Name your firm's solicitor",
  robots: { index: false, follow: false },
};

/**
 * ADR-090: the firm appointed to a project names the solicitor who will act.
 * The token lives in the URL fragment, so it never reaches the server in the
 * page request, logs or a Referer header.
 */
export default function NominateSolicitorPage() {
  return <NominateSolicitorForm />;
}
