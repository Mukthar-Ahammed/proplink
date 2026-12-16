-- Rollback for 20261221000000_report_illustrations (ADR-111). Removes the
-- before/after links only; the picture files stay in uploaded_files, and any
-- submitted report version keeps its own copy of the pair in its snapshot.
DROP TABLE IF EXISTS public.agent_report_illustrations;
