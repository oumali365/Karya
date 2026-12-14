-- ============================================================================
-- Karya SQL Test Suite: 07_test_suspended_agency_enforcement.sql
-- Stage 1.1: Suspended Agency Enforcement (Migration 0013)
-- Proves:
--  1. Suspended agency login rejected (verification_status OR restriction_level)
--  2. Existing session token rejected after agency suspension
--  3. All agency operational RPCs rejected via verify_agency_credentials (token & PIN)
--  4. All active agency_sessions revoked atomically on admin suspension
--     (admin_verify_agency, admin_manage_agency_perks, admin_handle_complaint + 3-strike)
--  5. Revoked sessions NOT resurrected after unsuspension; agency must re-login
--  6. Active (verified) agency continues working normally
--  7. Pending agency continues working per current policy (register, login, cars, profile)
--  8. Authorized admin can still manage & lift suspension ONLY via explicit verified
--     (suspended -> pending keeps restriction_level = 'suspended' & remains suspended;
--      suspended -> verified lifts suspension without resurrecting old sessions;
--      normal pending <-> verified transitions preserve non-suspended standing)
--  9. Security invariants: service_role-only grants & search_path without pg_temp
-- ============================================================================
BEGIN;

-- ============================================================================
-- T1: Privilege & search_path Verification for Migration 0013 Functions
-- ============================================================================
DO $$
DECLARE
    v_sigs TEXT[] := ARRAY[
        'public.is_agency_suspended(text, text)',
        'public.verify_agency_session_token(text)',
        'public.verify_agency_credentials(uuid, text, text)',
        'public.login_agency_by_phone(text, text)',
        'public.admin_verify_agency(uuid, text, text)',
        'public.admin_manage_agency_perks(uuid, boolean, integer, numeric, text, boolean, text)',
        'public.admin_handle_complaint(uuid, text, text, text)',
        'public.agency_update_profile_v2(uuid, text, text, text, double precision, double precision, text, text)'
    ];
    v_sig TEXT;
    v_missing_sp TEXT[];
    v_unsafe_pgtemp TEXT[];
BEGIN
    FOREACH v_sig IN ARRAY v_sigs LOOP
        ASSERT NOT has_function_privilege('public', v_sig, 'execute'),
            format('T1.a Failed: PUBLIC must NOT execute %s', v_sig);
        ASSERT NOT has_function_privilege('anon', v_sig, 'execute'),
            format('T1.b Failed: anon must NOT execute %s', v_sig);
        ASSERT NOT has_function_privilege('authenticated', v_sig, 'execute'),
            format('T1.c Failed: authenticated must NOT execute %s', v_sig);
        ASSERT has_function_privilege('service_role', v_sig, 'execute'),
            format('T1.d Failed: service_role MUST execute %s', v_sig);
    END LOOP;

    SELECT array_agg(format('%s(%s)', p.proname, pg_get_function_identity_arguments(p.oid)))
    INTO v_missing_sp
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prosecdef IS TRUE
      AND NOT EXISTS (
          SELECT 1
          FROM unnest(COALESCE(p.proconfig, ARRAY[]::TEXT[])) cfg
          WHERE cfg LIKE 'search_path=%'
      );
    ASSERT v_missing_sp IS NULL,
        format('T1.e Failed: SECURITY DEFINER missing search_path: %s', array_to_string(v_missing_sp, ', '));

    SELECT array_agg(format('%s(%s)', p.proname, pg_get_function_identity_arguments(p.oid)))
    INTO v_unsafe_pgtemp
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prosecdef IS TRUE
      AND EXISTS (
          SELECT 1
          FROM unnest(COALESCE(p.proconfig, ARRAY[]::TEXT[])) cfg
          WHERE cfg LIKE 'search_path=%' AND cfg ILIKE '%pg_temp%'
      );
    ASSERT v_unsafe_pgtemp IS NULL,
        format('T1.f Failed: SECURITY DEFINER search_path must not contain pg_temp: %s', array_to_string(v_unsafe_pgtemp, ', '));
END $$;

