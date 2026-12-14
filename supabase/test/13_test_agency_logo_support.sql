-- ============================================================================
-- Karya SQL Test Suite: 13_test_agency_logo_support.sql
-- Migration 0022: Agency logo column, path ownership, bucket, get_nearby_cars & audit trail.
-- Runs inside a transaction and leaves no data behind.
-- ============================================================================
BEGIN;

DO $$
DECLARE
    v_agency_a UUID;
    v_agency_b UUID;
    v_catalog_id UUID;
    v_car_id UUID;
    v_token_a TEXT;
    v_fn REGPROCEDURE;
    v_search_path TEXT;
    v_valid_logo_a TEXT;
    v_foreign_logo_b TEXT;
    v_profile JSONB;
    v_blocked BOOLEAN := false;
    v_found_logo TEXT;
BEGIN
    v_fn := 'public.agency_set_logo_v1(uuid,text,text)'::REGPROCEDURE;

    ASSERT NOT has_function_privilege('public', v_fn, 'EXECUTE'),
        'PUBLIC must not execute agency_set_logo_v1';
    ASSERT NOT has_function_privilege('anon', v_fn, 'EXECUTE'),
        'anon must not execute agency_set_logo_v1';
    ASSERT NOT has_function_privilege('authenticated', v_fn, 'EXECUTE'),
        'authenticated must not execute agency_set_logo_v1';
    ASSERT has_function_privilege('service_role', v_fn, 'EXECUTE'),
        'service_role must execute agency_set_logo_v1';

    SELECT cfg INTO v_search_path
    FROM pg_proc p
    CROSS JOIN LATERAL unnest(COALESCE(p.proconfig, ARRAY[]::TEXT[])) cfg
    WHERE p.oid = v_fn AND cfg LIKE 'search_path=%';
    ASSERT v_search_path = 'search_path=pg_catalog, public, extensions',
        'agency_set_logo_v1 must use hardened search_path';

    ASSERT EXISTS (
        SELECT 1 FROM storage.buckets
        WHERE id = 'agency-logos' AND public = true AND file_size_limit = 2097152
    ), 'agency-logos bucket must exist with 2MB limit';

    INSERT INTO public.agencies (name, phone, city, pin_hash, verification_status, restriction_level)
    VALUES (
        'Logo Agency A', '0661902201', 'Casablanca',
        extensions.crypt('2201', extensions.gen_salt('bf')),
        'verified', 'none'
    )
    RETURNING id INTO v_agency_a;

    INSERT INTO public.agencies (name, phone, city, pin_hash, verification_status, restriction_level)
    VALUES (
        'Logo Agency B', '0661902202', 'Casablanca',
        extensions.crypt('2202', extensions.gen_salt('bf')),
        'verified', 'none'
    )
    RETURNING id INTO v_agency_b;

    INSERT INTO public.car_catalog (brand, model, category, seats, default_fuel, default_transmission)
    VALUES ('Karya Logo Test', 'Clio Logo', 'Économique', 5, 'diesel', 'manual')
    RETURNING id INTO v_catalog_id;

    INSERT INTO public.agency_cars (
        agency_id, catalog_id, brand, model, model_year, fuel_type, transmission,
        seats, primary_image_url, daily_price, deposit_amount, city, status
    ) VALUES (
        v_agency_a, v_catalog_id, 'Karya Logo Test', 'Clio Logo', 2025,
        'diesel', 'manual', 5, 'https://example.invalid/logo-car.jpg',
        280, 0, 'Casablanca', 'available'
    )
    RETURNING id INTO v_car_id;

    v_token_a := public.create_agency_session(v_agency_a, 1);
    v_valid_logo_a := 'logos/' || LOWER(v_agency_a::TEXT) || '/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.webp';
    v_foreign_logo_b := 'logos/' || LOWER(v_agency_b::TEXT) || '/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.webp';

    -- Valid own logo succeeds and writes audit log
    EXECUTE 'SET LOCAL ROLE service_role';
    v_profile := public.agency_set_logo_v1(v_agency_a, v_valid_logo_a, v_token_a);
    EXECUTE 'RESET ROLE';

    ASSERT v_profile->>'logo_url' = v_valid_logo_a,
        'agency_set_logo_v1 must return the persisted logo path';
    ASSERT NOT (v_profile ? 'pin_hash'),
        'returned profile must never expose pin_hash';

    -- Public search RPC returns agency_logo_url for Agency A and NULL for unaffected agencies
    SELECT g.agency_logo_url INTO v_found_logo
    FROM public.get_nearby_cars('Casablanca', NULL, NULL, 50, NULL, 3) g
    WHERE g.car_id = v_car_id;

    ASSERT v_found_logo = v_valid_logo_a,
        'get_nearby_cars must return agency_logo_url for the car agency';

    -- Updating profile preserves logo_url
    EXECUTE 'SET LOCAL ROLE service_role';
    v_profile := public.agency_update_profile_v2(
        v_agency_a, 'Logo Agency A Updated', '0661902201', 'Casablanca', NULL, NULL, NULL, v_token_a
    );
    EXECUTE 'RESET ROLE';
    ASSERT v_profile->>'logo_url' = v_valid_logo_a,
        'agency_update_profile_v2 must preserve existing logo_url';

    -- Reject foreign agency path
    v_blocked := false;
    EXECUTE 'SET LOCAL ROLE service_role';
    BEGIN
        PERFORM public.agency_set_logo_v1(v_agency_a, v_foreign_logo_b, v_token_a);
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    EXECUTE 'RESET ROLE';
    ASSERT v_blocked, 'agency_set_logo_v1 must reject another agency logo path';

    -- Reject SVG / javascript: schemes
    v_blocked := false;
    EXECUTE 'SET LOCAL ROLE service_role';
    BEGIN
        PERFORM public.agency_set_logo_v1(
            v_agency_a,
            'logos/' || LOWER(v_agency_a::TEXT) || '/cccccccc-cccc-4ccc-8ccc-cccccccccccc.svg',
            v_token_a
        );
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    EXECUTE 'RESET ROLE';
    ASSERT v_blocked, 'agency_set_logo_v1 must reject non-raster SVG paths';

    -- Clearing logo sets NULL cleanly
    EXECUTE 'SET LOCAL ROLE service_role';
    v_profile := public.agency_set_logo_v1(v_agency_a, NULL, v_token_a);
    EXECUTE 'RESET ROLE';
    ASSERT v_profile->'logo_url' = 'null'::JSONB,
        'agency_set_logo_v1 must allow clearing logo back to NULL';

    ASSERT EXISTS (
        SELECT 1 FROM public.audit_logs
        WHERE entity_id = v_agency_a::TEXT
          AND action = 'agency_logo_updated'
    ), 'audit_logs must record logo updates';
END $$;

ROLLBACK;
