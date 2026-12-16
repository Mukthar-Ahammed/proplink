-- Rollback for 20261220000000_push_subscriptions (ADR-107). Subscriptions are
-- device settings, not records: members turn notifications on again.
DROP TABLE IF EXISTS public.push_subscriptions;
