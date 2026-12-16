-- ============================================================================
-- Karya SQL Test Suite: 04_test_platform_catalog_and_invariants.sql
-- Consolidated Suite:
--   Platform Invariants, Car Deposit Policy, Unlimited Catalog,
--   Catalog Source Enforcement & Server-Routed RPC Privileges
-- (Squashed from 05_test_platform_invariants_and_rpcs.sql)
-- ============================================================================
BEGIN;

-- Test 1: Verify platform_settings table constraints and bounds
DO $$
DECLARE
    v_invalid_deposit_caught BOOLEAN := false;
    v_invalid_license_caught BOOLEAN := false;
BEGIN
    -- 1.1 Ensure settings row 1 exists (self-contained even without seed.sql)
    INSERT INTO public.platform_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
    ASSERT EXISTS (SELECT 1 FROM public.platform_settings WHERE id = 1),
        'Test 1.1 Failed: Singleton row (id = 1) must exist in platform_settings';

    -- 1.2 Test max_deposit_amount upper bound (<= 3000)
    BEGIN
        UPDATE public.platform_settings
        SET max_deposit_amount = 5000.00
        WHERE id = 1;
    EXCEPTION
        WHEN check_violation THEN
            v_invalid_deposit_caught := true;
    END;
    ASSERT v_invalid_deposit_caught,
        'Test 1.2 Failed: max_deposit_amount > 3000 must violate check constraint';

    -- 1.3 Test min_license_years bounds (>= 1 and <= 10)
    BEGIN
        UPDATE public.platform_settings
        SET min_license_years = 0
        WHERE id = 1;
    EXCEPTION
        WHEN check_violation THEN
            v_invalid_license_caught := true;
    END;
    ASSERT v_invalid_license_caught,
        'Test 1.3 Failed: min_license_years < 1 must violate check constraint';
END $$;

-- Test 2: Verify car deposit enforcement trigger (trg_enforce_car_deposit_policy)
DO $$
DECLARE
    v_agency_id UUID;
    v_cat_logan UUID;
    v_cat_clio UUID;
    v_cat_i20 UUID;
    v_cat_golf UUID;
    v_cat_fiat UUID;
    v_invalid_tier_caught BOOLEAN := false;
BEGIN
    INSERT INTO public.agencies (name, phone, city, verification_status)
    VALUES ('وكالة اختبار سياسة الضمانة', '0666112233', 'Casablanca', 'verified')
    RETURNING id INTO v_agency_id;

    INSERT INTO public.car_catalog (brand, model, category, seats, default_fuel, default_transmission)
    VALUES
        ('Dacia', 'Logan', 'Économique', 5, 'diesel', 'manual'),
        ('Renault', 'Clio 5', 'Économique', 5, 'diesel', 'manual'),
        ('Hyundai', 'i20', 'Économique', 5, 'essence', 'automatic'),
        ('Volkswagen', 'Golf 8', 'Berline Économique', 5, 'diesel', 'automatic'),
        ('Fiat', '500', 'Citadine', 4, 'essence', 'manual')
    ON CONFLICT DO NOTHING;

    SELECT id INTO v_cat_logan FROM public.car_catalog WHERE LOWER(TRIM(brand)) = 'dacia' AND LOWER(TRIM(model)) = 'logan' LIMIT 1;
    SELECT id INTO v_cat_clio FROM public.car_catalog WHERE LOWER(TRIM(brand)) = 'renault' AND LOWER(TRIM(model)) = 'clio 5' LIMIT 1;
    SELECT id INTO v_cat_i20 FROM public.car_catalog WHERE LOWER(TRIM(brand)) = 'hyundai' AND LOWER(TRIM(model)) = 'i20' LIMIT 1;
    SELECT id INTO v_cat_golf FROM public.car_catalog WHERE LOWER(TRIM(brand)) = 'volkswagen' AND LOWER(TRIM(model)) = 'golf 8' LIMIT 1;
    SELECT id INTO v_cat_fiat FROM public.car_catalog WHERE LOWER(TRIM(brand)) = 'fiat' AND LOWER(TRIM(model)) = '500' LIMIT 1;

    -- 2.1 Any partner-selected amount from 0 through 3000 DH succeeds
    INSERT INTO public.agency_cars (
        agency_id, catalog_id, brand, model, daily_price, deposit_amount, city, status, primary_image_url
    )
    VALUES
        (v_agency_id, v_cat_logan, 'Dacia', 'Logan', 250.00, 0, 'Casablanca', 'available', 'https://example.com/c1.jpg'),
        (v_agency_id, v_cat_clio, 'Renault', 'Clio 5', 280.00, 1000, 'Casablanca', 'available', 'https://example.com/c2.jpg'),
        (v_agency_id, v_cat_i20, 'Hyundai', 'i20', 300.00, 2000, 'Casablanca', 'available', 'https://example.com/c3.jpg'),
        (v_agency_id, v_cat_golf, 'Volkswagen', 'Golf 8', 400.00, 3000, 'Casablanca', 'available', 'https://example.com/c4.jpg'),
        (v_agency_id, v_cat_fiat, 'Fiat', '500', 250.00, 1500, 'Casablanca', 'available', 'https://example.com/c5.jpg');

    -- 2.2 Amounts above 3000 DH are rejected by trigger
    BEGIN
        UPDATE public.agency_cars
        SET deposit_amount = 3001
        WHERE agency_id = v_agency_id AND catalog_id = v_cat_fiat;
    EXCEPTION
        WHEN check_violation THEN
            v_invalid_tier_caught := true;
    END;

    ASSERT v_invalid_tier_caught,
        'Test 2.2 Failed: Deposit above 3000 DH must be rejected by trg_enforce_car_deposit_policy';
