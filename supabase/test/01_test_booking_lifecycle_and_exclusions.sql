-- ============================================================================
-- Karya Core SQL Test Suite 01: Booking Lifecycle & Double-Booking Exclusions
-- Consolidates booking state machine, actor boundaries, guard triggers,
-- btree_gist date-range exclusion constraints, and deterministic return_at.
-- ============================================================================
BEGIN;

-- ============================================================================
-- PART A: Booking Lifecycle State Machine, Actor Boundaries & Guard Triggers
-- ============================================================================

-- Test 1: Verify transition_booking_status execution privileges (service_role only)
DO $$
BEGIN
    ASSERT (
        SELECT has_function_privilege('service_role', 'public.transition_booking_status(uuid,text,text,text,text,text)', 'execute')
    ), 'Test 1.1 Failed: transition_booking_status must be executable by service_role';

    ASSERT NOT (
        SELECT has_function_privilege('anon', 'public.transition_booking_status(uuid,text,text,text,text,text)', 'execute')
    ), 'Test 1.2 Failed: transition_booking_status must NOT be executable by anon';

    ASSERT NOT (
        SELECT has_function_privilege('authenticated', 'public.transition_booking_status(uuid,text,text,text,text,text)', 'execute')
    ), 'Test 1.3 Failed: transition_booking_status must NOT be executable by authenticated';
END $$;

-- Test 2: Verify lifecycle guard trigger existence on public.bookings
DO $$
DECLARE
    v_trigger_exists BOOLEAN;
BEGIN
    SELECT EXISTS (
        SELECT 1 FROM information_schema.triggers
        WHERE event_object_schema = 'public'
          AND event_object_table = 'bookings'
          AND trigger_name = 'trg_guard_booking_update'
    ) INTO v_trigger_exists;

    ASSERT v_trigger_exists, 'Test 2 Failed: trg_guard_booking_update trigger must be attached to bookings table';
END $$;

-- Test 3: Full booking lifecycle forward progression & status ledger
DO $$
DECLARE
    v_agency_id UUID;
    v_catalog_id UUID;
    v_car_id UUID;
    v_booking_id UUID;
    v_booking public.bookings;
    v_history_count INTEGER;
