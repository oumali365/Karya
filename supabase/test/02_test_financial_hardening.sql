-- ============================================================================
-- Karya SQL Test Suite: 02_test_financial_hardening.sql
-- Financial Hardening, Settlement Equation Conservation & Dispute Resolutions
-- ============================================================================
BEGIN;

-- Test 1: Verify settlement equation check constraint & transfer reference index existence
DO $$
DECLARE
    v_constraint_exists BOOLEAN;
    v_index_exists BOOLEAN;
BEGIN
    SELECT EXISTS (
        SELECT 1 FROM information_schema.table_constraints
        WHERE table_schema = 'public'
          AND table_name = 'bookings'
          AND constraint_name = 'bookings_settlement_equation_check'
    ) INTO v_constraint_exists;
    ASSERT v_constraint_exists, 'Test 1.1 Failed: Constraint bookings_settlement_equation_check must exist on bookings table';

    SELECT EXISTS (
        SELECT 1 FROM pg_indexes
        WHERE schemaname = 'public'
          AND tablename = 'bookings'
          AND indexname = 'uniq_booking_bank_transfer_ref'
    ) INTO v_index_exists;
    ASSERT v_index_exists, 'Test 1.2 Failed: Index uniq_booking_bank_transfer_ref must exist on bookings table';
END $$;

-- Test 2: Verify settle_booking_internal execution privileges (service_role only)
DO $$
BEGIN
    ASSERT (
        SELECT has_function_privilege('service_role', 'public.settle_booking_internal(uuid,numeric,numeric)', 'execute')
    ), 'Test 2.1 Failed: settle_booking_internal must be executable by service_role';

    ASSERT NOT (
        SELECT has_function_privilege('anon', 'public.settle_booking_internal(uuid,numeric,numeric)', 'execute')
    ), 'Test 2.2 Failed: settle_booking_internal must NOT be executable by anon';

    ASSERT NOT (
        SELECT has_function_privilege('authenticated', 'public.settle_booking_internal(uuid,numeric,numeric)', 'execute')
    ), 'Test 2.3 Failed: settle_booking_internal must NOT be executable by authenticated';
END $$;

-- Test 3: Test settlement equation conservation (retained + refunded = commission_amount)
DO $$
DECLARE
    v_agency_id UUID;
    v_catalog_id UUID;
    v_car_id UUID;
    v_booking_id UUID;
    v_booking public.bookings;
    v_failed BOOLEAN := false;
BEGIN
    -- Setup test agency, catalog model, and car
    INSERT INTO public.agencies (name, phone, city, verification_status)
    VALUES ('وكالة اختبار المالية', '0611002233', 'Casablanca', 'verified')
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
        v_agency_id, v_catalog_id, 'Renault', 'Clio 5', 300.00, 1000, 'Casablanca', 'available', 'https://example.com/clio.jpg'
    )
    RETURNING id INTO v_car_id;

    -- Create test booking: total 1200 DH, commission 120 DH (10%), payout 1080 DH (90%)
    INSERT INTO public.bookings (
        booking_code, agency_id, agency_car_id, customer_name, customer_cin,
        customer_phone, customer_license_number, customer_license_issue_date,
        days, daily_price, total_amount, commission_rate, commission_amount,
        agency_payout_amount, delivery_at, return_at, status
    )
    VALUES (
        'KRY-FIN01', v_agency_id, v_car_id, 'عميل التسوية', 'EE123456',
        '0622334455', '14/67890', CURRENT_DATE - INTERVAL '3 years',
        4, 300.00, 1200.00, 0.1000, 120.00, 1080.00,
        NOW() + INTERVAL '2 days', NOW() + INTERVAL '6 days', 'payment_verified'
    )
    RETURNING id INTO v_booking_id;

    -- 3.1: Valid settlement (retained 120 + refunded 0 = commission 120)
    PERFORM public.settle_booking_internal(v_booking_id, 120.00, 0.00);

    SELECT * INTO v_booking FROM public.bookings WHERE id = v_booking_id;
    ASSERT v_booking.settled_at IS NOT NULL, 'Test 3.1 Failed: settled_at must be populated';
    ASSERT v_booking.retained_commission_amount = 120.00, 'Test 3.1 Failed: retained_commission_amount mismatch';
    ASSERT v_booking.refunded_amount = 0.00, 'Test 3.1 Failed: refunded_amount mismatch';

    -- 3.2: Invalid settlement (retained 100 + refunded 0 != commission 120) must be rejected
    BEGIN
        PERFORM public.settle_booking_internal(v_booking_id, 100.00, 0.00);
    EXCEPTION
        WHEN OTHERS THEN
            v_failed := true;
    END;
    ASSERT v_failed, 'Test 3.2 Failed: settle_booking_internal must reject unbalanced conservation equation';