END $$;

-- Test 3: Verify the central catalog has no fixed 50-model limit
DO $$
DECLARE
    v_test_brand TEXT := 'KaryaCatalogLimitTest-' || gen_random_uuid()::TEXT;
    v_inserted_count INTEGER;
    v_limit_trigger_exists BOOLEAN;
    i INTEGER;
BEGIN
    SELECT EXISTS (
        SELECT 1
        FROM information_schema.triggers
        WHERE event_object_schema = 'public'
          AND event_object_table = 'car_catalog'
          AND trigger_name = 'trg_car_catalog_max_limit'
    ) INTO v_limit_trigger_exists;

    ASSERT NOT v_limit_trigger_exists,
        'Test 3.1 Failed: Legacy 50-model catalog trigger must be removed';

    -- Insert 55 distinct models independently of the existing catalog size.
    FOR i IN 1..55 LOOP
        INSERT INTO public.car_catalog (
            brand, model, category, seats, default_fuel, default_transmission
        )
        VALUES (
            v_test_brand, format('Model-%s', i), 'Économique', 5, 'diesel', 'manual'
        );
    END LOOP;

    SELECT COUNT(*) INTO v_inserted_count
    FROM public.car_catalog
    WHERE brand = v_test_brand;

    ASSERT v_inserted_count = 55,
        format('Test 3.2 Failed: Expected 55 catalog inserts without a fixed cap, got %s', v_inserted_count);

    DELETE FROM public.car_catalog WHERE brand = v_test_brand;
END $$;

-- Test 4: Verify booking rental duration check constraint (3 to 90 days)
DO $$
DECLARE
    v_agency_id UUID;
    v_catalog_id UUID;
    v_car_id UUID;
    v_under_min_caught BOOLEAN := false;
    v_over_max_caught BOOLEAN := false;
    v_delivery TIMESTAMPTZ := '2026-12-01 10:00:00+00';
BEGIN
    INSERT INTO public.agencies (name, phone, city, verification_status)
    VALUES ('وكالة اختبار مدة الكراء', '0677112233', 'Fes', 'verified')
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
        v_agency_id, v_catalog_id, 'Dacia', 'Sandero Stepway', 230.00, 0, 'Fes', 'available', 'https://example.com/s1.jpg'
    )
    RETURNING id INTO v_car_id;

    -- 4.1 Less than 3 days (2 days) must fail check constraint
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
            'KRY-DUR-01', v_car_id, v_agency_id,
            'زبون اليومين', 'GG112233', '0677112233',
            2, 230.00, 0,
            v_delivery, v_delivery + INTERVAL '2 days',
            460.00, 0.10, 46.00, 414.00,
            'pending_payment'
        );
    EXCEPTION
        WHEN check_violation THEN
            v_under_min_caught := true;
    END;
    ASSERT v_under_min_caught,
        'Test 4.1 Failed: Booking with days < 3 must violate bookings_days_check constraint';

    -- 4.2 More than 90 days (91 days) must fail check constraint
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
            'KRY-DUR-02', v_car_id, v_agency_id,
            'زبون 91 يوم', 'GG445566', '0677222233',
            91, 230.00, 0,
            v_delivery, v_delivery + INTERVAL '91 days',
            20930.00, 0.10, 2093.00, 18837.00,
            'pending_payment'
        );
    EXCEPTION
        WHEN check_violation THEN
            v_over_max_caught := true;
    END;
    ASSERT v_over_max_caught,
        'Test 4.2 Failed: Booking with days > 90 must violate bookings_days_check constraint';
