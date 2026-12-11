-- ============================================================================
-- Karya Migration 0010: Track A — Zero-Trust Permissions & RLS Grants Lockdown
-- 1. Explicitly revokes all column-level and table-level privileges on all 15
--    public tables from PUBLIC, anon, and authenticated, then grants
--    least-privilege SELECT (full or column-scoped) and full service_role access.
-- 2. Restricts all admin_*, agency_*, agency auth/session, and internal/cron
--    functions strictly to service_role.
-- 3. Restricts RLS helper & customer/public RPCs to explicit allowlisted roles
--    (is_admin + 10 customer RPCs -> anon, authenticated, service_role;
--     get_agency_verification_status -> authenticated, service_role).
-- 4. Sets ALTER DEFAULT PRIVILEGES so future functions in public do not grant
--    EXECUTE to PUBLIC automatically.
-- 5. Preserves 0001..0009 and all 7 trigger functions completely untouched.
-- ============================================================================
BEGIN;

-- ----------------------------------------------------------------------------
-- 1. TABLE & COLUMN PRIVILEGES LOCKDOWN (ALL 15 PUBLIC TABLES)
-- ----------------------------------------------------------------------------
-- Explicitly clear any pre-existing column-level privileges before table-level revokes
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
              'agency_reviews', 'booking_complaints', 'audit_logs'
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
    public.audit_logs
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
    public.audit_logs
TO service_role;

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

