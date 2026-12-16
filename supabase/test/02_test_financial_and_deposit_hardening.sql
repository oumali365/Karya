-- ============================================================================
-- Karya Core SQL Test Suite 02: Financial Hardening, Deposits & Receipt Contract
-- Consolidates settlement conservation, transfer reference uniqueness, dispute
-- resolution, partner deposit bounds/snapshotting, transfer field validation,
-- and the atomic receipt security contract.
-- ============================================================================
BEGIN;

-- ============================================================================
-- PART A: Settlement Conservation, Transfer Uniqueness & Dispute Resolution
-- ============================================================================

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

    PERFORM set_config('karya.server_admin_verified', 'on', true);
    PERFORM public.admin_reject_payment(v_booking_id, 'صورة الوصل غير واضحة');
    PERFORM set_config('karya.server_admin_verified', 'off', true);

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
    PERFORM set_config('karya.server_admin_verified', 'off', true);

    SELECT * INTO v_booking FROM public.bookings WHERE id = v_booking_id;
    ASSERT v_booking.status = 'refunded', 'Test 6.3 Failed: Booking status must be refunded after payout sent';
    ASSERT v_booking.settled_at IS NOT NULL, 'Test 6.4 Failed: settled_at must be populated after payout sent';
    ASSERT v_booking.refunded_amount = 40.00 AND v_booking.retained_commission_amount = 50.00,
        'Test 6.5 Failed: Split settlement amounts mismatch';
END $$;

-- ============================================================================
-- PART B: Partner Deposit Policy (0 to 3000 MAD, decimals & booking snapshot)
-- ============================================================================

INSERT INTO public.platform_settings (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

-- Isolate the test from a lower production/admin-configured cap.
UPDATE public.platform_settings
SET max_deposit_amount = 3000
WHERE id = 1;

DO $$
DECLARE
    v_agency_id UUID;
    v_car_id UUID;
    v_catalog_id UUID;
    v_booking_id UUID;
    v_rejected BOOLEAN;
    v_amount NUMERIC(10,2);
    v_invalid_amount NUMERIC(10,2);
    v_booking_deposit NUMERIC(10,2);
    v_model TEXT;
BEGIN
    INSERT INTO public.agencies (name, phone, city, verification_status)
    VALUES (
        'وكالة اختبار سياسة الضمانة',
        'DEP-' || SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 8),
        'Casablanca',
        'verified'
    )
    RETURNING id INTO v_agency_id;

    FOREACH v_amount IN ARRAY ARRAY[0.00, 1500.50, 2375.00, 3000.00]::NUMERIC[] LOOP
        v_model := 'Deposit-' || v_amount::TEXT;
        INSERT INTO public.car_catalog (brand, model, category, seats, default_fuel, default_transmission)
        VALUES ('TestBrand', v_model, 'Test', 5, 'diesel', 'manual')
        RETURNING id INTO v_catalog_id;

        INSERT INTO public.agency_cars (
            agency_id, catalog_id, brand, model, daily_price, deposit_amount,
            city, primary_image_url
        )
        VALUES (
            v_agency_id, v_catalog_id, 'TestBrand', v_model,
            250.00, v_amount, 'Casablanca', 'https://example.com/test-car.jpg'
        )
        RETURNING id INTO v_car_id;
    END LOOP;

    FOREACH v_invalid_amount IN ARRAY ARRAY[-0.01, 3000.01]::NUMERIC[] LOOP
        v_model := 'Invalid-' || v_invalid_amount::TEXT;
        INSERT INTO public.car_catalog (brand, model, category, seats, default_fuel, default_transmission)
        VALUES ('TestBrand', v_model, 'Test', 5, 'diesel', 'manual')
        RETURNING id INTO v_catalog_id;

        v_rejected := false;
        BEGIN
            INSERT INTO public.agency_cars (
                agency_id, catalog_id, brand, model, daily_price, deposit_amount,
                city, primary_image_url
            )
            VALUES (
                v_agency_id, v_catalog_id, 'TestBrand', v_model,
                250.00, v_invalid_amount, 'Casablanca', 'https://example.com/test-car.jpg'
            );
        EXCEPTION
            WHEN check_violation THEN
                v_rejected := true;
        END;

        ASSERT v_rejected,
            'Deposit policy must reject invalid amount: ' || v_invalid_amount::TEXT;
    END LOOP;

    SELECT id INTO v_car_id
    FROM public.agency_cars
    WHERE agency_id = v_agency_id
      AND deposit_amount = 1500.50
    LIMIT 1;

    v_rejected := false;
    BEGIN
        UPDATE public.agency_cars
        SET deposit_amount = -1
        WHERE id = v_car_id;
    EXCEPTION
        WHEN check_violation THEN
            v_rejected := true;
    END;
    ASSERT v_rejected, 'Deposit policy must reject a negative deposit update.';

    INSERT INTO public.bookings (
        booking_code, agency_car_id, agency_id, customer_name, customer_cin,
        customer_phone, days, daily_price, deposit_amount, delivery_at, return_at,
        total_amount, commission_rate, commission_amount, agency_payout_amount, status
    )
    VALUES (
        'KRY-DEP-' || SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 8),
        v_car_id, v_agency_id, 'Test Customer', 'DEP-CIN-01', '0661000000',
        3, 250, 1, NOW() + INTERVAL '5 days', NOW() + INTERVAL '8 days',
        750, 0.10, 75, 675, 'pending_payment'
    )
    RETURNING id, deposit_amount INTO v_booking_id, v_booking_deposit;

    ASSERT v_booking_id IS NOT NULL AND v_booking_deposit = 1500.50,
        'Booking must copy the linked car deposit instead of trusting client input.';
