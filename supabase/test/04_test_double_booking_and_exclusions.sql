-- ============================================================================
-- Karya SQL Test Suite: 04_test_double_booking_and_exclusions.sql
-- Btree_GiST Double-Booking Exclusion Constraint & Deterministic return_at Trigger
-- ============================================================================
BEGIN;

-- Test 1: Verify btree_gist extension and exclusion constraint exist
DO $$
DECLARE
    v_ext_exists BOOLEAN;
    v_constraint_exists BOOLEAN;
    v_trigger_exists BOOLEAN;
BEGIN
    SELECT EXISTS (
        SELECT 1 FROM pg_extension WHERE extname = 'btree_gist'
    ) INTO v_ext_exists;
    ASSERT v_ext_exists, 'Test 1.1 Failed: btree_gist extension must be enabled';

    SELECT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'bookings_no_overlapping_active_dates'
          AND contype = 'x'
    ) INTO v_constraint_exists;
    ASSERT v_constraint_exists, 'Test 1.2 Failed: bookings_no_overlapping_active_dates GiST exclusion constraint must exist';

    SELECT EXISTS (
        SELECT 1 FROM information_schema.triggers
        WHERE event_object_schema = 'public'
          AND event_object_table = 'bookings'
          AND trigger_name = 'trg_bookings_compute_return_at'
    ) INTO v_trigger_exists;
    ASSERT v_trigger_exists, 'Test 1.3 Failed: trg_bookings_compute_return_at trigger must exist on bookings table';
END $$;

-- Test 2: Verify deterministic stored return_at trigger (delivery_at + days * 24 hours)
DO $$
DECLARE
    v_agency_id UUID;
    v_catalog_id UUID;
    v_car_id UUID;
    v_booking_id UUID;
    v_delivery TIMESTAMPTZ := '2026-12-10 10:00:00+00';
    v_days INTEGER := 5;
    v_computed_return TIMESTAMPTZ;
BEGIN
    INSERT INTO public.agencies (name, phone, city, verification_status)
    VALUES ('وكالة اختبار التداخل 1', '0622114455', 'Rabat', 'verified')
    RETURNING id INTO v_agency_id;

    INSERT INTO public.car_catalog (brand, model, category, seats, default_fuel, default_transmission)
    VALUES ('Renault', 'Clio 5', 'Économique', 5, 'diesel', 'manual')
    ON CONFLICT DO NOTHING;

    SELECT id INTO v_catalog_id
    FROM public.car_catalog
    WHERE LOWER(TRIM(brand)) = 'renault' AND LOWER(TRIM(model)) = 'clio 5'
    LIMIT 1;

    INSERT INTO public.agency_cars (
        agency_id, catalog_id, brand, model, daily_price, deposit_amount, city, status, primary_image_url
    )
    VALUES (
        v_agency_id, v_catalog_id, 'Renault', 'Clio 5', 260.00, 1000, 'Rabat', 'available', 'https://example.com/clio.jpg'
    )
    RETURNING id INTO v_car_id;

    INSERT INTO public.bookings (
        booking_code, agency_car_id, agency_id,
        customer_name, customer_cin, customer_phone,
        days, daily_price, deposit_amount,
        delivery_at, return_at,
        total_amount, commission_rate, commission_amount, agency_payout_amount,
        status
    )
    VALUES (
        'KRY-RET-01', v_car_id, v_agency_id,
        'فحص الحساب التلقائي', 'AB998877', '0622114455',
        v_days, 260.00, 1000,
        v_delivery, v_delivery, -- deliberately wrong return_at to prove trigger overrides it
        1300.00, 0.10, 130.00, 1170.00,
        'pending_payment'
    )
    RETURNING id, return_at INTO v_booking_id, v_computed_return;

    ASSERT v_computed_return = (v_delivery + make_interval(hours => v_days * 24)),
        format('Test 2 Failed: return_at must be exactly delivery_at + %s days. Got: %s', v_days, v_computed_return);
END $$;

-- Test 3: Overlapping active bookings on the SAME car trigger exclusion violation (23P01)
DO $$
DECLARE
    v_agency_id UUID;
    v_catalog_id UUID;
    v_car_id UUID;
    v_delivery1 TIMESTAMPTZ := '2026-12-15 10:00:00+00';
    v_delivery2 TIMESTAMPTZ := '2026-12-17 10:00:00+00'; -- Overlaps with booking 1 (15 to 20 Dec)
    v_violation_caught BOOLEAN := false;
