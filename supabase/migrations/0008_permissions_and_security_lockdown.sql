-- ============================================================================
-- Karya Core Migration 0008: Zero-Trust Permissions & Security Lockdown
-- Consolidates schema CREATE revocation, all 18 table & column-scoped SELECT
-- privileges, explicit allowlist grants (4 public/RLS helpers), strict
-- service_role lockdown across all server-routed/admin/agency/internal RPCs,
-- and ALTER DEFAULT PRIVILEGES hardening.
-- ============================================================================
BEGIN;

-- 1. SCHEMA HARDENING (Prevent insecure schema object creation under search_path)
REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated;

-- 2. TABLE & COLUMN PRIVILEGES LOCKDOWN (ALL 18 PUBLIC TABLES)
DO $$
DECLARE
    v_col RECORD;
BEGIN
    FOR v_col IN
        SELECT table_schema, table_name, column_name
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name IN (
              'cities', 'platform_admins', 'platform_banks', 'platform_settings',
              'agencies', 'agency_sessions', 'car_catalog', 'agency_cars',
              'bookings', 'booking_status_history', 'idempotency_keys', 'payouts',
              'agency_reviews', 'booking_complaints', 'audit_logs',
              'rate_limit_buckets', 'admin_sessions', 'booking_receipt_submissions'
          )
    LOOP
        EXECUTE format(
            'REVOKE ALL (%I) ON TABLE %I.%I FROM PUBLIC, anon, authenticated',
            v_col.column_name,
            v_col.table_schema,
            v_col.table_name
        );
    END LOOP;
END $$;

REVOKE ALL ON TABLE
    public.cities,
    public.platform_admins,
    public.platform_banks,
    public.platform_settings,
    public.agencies,
    public.agency_sessions,
    public.car_catalog,
    public.agency_cars,
    public.bookings,
    public.booking_status_history,
    public.idempotency_keys,
    public.payouts,
    public.agency_reviews,
    public.booking_complaints,
    public.audit_logs,
    public.rate_limit_buckets,
    public.admin_sessions,
    public.booking_receipt_submissions
FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE
    public.cities,
    public.platform_admins,
    public.platform_banks,
    public.platform_settings,
    public.agencies,
    public.agency_sessions,
    public.car_catalog,
    public.agency_cars,
    public.bookings,
    public.booking_status_history,
    public.idempotency_keys,
    public.payouts,
    public.agency_reviews,
    public.booking_complaints,
    public.audit_logs,
    public.rate_limit_buckets,
    public.admin_sessions
TO service_role;

-- Receipt submissions ledger is mutated exclusively inside SECURITY DEFINER submit_payment_receipt_atomic
REVOKE ALL ON TABLE public.booking_receipt_submissions FROM PUBLIC, anon, authenticated, service_role;

-- Public & authenticated read-only reference/catalog tables (filtered by RLS)
GRANT SELECT ON TABLE
    public.cities,
    public.platform_banks,
    public.platform_settings,
    public.car_catalog,
    public.agency_cars,
    public.agency_reviews
TO anon, authenticated;

-- Admin-only read tables (filtered by RLS via public.is_admin())
GRANT SELECT ON TABLE
    public.booking_status_history,
    public.booking_complaints,
    public.audit_logs
TO authenticated;

-- Column-scoped SELECT on platform_admins (excludes pin_hash; zero anon access)
GRANT SELECT (
    user_id,
    email,
    full_name,
    created_at
) ON public.platform_admins TO authenticated;

-- Column-scoped SELECT on agencies (anon excludes owner_id, phones, commercial_register, pin_hash, bank_*, strikes, warnings, commission_override)
GRANT SELECT (
    id,
    name,
    city,
    address,
    latitude,
    longitude,
    logo_url,
    terms_accepted_at,
    verification_status,
    rating_avg,
    rating_count,
    trust_score,
    is_trusted_badge,
    boost_priority,
    restriction_level,
    completed_bookings_count,
    additional_terms,
    created_at,
    updated_at
) ON public.agencies TO anon;

-- authenticated excludes pin_hash, bank_name, bank_account_holder, bank_rib,
-- commission_override, strike_count, last_strike_at, warning_count, cancelled_by_agency_count.
GRANT SELECT (
    id,
    owner_id,
    name,
    phone,
    whatsapp_phone,
    city,
    address,
    latitude,
    longitude,
    logo_url,
    terms_accepted_at,
    commercial_register,
    verification_status,
    rating_avg,
    rating_count,
    trust_score,
    is_trusted_badge,
    boost_priority,
    restriction_level,
    completed_bookings_count,
    additional_terms,
    created_at,
    updated_at
) ON public.agencies TO authenticated;