-- ============================================================================
-- T2..T8: Full End-to-End Behavioral Matrix for Suspended, Active, and Pending
-- ============================================================================
DO $$
DECLARE
    v_catalog_id UUID;
    v_bank_id UUID;

    v_pending_agency RECORD;
    v_pending_car public.agency_cars;
    v_pending_login RECORD;

    v_active_agency RECORD;
    v_active_car public.agency_cars;
    v_active_login RECORD;

    v_target_agency RECORD;
    v_target_car public.agency_cars;
    v_login_a RECORD;
    v_login_b RECORD;
    v_login_after_unsuspend RECORD;
    v_token_a TEXT;
    v_token_b TEXT;

    v_booking_id UUID;
    v_booking_code TEXT;
    v_complaint_id UUID;
    v_active_sess_count INTEGER;
    v_revoked_sess_count INTEGER;
    v_blocked BOOLEAN;
    v_ok BOOLEAN;
    v_agency_row public.agencies;
BEGIN
    INSERT INTO public.platform_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.cities (slug, name_ar, name_fr, latitude, longitude, is_active)
    VALUES ('casablanca', 'الدار البيضاء', 'Casablanca', 33.5731, -7.5898, true)
    ON CONFLICT (slug) DO NOTHING;

    INSERT INTO public.platform_banks (code, short_name, display_name_ar, account_holder_name, rib, is_active)
    VALUES ('TEST013BANK', 'T13', 'بنك الاختبار 13', 'Karya SARL', '000000000000000000000013', true)
    RETURNING id INTO v_bank_id;

    INSERT INTO public.car_catalog (brand, model, category, seats, default_fuel, default_transmission, image_url)
    VALUES ('DaciaTest13', 'LoganTest13', 'Économique', 5, 'diesel', 'manual', 'https://cdn.example.com/logan13.jpg')
    RETURNING id INTO v_catalog_id;

    -- Enable authorized admin context for admin_* RPCs
    PERFORM set_config('karya.server_admin_verified', 'on', true);

    -- ------------------------------------------------------------------------
    -- Scenario 7: Pending agency & new registration continue working per policy
    -- ------------------------------------------------------------------------
    SELECT * INTO v_pending_agency
    FROM public.register_agency_by_phone(
        'وكالة قيد المراجعة 13',
        '0661001301',
        'casablanca',
        '1234',
        33.57,
        -7.58,
        true
    );
    ASSERT v_pending_agency.id IS NOT NULL AND v_pending_agency.verification_status = 'pending',
        'Scenario 7.a Failed: new agency registration must succeed with pending status';

    SELECT * INTO v_pending_login
    FROM public.login_agency_by_phone('0661001301', '1234');
    ASSERT v_pending_login.session_token IS NOT NULL,
        'Scenario 7.b Failed: pending agency must still be able to log in per current policy';

    v_pending_car := public.agency_add_catalog_car(
        v_pending_agency.id, NULL, v_catalog_id, NULL, NULL, NULL,
        'diesel', 'manual', 240, 2025, 5, 'أبيض', 0, v_pending_login.session_token
    );
    ASSERT v_pending_car.id IS NOT NULL,
        'Scenario 7.c Failed: pending agency must still be able to add catalog cars';

    PERFORM public.agency_update_car(
        v_pending_agency.id, NULL, v_pending_car.id, 260, 'available', 1000, v_pending_login.session_token
    );
    PERFORM public.agency_update_profile_v2(
        v_pending_agency.id, 'وكالة قيد المراجعة محدثة', '0661001301', 'casablanca',
        33.57, -7.58, NULL, v_pending_login.session_token
    );

    -- ------------------------------------------------------------------------
    -- Scenario 6: Active (verified) agency continues working normally
    -- ------------------------------------------------------------------------
    SELECT * INTO v_active_agency
    FROM public.register_agency_by_phone(
        'وكالة نشطة 13',
        '0661001302',
        'casablanca',
        '2234',
        33.57,
        -7.58,
        true
    );
    v_ok := public.admin_verify_agency(v_active_agency.id, 'verified', NULL);
    ASSERT v_ok IS TRUE, 'Scenario 6.a Failed: admin_verify_agency must verify active agency';

    SELECT * INTO v_active_login FROM public.login_agency_by_phone('0661001302', '2234');
    v_agency_row := public.verify_agency_session_token(v_active_login.session_token);
    ASSERT v_agency_row.id = v_active_agency.id,
        'Scenario 6.b Failed: active agency session token must verify';

    v_active_car := public.agency_add_catalog_car(
        v_active_agency.id, NULL, v_catalog_id, NULL, NULL, NULL,
        'diesel', 'manual', 280, 2025, 5, 'رمادي', 0, v_active_login.session_token
    );
    ASSERT v_active_car.id IS NOT NULL,
        'Scenario 6.c Failed: active agency must add catalog cars cleanly';
    ASSERT (SELECT COUNT(*) FROM public.agency_get_cars(v_active_agency.id, NULL, v_active_login.session_token)) = 1,
        'Scenario 6.d Failed: active agency must retrieve its fleet';

    -- Normal non-suspension transitions (verified -> pending -> verified, including restricted)
    v_ok := public.admin_verify_agency(v_active_agency.id, 'pending', NULL);
    ASSERT v_ok IS TRUE, 'Scenario 6.e Failed: verified -> pending normal transition must succeed';
    SELECT * INTO v_agency_row FROM public.agencies WHERE id = v_active_agency.id;
    ASSERT v_agency_row.verification_status = 'pending'
       AND v_agency_row.restriction_level = 'none'
       AND NOT public.is_agency_suspended(v_agency_row.verification_status, v_agency_row.restriction_level),
        'Scenario 6.f Failed: verified -> pending on non-suspended agency must preserve restriction_level = none';
    v_agency_row := public.verify_agency_session_token(v_active_login.session_token);
    ASSERT v_agency_row.id = v_active_agency.id,
        'Scenario 6.g Failed: normal verified -> pending transition must NOT revoke active session';

    v_ok := public.admin_verify_agency(v_active_agency.id, 'verified', NULL);
    ASSERT v_ok IS TRUE, 'Scenario 6.h Failed: pending -> verified normal transition must succeed';
    SELECT * INTO v_agency_row FROM public.agencies WHERE id = v_active_agency.id;
    ASSERT v_agency_row.verification_status = 'verified'
       AND v_agency_row.restriction_level = 'none'
       AND NOT public.is_agency_suspended(v_agency_row.verification_status, v_agency_row.restriction_level),
        'Scenario 6.i Failed: pending -> verified must leave restriction_level = none';

    -- Non-suspended restricted agency keeps restriction_level = 'restricted' across pending <-> verified
    PERFORM public.admin_manage_agency_perks(v_active_agency.id, NULL, NULL, NULL, 'restricted', false, NULL);
    v_ok := public.admin_verify_agency(v_active_agency.id, 'pending', NULL);
    ASSERT v_ok IS TRUE, 'Scenario 6.j Failed: restricted verified -> pending must succeed';
    SELECT * INTO v_agency_row FROM public.agencies WHERE id = v_active_agency.id;
    ASSERT v_agency_row.verification_status = 'pending'
       AND v_agency_row.restriction_level = 'restricted'
       AND NOT public.is_agency_suspended(v_agency_row.verification_status, v_agency_row.restriction_level),
        'Scenario 6.k Failed: restricted agency must retain restriction_level = restricted on pending';
    v_ok := public.admin_verify_agency(v_active_agency.id, 'verified', NULL);
    ASSERT v_ok IS TRUE, 'Scenario 6.l Failed: restricted pending -> verified must succeed';
    SELECT * INTO v_agency_row FROM public.agencies WHERE id = v_active_agency.id;
    ASSERT v_agency_row.verification_status = 'verified'
       AND v_agency_row.restriction_level = 'restricted'
       AND NOT public.is_agency_suspended(v_agency_row.verification_status, v_agency_row.restriction_level),
        'Scenario 6.m Failed: restricted agency must retain restriction_level = restricted on verified';
    PERFORM public.admin_manage_agency_perks(v_active_agency.id, NULL, NULL, NULL, 'none', false, NULL);

    -- ------------------------------------------------------------------------
    -- Setup target agency with two active sessions + car + verified booking
    -- ------------------------------------------------------------------------
    SELECT * INTO v_target_agency
    FROM public.register_agency_by_phone(
        'وكالة اختبار التعليق 13',
        '0661001303',
        'casablanca',
        '3344',
        33.57,
        -7.58,
        true
    );
    PERFORM public.admin_verify_agency(v_target_agency.id, 'verified', NULL);

    SELECT * INTO v_login_a FROM public.login_agency_by_phone('0661001303', '3344');
    SELECT * INTO v_login_b FROM public.login_agency_by_phone('0661001303', '3344');
    v_token_a := v_login_a.session_token;
    v_token_b := v_login_b.session_token;

    v_target_car := public.agency_add_catalog_car(
        v_target_agency.id, NULL, v_catalog_id, NULL, NULL, NULL,
        'diesel', 'manual', 250, 2025, 5, 'أسود', 0, v_token_a
    );

    INSERT INTO public.bookings (
        booking_code, agency_car_id, agency_id, customer_name, customer_cin, customer_phone,
        days, daily_price, deposit_amount, delivery_at, return_at,
        total_amount, commission_rate, commission_amount, agency_payout_amount,
        platform_bank_id, status
    ) VALUES (
        'KRY-SUSP-13', v_target_car.id, v_target_agency.id, 'زبون تعليق', 'CC131313', '0661001399',
        3, 250, 0, NOW() + INTERVAL '5 days', NOW() + INTERVAL '8 days',
        750, 0.1000, 75, 675, v_bank_id, 'payment_verified'
    )
    RETURNING id, booking_code INTO v_booking_id, v_booking_code;

    -- Confirm two active sessions exist before suspension
    SELECT COUNT(*) INTO v_active_sess_count
    FROM public.agency_sessions
    WHERE agency_id = v_target_agency.id AND revoked_at IS NULL;
    ASSERT v_active_sess_count >= 2,
        format('Setup Failed: expected >= 2 active sessions before suspension, got %s', v_active_sess_count);

    -- ------------------------------------------------------------------------
    -- Scenario 4a: admin_verify_agency('suspended') revokes ALL active sessions
    -- ------------------------------------------------------------------------
    v_ok := public.admin_verify_agency(v_target_agency.id, 'suspended', NULL);
    ASSERT v_ok IS TRUE, 'Scenario 4a.1 Failed: admin_verify_agency suspension should return true';

    SELECT COUNT(*), COUNT(*) FILTER (WHERE revoked_at IS NOT NULL)
    INTO v_active_sess_count, v_revoked_sess_count
    FROM public.agency_sessions
    WHERE agency_id = v_target_agency.id AND revoked_at IS NULL;
    ASSERT v_active_sess_count = 0,
        format('Scenario 4a.2 Failed: all active sessions must be revoked on suspension, active=%s', v_active_sess_count);

    -- ------------------------------------------------------------------------
    -- Scenario 1: Suspended agency login rejected (both statuses & single-field cases)
    -- ------------------------------------------------------------------------
    v_blocked := false;
    BEGIN
        PERFORM * FROM public.login_agency_by_phone('0661001303', '3344');
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked, 'Scenario 1.a Failed: suspended agency login_agency_by_phone must raise exception';

    -- Even if only restriction_level = 'suspended' (with verification_status = 'verified')
    UPDATE public.agencies SET verification_status = 'verified', restriction_level = 'suspended'
    WHERE id = v_target_agency.id;
    v_blocked := false;
    BEGIN
        PERFORM * FROM public.login_agency_by_phone('0661001303', '3344');
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked, 'Scenario 1.b Failed: login must fail when restriction_level = suspended';

    -- Even if only verification_status = 'suspended' (with restriction_level = 'none')
    UPDATE public.agencies SET verification_status = 'suspended', restriction_level = 'none'
    WHERE id = v_target_agency.id;
    v_blocked := false;
    BEGIN
        PERFORM * FROM public.login_agency_by_phone('0661001303', '3344');
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked, 'Scenario 1.c Failed: login must fail when verification_status = suspended';

    -- Restore full suspended state
    UPDATE public.agencies SET verification_status = 'suspended', restriction_level = 'suspended'
    WHERE id = v_target_agency.id;

    -- ------------------------------------------------------------------------
    -- Scenario 2: Old session rejected after suspension (revoked AND unrevoked defense)
    -- ------------------------------------------------------------------------
    v_blocked := false;
    BEGIN
        PERFORM public.verify_agency_session_token(v_token_a);
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked, 'Scenario 2.a Failed: old session token_a must be rejected after suspension';

    -- Even if an unrevoked token exists for a suspended agency (e.g. legacy/direct update),
    -- verify_agency_session_token must STILL reject it
    PERFORM public.create_agency_session(v_target_agency.id, 24);
    UPDATE public.agency_sessions SET revoked_at = NULL WHERE agency_id = v_target_agency.id AND token_hash = encode(extensions.digest(v_token_b, 'sha256'), 'hex');
    v_blocked := false;
    BEGIN
        PERFORM public.verify_agency_session_token(v_token_b);
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked, 'Scenario 2.b Failed: verify_agency_session_token must reject any session belonging to a suspended agency';

    -- Re-mark token_b revoked before testing non-resurrection
    UPDATE public.agency_sessions SET revoked_at = NOW() WHERE agency_id = v_target_agency.id AND revoked_at IS NULL;

    -- ------------------------------------------------------------------------
    -- Scenario 3: Suspended agency operational RPCs rejected (token & PIN)
    -- ------------------------------------------------------------------------
    v_blocked := false;
    BEGIN
        PERFORM public.verify_agency_credentials(v_target_agency.id, '3344', NULL);
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked, 'Scenario 3.a Failed: verify_agency_credentials via PIN must reject suspended agency';

    v_blocked := false;
    BEGIN
        PERFORM * FROM public.agency_get_cars(v_target_agency.id, '3344', NULL);
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked, 'Scenario 3.b Failed: agency_get_cars must reject suspended agency';

    v_blocked := false;
    BEGIN
        PERFORM public.agency_update_car(v_target_agency.id, '3344', v_target_car.id, 300, 'available', 0, NULL);
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked, 'Scenario 3.c Failed: agency_update_car must reject suspended agency';

    v_blocked := false;
    BEGIN
        PERFORM * FROM public.agency_get_bookings(v_target_agency.id, '3344', NULL);
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked, 'Scenario 3.d Failed: agency_get_bookings must reject suspended agency';

    v_blocked := false;
    BEGIN
        PERFORM public.agency_confirm_booking(v_target_agency.id, '3344', v_booking_id, 'ok', NULL);
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked, 'Scenario 3.e Failed: agency_confirm_booking must reject suspended agency';

    v_blocked := false;
    BEGIN
        PERFORM public.agency_update_profile_v2(
            v_target_agency.id, 'اسم جديد', '0661001303', 'casablanca',
            33.5, -7.5, NULL, v_token_a
        );
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked, 'Scenario 3.f Failed: agency_update_profile must reject suspended agency';

    v_blocked := false;
    BEGIN
        PERFORM public.agency_change_pin(v_target_agency.id, '3344', '4455', NULL);
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked, 'Scenario 3.g Failed: agency_change_pin must reject suspended agency';

    -- Single-field restriction_level = 'suspended' also rejects operational RPCs
    UPDATE public.agencies SET verification_status = 'verified', restriction_level = 'suspended'
    WHERE id = v_target_agency.id;
    v_blocked := false;
    BEGIN
        PERFORM public.agency_confirm_booking(v_target_agency.id, '3344', v_booking_id, 'ok', NULL);
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked, 'Scenario 3.h Failed: operational RPC must reject restriction_level = suspended';
    UPDATE public.agencies SET verification_status = 'suspended', restriction_level = 'suspended'
    WHERE id = v_target_agency.id;

    -- ------------------------------------------------------------------------
    -- Scenario 8 + Scenario 5:
    --   8a: suspended -> pending MUST NOT lift suspension (restriction_level stays 'suspended')
    --   8b: suspended -> verified explicitly lifts suspension (restriction_level = 'none')
    --   5:  old revoked sessions stay revoked and are never resurrected
    -- ------------------------------------------------------------------------
    v_ok := public.admin_verify_agency(v_target_agency.id, 'pending', NULL);
    ASSERT v_ok IS TRUE, 'Scenario 8a.1 Failed: admin_verify_agency(pending) on suspended agency should return true';

    SELECT * INTO v_agency_row FROM public.agencies WHERE id = v_target_agency.id;
    ASSERT v_agency_row.verification_status = 'pending'
       AND v_agency_row.restriction_level = 'suspended'
       AND public.is_agency_suspended(v_agency_row.verification_status, v_agency_row.restriction_level)
       AND v_agency_row.trust_score = 0,
        'Scenario 8a.2 Failed: suspended -> pending must keep restriction_level = suspended and is_agency_suspended = true';

    v_blocked := false;
    BEGIN
        PERFORM * FROM public.login_agency_by_phone('0661001303', '3344');
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked, 'Scenario 8a.3 Failed: agency moved from suspended -> pending must STILL be rejected on login';

    v_blocked := false;
    BEGIN
        PERFORM public.verify_agency_session_token(v_token_a);
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked, 'Scenario 8a.4 Failed: old token_a must STILL be rejected after suspended -> pending';

    v_blocked := false;
    BEGIN
        PERFORM * FROM public.agency_get_cars(v_target_agency.id, '3344', NULL);
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked, 'Scenario 8a.5 Failed: operational RPCs must STILL reject agency after suspended -> pending';

    -- Edge case: even if only verification_status='suspended' (restriction_level='none'), moving to 'pending' keeps suspension active
    UPDATE public.agencies SET verification_status = 'suspended', restriction_level = 'none'
    WHERE id = v_target_agency.id;
    v_ok := public.admin_verify_agency(v_target_agency.id, 'pending', NULL);
    ASSERT v_ok IS TRUE, 'Scenario 8a.6 Failed: admin_verify_agency(pending) edge case should return true';
    SELECT * INTO v_agency_row FROM public.agencies WHERE id = v_target_agency.id;
    ASSERT v_agency_row.verification_status = 'pending'
       AND v_agency_row.restriction_level = 'suspended'
       AND public.is_agency_suspended(v_agency_row.verification_status, v_agency_row.restriction_level),
        'Scenario 8a.7 Failed: suspended(none) -> pending must enforce restriction_level = suspended';

    -- Now explicit verified lifts suspension from (pending, suspended) -> (verified, none)
    v_ok := public.admin_verify_agency(v_target_agency.id, 'verified', NULL);
    ASSERT v_ok IS TRUE, 'Scenario 8b.1 Failed: authorized admin must lift suspension via explicit verified';

    SELECT * INTO v_agency_row FROM public.agencies WHERE id = v_target_agency.id;
    ASSERT v_agency_row.verification_status = 'verified'
       AND v_agency_row.restriction_level = 'none'
       AND NOT public.is_agency_suspended(v_agency_row.verification_status, v_agency_row.restriction_level),
        'Scenario 8b.2 Failed: suspended -> verified must restore verified / none standing';

    -- Also verify direct suspended -> verified transition lifts suspension cleanly
    v_ok := public.admin_verify_agency(v_target_agency.id, 'suspended', NULL);
    ASSERT v_ok IS TRUE, 'Scenario 8b.3 Failed: re-suspending agency for direct suspended -> verified check failed';
    v_ok := public.admin_verify_agency(v_target_agency.id, 'verified', NULL);
    ASSERT v_ok IS TRUE, 'Scenario 8b.4 Failed: direct suspended -> verified must return true';
    SELECT * INTO v_agency_row FROM public.agencies WHERE id = v_target_agency.id;
    ASSERT v_agency_row.verification_status = 'verified'
       AND v_agency_row.restriction_level = 'none'
       AND NOT public.is_agency_suspended(v_agency_row.verification_status, v_agency_row.restriction_level),
        'Scenario 8b.5 Failed: direct suspended -> verified must restore verified / none standing';

    -- Previously revoked sessions MUST NOT be resurrected
    SELECT COUNT(*) INTO v_active_sess_count
    FROM public.agency_sessions
    WHERE agency_id = v_target_agency.id AND revoked_at IS NULL;
    ASSERT v_active_sess_count = 0,
        format('Scenario 5.a Failed: unsuspension must NOT resurrect revoked sessions, found %s active', v_active_sess_count);

    v_blocked := false;
    BEGIN
        PERFORM public.verify_agency_session_token(v_token_a);
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked, 'Scenario 5.b Failed: old token_a must remain invalid after unsuspension';

    v_blocked := false;
    BEGIN
        PERFORM * FROM public.agency_get_cars(v_target_agency.id, NULL, v_token_b);
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked, 'Scenario 5.c Failed: old token_b must remain invalid for RPCs after unsuspension';

    -- Agency logs in cleanly after unsuspension and works normally
    SELECT * INTO v_login_after_unsuspend FROM public.login_agency_by_phone('0661001303', '3344');
    ASSERT v_login_after_unsuspend.session_token IS NOT NULL,
        'Scenario 5.d Failed: agency must be able to re-login after unsuspension';
    ASSERT public.agency_confirm_booking(v_target_agency.id, NULL, v_booking_id, 'confirmed', v_login_after_unsuspend.session_token) IS TRUE,
        'Scenario 5.e Failed: fresh session after unsuspension must execute agency operations';

    -- ------------------------------------------------------------------------
    -- Scenario 4b & 8c: admin_manage_agency_perks revokes sessions on suspend,
    -- lifts suspension without resurrecting sessions
    -- ------------------------------------------------------------------------
    v_ok := public.admin_manage_agency_perks(
        v_target_agency.id, NULL, NULL, NULL, 'suspended', false, NULL
    );
    ASSERT v_ok IS TRUE, 'Scenario 4b.1 Failed: admin_manage_agency_perks suspension failed';

    SELECT COUNT(*) INTO v_active_sess_count
    FROM public.agency_sessions
    WHERE agency_id = v_target_agency.id AND revoked_at IS NULL;
    ASSERT v_active_sess_count = 0,
        'Scenario 4b.2 Failed: admin_manage_agency_perks(suspended) must revoke all active sessions';

    v_ok := public.admin_manage_agency_perks(
        v_target_agency.id, NULL, NULL, NULL, 'none', false, NULL
    );
    ASSERT v_ok IS TRUE, 'Scenario 8c Failed: admin_manage_agency_perks must lift suspension';

    v_blocked := false;
    BEGIN
        PERFORM public.verify_agency_session_token(v_login_after_unsuspend.session_token);
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked, 'Scenario 5.f Failed: perks unsuspension must NOT resurrect revoked session';

    -- ------------------------------------------------------------------------
    -- Scenario 4c: admin_handle_complaint revokes active sessions on explicit
    -- suspension AND on 3rd-warning auto-suspension
    -- ------------------------------------------------------------------------
    SELECT * INTO v_login_after_unsuspend FROM public.login_agency_by_phone('0661001303', '3344');

    INSERT INTO public.booking_complaints (
        booking_id, booking_code, agency_id, reporter_role, complaint_type, description, status
    ) VALUES (
        v_booking_id, v_booking_code, v_target_agency.id, 'customer', 'other', 'شكوى اختبار تعليق مباشر', 'open'
    )
    RETURNING id INTO v_complaint_id;

    v_ok := public.admin_handle_complaint(v_complaint_id, 'suspension', 'تعليق مباشر من الشكوى', NULL);
    ASSERT v_ok IS TRUE, 'Scenario 4c.1 Failed: admin_handle_complaint(suspension) failed';

    SELECT COUNT(*) INTO v_active_sess_count
    FROM public.agency_sessions
    WHERE agency_id = v_target_agency.id AND revoked_at IS NULL;
    ASSERT v_active_sess_count = 0,
        'Scenario 4c.2 Failed: complaint suspension must revoke all active sessions';

    -- Lift & reset warnings, then trigger 3rd warning auto-suspension
    PERFORM public.admin_manage_agency_perks(v_target_agency.id, NULL, NULL, NULL, 'none', true, NULL);
    SELECT * INTO v_login_after_unsuspend FROM public.login_agency_by_phone('0661001303', '3344');
    UPDATE public.agencies SET warning_count = 2 WHERE id = v_target_agency.id;

    INSERT INTO public.booking_complaints (
        booking_id, booking_code, agency_id, reporter_role, complaint_type, description, status
    ) VALUES (
        v_booking_id, v_booking_code, v_target_agency.id, 'customer', 'other', 'شكوى الإنذار الثالث', 'open'
    )
    RETURNING id INTO v_complaint_id;

    v_ok := public.admin_handle_complaint(v_complaint_id, 'warning', 'إنذار ثالث يفعّل التعليق التلقائي', NULL);
    ASSERT v_ok IS TRUE, 'Scenario 4c.3 Failed: admin_handle_complaint 3rd warning failed';

    SELECT * INTO v_agency_row FROM public.agencies WHERE id = v_target_agency.id;
    ASSERT v_agency_row.verification_status = 'suspended' AND v_agency_row.restriction_level = 'suspended',
        'Scenario 4c.4 Failed: 3rd warning must auto-suspend agency';

    SELECT COUNT(*) INTO v_active_sess_count
    FROM public.agency_sessions
    WHERE agency_id = v_target_agency.id AND revoked_at IS NULL;
    ASSERT v_active_sess_count = 0,
        'Scenario 4c.5 Failed: 3rd-warning auto-suspension must revoke all active sessions';
END $$;

ROLLBACK;
