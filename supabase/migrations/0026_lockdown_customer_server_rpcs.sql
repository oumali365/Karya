-- ============================================================================
-- Karya Migration 0026: Lock Down Server-Routed Customer RPCs & Drop Legacy Receipt RPCs
-- ============================================================================
-- Reference: 04_API_REFERENCE.md, 05_DATABASE_AND_MIGRATIONS.md (§9), 06_SECURITY_AND_INVARIANTS.md
--
-- Phase 2 routed all customer mutations and PII lookups through rate-limited
-- server endpoints (/api/bookings/*) using service_role.
-- This migration enforces database-level defense-in-depth by:
--   1. Dropping obsolete legacy submit_payment_receipt overloads (superseded by
--      submit_payment_receipt_atomic from 0021).
--   2. Revoking direct EXECUTE privileges from PUBLIC, anon, and authenticated
--      on the 7 server-routed customer RPCs and restricting them to service_role.
--   3. Preserving anon/authenticated EXECUTE exclusively on public read-only
--      discovery RPCs (get_platform_settings, get_nearby_cars) and RLS helpers.
-- ============================================================================
BEGIN;

-- 1. Drop obsolete legacy payment receipt RPCs (5-arg from 0004 & 8-arg from 0020)
DROP FUNCTION IF EXISTS public.submit_payment_receipt(UUID, TEXT, UUID, TEXT, TEXT);
DROP FUNCTION IF EXISTS public.submit_payment_receipt(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT);

-- 2. Lock down customer booking & lookup RPCs strictly to service_role
REVOKE ALL ON FUNCTION public.create_booking(
    UUID, TEXT, TEXT, TEXT, INTEGER, TIMESTAMPTZ, UUID, TEXT, TEXT, TEXT, DATE, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_booking(
    UUID, TEXT, TEXT, TEXT, INTEGER, TIMESTAMPTZ, UUID, TEXT, TEXT, TEXT, DATE, TEXT, TEXT
) TO service_role;

REVOKE ALL ON FUNCTION public.cancel_pending_booking(UUID, TEXT)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_pending_booking(UUID, TEXT)
    TO service_role;

REVOKE ALL ON FUNCTION public.get_customer_booking_by_phone(TEXT, TEXT)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_customer_booking_by_phone(TEXT, TEXT)
    TO service_role;

REVOKE ALL ON FUNCTION public.get_customer_bookings_by_token(TEXT)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_customer_bookings_by_token(TEXT)
    TO service_role;

REVOKE ALL ON FUNCTION public.request_full_refund(UUID, TEXT, TEXT, TEXT, TEXT, TEXT)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_full_refund(UUID, TEXT, TEXT, TEXT, TEXT, TEXT)
    TO service_role;

REVOKE ALL ON FUNCTION public.submit_booking_review(UUID, TEXT, TEXT, INTEGER, TEXT)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_booking_review(UUID, TEXT, TEXT, INTEGER, TEXT)
    TO service_role;

REVOKE ALL ON FUNCTION public.submit_booking_complaint(UUID, TEXT, TEXT, TEXT, TEXT, TEXT)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_booking_complaint(UUID, TEXT, TEXT, TEXT, TEXT, TEXT)
    TO service_role;

-- 3. Re-affirm public read-only discovery RPC grants
REVOKE ALL ON FUNCTION public.get_platform_settings() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_platform_settings() TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_nearby_cars(
    TEXT, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, TIMESTAMPTZ, INTEGER
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_nearby_cars(
    TEXT, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, TIMESTAMPTZ, INTEGER
) TO anon, authenticated, service_role;

SELECT public.log_audit_event(
    'system',
    'migration_0026',
    'customer_server_rpcs_locked_down',
    'system',
    '0026',
    jsonb_build_object(
        'dropped_legacy', jsonb_build_array('submit_payment_receipt/5', 'submit_payment_receipt/8'),
        'service_role_only_count', 7
    )
);

COMMIT;
