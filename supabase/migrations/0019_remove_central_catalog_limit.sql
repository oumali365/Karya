-- ============================================================================
-- Karya Migration 0019: Remove the legacy 50-model central catalog cap
-- Scope: remove only the obsolete catalog INSERT trigger and its helper.
-- Existing catalog rows are preserved; no data is deleted or rewritten.
-- ============================================================================
BEGIN;

DROP TRIGGER IF EXISTS trg_car_catalog_max_limit ON public.car_catalog;
DROP FUNCTION IF EXISTS public.enforce_catalog_max_limit();

COMMIT;
