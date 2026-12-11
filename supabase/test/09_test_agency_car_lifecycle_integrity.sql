-- ============================================================================
-- Karya SQL Test Suite: 09_test_agency_car_lifecycle_integrity.sql
-- Stage 1.8: disputed bookings block car deletion; deletion is serialized
-- against create_booking by locking the agency_cars row.
-- ============================================================================
BEGIN;

DO $$
DECLARE
    v_agency_id UUID;
    v_car_id UUID;
    v_catalog_id UUID;
    v_booking_id UUID;
    v_blocked BOOLEAN := false;
    v_fn_oid REGPROCEDURE;
    v_search_path TEXT;
    v_definition TEXT;
BEGIN
    v_fn_oid := 'public.agency_delete_car(uuid,text,uuid,text)'::REGPROCEDURE;

    ASSERT NOT has_function_privilege('public', v_fn_oid, 'EXECUTE'),
        'PUBLIC must not execute agency_delete_car';
    ASSERT NOT has_function_privilege('anon', v_fn_oid, 'EXECUTE'),
        'anon must not execute agency_delete_car';
    ASSERT NOT has_function_privilege('authenticated', v_fn_oid, 'EXECUTE'),
        'authenticated must not execute agency_delete_car';
    ASSERT has_function_privilege('service_role', v_fn_oid, 'EXECUTE'),
        'service_role must execute agency_delete_car';

    SELECT cfg INTO v_search_path
    FROM pg_proc p
    CROSS JOIN LATERAL unnest(COALESCE(p.proconfig, ARRAY[]::TEXT[])) cfg
    WHERE p.oid = v_fn_oid AND cfg LIKE 'search_path=%';
    ASSERT v_search_path = 'search_path=pg_catalog, public, extensions',
        'agency_delete_car must use the hardened search_path';

    SELECT pg_get_functiondef(v_fn_oid) INTO v_definition;
    ASSERT v_definition ILIKE '%FOR UPDATE%',
        'agency_delete_car must lock the car row before checking bookings';
    ASSERT v_definition ILIKE '%''disputed''%',
        'agency_delete_car must treat disputed bookings as blocking';

    INSERT INTO public.agencies (name, phone, city, pin_hash, verification_status, restriction_level)
    VALUES (
        'Stage 1.8 Car Lifecycle Test',
        '0661801601',
        'casablanca',
        extensions.crypt('8160', extensions.gen_salt('bf')),
        'verified',
        'none'
    )
    RETURNING id INTO v_agency_id;

    INSERT INTO public.car_catalog (
        brand, model, category, seats, default_fuel, default_transmission
    ) VALUES (
        'Karya Stage 1.8', 'Logan Stage 1.8', 'Économique', 5, 'diesel', 'manual'
    )
    RETURNING id INTO v_catalog_id;

    INSERT INTO public.agency_cars (
        agency_id, catalog_id, brand, model, model_year, fuel_type, transmission,
        seats, primary_image_url, daily_price, deposit_amount, city, status
    ) VALUES (
        v_agency_id, v_catalog_id, 'Karya Stage 1.8', 'Logan Stage 1.8', 2025, 'diesel', 'manual',
        5, 'https://example.invalid/stage-18.jpg', 300, 0, 'casablanca', 'available'
    )
    RETURNING id INTO v_car_id;

    INSERT INTO public.bookings (
        booking_code, agency_car_id, agency_id,
        customer_name, customer_cin, customer_phone,
        days, daily_price, deposit_amount, delivery_at, return_at,
        total_amount, commission_amount, agency_payout_amount, status
    ) VALUES (
        'KRY-T8160D', v_car_id, v_agency_id,
        'Test Customer', 'TEST8160', '0661801602',
        3, 300, 0, NOW() + INTERVAL '2 days', NOW() + INTERVAL '5 days',
        900, 90, 810, 'disputed'
    )
    RETURNING id INTO v_booking_id;

    BEGIN
        PERFORM public.agency_delete_car(v_agency_id, '8160', v_car_id, NULL);
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;

    ASSERT v_blocked,
        'A disputed booking must block agency car deletion';
    ASSERT EXISTS (
        SELECT 1 FROM public.agency_cars
        WHERE id = v_car_id AND agency_id = v_agency_id
    ), 'The car must remain in the agency fleet after blocked deletion';

    DELETE FROM public.bookings WHERE id = v_booking_id;
    ASSERT public.agency_delete_car(v_agency_id, '8160', v_car_id, NULL),
        'Car deletion should succeed after the blocking booking is removed';
    ASSERT NOT EXISTS (SELECT 1 FROM public.agency_cars WHERE id = v_car_id),
        'Car should be deleted after all blocking bookings are resolved';

    DELETE FROM public.agencies WHERE id = v_agency_id;
END $$;

ROLLBACK;
