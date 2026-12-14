-- ============================================================================
-- Karya DB Integration Test 14: Verified Booking Voucher & QR Support (0023)
-- Runs cleanly inside BEGIN ... ROLLBACK without leaving test data.
-- ============================================================================
BEGIN;

DO $$
DECLARE
    v_agency_id UUID;
    v_other_agency_id UUID;
    v_car_id UUID;
    v_catalog_id UUID;
    v_booking_id UUID;
    v_booking_code TEXT := 'KRY-VOUCH1';
    v_token_hash TEXT := encode(extensions.digest('customer-secret-token-for-test-1234567890abcdef', 'sha256'), 'hex');
    v_agency_sess TEXT := 'agency-voucher-test-session-' || gen_random_uuid()::TEXT;
    v_other_sess TEXT := 'other-agency-voucher-test-session-' || gen_random_uuid()::TEXT;
    v_cust_out JSONB;
    v_ver_out JSONB;
    v_audit_count INT;
    v_proc_config TEXT[];
    v_booking public.bookings;
    v_booking_status TEXT;
    v_payment_verified_at TIMESTAMPTZ;
    v_history_count INT;
    v_invalid_transition_blocked BOOLEAN := false;
    v_direct_update_blocked BOOLEAN := false;
BEGIN
    -- 1. Verify privileges are strictly service_role-only
    ASSERT NOT has_function_privilege('anon', 'public.get_booking_voucher_for_customer_v1(text, text, text)', 'execute'),
        'T14.1 Failed: anon must NOT execute get_booking_voucher_for_customer_v1';
    ASSERT NOT has_function_privilege('authenticated', 'public.get_booking_voucher_for_customer_v1(text, text, text)', 'execute'),
        'T14.2 Failed: authenticated must NOT execute get_booking_voucher_for_customer_v1';
    ASSERT NOT has_function_privilege('anon', 'public.agency_verify_booking_voucher_v1(uuid, text, text, uuid)', 'execute'),
        'T14.3 Failed: anon must NOT execute agency_verify_booking_voucher_v1';
    ASSERT NOT has_function_privilege('authenticated', 'public.agency_verify_booking_voucher_v1(uuid, text, text, uuid)', 'execute'),
        'T14.4 Failed: authenticated must NOT execute agency_verify_booking_voucher_v1';

    -- 2. Verify search_path contains no pg_temp
    SELECT proconfig INTO v_proc_config
    FROM pg_proc
    WHERE proname = 'agency_verify_booking_voucher_v1'
      AND pronamespace = 'public'::regnamespace;
    ASSERT NOT COALESCE(array_to_string(v_proc_config, ','), '') ILIKE '%pg_temp%',
        'T14.5 Failed: agency_verify_booking_voucher_v1 search_path must not contain pg_temp';

    -- 3. Seed isolated agency, second agency, car, session, and booking
    SELECT id INTO v_catalog_id
    FROM public.car_catalog
    WHERE brand = 'Dacia'
      AND model = 'Duster'
    LIMIT 1;

    ASSERT v_catalog_id IS NOT NULL,
        'T14: Dacia Duster must exist in central catalog';

    INSERT INTO public.agencies (name, phone, city, pin_hash, verification_status, terms_accepted_at)
    VALUES ('وكالة البطاقة الاختبارية', '0661998877', 'Casablanca', extensions.crypt('1234', extensions.gen_salt('bf')), 'verified', NOW())
    RETURNING id INTO v_agency_id;

    INSERT INTO public.agencies (name, phone, city, pin_hash, verification_status, terms_accepted_at)
    VALUES ('وكالة ثانية', '0661998800', 'Rabat', extensions.crypt('1234', extensions.gen_salt('bf')), 'verified', NOW())
    RETURNING id INTO v_other_agency_id;

    INSERT INTO public.agency_sessions (agency_id, token_hash, expires_at)
    VALUES
        (v_agency_id, encode(extensions.digest(v_agency_sess, 'sha256'), 'hex'), NOW() + INTERVAL '1 day'),
        (v_other_agency_id, encode(extensions.digest(v_other_sess, 'sha256'), 'hex'), NOW() + INTERVAL '1 day');

    INSERT INTO public.agency_cars (agency_id, catalog_id, brand, model, model_year, fuel_type, transmission, seats, primary_image_url, daily_price, deposit_amount, city, status)
    VALUES (v_agency_id, v_catalog_id, 'Dacia', 'Duster', 2025, 'diesel', 'manual', 5, 'https://example.com/duster.jpg', 400, 1500, 'Casablanca', 'available')
    RETURNING id INTO v_car_id;

    INSERT INTO public.bookings (
        booking_code, agency_id, agency_car_id, customer_name, customer_cin, customer_phone,
        customer_access_token_hash, days, daily_price, deposit_amount, total_amount,
        commission_amount, agency_payout_amount, delivery_at, return_at, status
    )
    VALUES (
        v_booking_code, v_agency_id, v_car_id, 'يوسف العمراني', 'AB123456', '0662334455',
        v_token_hash, 3, 400, 1500, 1200,
        120, 1080, NOW() + INTERVAL '1 day', NOW() + INTERVAL '4 days', 'pending_payment'
    )
    RETURNING id INTO v_booking_id;

    -- 4. Fail-Closed before payment_verified (while booking remains in pending_payment)
    BEGIN
        v_cust_out := public.get_booking_voucher_for_customer_v1(v_booking_code, '0662334455', NULL);
        RAISE EXCEPTION 'T14.6 Failed: pending_payment booking must not yield customer voucher';
    EXCEPTION WHEN OTHERS THEN
        ASSERT SQLERRM LIKE '%بعد تأكيد العربون%', format('Unexpected error: %s', SQLERRM);
    END;

    BEGIN
        v_ver_out := public.agency_verify_booking_voucher_v1(v_agency_id, v_agency_sess, v_booking_code, v_booking_id);
        RAISE EXCEPTION 'T14.7 Failed: pending_payment booking must not verify in agency tool';
    EXCEPTION WHEN OTHERS THEN
        ASSERT SQLERRM LIKE '%غير مؤكد مالياً%', format('Unexpected error: %s', SQLERRM);
    END;

    -- 4b. Reject invalid direct transition pending_payment -> payment_verified
    v_invalid_transition_blocked := false;
    BEGIN
        PERFORM public.transition_booking_status(
            v_booking_id,
            'payment_verified',
            'admin',
            'admin_voucher_test',
            'اختبار رفض الانتقال المباشر من pending_payment إلى payment_verified'
        );
    EXCEPTION WHEN OTHERS THEN
        ASSERT SQLERRM LIKE '%انتقال غير مسموح%', format('Unexpected direct transition error: %s', SQLERRM);
        v_invalid_transition_blocked := true;
    END;
    ASSERT v_invalid_transition_blocked,
        'T14.7b Failed: direct transition pending_payment -> payment_verified must be rejected';

    SELECT status, payment_verified_at
    INTO v_booking_status, v_payment_verified_at
    FROM public.bookings
    WHERE id = v_booking_id;

    ASSERT v_booking_status = 'pending_payment',
        format('T14.7c Failed: status must remain pending_payment after rejected transition, got %s', v_booking_status);
    ASSERT v_payment_verified_at IS NULL,
        'T14.7d Failed: payment_verified_at must remain NULL after rejected transition';

    -- 4c. Reject direct UPDATE to status even for an allowed state-machine transition (pending_payment -> payment_uploaded)
    v_direct_update_blocked := false;
    BEGIN
        UPDATE public.bookings
        SET status = 'payment_uploaded'
        WHERE id = v_booking_id;
    EXCEPTION WHEN OTHERS THEN
        ASSERT SQLERRM LIKE '%خارج محرك الحجوزات%',
            format('Unexpected direct UPDATE error: %s', SQLERRM);
        v_direct_update_blocked := true;
    END;
    ASSERT v_direct_update_blocked,
        'T14.7n Failed: direct UPDATE of status from pending_payment to payment_uploaded must be blocked by guard_booking_update()';

    SELECT status, payment_verified_at
    INTO v_booking_status, v_payment_verified_at
    FROM public.bookings
    WHERE id = v_booking_id;

    ASSERT v_booking_status = 'pending_payment',
        format('T14.7o Failed: status must remain pending_payment after blocked direct UPDATE, got %s', v_booking_status);
    ASSERT v_payment_verified_at IS NULL,
        'T14.7p Failed: payment_verified_at must remain NULL after blocked direct UPDATE';

    SELECT COUNT(*) INTO v_history_count
    FROM public.booking_status_history
    WHERE booking_id = v_booking_id;

    ASSERT v_history_count = 0,
        format('T14.7q Failed: no booking_status_history rows may exist after blocked transitions, found %s', v_history_count);

    -- 5. Valid lifecycle transitions: pending_payment -> payment_uploaded (customer) -> payment_verified (admin)
    v_booking := public.transition_booking_status(
        v_booking_id,
        'payment_uploaded',
        'customer',
        '0662334455',
        'إرفاق وصل الدفع لاختبار بطاقة الحجز'
    );
    ASSERT v_booking.status = 'payment_uploaded',
        'T14.7e Failed: booking must transition to payment_uploaded';

    v_booking := public.transition_booking_status(
        v_booking_id,
        'payment_verified',
        'admin',
        'admin_voucher_test',
        'تأكيد استلام العربون لاختبار بطاقة الحجز'
    );
    ASSERT v_booking.status = 'payment_verified',
        'T14.7f Failed: booking must transition to payment_verified';
    ASSERT v_booking.payment_verified_at IS NOT NULL,
        'T14.7g Failed: payment_verified_at must be set on payment_verified transition';

    SELECT status, payment_verified_at
    INTO v_booking_status, v_payment_verified_at
    FROM public.bookings
    WHERE id = v_booking_id;

    ASSERT v_booking_status = 'payment_verified',
        'T14.7h Failed: persisted booking status must be payment_verified';
    ASSERT v_payment_verified_at IS NOT NULL,
        'T14.7i Failed: persisted payment_verified_at must NOT be NULL';

    SELECT COUNT(*) INTO v_history_count
    FROM public.booking_status_history
    WHERE booking_id = v_booking_id;

    ASSERT v_history_count = 2,
        format('T14.7j Failed: expected 2 status history records, found %s', v_history_count);

    ASSERT EXISTS (
        SELECT 1 FROM public.booking_status_history
        WHERE booking_id = v_booking_id
          AND from_status = 'pending_payment'
          AND to_status = 'payment_uploaded'
          AND actor_role = 'customer'
    ), 'T14.7k Failed: pending_payment -> payment_uploaded must be recorded in booking_status_history';

    ASSERT EXISTS (
        SELECT 1 FROM public.booking_status_history
        WHERE booking_id = v_booking_id
          AND from_status = 'payment_uploaded'
          AND to_status = 'payment_verified'
          AND actor_role = 'admin'
    ), 'T14.7l Failed: payment_uploaded -> payment_verified must be recorded in booking_status_history';

    ASSERT NOT EXISTS (
        SELECT 1 FROM public.booking_status_history
        WHERE booking_id = v_booking_id
          AND from_status = 'pending_payment'
          AND to_status = 'payment_verified'
    ), 'T14.7m Failed: invalid direct transition pending_payment -> payment_verified must NOT be recorded in booking_status_history';

    -- Both RPCs succeed in payment_verified, increment counter, expose active PII
    v_cust_out := public.get_booking_voucher_for_customer_v1(v_booking_code, NULL, v_token_hash);
    ASSERT (v_cust_out ->> 'booking_code') = v_booking_code, 'T14.8 Failed: booking_code mismatch';
    ASSERT (v_cust_out ->> 'agency_payout_amount')::NUMERIC = 1080, 'T14.9 Failed: agency_payout_amount mismatch';
    ASSERT NOT (v_cust_out ? 'customer_cin'), 'T14.10 Failed: customer_cin must never appear in customer voucher';
    ASSERT NULLIF(v_cust_out ->> 'payment_verified_at', '') IS NOT NULL, 'T14.10b Failed: payment_verified_at must be included in customer voucher';

    -- Cross-agency verification rejected
    BEGIN
        v_ver_out := public.agency_verify_booking_voucher_v1(v_other_agency_id, v_other_sess, v_booking_code, v_booking_id);
        RAISE EXCEPTION 'T14.11 Failed: cross-agency verification must fail';
    EXCEPTION WHEN OTHERS THEN
        ASSERT SQLERRM LIKE '%لا يخص وكالتك%', format('Unexpected cross-agency error: %s', SQLERRM);
    END;

    v_ver_out := public.agency_verify_booking_voucher_v1(v_agency_id, v_agency_sess, v_booking_code, v_booking_id);
    ASSERT (v_ver_out ->> 'eligible')::BOOLEAN = true, 'T14.12 Failed: expected eligible=true';
    ASSERT (v_ver_out ->> 'voucher_verified_count')::INT = 1, 'T14.13 Failed: expected verified_count=1';
    ASSERT (v_ver_out ->> 'customer_phone') = '0662334455', 'T14.14 Failed: active confirmed booking must show customer_phone to owning agency';
    ASSERT (v_ver_out ->> 'pii_masked')::BOOLEAN = false, 'T14.14b Failed: active confirmed booking must not mask PII for owning agency';

    SELECT COUNT(*) INTO v_audit_count
    FROM public.audit_logs
    WHERE action = 'agency_verify_booking_voucher'
      AND entity_id = v_booking_id::TEXT;
    ASSERT v_audit_count = 1, 'T14.15 Failed: audit log must record voucher verification';

    -- 6. Closed booking (completed) via lifecycle engine masks customer PII in verification output
    v_booking := public.transition_booking_status(v_booking_id, 'confirmed', 'agency', v_agency_id::TEXT, 'تأكيد الحجز من الوكالة');
    v_booking := public.transition_booking_status(v_booking_id, 'ready_for_pickup', 'agency', v_agency_id::TEXT, 'السيارة جاهزة للاستلام');
    v_booking := public.transition_booking_status(v_booking_id, 'car_delivered', 'agency', v_agency_id::TEXT, 'تسليم السيارة للزبون');
    v_booking := public.transition_booking_status(v_booking_id, 'rental_in_progress', 'agency', v_agency_id::TEXT, 'بدء فترة الكراء');
    v_booking := public.transition_booking_status(v_booking_id, 'returned', 'agency', v_agency_id::TEXT, 'إرجاع السيارة');
    v_booking := public.transition_booking_status(v_booking_id, 'completed', 'agency', v_agency_id::TEXT, 'إغلاق الحجز');
    ASSERT v_booking.status = 'completed', 'T14.15b Failed: booking must transition to completed';

    v_ver_out := public.agency_verify_booking_voucher_v1(v_agency_id, v_agency_sess, v_booking_code, v_booking_id);
    ASSERT (v_ver_out ->> 'pii_masked')::BOOLEAN = true, 'T14.16 Failed: completed booking must mask PII';
    ASSERT NULLIF(v_ver_out ->> 'customer_phone', '') IS NULL, 'T14.17 Failed: customer_phone must be NULL on completed booking';
    ASSERT NULLIF(v_ver_out ->> 'customer_name', '') IS NULL, 'T14.17b Failed: customer_name must be NULL on completed booking';
    ASSERT (v_ver_out ->> 'voucher_verified_count')::INT = 2, 'T14.18 Failed: expected verified_count=2';
END $$;

ROLLBACK;
