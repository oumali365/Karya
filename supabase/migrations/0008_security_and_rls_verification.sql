-- ============================================================================
-- Karya Migration 0008: Security & RLS Execution Verification Hardening
-- Enforces zero-trust function permissions, locks down core lifecycle & settlement RPCs,
-- and verifies sensitive column revocations across all core tables.
-- ============================================================================
BEGIN;

-- 1. LOCK DOWN CORE LIFECYCLE, SETTLEMENT, CRON & SESSION INTERNAL RPCs TO service_role ONLY
REVOKE ALL ON FUNCTION public.transition_booking_status(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transition_booking_status(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.settle_booking_internal(UUID, NUMERIC, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_booking_internal(UUID, NUMERIC, NUMERIC) TO service_role;

REVOKE ALL ON FUNCTION public.auto_complete_returned_bookings(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auto_complete_returned_bookings(INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.expire_stale_pending_bookings(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_stale_pending_bookings(INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.verify_admin_pin(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_admin_pin(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.create_agency_session(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_agency_session(UUID, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.verify_agency_session_token(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_agency_session_token(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.revoke_agency_session(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_agency_session(TEXT) TO service_role;

-- 2. LOCK DOWN ADMIN RPCs FROM PUBLIC / ANON (Guarded inside by is_admin_or_pin)
REVOKE ALL ON FUNCTION public.admin_reject_payment(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_reject_payment(UUID, TEXT, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_resolve_dispute(UUID, TEXT, NUMERIC, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_resolve_dispute(UUID, TEXT, NUMERIC, TEXT, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_mark_payout_sent(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_mark_payout_sent(UUID, TEXT, TEXT, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_upsert_platform_bank(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, BOOLEAN, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_upsert_platform_bank(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, BOOLEAN, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_toggle_platform_bank(UUID, BOOLEAN, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_toggle_platform_bank(UUID, BOOLEAN, TEXT) TO authenticated, service_role;

-- 3. VERIFY SENSITIVE COLUMN & TABLE REVOCATIONS
REVOKE SELECT (customer_refund_rib, customer_access_token_hash) ON public.bookings FROM anon, authenticated;
REVOKE SELECT (recipient_rib) ON public.payouts FROM anon, authenticated;
REVOKE SELECT (pin_hash, bank_name, bank_account_holder, bank_rib) ON public.agencies FROM anon, authenticated;
REVOKE SELECT (phone, whatsapp_phone, commercial_register) ON public.agencies FROM anon;
REVOKE SELECT (pin_hash) ON public.platform_admins FROM anon, authenticated;

-- 4. LOG HARDENING EVENT USING CANONICAL audit_logs SCHEMA
SELECT public.log_audit_event(
    'system',
    'migration_0008',
    'security_rls_verification_applied',
    'system',
    '0008',
    jsonb_build_object(
        'status', 'success',
        'hardened_functions', ARRAY[
            'transition_booking_status',
            'settle_booking_internal',
            'auto_complete_returned_bookings',
            'expire_stale_pending_bookings',
            'verify_admin_pin',
            'create_agency_session',
            'verify_agency_session_token',
            'revoke_agency_session',
            'admin_reject_payment',
            'admin_resolve_dispute',
            'admin_mark_payout_sent',
            'admin_upsert_platform_bank',
            'admin_toggle_platform_bank'
        ]
    )
);

COMMIT;