END $$;

-- Test 5: Verify public, customer, and hardened agency/admin RPC execution privileges
DO $$
BEGIN
    -- Public discovery RPCs granted to anon, authenticated, and service_role
    ASSERT has_function_privilege('anon', 'public.get_platform_settings()', 'execute'),
        'Test 5.1 Failed: get_platform_settings must be executable by anon';

    ASSERT has_function_privilege('anon', 'public.get_nearby_cars(text,double precision,double precision,double precision,timestamptz,integer)', 'execute'),
        'Test 5.2 Failed: get_nearby_cars must be executable by anon';

    ASSERT to_regprocedure('public.submit_payment_receipt(uuid,text,uuid,text,text)') IS NULL,
        'Test 5.4 Failed: legacy 5-arg submit_payment_receipt must be dropped';
    ASSERT to_regprocedure('public.submit_payment_receipt(uuid,text,uuid,text,text,text,text,text)') IS NULL,
        'Test 5.4.a Failed: legacy 8-arg submit_payment_receipt must be dropped';
    ASSERT NOT has_function_privilege('anon', 'public.submit_payment_receipt_atomic(uuid,text,text,uuid,text,text,text,text,text,text)', 'execute'),
        'Test 5.4.c Failed: atomic receipt RPC must NOT be executable by anon';
    ASSERT has_function_privilege('service_role', 'public.submit_payment_receipt_atomic(uuid,text,text,uuid,text,text,text,text,text,text)', 'execute'),
        'Test 5.4.d Failed: atomic receipt RPC must be executable by service_role';

    -- Customer booking/lookup/review/complaint RPCs are server-routed (service_role only)
    ASSERT NOT has_function_privilege('anon', 'public.create_booking(uuid,text,text,text,integer,timestamptz,uuid,text,text,text,date,text,text)', 'execute'),
        'Test 5.3 Failed: create_booking must NOT be executable directly by anon';
    ASSERT has_function_privilege('service_role', 'public.create_booking(uuid,text,text,text,integer,timestamptz,uuid,text,text,text,date,text,text)', 'execute'),
        'Test 5.3.a Failed: create_booking must be executable by service_role';

    ASSERT NOT has_function_privilege('anon', 'public.cancel_pending_booking(uuid,text)', 'execute'),
        'Test 5.5 Failed: cancel_pending_booking must NOT be executable by anon';
    ASSERT has_function_privilege('service_role', 'public.cancel_pending_booking(uuid,text)', 'execute'),
        'Test 5.5.a Failed: cancel_pending_booking must be executable by service_role';

    ASSERT NOT has_function_privilege('anon', 'public.get_customer_booking_by_phone(text,text)', 'execute'),
        'Test 5.6 Failed: get_customer_booking_by_phone must NOT be executable by anon';
    ASSERT has_function_privilege('service_role', 'public.get_customer_booking_by_phone(text,text)', 'execute'),
        'Test 5.6.a Failed: get_customer_booking_by_phone must be executable by service_role';

    ASSERT NOT has_function_privilege('anon', 'public.get_customer_bookings_by_token(text)', 'execute'),
        'Test 5.7 Failed: get_customer_bookings_by_token must NOT be executable by anon';
    ASSERT has_function_privilege('service_role', 'public.get_customer_bookings_by_token(text)', 'execute'),
        'Test 5.7.a Failed: get_customer_bookings_by_token must be executable by service_role';

    ASSERT NOT has_function_privilege('anon', 'public.request_full_refund(uuid,text,text,text,text,text)', 'execute'),
        'Test 5.8 Failed: request_full_refund must NOT be executable by anon';
    ASSERT has_function_privilege('service_role', 'public.request_full_refund(uuid,text,text,text,text,text)', 'execute'),
        'Test 5.8.a Failed: request_full_refund must be executable by service_role';

    ASSERT NOT has_function_privilege('anon', 'public.submit_booking_review(uuid,text,text,integer,text)', 'execute'),
        'Test 5.9 Failed: submit_booking_review must NOT be executable by anon';
    ASSERT has_function_privilege('service_role', 'public.submit_booking_review(uuid,text,text,integer,text)', 'execute'),
        'Test 5.9.a Failed: submit_booking_review must be executable by service_role';

    ASSERT NOT has_function_privilege('anon', 'public.submit_booking_complaint(uuid,text,text,text,text,text)', 'execute'),
        'Test 5.10 Failed: submit_booking_complaint must NOT be executable by anon';
    ASSERT has_function_privilege('service_role', 'public.submit_booking_complaint(uuid,text,text,text,text,text)', 'execute'),
        'Test 5.10.a Failed: submit_booking_complaint must be executable by service_role';

    ASSERT NOT has_function_privilege('anon', 'public.agency_add_catalog_car(uuid,text,uuid,text,text,text,text,text,numeric,integer,integer,text,numeric,text)', 'execute'),
        'Test 5.11 Failed: agency_add_catalog_car must NOT be executable by anon';

    ASSERT has_function_privilege('service_role', 'public.agency_add_catalog_car(uuid,text,uuid,text,text,text,text,text,numeric,integer,integer,text,numeric,text)', 'execute'),
        'Test 5.12 Failed: agency_add_catalog_car must be executable by service_role';
