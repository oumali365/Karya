-- ============================================================================
-- Karya SQL Test Suite: 03_test_security_and_rls.sql
-- Zero-Trust Security, Row Level Security (RLS), Column Revocations & Storage Hardening
-- ============================================================================
BEGIN;

-- Test 1: Verify Row Level Security (RLS) is ENABLED on all 15 core platform tables
DO $$
DECLARE
    v_missing_rls TEXT[];
    v_expected_tables TEXT[] := ARRAY[
        'cities',
        'platform_admins',
        'platform_banks',
        'platform_settings',
        'agencies',
        'agency_sessions',
        'car_catalog',
        'agency_cars',
        'bookings',
        'booking_status_history',
        'idempotency_keys',
        'payouts',
        'agency_reviews',
        'booking_complaints',
        'audit_logs'
    ];
    t TEXT;
    v_rls_enabled BOOLEAN;
BEGIN
    FOREACH t IN ARRAY v_expected_tables LOOP
        SELECT c.relrowsecurity INTO v_rls_enabled
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = t;

        IF v_rls_enabled IS NOT TRUE THEN
            v_missing_rls := array_append(v_missing_rls, t);
        END IF;
    END LOOP;

    ASSERT v_missing_rls IS NULL OR array_length(v_missing_rls, 1) = 0,
        format('Test 1 Failed: RLS must be enabled on all 15 tables. Missing on: %s', array_to_string(v_missing_rls, ', '));
END $$;

-- Test 2: Verify sensitive column SELECT privileges are strictly REVOKED from anon and authenticated
DO $$
BEGIN
    -- 2.1: agencies(pin_hash, bank_rib, bank_name, bank_account_holder)
    ASSERT NOT has_column_privilege('anon', 'public.agencies', 'pin_hash', 'select'),
        'Test 2.1.a Failed: anon must NOT have SELECT on agencies.pin_hash';
    ASSERT NOT has_column_privilege('authenticated', 'public.agencies', 'pin_hash', 'select'),
        'Test 2.1.b Failed: authenticated must NOT have SELECT on agencies.pin_hash';
    ASSERT NOT has_column_privilege('anon', 'public.agencies', 'bank_rib', 'select'),
        'Test 2.1.c Failed: anon must NOT have SELECT on agencies.bank_rib';
    ASSERT NOT has_column_privilege('authenticated', 'public.agencies', 'bank_rib', 'select'),
        'Test 2.1.d Failed: authenticated must NOT have SELECT on agencies.bank_rib';

    -- 2.2: platform_admins(pin_hash)
    ASSERT NOT has_column_privilege('anon', 'public.platform_admins', 'pin_hash', 'select'),
        'Test 2.2.a Failed: anon must NOT have SELECT on platform_admins.pin_hash';
    ASSERT NOT has_column_privilege('authenticated', 'public.platform_admins', 'pin_hash', 'select'),
        'Test 2.2.b Failed: authenticated must NOT have SELECT on platform_admins.pin_hash';

    -- 2.3: bookings(customer_refund_rib, customer_access_token_hash)
    ASSERT NOT has_column_privilege('anon', 'public.bookings', 'customer_refund_rib', 'select'),
        'Test 2.3.a Failed: anon must NOT have SELECT on bookings.customer_refund_rib';
    ASSERT NOT has_column_privilege('authenticated', 'public.bookings', 'customer_refund_rib', 'select'),
        'Test 2.3.b Failed: authenticated must NOT have SELECT on bookings.customer_refund_rib';
    ASSERT NOT has_column_privilege('anon', 'public.bookings', 'customer_access_token_hash', 'select'),
        'Test 2.3.c Failed: anon must NOT have SELECT on bookings.customer_access_token_hash';
    ASSERT NOT has_column_privilege('authenticated', 'public.bookings', 'customer_access_token_hash', 'select'),
        'Test 2.3.d Failed: authenticated must NOT have SELECT on bookings.customer_access_token_hash';

    -- 2.4: payouts(recipient_rib)
    ASSERT NOT has_column_privilege('anon', 'public.payouts', 'recipient_rib', 'select'),
        'Test 2.4.a Failed: anon must NOT have SELECT on payouts.recipient_rib';
    ASSERT NOT has_column_privilege('authenticated', 'public.payouts', 'recipient_rib', 'select'),
        'Test 2.4.b Failed: authenticated must NOT have SELECT on payouts.recipient_rib';

    -- 2.5: agencies agency contact PII revoked from anon
    ASSERT NOT has_column_privilege('anon', 'public.agencies', 'phone', 'select'),
        'Test 2.5.a Failed: anon must NOT have SELECT on agencies.phone';
    ASSERT NOT has_column_privilege('anon', 'public.agencies', 'whatsapp_phone', 'select'),
        'Test 2.5.b Failed: anon must NOT have SELECT on agencies.whatsapp_phone';
    ASSERT NOT has_column_privilege('anon', 'public.agencies', 'commercial_register', 'select'),
        'Test 2.5.c Failed: anon must NOT have SELECT on agencies.commercial_register';
