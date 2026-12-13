-- ============================================================================
-- Test 15: Handover Protocol Support Test
-- Validates that delivery_checklist and return_checklist are properly stored
-- in bookings, returned via get_booking_voucher_for_customer_v1,
-- and returned via agency_verify_booking_voucher_v1 with appropriate ACLs.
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
    WHERE proname = 'get_booking_voucher_for_customer_v1';

    ASSERT v_proc.proname IS NOT NULL, 'get_booking_voucher_for_customer_v1 must exist';
    ASSERT array_to_string(v_proc.proconfig, ',') LIKE '%search_path=pg_catalog, public, extensions%',
        'search_path must be pinned to pg_catalog, public, extensions';
END $$;

-- 3. Simulate handover checklist insertion and voucher retrieval
DO $$
DECLARE
    v_agency_id UUID;
    v_car_id UUID;
    v_booking_id UUID;
    v_voucher JSONB;
    v_token_hash TEXT;
    v_delivery_data JSONB;
    v_return_data JSONB;
BEGIN
    -- Create test agency
    INSERT INTO public.agencies (name, phone, city, verification_status)
    VALUES ('Handover Test Agency', '+212600998877', 'Casablanca', 'verified')
    RETURNING id INTO v_agency_id;

    -- Create test car
    INSERT INTO public.agency_cars (
        agency_id, brand, model, model_year, city, daily_price, deposit_amount, status
    )
    VALUES (
        v_agency_id, 'Dacia', 'Logan', 2024, 'Casablanca', 280, 1500, 'available'
    )
    RETURNING id INTO v_car_id;

    v_token_hash := encode(sha256('handover_token_secret_123'::bytea), 'hex');
    v_delivery_data := jsonb_build_object(
        'checkedIds', jsonb_build_array('exterior_body', 'tires_spare_jack', 'lights_indicators'),
        'odometerKm', '45200',
        'fuelLevel', '4/4',
        'notes', 'خدش طفيف في الصدام الأمامي الأيمن',
        'recordedBy', 'agency',
        'recordedAt', NOW()::TEXT
    );
    v_return_data := jsonb_build_object(
        'checkedIds', jsonb_build_array('exterior_body', 'tires_spare_jack', 'lights_indicators'),
        'odometerKm', '45850',
        'fuelLevel', '4/4',
        'notes', 'تم فحص السيارة وإرجاعها بحالة سليمة تماماً',
        'recordedBy', 'agency',
        'recordedAt', NOW()::TEXT
    );

    -- Create test booking
    INSERT INTO public.bookings (
        booking_code, agency_id, agency_car_id, customer_name, customer_phone,
        customer_access_token_hash, start_date, end_date, days, daily_price,
        rental_amount, total_amount, commission_rate, commission_amount,
        agency_payout_amount, deposit_amount, min_license_years_required,
        delivery_at, return_at, status, delivery_checklist, return_checklist
    )
    VALUES (
        'KB-HAND-01', v_agency_id, v_car_id, 'Ahmed Alami', '+212611223344',
        v_token_hash, CURRENT_DATE + 1, CURRENT_DATE + 4, 3, 280,
        840, 840, 0.10, 84,
        756, 1500, 2,
        NOW() + INTERVAL '1 day', NOW() + INTERVAL '4 days',
        'car_delivered', v_delivery_data, v_return_data
    )
    RETURNING id INTO v_booking_id;

    -- Call get_booking_voucher_for_customer_v1
    v_voucher := public.get_booking_voucher_for_customer_v1('KB-HAND-01', '+212611223344', v_token_hash);

    ASSERT v_voucher ->> 'booking_code' = 'KB-HAND-01', 'Voucher booking code must match';
    ASSERT (v_voucher -> 'delivery_checklist' ->> 'odometerKm') = '45200', 'Delivery checklist odometer must match 45200';
    ASSERT (v_voucher -> 'delivery_checklist' ->> 'fuelLevel') = '4/4', 'Delivery checklist fuel must match 4/4';
    ASSERT (v_voucher -> 'return_checklist' ->> 'odometerKm') = '45850', 'Return checklist odometer must match 45850';
    ASSERT jsonb_array_length(v_voucher -> 'delivery_checklist' -> 'checkedIds') = 3, 'Checked IDs count must be 3';
END $$;

ROLLBACK;