BEGIN
    INSERT INTO public.agencies (name, phone, city, verification_status)
    VALUES ('وكالة اختبار التداخل 2', '0633114455', 'Casablanca', 'verified')
    RETURNING id INTO v_agency_id;

    INSERT INTO public.car_catalog (brand, model, category, seats, default_fuel, default_transmission)
    VALUES ('Peugeot', '208', 'Économique', 5, 'essence', 'manual')
    ON CONFLICT DO NOTHING;

    SELECT id INTO v_catalog_id
    FROM public.car_catalog
    WHERE LOWER(TRIM(brand)) = 'peugeot' AND LOWER(TRIM(model)) = '208'
    LIMIT 1;

    INSERT INTO public.agency_cars (
        agency_id, catalog_id, brand, model, daily_price, deposit_amount, city, status, primary_image_url
    )
    VALUES (
        v_agency_id, v_catalog_id, 'Peugeot', '208', 270.00, 0, 'Casablanca', 'available', 'https://example.com/208.jpg'
    )
    RETURNING id INTO v_car_id;

    -- Booking 1: Dec 15 to Dec 20 (5 days)
    INSERT INTO public.bookings (
        booking_code, agency_car_id, agency_id,
        customer_name, customer_cin, customer_phone,
        days, daily_price, deposit_amount,
        delivery_at, return_at,
        total_amount, commission_rate, commission_amount, agency_payout_amount,
        status
    )
    VALUES (
        'KRY-OVP-01', v_car_id, v_agency_id,
        'الزبون الأول', 'CD112233', '0633114455',
        5, 270.00, 0,
        v_delivery1, v_delivery1 + INTERVAL '5 days',
        1350.00, 0.10, 135.00, 1215.00,
        'payment_verified'
    );

    -- Booking 2: Dec 17 to Dec 21 (overlapping on same car)
    BEGIN
        INSERT INTO public.bookings (
            booking_code, agency_car_id, agency_id,
            customer_name, customer_cin, customer_phone,
            days, daily_price, deposit_amount,
            delivery_at, return_at,
            total_amount, commission_rate, commission_amount, agency_payout_amount,
            status
        )
        VALUES (
            'KRY-OVP-02', v_car_id, v_agency_id,
            'الزبون الثاني المتداخل', 'CD445566', '0633224455',
            4, 270.00, 0,
            v_delivery2, v_delivery2 + INTERVAL '4 days',
            1080.00, 0.10, 108.00, 972.00,
            'pending_payment'
        );
    EXCEPTION
        WHEN exclusion_violation THEN -- SQLSTATE 23P01
            v_violation_caught := true;
    END;

    ASSERT v_violation_caught,
        'Test 3 Failed: Overlapping active booking on same car MUST raise exclusion_violation (23P01)';
END $$;

-- Test 4: Back-to-back non-overlapping bookings on SAME car succeed (half-open range [))
DO $$
DECLARE
    v_agency_id UUID;
    v_catalog_id UUID;
    v_car_id UUID;
    v_delivery1 TIMESTAMPTZ := '2026-12-01 10:00:00+00';
    v_delivery2 TIMESTAMPTZ := '2026-12-05 10:00:00+00'; -- Exactly at return_at of booking 1
    v_booking2_id UUID;
