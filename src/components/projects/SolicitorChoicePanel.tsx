import { Panel } from "@/components/portal/Detail";
import { ActionButton } from "@/components/projects/ActionButton";
import {
  answerChoiceAction,
  chooseFirmAction,
  withdrawChoiceAction,
} from "@/components/projects/solicitorChoiceActions";
import { Badge } from "@/components/ui/badge";
import type { solicitorChoiceView } from "@/services/projects/solicitorSelection";

/**
 * The project Solicitor, as each party sees it (ADR-086 S3). The Lead
 * Investor chooses an approved firm and declares any link; the Agent
 * confirms no link or raises a conflict; investors see the appointed firm.
 * Fee quotes reach only the Lead Investor, Agent and Admin (the service
 * leaves them out for anyone else).
 */

type View = NonNullable<Awaited<ReturnType<typeof solicitorChoiceView>>>;

const INPUT = "w-full rounded-lg border border-line bg-white px-2 py-1.5 text-sm";

const day = (value: Date | null | undefined) =>
  value
    ? new Intl.DateTimeFormat("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        timeZone: "Europe/London",
      }).format(value)
    : "";

const STATUS: Record<string, string> = {
  PROPOSED: "Waiting for PropLink to appoint",
  APPOINTED: "Appointed",
  REJECTED: "Not appointed",
  WITHDRAWN: "Withdrawn",
};

export function SolicitorChoicePanel({
  view,
  projectId,
  path,
}: {
  view: View;
  projectId: string;
  path: string;
}) {
  const { role, appointment } = view;
  const selection = view.selection;
  const open = selection?.status === "PROPOSED";

  if (role === "INVESTOR") {
    return (
      <Panel
        title="Project solicitor"
        description="The regulated law firm that prepares the agreement and holds investors' money in its client account. No money moves through PropLink."
      >
        <p className="text-sm text-body" data-testid="project-solicitor">
          {appointment
            ? `${appointment.firm}${appointment.sraNumber ? ` (SRA ${appointment.sraNumber})` : ""}${appointment.accepted ? "" : " · being instructed"}`
            : "Being chosen by the Lead Investor from PropLink's checked solicitor panel."}
        </p>
      </Panel>
    );
  }

  return (
    <Panel
      title="Project solicitor"
      tone={
        !appointment && (role === "LEAD" ? !open : open && !selection?.agentResponse)
          ? "attention"
          : "default"
      }
      description={
        role === "LEAD"
          ? "You choose the law firm that acts for the investors, from PropLink's checked panel. PropLink takes no referral fees from panel firms."
          : "The Lead Investor chooses the firm that acts for the investors. You can't choose or block it, but you must say if you have a link to it or a specific conflict."
      }
    >
      <div className="space-y-4 text-sm" data-testid="solicitor-choice">
        {appointment && (
          <div className="rounded-xl border border-line bg-surface p-3">
            <p className="font-semibold text-primary">
              {appointment.firm}
              {appointment.sraNumber ? ` · SRA ${appointment.sraNumber}` : ""}
            </p>
            <p className="text-muted">
              {appointment.accepted
                ? "Instructed. The solicitor confirmed they have no conflict of interest."
                : "Instruction sent; waiting for the solicitor to accept."}
            </p>
            {appointment.feeQuote && (
              <p className="mt-1 text-body" data-testid="solicitor-fee-quote">
                Fee quote: {appointment.feeQuote}
                {appointment.feeQuoteNote ? ` (${appointment.feeQuoteNote})` : ""}. Paid
                outside PropLink and recorded as a legal fees project cost.
              </p>
            )}
          </div>
        )}

        {selection && (
          <div className="space-y-1">
            <p>
              <span className="font-semibold text-primary">{selection.firm.name}</span>
              {selection.firm.sraNumber ? ` · SRA ${selection.firm.sraNumber}` : ""}{" "}
              <Badge
                tone={
                  open
                    ? "warning"
                    : selection.status === "APPOINTED"
                      ? "success"
                      : "default"
                }
              >
                {STATUS[selection.status]}
              </Badge>
            </p>
            <p className="text-muted">
              Chosen by the Lead Investor {day(selection.createdAt)}.{" "}
              {selection.leadHasLink
                ? `Declared link: ${selection.leadLinkNote}`
                : "No link to the firm declared."}
              {selection.note ? ` Note: ${selection.note}` : ""}
            </p>
            {selection.agentResponse && (
              <p
                className={
                  selection.agentResponse === "CONFLICT" ? "text-danger" : "text-muted"
                }
              >
                Agent:{" "}
                {selection.agentResponse === "CONFLICT"
                  ? `raised a conflict: ${selection.agentNote}`
                  : "no link to the firm."}
              </p>
            )}
            {selection.status === "REJECTED" && selection.decisionNote && (
              <p className="text-body">PropLink: {selection.decisionNote}</p>
            )}
          </div>
        )}

        {role === "LEAD" && open && selection && (
          <ActionButton
            action={withdrawChoiceAction}
            hidden={{ selectionId: selection.id, path }}
            label="Withdraw and choose again"
            tone="secondary"
          />
        )}

        {role === "AGENT" && open && selection && !selection.agentResponse && (
          <div className="grid gap-4 sm:grid-cols-2">
            <ActionButton
              action={answerChoiceAction}
              hidden={{ selectionId: selection.id, response: "NO_LINK", path }}
              label="I have no link to this firm"
            />
            <ActionButton
              action={answerChoiceAction}
              hidden={{ selectionId: selection.id, response: "CONFLICT", path }}
              label="Raise a conflict"
              tone="danger"
            >
              <textarea
                name="note"
                required
                minLength={10}
                maxLength={1000}
                rows={2}
                aria-label="The conflict"
                placeholder="The specific conflict, e.g. the firm acts for me personally"
                className={INPUT}
              />
            </ActionButton>
          </div>
        )}

        {role === "LEAD" &&
          view.canChoose &&
          (view.firms.length === 0 ? (
            <p className="text-muted">
              No firms are approved yet. PropLink will add checked firms to the panel.
            </p>
          ) : (
            <ActionButton
              action={chooseFirmAction}
              hidden={{ projectId, path }}
              label="Choose this firm"
            >
              <div className="grid gap-3">
                <label className="space-y-1 font-medium text-primary">
                  Firm
                  <select name="firmId" required defaultValue="" className={INPUT}>
                    <option value="" disabled>
                      Choose from the panel
                    </option>
                    {view.firms.map((firm) => (
                      <option key={firm.id} value={firm.id}>
                        {firm.name} (SRA {firm.sraNumber})
                      </option>
                    ))}
                  </select>
                </label>
                <fieldset className="space-y-1">
                  <legend className="font-medium text-primary">
                    Do you have any personal or business link with this firm?
                  </legend>
                  <label className="mr-4 inline-flex items-center gap-2">
                    <input
                      type="radio"
                      name="hasLink"
                      value="no"
                      required
                      defaultChecked
                    />
                    No
                  </label>
                  <label className="inline-flex items-center gap-2">
                    <input type="radio" name="hasLink" value="yes" />
                    Yes
                  </label>
                </fieldset>
                <label className="space-y-1 font-medium text-primary">
                  If yes, describe it (kept on record)
                  <input name="linkNote" maxLength={500} className={INPUT} />
                </label>
                <label className="space-y-1 font-medium text-primary">
                  Note for PropLink (optional)
                  <input name="note" maxLength={500} className={INPUT} />
                </label>
              </div>
            </ActionButton>
          ))}
      </div>
    </Panel>
  );
}