END $$;

-- Test 6: Catalog Source Enforcement & agency_add_catalog_car RPC Security Rules
DO $$
DECLARE
    v_agency_id UUID;
    v_other_agency_id UUID;
    v_suspended_agency_id UUID;
    v_session_token TEXT;
    v_suspended_token TEXT;
    v_catalog_id UUID;
    v_unused_catalog_id UUID;
    v_created_car public.agency_cars;
    v_blocked BOOLEAN := false;
    v_deleted BOOLEAN := false;
    v_trigger_exists BOOLEAN := false;
BEGIN
    SELECT EXISTS (
        SELECT 1 FROM information_schema.triggers
        WHERE event_object_schema = 'public'
          AND event_object_table = 'agency_cars'
          AND trigger_name = 'trg_enforce_agency_car_catalog_integrity'
    ) INTO v_trigger_exists;
    ASSERT v_trigger_exists, 'Test 6.0 Failed: trg_enforce_agency_car_catalog_integrity trigger must exist on agency_cars';

    INSERT INTO public.car_catalog (brand, model, category, seats, default_fuel, default_transmission, image_url)
    VALUES ('KaryaCatalogBrand', 'KaryaCatalogModel', 'Économique', 5, 'diesel', 'manual', 'https://cdn.example.com/catalog-authoritative.jpg')
    RETURNING id INTO v_catalog_id;

    INSERT INTO public.car_catalog (brand, model, category, seats, default_fuel, default_transmission, image_url)
    VALUES ('KaryaUnusedBrand', 'KaryaUnusedModel', 'Économique', 5, 'essence', 'manual', NULL)
    RETURNING id INTO v_unused_catalog_id;

    INSERT INTO public.agencies (name, phone, city, verification_status, restriction_level)
    VALUES ('وكالة اختبار الكتالوج 1', '0688112233', 'Casablanca', 'verified', 'none')
    RETURNING id INTO v_agency_id;

    INSERT INTO public.agencies (name, phone, city, verification_status, restriction_level)
    VALUES ('وكالة اختبار الكتالوج 2', '0688445566', 'Rabat', 'verified', 'none')
    RETURNING id INTO v_other_agency_id;

    INSERT INTO public.agencies (name, phone, city, verification_status, restriction_level)
    VALUES ('وكالة موقوفة الكتالوج', '0688778899', 'Casablanca', 'suspended', 'suspended')
    RETURNING id INTO v_suspended_agency_id;

    v_session_token := public.create_agency_session(v_agency_id, 24);
    v_suspended_token := public.create_agency_session(v_suspended_agency_id, 24);

    -- 6.1 NULL catalog_id must be rejected even if brand, model, image_url are supplied
    v_blocked := false;
    BEGIN
        PERFORM public.agency_add_catalog_car(
            v_agency_id, NULL, NULL, 'SpoofedBrand', 'SpoofedModel', 'https://evil.example/car.jpg',
            'diesel', 'manual', 250, 2025, 5, 'أبيض', 0, v_session_token
        );
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked, 'Test 6.1 Failed: NULL p_catalog_id must be rejected';

    -- 6.2 Nonexistent catalog_id must be rejected
    v_blocked := false;
    BEGIN
        PERFORM public.agency_add_catalog_car(
            v_agency_id, NULL, gen_random_uuid(), 'SpoofedBrand', 'SpoofedModel', 'https://evil.example/car.jpg',
            'diesel', 'manual', 250, 2025, 5, 'أبيض', 0, v_session_token
        );
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked, 'Test 6.2 Failed: Nonexistent p_catalog_id must be rejected';

    -- 6.3 Suspended agency must be rejected
    v_blocked := false;
    BEGIN
        PERFORM public.agency_add_catalog_car(
            v_suspended_agency_id, NULL, v_catalog_id, NULL, NULL, NULL,
            'diesel', 'manual', 250, 2025, 5, 'أبيض', 0, v_suspended_token
        );
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked, 'Test 6.3 Failed: Suspended agency must not be allowed to add vehicles';

    -- 6.4 Mismatched agency ownership vs authenticated session token must be rejected
    v_blocked := false;
    BEGIN
        PERFORM public.agency_add_catalog_car(
            v_other_agency_id, NULL, v_catalog_id, NULL, NULL, NULL,
            'diesel', 'manual', 250, 2025, 5, 'أبيض', 0, v_session_token
        );
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked, 'Test 6.4 Failed: Session token mismatch against p_agency_id must be rejected';

    -- 6.5 Invalid daily_price (0, negative, NaN) must be rejected
    FOR i IN 1..3 LOOP
        v_blocked := false;
        BEGIN
            PERFORM public.agency_add_catalog_car(
                v_agency_id, NULL, v_catalog_id, NULL, NULL, NULL,
                'diesel', 'manual',
                CASE i WHEN 1 THEN 0 WHEN 2 THEN -120 ELSE 'NaN'::NUMERIC END,
                2025, 5, 'أبيض', 0, v_session_token
            );
        EXCEPTION WHEN OTHERS THEN
            v_blocked := true;
        END;
        ASSERT v_blocked, format('Test 6.5.%s Failed: Invalid daily_price must be rejected', i);
    END LOOP;

    -- 6.6 Invalid deposit_amount (-50, 3001, 4000, NaN) must be rejected
    FOR i IN 1..4 LOOP
        v_blocked := false;
        BEGIN
            PERFORM public.agency_add_catalog_car(
                v_agency_id, NULL, v_catalog_id, NULL, NULL, NULL,
                'diesel', 'manual', 260, 2025, 5, 'أبيض',
                CASE i WHEN 1 THEN -50 WHEN 2 THEN 3001 WHEN 3 THEN 4000 ELSE 'NaN'::NUMERIC END,
                v_session_token
            );
        EXCEPTION WHEN OTHERS THEN
            v_blocked := true;
        END;
        ASSERT v_blocked, format('Test 6.6.%s Failed: Invalid deposit_amount must be rejected', i);
    END LOOP;

    -- 6.7 Invalid fuel_type, transmission, model_year, seats must be rejected
    v_blocked := false;
    BEGIN
        PERFORM public.agency_add_catalog_car(
            v_agency_id, NULL, v_catalog_id, NULL, NULL, NULL,
            'jetfuel', 'manual', 260, 2025, 5, 'أبيض', 0, v_session_token
        );
    EXCEPTION WHEN OTHERS THEN v_blocked := true; END;
    ASSERT v_blocked, 'Test 6.7.1 Failed: Invalid fuel_type must be rejected';

    v_blocked := false;
    BEGIN
        PERFORM public.agency_add_catalog_car(
            v_agency_id, NULL, v_catalog_id, NULL, NULL, NULL,
            'diesel', 'manual', 260, 2005, 5, 'أبيض', 0, v_session_token
        );
    EXCEPTION WHEN OTHERS THEN v_blocked := true; END;
    ASSERT v_blocked, 'Test 6.7.2 Failed: Out-of-range model_year must be rejected';

    v_blocked := false;
    BEGIN
        PERFORM public.agency_add_catalog_car(
            v_agency_id, NULL, v_catalog_id, NULL, NULL, NULL,
            'diesel', 'manual', 260, 2025, 1, 'أبيض', 0, v_session_token
        );
    EXCEPTION WHEN OTHERS THEN v_blocked := true; END;
    ASSERT v_blocked, 'Test 6.7.3 Failed: Out-of-range seats must be rejected';

    -- 6.8 Valid catalog_id creates real agency_cars row, derives brand/model/image from catalog
    --     (ignoring spoofed p_brand/p_model/p_image_url), and preserves valid configurable attributes
    v_created_car := public.agency_add_catalog_car(
        NULL,
        NULL,
        v_catalog_id,
        'Ferrari',
        'F8 Tributo',
        'https://evil.example/override.jpg',
        'hybrid',
        'automatic',
        320.00,
        2025,
        5,
        'أزرق',
        1000,
        v_session_token
    );

    ASSERT v_created_car.id IS NOT NULL, 'Test 6.8.1 Failed: Valid catalog insert must create record';
    ASSERT v_created_car.agency_id = v_agency_id, 'Test 6.8.2 Failed: agency_id must be derived from authenticated session';
    ASSERT v_created_car.catalog_id = v_catalog_id, 'Test 6.8.3 Failed: catalog_id must match selected catalog entry';
    ASSERT v_created_car.brand = 'KaryaCatalogBrand' AND v_created_car.model = 'KaryaCatalogModel',
        'Test 6.8.4 Failed: Stored brand and model must match car_catalog and reject client overrides';
    ASSERT v_created_car.primary_image_url = 'https://cdn.example.com/catalog-authoritative.jpg',
        'Test 6.8.5 Failed: Stored primary_image_url must come from car_catalog';
    ASSERT v_created_car.daily_price = 320.00
       AND v_created_car.deposit_amount = 1000
       AND v_created_car.model_year = 2025
       AND v_created_car.color = 'أزرق'
       AND v_created_car.fuel_type = 'hybrid'
       AND v_created_car.transmission = 'automatic'
       AND v_created_car.seats = 5,
        'Test 6.8.6 Failed: Valid agency-configurable attributes must be preserved';

    -- 6.9 Direct SQL mutation of brand/model or clearing catalog_id must be rejected
    v_blocked := false;
    BEGIN
        UPDATE public.agency_cars SET brand = 'Ferrari' WHERE id = v_created_car.id;
    EXCEPTION WHEN OTHERS THEN v_blocked := true; END;
    ASSERT v_blocked, 'Test 6.9.1 Failed: Modifying brand independently of car_catalog must be rejected';

    v_blocked := false;
    BEGIN
        UPDATE public.agency_cars SET catalog_id = NULL WHERE id = v_created_car.id;
    EXCEPTION WHEN OTHERS THEN v_blocked := true; END;
    ASSERT v_blocked, 'Test 6.9.2 Failed: Clearing catalog_id to NULL must be rejected';

    -- 6.10 Referenced car_catalog row cannot be deleted (ON DELETE RESTRICT + admin_delete_catalog_car)
    v_blocked := false;
    BEGIN
        DELETE FROM public.car_catalog WHERE id = v_catalog_id;
    EXCEPTION WHEN foreign_key_violation THEN
        v_blocked := true;
    END;
    ASSERT v_blocked, 'Test 6.10.1 Failed: Referenced car_catalog row must be protected by ON DELETE RESTRICT';

    PERFORM set_config('karya.server_admin_verified', 'on', true);
    v_blocked := false;
    BEGIN
        PERFORM public.admin_delete_catalog_car(v_catalog_id, NULL);
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked, 'Test 6.10.2 Failed: admin_delete_catalog_car must reject deleting referenced catalog entry';

    v_deleted := public.admin_delete_catalog_car(v_unused_catalog_id, NULL);
    ASSERT v_deleted, 'Test 6.10.3 Failed: admin_delete_catalog_car should allow deleting unreferenced catalog entry';
    PERFORM set_config('karya.server_admin_verified', 'off', true);
END $$;

ROLLBACK;
