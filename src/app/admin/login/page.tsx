import { adminLoginStep } from "./actions";
import { AdminLoginForm } from "./AdminLoginForm";
import { EnterAdmin } from "./EnterAdmin";

export const dynamic = "force-dynamic";

export default async function AdminLoginPage() {
  // An Admin who has signed in with a password but not yet given the second
  // factor lands back here on the code card, not on a page with site chrome.
  const step = await adminLoginStep();
  // Not redirect("/admin"): inside a server action response that becomes a soft
  // navigation that keeps the shell-less login layout (see EnterAdmin).
  if (step === "done") return <EnterAdmin />;

  return <AdminLoginForm initialStep={step} />;
}