BEGIN
    INSERT INTO public.agencies (name, phone, city, verification_status)
    VALUES ('وكالة اختبار دورة الحجز', '0600112233', 'Casablanca', 'verified')
    RETURNING id INTO v_agency_id;

    INSERT INTO public.car_catalog (brand, model, category, seats, default_fuel, default_transmission)
    VALUES ('Dacia', 'Logan', 'Économique', 5, 'diesel', 'manual')
    ON CONFLICT DO NOTHING;

    SELECT id INTO v_catalog_id
    FROM public.car_catalog
    WHERE LOWER(TRIM(brand)) = 'dacia' AND LOWER(TRIM(model)) = 'logan'
    LIMIT 1;

    INSERT INTO public.agency_cars (
        agency_id, catalog_id, brand, model, daily_price, deposit_amount, city, status, primary_image_url
    )
    VALUES (
        v_agency_id, v_catalog_id, 'Dacia', 'Logan', 250.00, 0, 'Casablanca', 'available', 'https://example.com/car.jpg'
    )
    RETURNING id INTO v_car_id;

    INSERT INTO public.bookings (
        booking_code,
        agency_id,
        agency_car_id,
        customer_name,
        customer_cin,
        customer_phone,
        customer_license_number,
        customer_license_issue_date,
        days,
        daily_price,
        total_amount,
        commission_rate,
        commission_amount,
        agency_payout_amount,
        delivery_at,
        return_at,
        status
    )
    VALUES (
        'KRY-TEST01',
        v_agency_id,
        v_car_id,
        'زبون تجريبي',
        'AB999888',
        '0611223344',
        '14/12345',
        CURRENT_DATE - INTERVAL '3 years',
        3,
        250.00,
        750.00,
        0.1000,
        75.00,
        675.00,
        NOW() + INTERVAL '1 day',
        NOW() + INTERVAL '4 days',
        'pending_payment'
    )
    RETURNING id INTO v_booking_id;

    -- 3.1: pending_payment -> payment_uploaded (customer)
    v_booking := public.transition_booking_status(
        v_booking_id, 'payment_uploaded', 'customer', '0611223344', 'إرفاق وصل الدفع'
    );
    ASSERT v_booking.status = 'payment_uploaded', 'Test 3.1 Failed: transition to payment_uploaded';

    -- 3.2: payment_uploaded -> payment_verified (admin)
    v_booking := public.transition_booking_status(
        v_booking_id, 'payment_verified', 'admin', 'admin_1', 'تأكيد استلام العربون 10%'
    );
    ASSERT v_booking.status = 'payment_verified' AND v_booking.payment_verified_at IS NOT NULL,
        'Test 3.2 Failed: transition to payment_verified and timestamp set';

    -- 3.3: payment_verified -> confirmed (agency)
    v_booking := public.transition_booking_status(
        v_booking_id, 'confirmed', 'agency', v_agency_id::TEXT, 'تأكيد توفر السيارة'
    );
    ASSERT v_booking.status = 'confirmed' AND v_booking.agency_confirmed_at IS NOT NULL,
        'Test 3.3 Failed: transition to confirmed';

    -- 3.4: confirmed -> ready_for_pickup (agency)
    v_booking := public.transition_booking_status(
        v_booking_id, 'ready_for_pickup', 'agency', v_agency_id::TEXT, 'السيارة جاهزة للاستلام'
    );
    ASSERT v_booking.status = 'ready_for_pickup' AND v_booking.ready_for_pickup_at IS NOT NULL,
        'Test 3.4 Failed: transition to ready_for_pickup';

    -- 3.5: ready_for_pickup -> car_delivered (agency)
    v_booking := public.transition_booking_status(
        v_booking_id, 'car_delivered', 'agency', v_agency_id::TEXT, 'تسليم السيارة وتوقيع العقد'
    );
    ASSERT v_booking.status = 'car_delivered' AND v_booking.delivered_at IS NOT NULL,
        'Test 3.5 Failed: transition to car_delivered';

    -- 3.6: car_delivered -> rental_in_progress (agency)
    v_booking := public.transition_booking_status(
        v_booking_id, 'rental_in_progress', 'agency', v_agency_id::TEXT, 'انطلاق فترة الكراء'
    );
    ASSERT v_booking.status = 'rental_in_progress' AND v_booking.rental_started_at IS NOT NULL,
        'Test 3.6 Failed: transition to rental_in_progress';

    -- 3.7: rental_in_progress -> returned (agency)
    v_booking := public.transition_booking_status(
        v_booking_id, 'returned', 'agency', v_agency_id::TEXT, 'إرجاع السيارة وفحص الحالة'
    );
    ASSERT v_booking.status = 'returned' AND v_booking.returned_at IS NOT NULL,
        'Test 3.7 Failed: transition to returned';

    -- 3.8: returned -> completed (agency)
    v_booking := public.transition_booking_status(
        v_booking_id, 'completed', 'agency', v_agency_id::TEXT, 'إغلاق الحجز بنجاح'
    );
    ASSERT v_booking.status = 'completed' AND v_booking.completed_at IS NOT NULL,
        'Test 3.8 Failed: transition to completed';

    -- 3.9: Verify status history ledger records
    SELECT COUNT(*) INTO v_history_count
    FROM public.booking_status_history
    WHERE booking_id = v_booking_id;

    ASSERT v_history_count = 8, 'Test 3.9 Failed: Expected 8 transition history records, found ' || v_history_count;
END $$;

-- Test 4: Enforce role-based transition authorization boundaries
DO $$
DECLARE
    v_agency_id UUID;
    v_car_id UUID;
    v_booking_id UUID;
    v_blocked BOOLEAN := false;
