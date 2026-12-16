-- ADR-085: the Agent's detailed property report after a site visit. The live
-- row is the Agent's working copy; every submission is snapshotted into an
-- append-only version, which is all anyone else ever sees. Additive only.
-- Rollback: rollback.sql in this directory.

CREATE TYPE public."PropertyTenure" AS ENUM ('FREEHOLD', 'LEASEHOLD', 'SHARE_OF_FREEHOLD', 'UNKNOWN');
CREATE TYPE public."ReportConditionArea" AS ENUM (
  'ROOF', 'STRUCTURE', 'DAMP', 'WINDOWS', 'ELECTRICS', 'HEATING_PLUMBING',
  'KITCHEN', 'BATHROOM', 'EXTERIOR'
);
CREATE TYPE public."ReportConditionRating" AS ENUM ('GOOD', 'FAIR', 'POOR', 'URGENT');
CREATE TYPE public."ReportFileKind" AS ENUM ('PHOTO', 'FLOOR_PLAN', 'EPC_CERTIFICATE', 'DOCUMENT');

CREATE TABLE public.agent_property_reports (
    "id" UUID NOT NULL,
    "listingId" UUID NOT NULL,
    "agentId" UUID NOT NULL,
    "title" TEXT,
    "description" TEXT,
    "descriptionSource" TEXT,
    "bedrooms" INTEGER,
    "bathrooms" INTEGER,
    "receptions" INTEGER,
    "floorAreaSqm" INTEGER,
    "plotAreaSqm" INTEGER,
    "tenure" public."PropertyTenure",
    "leaseYears" INTEGER,
    "epcRating" public."EpcRating",
    "councilTaxBand" TEXT,
    "yearBuilt" INTEGER,
    "parking" BOOLEAN,
    "garden" BOOLEAN,
    "worksLowGBP" BIGINT,
    "worksHighGBP" BIGINT,
    "worksNotes" TEXT,
    "valueNowGBP" BIGINT,
    "valueAfterWorksGBP" BIGINT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "submittedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "agent_property_reports_pkey" PRIMARY KEY ("id"),
    CONSTRAINT agent_reports_text CHECK (
      ("title" IS NULL OR length("title") BETWEEN 3 AND 120) AND
      ("description" IS NULL OR length("description") <= 5000) AND
      ("descriptionSource" IS NULL OR "descriptionSource" IN ('AGENT', 'AI', 'TEMPLATE')) AND
      ("worksNotes" IS NULL OR length("worksNotes") <= 2000) AND
      ("councilTaxBand" IS NULL OR "councilTaxBand" ~ '^[A-I]$')
    ),
    CONSTRAINT agent_reports_numbers CHECK (
      ("bedrooms" IS NULL OR "bedrooms" BETWEEN 0 AND 50) AND
      ("bathrooms" IS NULL OR "bathrooms" BETWEEN 0 AND 50) AND
      ("receptions" IS NULL OR "receptions" BETWEEN 0 AND 50) AND
      ("floorAreaSqm" IS NULL OR "floorAreaSqm" BETWEEN 1 AND 1000000) AND
      ("plotAreaSqm" IS NULL OR "plotAreaSqm" BETWEEN 1 AND 100000000) AND
      ("leaseYears" IS NULL OR ("leaseYears" BETWEEN 1 AND 999 AND "tenure" = 'LEASEHOLD')) AND
      ("yearBuilt" IS NULL OR "yearBuilt" BETWEEN 1500 AND 2100) AND
      "version" >= 0 AND
      (("version" = 0) = ("submittedAt" IS NULL))
    ),
    -- Money is integer pence, never negative; the works range is ordered.
    CONSTRAINT agent_reports_money CHECK (
      ("worksLowGBP" IS NULL OR "worksLowGBP" BETWEEN 0 AND 100000000000) AND
      ("worksHighGBP" IS NULL OR "worksHighGBP" BETWEEN 0 AND 100000000000) AND
      ("worksLowGBP" IS NULL OR "worksHighGBP" IS NULL OR "worksLowGBP" <= "worksHighGBP") AND
      ("valueNowGBP" IS NULL OR "valueNowGBP" BETWEEN 0 AND 100000000000) AND
      ("valueAfterWorksGBP" IS NULL OR "valueAfterWorksGBP" BETWEEN 0 AND 100000000000)
    )
);
CREATE UNIQUE INDEX "agent_property_reports_listingId_agentId_key"
  ON public.agent_property_reports ("listingId", "agentId");