END $$;

-- Test 3: Verify internal security tables deny direct access to public/anon
DO $$
BEGIN
    ASSERT NOT has_table_privilege('anon', 'public.agency_sessions', 'select'),
        'Test 3.1 Failed: anon must NOT have SELECT on agency_sessions';
    ASSERT NOT has_table_privilege('authenticated', 'public.agency_sessions', 'select'),
        'Test 3.2 Failed: authenticated must NOT have direct SELECT on agency_sessions';

    ASSERT NOT has_table_privilege('anon', 'public.idempotency_keys', 'select'),
        'Test 3.3 Failed: anon must NOT have SELECT on idempotency_keys';
    ASSERT NOT has_table_privilege('authenticated', 'public.idempotency_keys', 'select'),
        'Test 3.4 Failed: authenticated must NOT have direct SELECT on idempotency_keys';

    ASSERT NOT has_table_privilege('anon', 'public.audit_logs', 'insert'),
        'Test 3.5 Failed: anon must NOT have direct INSERT on audit_logs';
    ASSERT NOT has_table_privilege('authenticated', 'public.audit_logs', 'insert'),
        'Test 3.6 Failed: authenticated must NOT have direct INSERT on audit_logs';

    ASSERT NOT has_table_privilege('anon', 'public.booking_status_history', 'insert'),
        'Test 3.7 Failed: anon must NOT have direct INSERT on booking_status_history';
    ASSERT NOT has_table_privilege('authenticated', 'public.booking_status_history', 'insert'),
        'Test 3.8 Failed: authenticated must NOT have direct INSERT on booking_status_history';
END $$;

-- Test 4: Storage buckets configuration & privacy enforcement
DO $$
DECLARE
    v_receipts_public BOOLEAN;
    v_photos_public BOOLEAN;
BEGIN
    SELECT public INTO v_receipts_public
    FROM storage.buckets
    WHERE id = 'payment-receipts';

    ASSERT v_receipts_public IS FALSE,
        'Test 4.1 Failed: payment-receipts storage bucket must be PRIVATE (public = false)';

    SELECT public INTO v_photos_public
    FROM storage.buckets
    WHERE id = 'car-photos';

    ASSERT v_photos_public IS TRUE,
        'Test 4.2 Failed: car-photos storage bucket must be PUBLIC (public = true)';
END $$;