-- Column-scoped SELECT on bookings (authenticated only; excludes
-- customer_refund_rib, customer_access_token_hash, and private receipt_url;
-- zero anon direct table access).
GRANT SELECT (
    id,
    booking_code,
    agency_car_id,
    agency_id,
    customer_user_id,
    customer_name,
    customer_cin,
    customer_phone,
    customer_email,
    customer_license_number,
    customer_license_issue_date,
    pickup_location,
    days,
    daily_price,
    deposit_amount,
    deposit_policy_snapshot,
    min_license_years_required,
    rental_terms_snapshot,
    delivery_at,
    return_at,
    delivery_notes,
    total_amount,
    commission_rate,
    commission_amount,
    agency_payout_amount,
    platform_bank_id,
    selected_bank_code,
    receipt_uploaded_at,
    status,
    agency_ack_status,
    agency_ack_at,
    agency_ack_note,
    reassigned_from_agency_id,
    reassigned_at,
    expires_at,
    dispute_flag,
    refund_allowed_by_admin,
    customer_confirmed_pickup,
    agency_confirmed_handover,
    payment_verified_at,
    agency_confirmed_at,
    ready_for_pickup_at,
    delivered_at,
    rental_started_at,
    returned_at,
    completed_at,
    rejected_reason,
    delivery_checklist,
    return_checklist,
    refund_reason,
    refunded_at,
    created_at,
    updated_at,
    transfer_reference,
    sender_account_name,
    transfer_channel_type,
    payment_rejection_reason,
    settled_at,
    retained_commission_amount,
    refunded_amount,
    voucher_verified_count,
    voucher_last_verified_at
) ON public.bookings TO authenticated;

-- Column-scoped SELECT on payouts (authenticated only; excludes recipient_rib).
GRANT SELECT (
    id,
    booking_id,
    transfer_type,
    agency_id,
    amount,
    recipient_name,
    recipient_bank,
    bank_transfer_reference,
    status,
    notes,
    sent_at,
    created_at
) ON public.payouts TO authenticated;

-- Note: agency_sessions, admin_sessions, idempotency_keys, rate_limit_buckets,
-- and booking_receipt_submissions intentionally have ZERO grants for PUBLIC, anon, authenticated.
-- Note: Zero INSERT, UPDATE, or DELETE grants exist on any public table for PUBLIC, anon, or authenticated.

