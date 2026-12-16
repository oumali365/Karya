-- ============================================================================
-- Karya SQL Test Suite: 05_test_agency_governance_and_lifecycle.sql
-- Consolidated Suite:
--   Part A: Suspended Agency Enforcement & Session Revocation
--   Part B: Agency Account Closure Integrity (Disputes & Complaints Guards)
--   Part C: Agency Car Lifecycle Integrity (FOR UPDATE Serialization & Disputes)
--   Part D: Agency Profile Lifecycle & Explicit Nullable-Field Clearing
--   Part E: Agency Logo Support, Path Ownership, Bucket & Audit Trail
-- (Squashed from 07 + 08 + 09 + 11 + 13)
-- ============================================================================
BEGIN;

-- ============================================================================
-- Part A: Suspended Agency Enforcement
-- T1: Privilege & search_path Verification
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

    -- Even if an unrevoked token exists for a suspended agency,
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

    -- Reset admin session flag before subsequent governance blocks
    PERFORM set_config('karya.server_admin_verified', 'off', true);
END $$;

-- ============================================================================
-- Part B: Agency Account Closure Integrity (Disputes & Complaints Guards)
-- ============================================================================
DO $$
DECLARE
    v_agency_id UUID;
    v_disputed_booking_id UUID;
    v_completed_booking_id UUID;
    v_complaint_id UUID;
    v_blocked BOOLEAN;
    v_financial_update_blocked BOOLEAN := false;
    v_fn_oid REGPROCEDURE;
    v_search_path TEXT;
BEGIN
    v_fn_oid := 'public.agency_delete_account(uuid,text,text)'::REGPROCEDURE;

    ASSERT NOT has_function_privilege('public', v_fn_oid, 'EXECUTE'),
        'PUBLIC must not execute agency_delete_account';
    ASSERT NOT has_function_privilege('anon', v_fn_oid, 'EXECUTE'),
        'anon must not execute agency_delete_account';
    ASSERT NOT has_function_privilege('authenticated', v_fn_oid, 'EXECUTE'),
        'authenticated must not execute agency_delete_account';
    ASSERT has_function_privilege('service_role', v_fn_oid, 'EXECUTE'),
        'service_role must execute agency_delete_account';

    SELECT cfg INTO v_search_path
    FROM pg_proc p
    CROSS JOIN LATERAL unnest(COALESCE(p.proconfig, ARRAY[]::TEXT[])) cfg
    WHERE p.oid = v_fn_oid AND cfg LIKE 'search_path=%';
    ASSERT v_search_path = 'search_path=pg_catalog, public, extensions',
        'agency_delete_account must use the hardened search_path';

    INSERT INTO public.agencies (name, phone, city, pin_hash, verification_status, restriction_level)
    VALUES (
        'Stage 1.7 Closure Test',
        '0661701501',
        'casablanca',
        extensions.crypt('7150', extensions.gen_salt('bf')),
        'verified',
        'none'
    )
    RETURNING id INTO v_agency_id;

    INSERT INTO public.bookings (
        booking_code, agency_id, customer_name, customer_cin, customer_phone,
        days, daily_price, deposit_amount, delivery_at, return_at,
        total_amount, commission_amount, agency_payout_amount, status
    ) VALUES (
        'KRY-T7150D', v_agency_id, 'Test Customer', 'TEST7150', '0661701502',
        3, 300, 0, NOW() + INTERVAL '2 days', NOW() + INTERVAL '5 days',
        900, 90, 810, 'disputed'
    )
    RETURNING id INTO v_disputed_booking_id;

    v_blocked := false;
    BEGIN
        PERFORM public.agency_delete_account(v_agency_id, '7150', NULL);
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked,
        'A disputed booking must block agency account deletion';

    DELETE FROM public.bookings WHERE id = v_disputed_booking_id;

    INSERT INTO public.bookings (
        booking_code, agency_id, customer_name, customer_cin, customer_phone,
        days, daily_price, deposit_amount, delivery_at, return_at,
        total_amount, commission_amount, agency_payout_amount, status
    ) VALUES (
        'KRY-T7150C', v_agency_id, 'Test Customer', 'TEST7151', '0661701503',
        3, 300, 0, NOW() - INTERVAL '10 days', NOW() - INTERVAL '7 days',
        900, 90, 810, 'completed'
    )
    RETURNING id INTO v_completed_booking_id;

    INSERT INTO public.booking_complaints (
        booking_id, booking_code, agency_id, reporter_role, complaint_type,
        description, status
    ) VALUES (
        v_completed_booking_id, 'KRY-T7150C', v_agency_id, 'customer',
        'car_condition', 'Stage 1.7 closure guard test', 'open'
    )
    RETURNING id INTO v_complaint_id;

    v_blocked := false;
    BEGIN
        PERFORM public.agency_delete_account(v_agency_id, '7150', NULL);
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked,
        'An open complaint must block agency account deletion';

    UPDATE public.booking_complaints
    SET status = 'under_review'
    WHERE id = v_complaint_id;

    v_blocked := false;
    BEGIN
        PERFORM public.agency_delete_account(v_agency_id, '7150', NULL);
    EXCEPTION WHEN OTHERS THEN
        v_blocked := true;
    END;
    ASSERT v_blocked,
        'A complaint under review must block agency account deletion';

    UPDATE public.booking_complaints
    SET status = 'resolved', resolved_at = NOW()
    WHERE id = v_complaint_id;

    ASSERT public.agency_delete_account(v_agency_id, '7150', NULL),
        'Agency deletion should succeed after all blocking obligations are resolved';

    ASSERT NOT EXISTS (SELECT 1 FROM public.agencies WHERE id = v_agency_id),
        'Agency row should be deleted after successful closure';
    ASSERT EXISTS (
        SELECT 1 FROM public.bookings
        WHERE id = v_completed_booking_id AND agency_id IS NULL
    ), 'Historical booking should remain after agency closure';
    ASSERT EXISTS (
        SELECT 1 FROM public.booking_complaints
        WHERE id = v_complaint_id AND agency_id IS NULL AND status = 'resolved'
    ), 'Resolved complaint should remain after agency closure';

    ASSERT COALESCE(current_setting('karya.allow_internal_booking_mutation', true), 'off') <> 'on',
        'Internal booking mutation flag must be restored after agency closure';

    BEGIN
        UPDATE public.bookings
        SET daily_price = daily_price + 1
        WHERE id = v_completed_booking_id;
    EXCEPTION WHEN OTHERS THEN
        v_financial_update_blocked := true;
    END;
    ASSERT v_financial_update_blocked,
        'Booking financial fields must remain protected after agency closure';
END $$;

-- ============================================================================
-- Part C: Agency Car Lifecycle Integrity (Row Locking & Disputed Bookings)
-- ============================================================================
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

-- ============================================================================
-- Part D: Agency Profile Lifecycle (Explicit NULL Clearing & Complete Snapshot)
-- ============================================================================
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

-- ============================================================================
-- Part E: Agency Logo Support, Path Ownership, Bucket & Audit Trail
-- ============================================================================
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

    -- Public search RPC returns agency_logo_url for Agency A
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

    -- Reject SVG / non-raster schemes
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
