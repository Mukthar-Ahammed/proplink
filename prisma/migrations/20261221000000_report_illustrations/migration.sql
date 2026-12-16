-- ADR-111 (Brief v3.0 §4 step 5, V3-2 task 8): optional AI before/after
-- pictures on an Agent's property report. One row per "after" picture; the
-- picture itself is an uploaded file, watermarked "illustrative" in its
-- pixels before it is stored. Server-only. Additive.
CREATE TABLE public.agent_report_illustrations (
  "id"           UUID PRIMARY KEY,
  "reportId"     UUID NOT NULL REFERENCES public.agent_property_reports("id")
                   ON DELETE CASCADE ON UPDATE CASCADE,
  "beforeFileId" UUID NOT NULL REFERENCES public.uploaded_files("id")
                   ON DELETE RESTRICT ON UPDATE CASCADE,
  "afterFileId"  UUID NOT NULL UNIQUE REFERENCES public.uploaded_files("id")
                   ON DELETE RESTRICT ON UPDATE CASCADE,
  "brief"        TEXT,
  "provider"     TEXT NOT NULL,
  "model"        TEXT NOT NULL,
  "createdAt"    TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT agent_report_illustrations_fields CHECK (
    "beforeFileId" <> "afterFileId"
    AND ("brief" IS NULL OR char_length("brief") <= 200)
    AND char_length("provider") BETWEEN 1 AND 40
    AND char_length("model") BETWEEN 1 AND 80
  )
);

CREATE INDEX "agent_report_illustrations_reportId_idx"
  ON public.agent_report_illustrations ("reportId");

ALTER TABLE public.agent_report_illustrations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.agent_report_illustrations FROM PUBLIC, anon, authenticated;