END $$;

-- ============================================================================
-- PART C: Atomic Payment Receipt Contract & Transfer Validation
-- ============================================================================

DO $$
DECLARE
    v_definition TEXT;
    v_reference_rejected BOOLEAN := false;
    v_sender_rejected BOOLEAN := false;
    v_proc RECORD;
    v_table_rls BOOLEAN;
    v_legacy RECORD;
BEGIN
    ASSERT to_regprocedure('public.submit_payment_receipt(uuid,text,uuid,text,text)') IS NULL,
        'Test C.1.0 Failed: legacy 5-arg submit_payment_receipt must be dropped';
    ASSERT to_regprocedure('public.submit_payment_receipt(uuid,text,uuid,text,text,text,text,text)') IS NULL,
        'Test C.1.0b Failed: legacy 8-arg submit_payment_receipt must be dropped';

    SELECT p.oid, p.prosecdef, p.proconfig, p.proacl, p.proowner
      INTO v_proc
      FROM pg_catalog.pg_proc AS p
      JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
     WHERE p.oid = pg_catalog.to_regprocedure(
         'public.submit_payment_receipt_atomic(uuid, text, text, uuid, text, text, text, text, text, text)'
     );

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Atomic receipt RPC signature is missing';
    END IF;
    IF NOT v_proc.prosecdef THEN
        RAISE EXCEPTION 'Atomic receipt RPC must be SECURITY DEFINER';
    END IF;
    IF NOT ('search_path=pg_catalog, public' = ANY(v_proc.proconfig)) THEN
        RAISE EXCEPTION 'Atomic receipt RPC search_path is not pinned safely: %', v_proc.proconfig;
    END IF;
    IF NOT ('lock_timeout=2s' = ANY(v_proc.proconfig))
       OR NOT ('statement_timeout=8s' = ANY(v_proc.proconfig)) THEN
        RAISE EXCEPTION 'Atomic receipt RPC timeout settings are missing: %', v_proc.proconfig;
    END IF;

    IF pg_catalog.has_function_privilege('anon', v_proc.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_proc.oid, 'EXECUTE')
       OR EXISTS (SELECT 1 FROM pg_catalog.aclexplode(coalesce(v_proc.proacl, pg_catalog.acldefault('f', v_proc.proowner))) AS acl WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE') THEN
        RAISE EXCEPTION 'Atomic receipt RPC must not be executable by PUBLIC/anon/authenticated';
    END IF;
    IF NOT pg_catalog.has_function_privilege('service_role', v_proc.oid, 'EXECUTE') THEN
        RAISE EXCEPTION 'service_role must be able to execute the atomic receipt RPC';
    END IF;

    SELECT c.relrowsecurity
      INTO v_table_rls
      FROM pg_catalog.pg_class AS c
      JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = 'booking_receipt_submissions';
    IF v_table_rls IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Receipt submissions table must have RLS enabled';
    END IF;

    IF pg_catalog.has_table_privilege('anon', 'public.booking_receipt_submissions', 'SELECT')
       OR pg_catalog.has_table_privilege('authenticated', 'public.booking_receipt_submissions', 'SELECT')
       OR pg_catalog.has_table_privilege('service_role', 'public.booking_receipt_submissions', 'SELECT') THEN
        RAISE EXCEPTION 'Receipt submissions table must not be directly readable by API roles';
    END IF;

    SELECT p.oid, p.proacl, p.proowner INTO v_legacy
      FROM pg_catalog.pg_proc AS p
      JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
     WHERE p.oid = pg_catalog.to_regprocedure(
         'public.submit_payment_receipt(uuid, text, uuid, text, text, text, text, text)'
     );

    IF FOUND AND (
       pg_catalog.has_function_privilege('anon', v_legacy.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_legacy.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('service_role', v_legacy.oid, 'EXECUTE')
       OR EXISTS (SELECT 1 FROM pg_catalog.aclexplode(coalesce(v_legacy.proacl, pg_catalog.acldefault('f', v_legacy.proowner))) AS acl WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE')
    ) THEN
        RAISE EXCEPTION 'Legacy receipt RPC remains executable';
    END IF;

    SELECT pg_get_functiondef(v_proc.oid) INTO v_definition;

    ASSERT position('v_clean_ref = ''''' IN v_definition) > 0,
        'Test C.1.1 Failed: submit_payment_receipt_atomic must reject an empty normalized transfer reference';
    ASSERT position('v_clean_sender = ''''' IN v_definition) > 0,
        'Test C.1.2 Failed: submit_payment_receipt_atomic must reject an empty normalized sender name';
    ASSERT position('booking_receipt_submissions' IN v_definition) > 0,
        'Test C.1.3 Failed: submit_payment_receipt_atomic must use atomic submission ledger';

    BEGIN
        PERFORM public.submit_payment_receipt_atomic(
            gen_random_uuid(),
            'KRY-TRANSFER01',
            repeat('a', 64),
            gen_random_uuid(),
            'receipts/KRY-TRANSFER01/11111111-1111-4111-8111-111111111111.png',
            repeat('b', 64),
            repeat('c', 64),
            '   ',
            'Test Sender',
            'bank'
        );
    EXCEPTION WHEN OTHERS THEN
        v_reference_rejected := position('بيانات إرسال وصل الدفع غير صالحة' IN SQLERRM) > 0;
    END;
    ASSERT v_reference_rejected,
        'Test C.2 Failed: whitespace-only transfer reference must be rejected before booking lookup';

    BEGIN
        PERFORM public.submit_payment_receipt_atomic(
            gen_random_uuid(),
            'KRY-TRANSFER01',
            repeat('a', 64),
            gen_random_uuid(),
            'receipts/KRY-TRANSFER01/11111111-1111-4111-8111-111111111111.png',
            repeat('b', 64),
            repeat('c', 64),
            'REF-REQUIRED-001',
            '   ',
            'bank'
        );
    EXCEPTION WHEN OTHERS THEN
        v_sender_rejected := position('بيانات إرسال وصل الدفع غير صالحة' IN SQLERRM) > 0;
    END;
    ASSERT v_sender_rejected,
        'Test C.3 Failed: whitespace-only sender name must be rejected before bank or booking lookup';
END $$;

-- ============================================================================
-- PART D: Batch 1 — Past Delivery Date Guard & Dispute Agency Completion Count
-- ============================================================================
DO $$
DECLARE
    v_create_def TEXT;
    v_agency_id UUID;
    v_car_id UUID;
    v_booking_id UUID;
    v_before_completed INTEGER;
    v_after_completed INTEGER;
BEGIN
    SELECT pg_get_functiondef(p.oid)
      INTO v_create_def
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname = 'create_booking'
     LIMIT 1;

    ASSERT position('INTERVAL ''10 minutes''' IN v_create_def) > 0,
        'Test D.1 Failed: create_booking must reject past delivery_at beyond 10-minute clock skew window';

    SELECT id INTO v_agency_id FROM public.agencies WHERE phone = '0611002233' LIMIT 1;
    SELECT id INTO v_car_id FROM public.agency_cars WHERE agency_id = v_agency_id LIMIT 1;
    SELECT COALESCE(completed_bookings_count, 0) INTO v_before_completed
      FROM public.agencies WHERE id = v_agency_id;

    INSERT INTO public.bookings (
        booking_code, agency_id, agency_car_id, customer_name, customer_cin,
        customer_phone, customer_license_number, customer_license_issue_date,
        days, daily_price, total_amount, commission_rate, commission_amount,
        agency_payout_amount, delivery_at, return_at, status, returned_at
    )
    VALUES (
        'KRY-DISP-AG', v_agency_id, v_car_id, 'عميل نزاع الوكالة', 'JK998877',
        '0666770011', '14/99002', CURRENT_DATE - INTERVAL '3 years',
        3, 300.00, 900.00, 0.1000, 90.00, 810.00,
        NOW() + INTERVAL '30 days', NOW() + INTERVAL '33 days', 'disputed', NULL
    )
    RETURNING id INTO v_booking_id;

    PERFORM set_config('karya.server_admin_verified', 'on', true);
    PERFORM public.admin_resolve_dispute(v_booking_id, 'resolved_agency', 0, 'اعتماد تسليم صحيح للوكالة');
    PERFORM set_config('karya.server_admin_verified', 'off', true);

    SELECT COALESCE(completed_bookings_count, 0) INTO v_after_completed
      FROM public.agencies WHERE id = v_agency_id;

    ASSERT v_after_completed = v_before_completed + 1,
        'Test D.2 Failed: resolving dispute in favor of agency from unreturned booking must increment completed_bookings_count';
END $$;

ROLLBACK;