END $$;

-- Test 4: Test transfer reference uniqueness per bank
DO $$
DECLARE
    v_agency_id UUID;
    v_car_id UUID;
    v_bank_id UUID;
    v_booking_id_1 UUID;
    v_booking_id_2 UUID;
    v_duplicate_blocked BOOLEAN := false;
BEGIN
    SELECT id INTO v_agency_id FROM public.agencies WHERE phone = '0611002233' LIMIT 1;
    SELECT id INTO v_car_id FROM public.agency_cars WHERE agency_id = v_agency_id LIMIT 1;
    SELECT id INTO v_bank_id FROM public.platform_banks WHERE is_active = true LIMIT 1;

    IF v_bank_id IS NULL THEN
        INSERT INTO public.platform_banks (
            code, short_name, display_name_ar, account_holder_name, rib, is_active, sort_order
        )
        VALUES (
            'CI_FIN_TEST',
            'TEST BANK',
            'بنك اختبار مالي',
            'Karya Test',
            '00000000000000000000000000000000',
            true,
            99
        )
        RETURNING id INTO v_bank_id;
    END IF;

    -- Insert first booking with transfer reference REF-MOROCCO-7788
    INSERT INTO public.bookings (
        booking_code, agency_id, agency_car_id, customer_name, customer_cin,
        customer_phone, customer_license_number, customer_license_issue_date,
        days, daily_price, total_amount, commission_rate, commission_amount,
        agency_payout_amount, platform_bank_id, transfer_reference,
        delivery_at, return_at, status
    )
    VALUES (
        'KRY-REF01', v_agency_id, v_car_id, 'عميل المرجع الأول', 'FF112233',
        '0633445566', '14/11223', CURRENT_DATE - INTERVAL '3 years',
        3, 300.00, 900.00, 0.1000, 90.00, 810.00,
        v_bank_id, 'REF-MOROCCO-7788',
        NOW() + INTERVAL '10 days', NOW() + INTERVAL '13 days', 'payment_uploaded'
    )
    RETURNING id INTO v_booking_id_1;

    -- Insert second booking with DUPLICATE transfer reference on same bank
    BEGIN
        INSERT INTO public.bookings (
            booking_code, agency_id, agency_car_id, customer_name, customer_cin,
            customer_phone, customer_license_number, customer_license_issue_date,
            days, daily_price, total_amount, commission_rate, commission_amount,
            agency_payout_amount, platform_bank_id, transfer_reference,
            delivery_at, return_at, status
        )
        VALUES (
            'KRY-REF02', v_agency_id, v_car_id, 'عميل المرجع المكرر', 'GG445566',
            '0644556677', '14/44556', CURRENT_DATE - INTERVAL '3 years',
            3, 300.00, 900.00, 0.1000, 90.00, 810.00,
            v_bank_id, 'ref-morocco-7788',
            NOW() + INTERVAL '20 days', NOW() + INTERVAL '23 days', 'payment_uploaded'
        )
        RETURNING id INTO v_booking_id_2;
    EXCEPTION
        WHEN unique_violation THEN
            v_duplicate_blocked := true;
    END;

    ASSERT v_duplicate_blocked, 'Test 4 Failed: Duplicate transfer reference on same platform bank must be blocked';
END $$;

-- Test 5: Test admin_reject_payment behavior
DO $$
DECLARE
    v_agency_id UUID;
    v_car_id UUID;
    v_booking_id UUID;
    v_booking public.bookings;
