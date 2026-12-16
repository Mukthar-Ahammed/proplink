-- Rollback for 20261126020000_agent_property_reports (ADR-085). Drops the
-- Agents' property reports, their files list, conditions and submitted
-- versions; the uploaded files themselves stay in uploaded_files.
DROP TRIGGER IF EXISTS agent_property_report_versions_immutable ON public.agent_property_report_versions;
DROP TRIGGER IF EXISTS agent_report_files_guard ON public.agent_report_files;
DROP TRIGGER IF EXISTS agent_property_reports_guard ON public.agent_property_reports;
DROP FUNCTION IF EXISTS public.proplink_agent_report_version_immutable();
DROP FUNCTION IF EXISTS public.proplink_agent_report_file_guard();
DROP FUNCTION IF EXISTS public.proplink_agent_report_guard();
DROP TABLE IF EXISTS public.agent_property_report_versions;
DROP TABLE IF EXISTS public.agent_report_files;
DROP TABLE IF EXISTS public.agent_report_conditions;
DROP TABLE IF EXISTS public.agent_property_reports;
DROP TYPE IF EXISTS public."ReportFileKind";
DROP TYPE IF EXISTS public."ReportConditionRating";
DROP TYPE IF EXISTS public."ReportConditionArea";
DROP TYPE IF EXISTS public."PropertyTenure";