BEGIN
    SELECT id INTO v_agency_id FROM public.agencies WHERE phone = '0600112233' LIMIT 1;
    SELECT id INTO v_car_id FROM public.agency_cars WHERE agency_id = v_agency_id LIMIT 1;

    INSERT INTO public.bookings (
        booking_code, agency_id, agency_car_id, customer_name, customer_cin,
        customer_phone, customer_license_number, customer_license_issue_date,
        days, daily_price, total_amount, commission_rate, commission_amount,
        agency_payout_amount, delivery_at, return_at, status
    )
    VALUES (
        'KRY-TEST02', v_agency_id, v_car_id, 'عميل حدود الأدوار', 'CD112233',
        '0699887766', '14/54321', CURRENT_DATE - INTERVAL '4 years',
        3, 250.00, 750.00, 0.1000, 75.00, 675.00,
        NOW() + INTERVAL '10 days', NOW() + INTERVAL '13 days', 'pending_payment'
    )
    RETURNING id INTO v_booking_id;

    -- 4.1: Customer cannot jump to car_delivered or confirm booking
    BEGIN
        PERFORM public.transition_booking_status(
            v_booking_id, 'car_delivered', 'customer', '0699887766', 'محاولة تجاوز'
        );
    EXCEPTION
        WHEN OTHERS THEN
            v_blocked := true;
    END;
    ASSERT v_blocked, 'Test 4.1 Failed: Customer must not be allowed to transition to car_delivered';

    -- 4.2: Agency cannot transition pending_payment directly to car_delivered
    v_blocked := false;
    BEGIN
        PERFORM public.transition_booking_status(
            v_booking_id, 'car_delivered', 'agency', v_agency_id::TEXT, 'تجاوز الدفع'
        );
    EXCEPTION
        WHEN OTHERS THEN
            v_blocked := true;
    END;
    ASSERT v_blocked, 'Test 4.2 Failed: Agency must not transition pending_payment directly to car_delivered';

    -- 4.3: Direct table update bypassing transition engine is rejected by guard trigger
    v_blocked := false;
    BEGIN
        UPDATE public.bookings
        SET status = 'completed'
        WHERE id = v_booking_id;
    EXCEPTION
        WHEN OTHERS THEN
            v_blocked := true;
    END;
    ASSERT v_blocked, 'Test 4.3 Failed: Direct table update to status outside engine must be blocked by guard trigger';
END $$;

-- ============================================================================
-- PART B: Btree_GiST Double-Booking Exclusion & Deterministic return_at Trigger
-- ============================================================================

-- Test 5: Verify btree_gist extension, exclusion constraint, and return_at trigger
DO $$
DECLARE
    v_ext_exists BOOLEAN;
    v_constraint_exists BOOLEAN;
    v_trigger_exists BOOLEAN;
BEGIN
    SELECT EXISTS (
        SELECT 1 FROM pg_extension WHERE extname = 'btree_gist'
    ) INTO v_ext_exists;
    ASSERT v_ext_exists, 'Test 5.1 Failed: btree_gist extension must be enabled';

    SELECT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'bookings_no_overlapping_active_dates'
          AND contype = 'x'
    ) INTO v_constraint_exists;
    ASSERT v_constraint_exists, 'Test 5.2 Failed: bookings_no_overlapping_active_dates GiST exclusion constraint must exist';

    SELECT EXISTS (
        SELECT 1 FROM information_schema.triggers
        WHERE event_object_schema = 'public'
          AND event_object_table = 'bookings'
          AND trigger_name = 'trg_bookings_compute_return_at'
    ) INTO v_trigger_exists;
    ASSERT v_trigger_exists, 'Test 5.3 Failed: trg_bookings_compute_return_at trigger must exist on bookings table';
END $$;

-- Test 6: Verify deterministic stored return_at trigger (delivery_at + days * 24 hours)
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
        v_delivery, v_delivery,
        1300.00, 0.10, 130.00, 1170.00,
        'pending_payment'
    )
    RETURNING id, return_at INTO v_booking_id, v_computed_return;

    ASSERT v_computed_return = (v_delivery + make_interval(hours => v_days * 24)),
        format('Test 6 Failed: return_at must be exactly delivery_at + %s days. Got: %s', v_days, v_computed_return);
END $$;

-- Test 7: Overlapping active bookings on the SAME car trigger exclusion violation (23P01)
DO $$
DECLARE
    v_agency_id UUID;
    v_catalog_id UUID;
    v_car_id UUID;
    v_delivery1 TIMESTAMPTZ := '2026-12-15 10:00:00+00';
    v_delivery2 TIMESTAMPTZ := '2026-12-17 10:00:00+00';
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
        'Test 7 Failed: Overlapping active booking on same car MUST raise exclusion_violation (23P01)';
END $$;

-- Test 8: Back-to-back non-overlapping bookings on SAME car succeed (half-open range [))
DO $$
DECLARE
    v_agency_id UUID;
    v_catalog_id UUID;
    v_car_id UUID;
    v_delivery1 TIMESTAMPTZ := '2026-12-01 10:00:00+00';
    v_delivery2 TIMESTAMPTZ := '2026-12-05 10:00:00+00';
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
        'Test 8 Failed: Back-to-back non-overlapping booking must succeed';
END $$;

-- Test 9: Inactive bookings (cancelled, rejected, completed) DO NOT block identical dates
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
        'Test 9 Failed: Cancelled booking must NOT block subsequent booking for the same car and dates';
END $$;

ROLLBACK;
