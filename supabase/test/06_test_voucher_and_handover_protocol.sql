-- ============================================================================
-- Karya SQL Test Suite: 06_test_voucher_and_handover_protocol.sql
-- Consolidated Suite:
--   Part A: Verified Booking Voucher & QR Verification Support
--   Part B: Delivery & Return Handover Checklists and Ownership Pre-Checks
-- (Squashed from 14_test_booking_voucher_support.sql + 15_test_handover_protocol_support.sql)
-- ============================================================================
BEGIN;

-- ============================================================================
-- Part A: Verified Booking Voucher & QR Verification Support
-- ============================================================================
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
    WHERE LOWER(TRIM(brand)) = 'dacia'
      AND LOWER(TRIM(model)) = 'duster'
    LIMIT 1;

    IF v_catalog_id IS NULL THEN
        INSERT INTO public.car_catalog (brand, model, category, seats, default_fuel, default_transmission)
        VALUES ('Dacia', 'Duster', 'SUV Économique', 5, 'diesel', 'manual')
        RETURNING id INTO v_catalog_id;
    END IF;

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

    -- 4. Fail-Closed before payment_verified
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

    -- 5. Transition to payment_verified -> both RPCs succeed, increment counter, expose active PII
    PERFORM public.transition_booking_status(v_booking_id, 'payment_uploaded', 'customer', '0662334455', 'إرفاق وصل الدفع');
    PERFORM public.transition_booking_status(v_booking_id, 'payment_verified', 'admin', 'admin_1', 'تأكيد استلام العربون');

    v_cust_out := public.get_booking_voucher_for_customer_v1(v_booking_code, NULL, v_token_hash);
    ASSERT (v_cust_out ->> 'booking_code') = v_booking_code, 'T14.8 Failed: booking_code mismatch';
    ASSERT (v_cust_out ->> 'agency_payout_amount')::NUMERIC = 1080, 'T14.9 Failed: agency_payout_amount mismatch';
    ASSERT NOT (v_cust_out ? 'customer_cin'), 'T14.10 Failed: customer_cin must never appear in customer voucher';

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

    SELECT COUNT(*) INTO v_audit_count
    FROM public.audit_logs
    WHERE action = 'agency_verify_booking_voucher'
      AND entity_id = v_booking_id::TEXT;
    ASSERT v_audit_count = 1, 'T14.15 Failed: audit log must record voucher verification';

    -- 6. Closed booking (completed) masks customer PII in verification output
    PERFORM public.transition_booking_status(v_booking_id, 'confirmed', 'agency', v_agency_id::TEXT, 'تأكيد الحجز');
    PERFORM public.transition_booking_status(v_booking_id, 'ready_for_pickup', 'agency', v_agency_id::TEXT, 'جاهز');
    PERFORM public.transition_booking_status(v_booking_id, 'car_delivered', 'agency', v_agency_id::TEXT, 'تسليم');
    PERFORM public.transition_booking_status(v_booking_id, 'rental_in_progress', 'agency', v_agency_id::TEXT, 'انطلاق');
    PERFORM public.transition_booking_status(v_booking_id, 'returned', 'agency', v_agency_id::TEXT, 'إرجاع');
    PERFORM public.transition_booking_status(v_booking_id, 'completed', 'agency', v_agency_id::TEXT, 'إغلاق');

    v_ver_out := public.agency_verify_booking_voucher_v1(v_agency_id, v_agency_sess, v_booking_code, v_booking_id);
    ASSERT (v_ver_out ->> 'pii_masked')::BOOLEAN = true, 'T14.16 Failed: completed booking must mask PII';
    ASSERT NULLIF(v_ver_out ->> 'customer_phone', '') IS NULL, 'T14.17 Failed: customer_phone must be NULL on completed booking';
    ASSERT (v_ver_out ->> 'voucher_verified_count')::INT = 2, 'T14.18 Failed: expected verified_count=2';
END $$;

-- ============================================================================
-- Part B: Handover Protocol Support (Checklists, ACLs & Ownership Pre-Checks)
-- ============================================================================

-- 1. Ensure PUBLIC/anon/authenticated cannot execute the handover/voucher RPCs directly
DO $$
BEGIN
    ASSERT (
        SELECT COUNT(*)
        FROM information_schema.routine_privileges
        WHERE routine_name IN ('get_booking_voucher_for_customer_v1', 'agency_verify_booking_voucher_v1')
          AND grantee IN ('PUBLIC', 'anon', 'authenticated')
    ) = 0, 'Handover protocol voucher RPCs must not be executable by PUBLIC, anon, or authenticated';
END $$;

-- 2. Verify function signatures and search_path
DO $$
DECLARE
    v_proc RECORD;
BEGIN
    SELECT proname, proconfig
    INTO v_proc
    FROM pg_proc
    WHERE proname = 'get_booking_voucher_for_customer_v1'
      AND pronamespace = 'public'::regnamespace;

    ASSERT v_proc.proname IS NOT NULL, 'get_booking_voucher_for_customer_v1 must exist';
    ASSERT array_to_string(v_proc.proconfig, ',') LIKE '%search_path=pg_catalog, public, extensions%',
        'search_path must be pinned to pg_catalog, public, extensions';
END $$;

-- 3. Simulate handover checklist insertion, voucher retrieval, and agency verification
DO $$
DECLARE
    v_catalog_id UUID;
    v_agency_id UUID;
    v_car_id UUID;
    v_booking_id UUID;
    v_voucher JSONB;
    v_agency_ver JSONB;
    v_token_hash TEXT;
    v_agency_sess TEXT := 'handover-agency-session-' || gen_random_uuid()::TEXT;
    v_delivery_data JSONB;
    v_return_data JSONB;
    v_missing_proof_blocked BOOLEAN := false;