BEGIN
    INSERT INTO public.agencies (name, phone, city, verification_status)
    VALUES ('وكالة اختبار التتابع', '0644114455', 'Tangier', 'verified')
    RETURNING id INTO v_agency_id;

    INSERT INTO public.car_catalog (brand, model, category, seats, default_fuel, default_transmission)
    VALUES ('Hyundai', 'i10', 'Citadine', 5, 'essence', 'manual')
    ON CONFLICT DO NOTHING;

    SELECT id INTO v_catalog_id
    FROM public.car_catalog
    WHERE LOWER(TRIM(brand)) = 'hyundai' AND LOWER(TRIM(model)) = 'i10'
    LIMIT 1;

    INSERT INTO public.agency_cars (
        agency_id, catalog_id, brand, model, daily_price, deposit_amount, city, status, primary_image_url
    )
    VALUES (
        v_agency_id, v_catalog_id, 'Hyundai', 'i10', 220.00, 0, 'Tangier', 'available', 'https://example.com/i10.jpg'
    )
    RETURNING id INTO v_car_id;

    -- Booking 1: Dec 01 10:00 to Dec 05 10:00 (4 days)
    INSERT INTO public.bookings (
        booking_code, agency_car_id, agency_id,
        customer_name, customer_cin, customer_phone,
        days, daily_price, deposit_amount,
        delivery_at, return_at,
        total_amount, commission_rate, commission_amount, agency_payout_amount,
        status
    )
    VALUES (
        'KRY-B2B-01', v_car_id, v_agency_id,
        'زبون الفترة الأولى', 'EE112233', '0644114455',
        4, 220.00, 0,
        v_delivery1, v_delivery1 + INTERVAL '4 days',
        880.00, 0.10, 88.00, 792.00,
        'confirmed'
    );

    -- Booking 2: Dec 05 10:00 to Dec 09 10:00 (back-to-back, no overlap due to [) interval)
    INSERT INTO public.bookings (
        booking_code, agency_car_id, agency_id,
        customer_name, customer_cin, customer_phone,
        days, daily_price, deposit_amount,
        delivery_at, return_at,
        total_amount, commission_rate, commission_amount, agency_payout_amount,
        status
    )
    VALUES (
        'KRY-B2B-02', v_car_id, v_agency_id,
        'زبون الفترة الثانية', 'EE445566', '0644224455',
        4, 220.00, 0,
        v_delivery2, v_delivery2 + INTERVAL '4 days',
        880.00, 0.10, 88.00, 792.00,
        'pending_payment'
    )
    RETURNING id INTO v_booking2_id;

    ASSERT v_booking2_id IS NOT NULL,
        'Test 4 Failed: Back-to-back non-overlapping booking must succeed';
END $$;

-- Test 5: Inactive bookings (cancelled, rejected, completed) DO NOT block identical dates
DO $$
DECLARE
    v_agency_id UUID;
    v_catalog_id UUID;
    v_car_id UUID;
    v_delivery TIMESTAMPTZ := '2026-12-20 10:00:00+00';
    v_active_booking_id UUID;
BEGIN
    INSERT INTO public.agencies (name, phone, city, verification_status)
    VALUES ('وكالة اختبار الإلغاء', '0655114455', 'Marrakech', 'verified')
    RETURNING id INTO v_agency_id;

    INSERT INTO public.car_catalog (brand, model, category, seats, default_fuel, default_transmission)
    VALUES ('Dacia', 'Sandero Stepway', 'Économique', 5, 'diesel', 'manual')
    ON CONFLICT DO NOTHING;

    SELECT id INTO v_catalog_id
    FROM public.car_catalog
    WHERE LOWER(TRIM(brand)) = 'dacia' AND LOWER(TRIM(model)) = 'sandero stepway'
    LIMIT 1;

    INSERT INTO public.agency_cars (
        agency_id, catalog_id, brand, model, daily_price, deposit_amount, city, status, primary_image_url
    )
    VALUES (
        v_agency_id, v_catalog_id, 'Dacia', 'Sandero Stepway', 240.00, 0, 'Marrakech', 'available', 'https://example.com/sandero.jpg'
    )
    RETURNING id INTO v_car_id;

    -- Booking 1: cancelled status
    INSERT INTO public.bookings (
        booking_code, agency_car_id, agency_id,
        customer_name, customer_cin, customer_phone,
        days, daily_price, deposit_amount,
        delivery_at, return_at,
        total_amount, commission_rate, commission_amount, agency_payout_amount,
        status
    )
    VALUES (
        'KRY-CAN-01', v_car_id, v_agency_id,
        'زبون الحجز الملغى', 'FF112233', '0655114455',
        3, 240.00, 0,
        v_delivery, v_delivery + INTERVAL '3 days',
        720.00, 0.10, 72.00, 648.00,
        'cancelled'
    );

    -- Booking 2: EXACT SAME CAR AND EXACT SAME DATES in pending_payment
    INSERT INTO public.bookings (
        booking_code, agency_car_id, agency_id,
        customer_name, customer_cin, customer_phone,
        days, daily_price, deposit_amount,
        delivery_at, return_at,
        total_amount, commission_rate, commission_amount, agency_payout_amount,
        status
    )
    VALUES (
        'KRY-ACT-02', v_car_id, v_agency_id,
        'الزبون الفعلي الجديد', 'FF445566', '0655224455',
        3, 240.00, 0,
        v_delivery, v_delivery + INTERVAL '3 days',
        720.00, 0.10, 72.00, 648.00,
        'pending_payment'
    )
    RETURNING id INTO v_active_booking_id;

    ASSERT v_active_booking_id IS NOT NULL,
        'Test 5 Failed: Cancelled booking must NOT block subsequent booking for the same car and dates';
END $$;

ROLLBACK;
