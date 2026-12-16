# ADR-106: Agreement drafting for Solicitors, with AI help

- **Status:** Accepted (2026-12-15). Real template wording is open (OD-63).
- **Source:** Developer Brief v3.0 §9 (optional AI drafting; the Solicitor
  approves; AI use recorded), V3-6 task 10

## Context

The project's Solicitor prepared an agreement by uploading their own PDF.
The brief asks for an optional faster start: a template, filled from the
project's data, with missing or inconsistent figures pointed out, which the
Solicitor edits and approves before anything goes to e-signature. Each
agreement must record whether AI was used.

## Decision

- **A draft is its own record** (`agreement_drafts`, migration
  20261219000000): kind, template, the generated text, the Solicitor's text,
  the flags, whether AI filled it, and a status: draft, approved or
  discarded. One open draft per kind per project. Drafts are never deleted.
- **Templates** (`src/services/agreementDrafts/templates.ts`), one per
  agreement kind of ADR-101.
  - They are **placeholders, not legal wording**. Each starts with a notice
    saying so and has `[Set out …]` clauses for the Solicitor to write.
  - A draft cannot be approved while the notice, a `[Set out …]` clause, a
    `[MISSING: …]` marker or a `{{…}}` placeholder remains. Placeholder
    wording therefore cannot reach signature by accident.
- **Figures come from the project's records**, formatted by our code:
  purchase price, market value, capital required, pledges and their total,
  the Agent's sales fee, the 1% platform fee when it is on.
- **Checks on the records** (pure, `checkFacts`): a figure the template
  needs but the records lack; pledges that do not total the capital
  required; a Lead with no pledge; a pledge below the minimum; a purchase
  price above market value.
- **What the AI does.** When a provider is configured it fills the template
  from those figures and adds notes for the Solicitor (new optional
  `AiProvider.draftAgreement`; Anthropic adapter with structured output and
  the mock).
  - It is given **no names**. Party names are tokens it must leave alone;
    our code puts the names in afterwards.
  - Its answer is used only if the notice and every party token survive.
    Otherwise the draft is filled from the records alone.
  - Any pound amount in its answer that the records do not hold is flagged
    ("in the draft but not in the project's records").
  - The usual per-member and platform daily AI budgets apply.
  - No provider, no budget or a failure: the draft is still made, filled by
    our code, and recorded as "AI not used".
- **The Solicitor edits and approves.** Approval turns the text into a PDF
  through the normal upload pipeline (scanned, private) and fixes the draft.
- **From draft to agreement.** "Prepare an agreement" offers approved
  drafts beside "Upload a PDF". The agreement then goes through the
  existing steps: shares, send, e-signature.
- **Record of AI use.** `project_agreements.draftId` and `aiUsed`, copied
  from the draft and fixed. Parties see "Drafted with AI help, then edited
  and approved by the Solicitor" on the agreement. A re-issue keeps both.
- **Database guard** (`proplink_agreement_from_draft_guard`):
  - an agreement naming a draft needs that draft approved, for the same
    project and kind, with the draft's own file;
  - a draft's file cannot be used without naming the draft;
  - the document, the draft link and the AI flag cannot change afterwards.
    Only an approved draft has a file, so an AI-drafted agreement cannot reach
    e-signature without the Solicitor's approval.

## Consequences

- Uploading a PDF works as before and is recorded as "AI not used".
- The AI does a narrow job (copying figures, noticing gaps). It writes no
  clauses, which keeps legal wording with the Solicitor.
- Until the owner's lawyers supply wording (OD-63), every draft needs the
  Solicitor to replace the placeholder text.
- The draft PDF is plain text (the existing `simplePdf` helper). A firm that
  wants its own layout uploads its own PDF.