-- Test 5: Verify zero-trust RPC execution permissions (internal service_role vs anon/authenticated)
DO $$
BEGIN
    -- 5.1 Internal lifecycle & settlement functions: service_role ONLY
    ASSERT has_function_privilege('service_role', 'public.transition_booking_status(uuid,text,text,text,text,text)', 'execute'),
        'Test 5.1.a Failed: transition_booking_status must be granted to service_role';
    ASSERT NOT has_function_privilege('anon', 'public.transition_booking_status(uuid,text,text,text,text,text)', 'execute'),
        'Test 5.1.b Failed: transition_booking_status must be revoked from anon';

    ASSERT has_function_privilege('service_role', 'public.settle_booking_internal(uuid,numeric,numeric)', 'execute'),
        'Test 5.2.a Failed: settle_booking_internal must be granted to service_role';
    ASSERT NOT has_function_privilege('anon', 'public.settle_booking_internal(uuid,numeric,numeric)', 'execute'),
        'Test 5.2.b Failed: settle_booking_internal must be revoked from anon';

    ASSERT has_function_privilege('service_role', 'public.auto_complete_returned_bookings(integer)', 'execute'),
        'Test 5.3.a Failed: auto_complete_returned_bookings must be granted to service_role';
    ASSERT NOT has_function_privilege('anon', 'public.auto_complete_returned_bookings(integer)', 'execute'),
        'Test 5.3.b Failed: auto_complete_returned_bookings must be revoked from anon';

    ASSERT has_function_privilege('service_role', 'public.expire_stale_pending_bookings(integer)', 'execute'),
        'Test 5.4.a Failed: expire_stale_pending_bookings must be granted to service_role';
    ASSERT NOT has_function_privilege('anon', 'public.expire_stale_pending_bookings(integer)', 'execute'),
        'Test 5.4.b Failed: expire_stale_pending_bookings must be revoked from anon';

    ASSERT has_function_privilege('service_role', 'public.verify_admin_pin(text)', 'execute'),
        'Test 5.5.a Failed: verify_admin_pin must be granted to service_role';
    ASSERT NOT has_function_privilege('anon', 'public.verify_admin_pin(text)', 'execute'),
        'Test 5.5.b Failed: verify_admin_pin must be revoked from anon';

    ASSERT has_function_privilege('service_role', 'public.create_agency_session(uuid,integer)', 'execute'),
        'Test 5.6.a Failed: create_agency_session must be granted to service_role';
    ASSERT NOT has_function_privilege('anon', 'public.create_agency_session(uuid,integer)', 'execute'),
        'Test 5.6.b Failed: create_agency_session must be revoked from anon';

    ASSERT has_function_privilege('service_role', 'public.verify_agency_session_token(text)', 'execute'),
        'Test 5.7.a Failed: verify_agency_session_token must be granted to service_role';
    ASSERT NOT has_function_privilege('anon', 'public.verify_agency_session_token(text)', 'execute'),
        'Test 5.7.b Failed: verify_agency_session_token must be revoked from anon';

    -- 5.2 Admin-only management RPCs revoked from anon
    ASSERT NOT has_function_privilege('anon', 'public.admin_reject_payment(uuid,text,text)', 'execute'),
        'Test 5.8 Failed: admin_reject_payment must be revoked from anon';
    ASSERT NOT has_function_privilege('anon', 'public.admin_resolve_dispute(uuid,text,numeric,text,text)', 'execute'),
        'Test 5.9 Failed: admin_resolve_dispute must be revoked from anon';
    ASSERT NOT has_function_privilege('anon', 'public.admin_mark_payout_sent(uuid,text,text,text)', 'execute'),
        'Test 5.10 Failed: admin_mark_payout_sent must be revoked from anon';
    ASSERT NOT has_function_privilege('anon', 'public.admin_upsert_platform_bank(uuid,text,text,text,text,text,text,text,integer,boolean,text)', 'execute'),
        'Test 5.11 Failed: admin_upsert_platform_bank must be revoked from anon';
    ASSERT NOT has_function_privilege('anon', 'public.admin_toggle_platform_bank(uuid,boolean,text)', 'execute'),
        'Test 5.12 Failed: admin_toggle_platform_bank must be revoked from anon';
END $$;

ROLLBACK;