CREATE INDEX "agent_property_reports_agentId_idx" ON public.agent_property_reports ("agentId");
ALTER TABLE public.agent_property_reports
  ADD CONSTRAINT "agent_property_reports_listingId_fkey" FOREIGN KEY ("listingId")
  REFERENCES public.landlord_listings(id) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE public.agent_property_reports
  ADD CONSTRAINT "agent_property_reports_agentId_fkey" FOREIGN KEY ("agentId")
  REFERENCES public.profiles(id) ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE public.agent_report_conditions (
    "reportId" UUID NOT NULL,
    "area" public."ReportConditionArea" NOT NULL,
    "rating" public."ReportConditionRating" NOT NULL,
    "note" TEXT,
    CONSTRAINT "agent_report_conditions_pkey" PRIMARY KEY ("reportId", "area"),
    CONSTRAINT agent_report_conditions_note CHECK ("note" IS NULL OR length("note") <= 300)
);
ALTER TABLE public.agent_report_conditions
  ADD CONSTRAINT "agent_report_conditions_reportId_fkey" FOREIGN KEY ("reportId")
  REFERENCES public.agent_property_reports(id) ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE public.agent_report_files (
    "reportId" UUID NOT NULL,
    "fileId" UUID NOT NULL,
    "kind" public."ReportFileKind" NOT NULL,
    "label" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isCover" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "agent_report_files_pkey" PRIMARY KEY ("reportId", "fileId"),
    CONSTRAINT agent_report_files_fields CHECK (
      ("label" IS NULL OR length("label") <= 60) AND
      "sortOrder" BETWEEN 0 AND 1000 AND
      (NOT "isCover" OR "kind" = 'PHOTO')
    )
);
-- At most one cover photo per report.
CREATE UNIQUE INDEX agent_report_files_one_cover
  ON public.agent_report_files ("reportId") WHERE "isCover";
ALTER TABLE public.agent_report_files
  ADD CONSTRAINT "agent_report_files_reportId_fkey" FOREIGN KEY ("reportId")
  REFERENCES public.agent_property_reports(id) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE public.agent_report_files
  ADD CONSTRAINT "agent_report_files_fileId_fkey" FOREIGN KEY ("fileId")
  REFERENCES public.uploaded_files(id) ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE public.agent_property_report_versions (
    "reportId" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "agent_property_report_versions_pkey" PRIMARY KEY ("reportId", "version"),
    CONSTRAINT agent_report_versions_positive CHECK ("version" >= 1)
);
ALTER TABLE public.agent_property_report_versions
  ADD CONSTRAINT "agent_property_report_versions_reportId_fkey" FOREIGN KEY ("reportId")
  REFERENCES public.agent_property_reports(id) ON DELETE RESTRICT ON UPDATE CASCADE;

-- An Agent writes a report only after a completed visit to the property, or
-- while holding its offered or active mandate (OD-39). Listing and Agent
-- never change.
CREATE OR REPLACE FUNCTION public.proplink_agent_report_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'UPDATE'
     AND (NEW."listingId" <> OLD."listingId" OR NEW."agentId" <> OLD."agentId") THEN
    RAISE EXCEPTION 'A report''s listing and agent cannot change'
      USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW."version" < OLD."version" THEN
    RAISE EXCEPTION 'A report''s version only goes up' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p WHERE p.id = NEW."agentId" AND p.role = 'AGENT'
  ) THEN
    RAISE EXCEPTION 'Only Agents write property reports' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT EXISTS (
       SELECT 1 FROM public.site_visits v
       WHERE v."listingId" = NEW."listingId" AND v."agentId" = NEW."agentId"
         AND v.status = 'COMPLETED'
     ) AND NOT EXISTS (
       SELECT 1 FROM public.mandates m
       WHERE m."listingId" = NEW."listingId" AND m."agentId" = NEW."agentId"
         AND m.status IN ('OFFERED', 'ACTIVE')
     ) THEN
    RAISE EXCEPTION 'Visit the property before writing a report'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_agent_report_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER agent_property_reports_guard
  BEFORE INSERT OR UPDATE ON public.agent_property_reports
  FOR EACH ROW EXECUTE FUNCTION public.proplink_agent_report_guard();

-- Report files: the Agent's own clean upload; photos must be verified images.
CREATE OR REPLACE FUNCTION public.proplink_agent_report_file_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.uploaded_files f
    JOIN public.agent_property_reports r ON r.id = NEW."reportId"
    WHERE f.id = NEW."fileId" AND f.status = 'AVAILABLE' AND f."ownerId" = r."agentId"
      AND (NEW.kind <> 'PHOTO' OR f.previewable)
  ) THEN
    RAISE EXCEPTION 'Attach your own scanned upload (photos must be images)'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_agent_report_file_guard() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER agent_report_files_guard
  BEFORE INSERT OR UPDATE ON public.agent_report_files
  FOR EACH ROW EXECUTE FUNCTION public.proplink_agent_report_file_guard();

-- Submitted versions are a permanent record.
CREATE OR REPLACE FUNCTION public.proplink_agent_report_version_immutable()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'Submitted report versions cannot be changed'
    USING ERRCODE = 'check_violation';
END;
$$;
REVOKE ALL ON FUNCTION public.proplink_agent_report_version_immutable() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER agent_property_report_versions_immutable
  BEFORE UPDATE OR DELETE ON public.agent_property_report_versions
  FOR EACH ROW EXECUTE FUNCTION public.proplink_agent_report_version_immutable();

-- Private: server-only, no Data API access.
ALTER TABLE public.agent_property_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_report_conditions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_report_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agent_property_report_versions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.agent_property_reports FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.agent_report_conditions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.agent_report_files FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.agent_property_report_versions FROM PUBLIC, anon, authenticated;
