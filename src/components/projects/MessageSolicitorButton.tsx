import { ActionButton } from "@/components/projects/ActionButton";

import { solicitorChatAction } from "./solicitorChatActions";

/**
 * Brief v3.0 §6 (ADR-100): a project party's one-to-one chat with the
 * project's appointed Solicitor. New chats wait for PropLink to open them.
 */
export function MessageSolicitorButton({ projectId }: { projectId: string }) {
  return (
    <div data-testid="message-solicitor">
      <ActionButton
        action={solicitorChatAction}
        hidden={{ projectId }}
        label="Message the Solicitor"
        tone="secondary"
      />
    </div>
  );
}