BEGIN
    SELECT id INTO v_agency_id FROM public.agencies WHERE phone = '0611002233' LIMIT 1;
    SELECT id INTO v_car_id FROM public.agency_cars WHERE agency_id = v_agency_id LIMIT 1;

    INSERT INTO public.bookings (
        booking_code, agency_id, agency_car_id, customer_name, customer_cin,
        customer_phone, customer_license_number, customer_license_issue_date,
        days, daily_price, total_amount, commission_rate, commission_amount,
        agency_payout_amount, delivery_at, return_at, status
    )
    VALUES (
        'KRY-REJ01', v_agency_id, v_car_id, 'عميل رفض الوصل', 'HH778899',
        '0655667788', '14/77889', CURRENT_DATE - INTERVAL '3 years',
        3, 300.00, 900.00, 0.1000, 90.00, 810.00,
        NOW() + INTERVAL '15 days', NOW() + INTERVAL '18 days', 'payment_uploaded'
    )
    RETURNING id INTO v_booking_id;

    -- Temporarily set admin context to execute admin_reject_payment
    PERFORM set_config('karya.server_admin_verified', 'on', true);

    PERFORM public.admin_reject_payment(v_booking_id, 'صورة الوصل غير واضحة');

    SELECT * INTO v_booking FROM public.bookings WHERE id = v_booking_id;
    ASSERT v_booking.status = 'pending_payment', 'Test 5.1 Failed: Status must return to pending_payment on receipt rejection';
    ASSERT v_booking.payment_rejection_reason = 'صورة الوصل غير واضحة', 'Test 5.2 Failed: Rejection reason must be recorded';
    ASSERT v_booking.expires_at > NOW(), 'Test 5.3 Failed: expires_at must be renewed to give customer 24h window';
END $$;

-- Test 6: Test admin_resolve_dispute behavior (agency vs customer vs split)
DO $$
DECLARE
    v_agency_id UUID;
    v_car_id UUID;
    v_booking_id UUID;
    v_booking public.bookings;
    v_payout public.payouts;
BEGIN
    SELECT id INTO v_agency_id FROM public.agencies WHERE phone = '0611002233' LIMIT 1;
    SELECT id INTO v_car_id FROM public.agency_cars WHERE agency_id = v_agency_id LIMIT 1;

    INSERT INTO public.bookings (
        booking_code, agency_id, agency_car_id, customer_name, customer_cin,
        customer_phone, customer_license_number, customer_license_issue_date,
        days, daily_price, total_amount, commission_rate, commission_amount,
        agency_payout_amount, delivery_at, return_at, status
    )
    VALUES (
        'KRY-DISP01', v_agency_id, v_car_id, 'عميل النزاع', 'JJ112233',
        '0666778899', '14/99001', CURRENT_DATE - INTERVAL '3 years',
        3, 300.00, 900.00, 0.1000, 90.00, 810.00,
        NOW() + INTERVAL '25 days', NOW() + INTERVAL '28 days', 'disputed'
    )
    RETURNING id INTO v_booking_id;

    PERFORM set_config('karya.server_admin_verified', 'on', true);

    -- Split dispute: refund 40 DH, retain 50 DH of 90 DH commission
    PERFORM public.admin_resolve_dispute(v_booking_id, 'resolved_split', 40.00, 'تسوية ودية بين الطرفين');

    SELECT * INTO v_booking FROM public.bookings WHERE id = v_booking_id;
    ASSERT v_booking.status = 'refund_requested', 'Test 6.1 Failed: Split dispute resolution should transition to refund_requested';

    SELECT * INTO v_payout FROM public.payouts WHERE booking_id = v_booking_id AND transfer_type = 'customer_refund';
    ASSERT v_payout.amount = 40.00, 'Test 6.2 Failed: Refund payout amount must match split refund amount';

    -- Mark payout sent and verify final settlement
    PERFORM public.admin_mark_payout_sent(v_payout.id, NULL, NULL, 'TX-REFUND-4433');

    SELECT * INTO v_booking FROM public.bookings WHERE id = v_booking_id;
    ASSERT v_booking.status = 'refunded', 'Test 6.3 Failed: Booking status must be refunded after payout sent';
    ASSERT v_booking.settled_at IS NOT NULL, 'Test 6.4 Failed: settled_at must be populated after payout sent';
    ASSERT v_booking.refunded_amount = 40.00 AND v_booking.retained_commission_amount = 50.00,
        'Test 6.5 Failed: Split settlement amounts mismatch';
END $$;

ROLLBACK;
