-- ============================================================================
-- Test 15: Handover Protocol Support Test
-- Validates that delivery_checklist and return_checklist are properly stored
-- in bookings, returned via get_booking_voucher_for_customer_v1,
-- and returned via agency_verify_booking_voucher_v1 with appropriate ACLs,
-- agency_verified boolean, and ownership pre-checks.
-- ============================================================================

BEGIN;

-- 1. Ensure public/anon/authenticated cannot execute the RPCs directly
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