-- 3. ALLOWLISTED RLS HELPER & PUBLIC DISCOVERY FUNCTIONS (ONLY THESE 4 MAY BE EXECUTED BY anon/authenticated)
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_agency_verification_status(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_agency_verification_status(UUID) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_platform_settings() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_platform_settings() TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_nearby_cars(TEXT, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, TIMESTAMPTZ, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_nearby_cars(TEXT, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, TIMESTAMPTZ, INTEGER) TO anon, authenticated, service_role;

-- 4. SERVER-ROUTED CUSTOMER & VOUCHER RPCs (STRICTLY service_role ONLY)
REVOKE ALL ON FUNCTION public.create_booking(UUID, TEXT, TEXT, TEXT, INTEGER, TIMESTAMPTZ, UUID, TEXT, TEXT, TEXT, DATE, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_booking(UUID, TEXT, TEXT, TEXT, INTEGER, TIMESTAMPTZ, UUID, TEXT, TEXT, TEXT, DATE, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.submit_payment_receipt_atomic(UUID, TEXT, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_payment_receipt_atomic(UUID, TEXT, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.cancel_pending_booking(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_pending_booking(UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.get_customer_booking_by_phone(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_customer_booking_by_phone(TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.get_customer_bookings_by_token(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_customer_bookings_by_token(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.request_full_refund(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_full_refund(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.submit_booking_review(UUID, TEXT, TEXT, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_booking_review(UUID, TEXT, TEXT, INTEGER, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.submit_booking_complaint(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_booking_complaint(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.get_booking_voucher_for_customer_v1(TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_booking_voucher_for_customer_v1(TEXT, TEXT, TEXT) TO service_role;

-- 5. ADMIN & ADMIN SESSION RPCs LOCKDOWN (19 FUNCTIONS — STRICTLY service_role ONLY)
REVOKE ALL ON FUNCTION public.register_admin_session(TEXT, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_admin_session(TEXT, TIMESTAMPTZ, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.revoke_admin_session(TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_admin_session(TEXT, TIMESTAMPTZ) TO service_role;

REVOKE ALL ON FUNCTION public.cleanup_expired_admin_sessions(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_admin_sessions(INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.admin_get_dashboard_data(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_dashboard_data(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_verify_payment(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_verify_payment(UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_verify_agency(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_verify_agency(UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_update_platform_settings(JSONB, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_platform_settings(JSONB, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_manage_agency_perks(UUID, BOOLEAN, INTEGER, NUMERIC, TEXT, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_manage_agency_perks(UUID, BOOLEAN, INTEGER, NUMERIC, TEXT, BOOLEAN, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_handle_complaint(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_handle_complaint(UUID, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_reassign_booking(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reassign_booking(UUID, UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_allow_refund(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_allow_refund(UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_reset_agency_pin(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reset_agency_pin(UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_mark_payout_sent(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_mark_payout_sent(UUID, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_upsert_catalog_car(TEXT, TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_upsert_catalog_car(TEXT, TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_delete_catalog_car(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_catalog_car(UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_reject_payment(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reject_payment(UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_resolve_dispute(UUID, TEXT, NUMERIC, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_resolve_dispute(UUID, TEXT, NUMERIC, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_upsert_platform_bank(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_upsert_platform_bank(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, BOOLEAN, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_toggle_platform_bank(UUID, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_toggle_platform_bank(UUID, BOOLEAN, TEXT) TO service_role;

-- 6. AGENCY AUTH, SESSION, FLEET & BOOKING RPCs LOCKDOWN (26 FUNCTIONS — STRICTLY service_role ONLY)
REVOKE ALL ON FUNCTION public.is_agency_suspended(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_agency_suspended(TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.create_agency_session(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_agency_session(UUID, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.verify_agency_session_token(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_agency_session_token(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.revoke_agency_session(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_agency_session(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.verify_agency_credentials(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_agency_credentials(UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.register_agency_by_phone(TEXT, TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_agency_by_phone(TEXT, TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, BOOLEAN) TO service_role;

REVOKE ALL ON FUNCTION public.login_agency_by_phone(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.login_agency_by_phone(TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_get_cars(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_get_cars(UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_add_catalog_car(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, INTEGER, INTEGER, TEXT, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_add_catalog_car(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, INTEGER, INTEGER, TEXT, NUMERIC, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_update_car(UUID, TEXT, UUID, NUMERIC, TEXT, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_update_car(UUID, TEXT, UUID, NUMERIC, TEXT, NUMERIC, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_delete_car(UUID, TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_delete_car(UUID, TEXT, UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_update_profile(UUID, TEXT, TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_update_profile(UUID, TEXT, TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_update_profile_v2(UUID, TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_update_profile_v2(UUID, TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_set_logo_v1(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_set_logo_v1(UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_change_pin(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_change_pin(UUID, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_delete_account(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_delete_account(UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_get_bookings(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_get_bookings(UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_respond_precheck(UUID, TEXT, UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_respond_precheck(UUID, TEXT, UUID, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_confirm_booking(UUID, TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_confirm_booking(UUID, TEXT, UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_reject_booking(UUID, TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_reject_booking(UUID, TEXT, UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_mark_ready_for_pickup(UUID, TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_mark_ready_for_pickup(UUID, TEXT, UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_report_customer_issue(UUID, TEXT, UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_report_customer_issue(UUID, TEXT, UUID, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_confirm_car_delivery(UUID, TEXT, UUID, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_confirm_car_delivery(UUID, TEXT, UUID, JSONB, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_mark_rental_in_progress(UUID, TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_mark_rental_in_progress(UUID, TEXT, UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_confirm_car_return(UUID, TEXT, UUID, JSONB, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_confirm_car_return(UUID, TEXT, UUID, JSONB, BOOLEAN, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_verify_booking_voucher_v1(UUID, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_verify_booking_voucher_v1(UUID, TEXT, TEXT, UUID) TO service_role;

-- 7. INTERNAL, RATE-LIMIT, LIFECYCLE, CRON & METRICS FUNCTIONS LOCKDOWN (12 FUNCTIONS — service_role ONLY)
REVOKE ALL ON FUNCTION public.log_audit_event(TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.log_audit_event(TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.recalculate_agency_trust_score(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recalculate_agency_trust_score(UUID) TO service_role;

REVOKE ALL ON FUNCTION public.verify_admin_pin(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_admin_pin(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.is_admin_or_pin(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin_or_pin(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.transition_booking_status(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transition_booking_status(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.settle_booking_internal(UUID, NUMERIC, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_booking_internal(UUID, NUMERIC, NUMERIC) TO service_role;

REVOKE ALL ON FUNCTION public.check_rate_limit(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_rate_limit(TEXT, INTEGER, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.reset_rate_limit(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_rate_limit(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.cleanup_expired_rate_limits(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_rate_limits(INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.expire_stale_pending_bookings(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_stale_pending_bookings(INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.auto_complete_returned_bookings(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auto_complete_returned_bookings(INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.get_operational_metrics() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_operational_metrics() TO service_role;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'rls_auto_enable'
    ) THEN
        REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;
    END IF;
END $$;

-- 8. DEFAULT PRIVILEGES HARDENING (PREVENT IMPLICIT PUBLIC EXECUTE ON NEW FUNCTIONS)
ALTER DEFAULT PRIVILEGES IN SCHEMA public
    REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- 9. AUDIT LOG ENTRY
SELECT public.log_audit_event(
    'system',
    'migration_0008',
    'squashed_security_lockdown_applied',
    'system',
    '0008',
    jsonb_build_object(
        'status', 'success',
        'schema_version', 'squashed_8_core_migrations',
        'allowlisted_public_rpcs', ARRAY[
            'is_admin',
            'get_agency_verification_status',
            'get_platform_settings',
            'get_nearby_cars'
        ]
    )
);

COMMIT;
