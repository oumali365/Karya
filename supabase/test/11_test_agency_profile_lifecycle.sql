-- ============================================================================
-- Karya SQL Test Suite: 11_test_agency_profile_lifecycle.sql
-- Migration 0014: explicit nullable-field clearing and complete safe snapshot.
-- Runs inside a transaction and leaves no data behind.
-- ============================================================================
BEGIN;

DO $$
DECLARE
    v_agency_id UUID;
    v_catalog_id UUID;
    v_car_id UUID;
    v_session_token TEXT;
    v_profile JSONB;
    v_fn REGPROCEDURE;
    v_search_path TEXT;
    v_blocked BOOLEAN := false;
BEGIN
    v_fn := 'public.agency_update_profile_v2(uuid,text,text,text,double precision,double precision,text,text)'::REGPROCEDURE;

    ASSERT NOT has_function_privilege('public', v_fn, 'EXECUTE'),
        'PUBLIC must not execute agency_update_profile_v2';
    ASSERT NOT has_function_privilege('anon', v_fn, 'EXECUTE'),
        'anon must not execute agency_update_profile_v2';
    ASSERT NOT has_function_privilege('authenticated', v_fn, 'EXECUTE'),
        'authenticated must not execute agency_update_profile_v2';
    ASSERT has_function_privilege('service_role', v_fn, 'EXECUTE'),
        'service_role must execute agency_update_profile_v2';

    SELECT cfg INTO v_search_path
    FROM pg_proc p
    CROSS JOIN LATERAL unnest(COALESCE(p.proconfig, ARRAY[]::TEXT[])) cfg
    WHERE p.oid = v_fn AND cfg LIKE 'search_path=%';
    ASSERT v_search_path = 'search_path=pg_catalog, public, extensions',
        'agency_update_profile_v2 must use the hardened search_path';

    INSERT INTO public.agencies (
        name, phone, city, pin_hash, verification_status, restriction_level,
        latitude, longitude, additional_terms, strike_count, commission_override,
        completed_bookings_count, cancelled_by_agency_count, boost_priority
    ) VALUES (
        'Stage 1.6 Profile Test', '0661901401', 'profile-city-old',
        extensions.crypt('1416', extensions.gen_salt('bf')),
        'verified', 'none', 33.5, -7.6, 'old additional terms',
        2, 0.1250, 17, 3, 4
    )
    RETURNING id INTO v_agency_id;

    INSERT INTO public.car_catalog (brand, model, category, seats, default_fuel, default_transmission)
    VALUES ('Karya Profile Test', 'Lifecycle 0014', 'Économique', 5, 'diesel', 'manual')
    RETURNING id INTO v_catalog_id;

    INSERT INTO public.agency_cars (
        agency_id, catalog_id, brand, model, model_year, fuel_type, transmission,
        seats, primary_image_url, daily_price, deposit_amount, city, latitude, longitude, status
    ) VALUES (
        v_agency_id, v_catalog_id, 'Karya Profile Test', 'Lifecycle 0014', 2025,
        'diesel', 'manual', 5, 'https://example.invalid/profile-0014.jpg',
        300, 0, 'profile-city-old', 33.5, -7.6, 'available'
    )
    RETURNING id INTO v_car_id;

    v_session_token := public.create_agency_session(v_agency_id, 1);

    -- The RPC is intentionally callable only by the server's service_role.
    EXECUTE 'SET LOCAL ROLE service_role';
    v_profile := public.agency_update_profile_v2(
        v_agency_id,
        'Stage 1.6 Updated Profile',
        '0661901402',
        'profile-city-new',
        NULL,
        NULL,
        NULL,
        v_session_token
    );
    EXECUTE 'RESET ROLE';

    ASSERT v_profile->>'id' = v_agency_id::TEXT,
        'returned profile must identify the authenticated agency';
    ASSERT v_profile->>'name' = 'Stage 1.6 Updated Profile',
        'returned profile must contain the updated agency name';
    ASSERT v_profile->>'phone' = '0661901402',
        'returned profile must contain the updated phone';
    ASSERT v_profile->>'city' = 'profile-city-new',
        'returned profile must contain the updated city';
    ASSERT v_profile->'latitude' = 'null'::JSONB
       AND v_profile->'longitude' = 'null'::JSONB,
        'returned profile must preserve explicit NULL coordinates';
    ASSERT v_profile->'additional_terms' = 'null'::JSONB,
        'returned profile must preserve explicit NULL additional terms';
    ASSERT (v_profile->>'strike_count')::INTEGER = 2
       AND (v_profile->>'completed_bookings_count')::INTEGER = 17
       AND (v_profile->>'cancelled_by_agency_count')::INTEGER = 3
       AND (v_profile->>'boost_priority')::INTEGER = 4,
        'returned profile must include operational metrics';
    ASSERT (v_profile->>'commission_override')::NUMERIC = 0.1250,
        'returned profile must include commission override';
    ASSERT NOT (v_profile ? 'pin_hash'),
        'returned profile must not expose pin_hash';

    ASSERT EXISTS (
        SELECT 1 FROM public.agencies
        WHERE id = v_agency_id
          AND latitude IS NULL
          AND longitude IS NULL
          AND additional_terms IS NULL
          AND city = 'profile-city-new'
    ), 'explicit NULL values and city must persist on the agency';

    ASSERT EXISTS (
        SELECT 1 FROM public.agency_cars
        WHERE id = v_car_id
          AND latitude IS NULL
          AND longitude IS NULL
          AND city = 'profile-city-new'
    ), 'agency car location and city must follow the updated agency profile';

    -- Reject half-coordinates rather than persisting an invalid location.
    EXECUTE 'SET LOCAL ROLE service_role';
    BEGIN
        PERFORM public.agency_update_profile_v2(
            v_agency_id,
            'Stage 1.6 Updated Profile',
            '0661901402',
            'profile-city-new',
            33.5,
            NULL,
            NULL,
            v_session_token
        );
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    EXECUTE 'RESET ROLE';

    ASSERT v_blocked, 'one-sided latitude/longitude must be rejected';
END $$;

ROLLBACK;