BEGIN
    SELECT id INTO v_catalog_id
    FROM public.car_catalog
    WHERE LOWER(brand) = 'dacia' AND LOWER(model) = 'logan'
    LIMIT 1;

    IF v_catalog_id IS NULL THEN
        INSERT INTO public.car_catalog (brand, model, category, seats, default_fuel, default_transmission)
        VALUES ('Dacia', 'Logan', 'Économique', 5, 'diesel', 'manual')
        RETURNING id INTO v_catalog_id;
    END IF;

    -- Create test agency & active session
    INSERT INTO public.agencies (name, phone, city, verification_status, terms_accepted_at)
    VALUES ('Handover Test Agency', '0600998877', 'Casablanca', 'verified', NOW())
    RETURNING id INTO v_agency_id;

    INSERT INTO public.agency_sessions (agency_id, token_hash, expires_at)
    VALUES (v_agency_id, encode(extensions.digest(v_agency_sess, 'sha256'), 'hex'), NOW() + INTERVAL '1 day');

    -- Create test car linked to central catalog
    INSERT INTO public.agency_cars (
        agency_id, catalog_id, brand, model, model_year, city,
        daily_price, deposit_amount, status, primary_image_url
    )
    VALUES (
        v_agency_id, v_catalog_id, 'Dacia', 'Logan', 2024, 'Casablanca',
        280, 1500, 'available', 'https://example.com/logan.jpg'
    )
    RETURNING id INTO v_car_id;

    v_token_hash := encode(extensions.digest('handover_token_secret_123', 'sha256'), 'hex');
    v_delivery_data := jsonb_build_object(
        'checkedIds', jsonb_build_array('exterior_glass', 'tires_spare', 'lights_ac'),
        'odometerKm', '45200',
        'fuelLevel', '4/4',
        'notes', 'خدش طفيف في الصدام الأمامي الأيمن',
        'recordedBy', 'agency',
        'recordedAt', NOW()::TEXT
    );
    v_return_data := jsonb_build_object(
        'checkedIds', jsonb_build_array('exterior_glass', 'tires_spare', 'lights_ac'),
        'odometerKm', '45850',
        'fuelLevel', '4/4',
        'notes', 'تم فحص السيارة وإرجاعها بحالة سليمة تماماً',
        'recordedBy', 'agency',
        'recordedAt', NOW()::TEXT
    );

    -- Create test booking matching exact schema columns in 0001
    INSERT INTO public.bookings (
        booking_code, agency_id, agency_car_id, customer_name, customer_cin, customer_phone,
        customer_access_token_hash, days, daily_price, total_amount,
        commission_rate, commission_amount, agency_payout_amount,
        deposit_amount, min_license_years_required,
        delivery_at, return_at, status, delivery_checklist, return_checklist
    )
    VALUES (
        'KB-HAND-01', v_agency_id, v_car_id, 'Ahmed Alami', 'CN-HAND-01', '0611223344',
        v_token_hash, 3, 280, 840,
        0.1000, 84, 756,
        1500, 2,
        NOW() + INTERVAL '1 day', NOW() + INTERVAL '4 days',
        'car_delivered', v_delivery_data, v_return_data
    )
    RETURNING id INTO v_booking_id;

    -- Restored pre-check must reject missing ownership proof before lookup
    BEGIN
        PERFORM public.get_booking_voucher_for_customer_v1('KB-HAND-01', '123', '');
    EXCEPTION WHEN OTHERS THEN
        v_missing_proof_blocked := position('تعذر التحقق من ملكية الحجز' IN SQLERRM) > 0;
    END;
    ASSERT v_missing_proof_blocked, 'Missing token hash and short phone must be rejected upfront';

    -- Call get_booking_voucher_for_customer_v1
    v_voucher := public.get_booking_voucher_for_customer_v1('KB-HAND-01', '0611223344', v_token_hash);

    ASSERT v_voucher ->> 'booking_code' = 'KB-HAND-01', 'Voucher booking code must match';
    ASSERT (v_voucher ->> 'agency_verified')::BOOLEAN IS TRUE, 'agency_verified must evaluate to true';
    ASSERT (v_voucher -> 'delivery_checklist' ->> 'odometerKm') = '45200', 'Delivery checklist odometer must match 45200';
    ASSERT (v_voucher -> 'delivery_checklist' ->> 'fuelLevel') = '4/4', 'Delivery checklist fuel must match 4/4';
    ASSERT (v_voucher -> 'return_checklist' ->> 'odometerKm') = '45850', 'Return checklist odometer must match 45850';
    ASSERT jsonb_array_length(v_voucher -> 'delivery_checklist' -> 'checkedIds') = 3, 'Checked IDs count must be 3';

    -- Verify agency_verify_booking_voucher_v1 also returns both checklists
    v_agency_ver := public.agency_verify_booking_voucher_v1(v_agency_id, v_agency_sess, 'KB-HAND-01', v_booking_id);
    ASSERT (v_agency_ver -> 'delivery_checklist' ->> 'odometerKm') = '45200', 'Agency verification delivery_checklist odometer must match';
    ASSERT (v_agency_ver -> 'return_checklist' ->> 'odometerKm') = '45850', 'Agency verification return_checklist odometer must match';
END $$;

ROLLBACK;