-- Column-scoped SELECT on agencies:
-- anon excludes owner_id, pin_hash, bank_name, bank_account_holder, bank_rib,
-- phone, whatsapp_phone, commercial_register, commission_override,
-- strike_count, last_strike_at, warning_count, cancelled_by_agency_count.
GRANT SELECT (
    id,
    name,
    city,
    address,
    latitude,
    longitude,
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
    refunded_amount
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

-- Note: agency_sessions and idempotency_keys intentionally have ZERO grants for PUBLIC, anon, authenticated.
-- Note: No INSERT, UPDATE, or DELETE grants remain on any public table for PUBLIC, anon, or authenticated.

-- ----------------------------------------------------------------------------
-- 2. RLS HELPER FUNCTIONS (ALLOWLISTED)
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_agency_verification_status(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_agency_verification_status(uuid) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 3. PUBLIC & CUSTOMER RPCs (ALLOWLISTED — 10 FUNCTIONS)
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.get_platform_settings() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_platform_settings() TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_nearby_cars(text, double precision, double precision, double precision, timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_nearby_cars(text, double precision, double precision, double precision, timestamptz, integer) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.create_booking(uuid, text, text, text, integer, timestamptz, uuid, text, text, text, date, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_booking(uuid, text, text, text, integer, timestamptz, uuid, text, text, text, date, text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.submit_payment_receipt(uuid, text, uuid, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_payment_receipt(uuid, text, uuid, text, text, text, text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.cancel_pending_booking(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cancel_pending_booking(uuid, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_customer_booking_by_phone(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_customer_booking_by_phone(text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_customer_bookings_by_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_customer_bookings_by_token(text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.request_full_refund(uuid, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.request_full_refund(uuid, text, text, text, text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.submit_booking_review(uuid, text, text, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_booking_review(uuid, text, text, integer, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.submit_booking_complaint(uuid, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_booking_complaint(uuid, text, text, text, text, text) TO anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 4. ADMIN RPCs LOCKDOWN (16 FUNCTIONS — STRICTLY service_role ONLY)
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.admin_get_dashboard_data(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_dashboard_data(text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_verify_payment(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_verify_payment(uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_verify_agency(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_verify_agency(uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_update_platform_settings(jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_platform_settings(jsonb, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_manage_agency_perks(uuid, boolean, integer, numeric, text, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_manage_agency_perks(uuid, boolean, integer, numeric, text, boolean, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_handle_complaint(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_handle_complaint(uuid, text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_reassign_booking(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reassign_booking(uuid, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_allow_refund(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_allow_refund(uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_reset_agency_pin(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reset_agency_pin(uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_mark_payout_sent(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_mark_payout_sent(uuid, text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_upsert_catalog_car(text, text, text, integer, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_upsert_catalog_car(text, text, text, integer, text, text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_delete_catalog_car(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_catalog_car(uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_reject_payment(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reject_payment(uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_resolve_dispute(uuid, text, numeric, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_resolve_dispute(uuid, text, numeric, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_upsert_platform_bank(uuid, text, text, text, text, text, text, text, integer, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_upsert_platform_bank(uuid, text, text, text, text, text, text, text, integer, boolean, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_toggle_platform_bank(uuid, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_toggle_platform_bank(uuid, boolean, text) TO service_role;

-- ----------------------------------------------------------------------------
-- 5. AGENCY AUTH, SESSION & AGENCY RPCs LOCKDOWN (22 FUNCTIONS — service_role ONLY)
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.create_agency_session(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_agency_session(uuid, integer) TO service_role;

REVOKE ALL ON FUNCTION public.verify_agency_session_token(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_agency_session_token(text) TO service_role;

REVOKE ALL ON FUNCTION public.revoke_agency_session(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_agency_session(text) TO service_role;

REVOKE ALL ON FUNCTION public.verify_agency_credentials(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_agency_credentials(uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.register_agency_by_phone(text, text, text, text, double precision, double precision, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_agency_by_phone(text, text, text, text, double precision, double precision, boolean) TO service_role;

REVOKE ALL ON FUNCTION public.login_agency_by_phone(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.login_agency_by_phone(text, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_get_cars(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_get_cars(uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_add_catalog_car(uuid, text, uuid, text, text, text, text, text, numeric, integer, integer, text, numeric, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_add_catalog_car(uuid, text, uuid, text, text, text, text, text, numeric, integer, integer, text, numeric, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_update_car(uuid, text, uuid, numeric, text, numeric, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_update_car(uuid, text, uuid, numeric, text, numeric, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_delete_car(uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_delete_car(uuid, text, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_update_profile(uuid, text, text, text, text, double precision, double precision, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_update_profile(uuid, text, text, text, text, double precision, double precision, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_change_pin(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_change_pin(uuid, text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_delete_account(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_delete_account(uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_get_bookings(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_get_bookings(uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_respond_precheck(uuid, text, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_respond_precheck(uuid, text, uuid, text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_confirm_booking(uuid, text, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_confirm_booking(uuid, text, uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_reject_booking(uuid, text, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_reject_booking(uuid, text, uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_mark_ready_for_pickup(uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_mark_ready_for_pickup(uuid, text, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_report_customer_issue(uuid, text, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_report_customer_issue(uuid, text, uuid, text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_confirm_car_delivery(uuid, text, uuid, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_confirm_car_delivery(uuid, text, uuid, jsonb, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_mark_rental_in_progress(uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_mark_rental_in_progress(uuid, text, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_confirm_car_return(uuid, text, uuid, jsonb, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_confirm_car_return(uuid, text, uuid, jsonb, boolean, text) TO service_role;

-- ----------------------------------------------------------------------------
-- 6. INTERNAL, LIFECYCLE, CRON & METRICS FUNCTIONS LOCKDOWN (9 FUNCTIONS — service_role ONLY)
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.log_audit_event(text, text, text, text, text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.log_audit_event(text, text, text, text, text, jsonb, text) TO service_role;

REVOKE ALL ON FUNCTION public.recalculate_agency_trust_score(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recalculate_agency_trust_score(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.verify_admin_pin(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_admin_pin(text) TO service_role;

REVOKE ALL ON FUNCTION public.is_admin_or_pin(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin_or_pin(text) TO service_role;

REVOKE ALL ON FUNCTION public.transition_booking_status(uuid, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transition_booking_status(uuid, text, text, text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.settle_booking_internal(uuid, numeric, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_booking_internal(uuid, numeric, numeric) TO service_role;

REVOKE ALL ON FUNCTION public.expire_stale_pending_bookings(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_stale_pending_bookings(integer) TO service_role;

REVOKE ALL ON FUNCTION public.auto_complete_returned_bookings(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auto_complete_returned_bookings(integer) TO service_role;

REVOKE ALL ON FUNCTION public.get_operational_metrics() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_operational_metrics() TO service_role;

-- Revoke execute on rls_auto_enable if present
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

-- ----------------------------------------------------------------------------
-- 7. DEFAULT PRIVILEGES HARDENING (PREVENT IMPLICIT PUBLIC EXECUTE ON NEW FUNCTIONS)
-- ----------------------------------------------------------------------------
ALTER DEFAULT PRIVILEGES IN SCHEMA public
    REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

COMMIT;
