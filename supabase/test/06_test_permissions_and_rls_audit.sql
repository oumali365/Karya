-- ============================================================================
-- Karya SQL Test Suite: 06_test_permissions_and_rls_audit.sql (Track A: T1..T6)
-- Audits Migration 0010 zero-trust function grants, table/column privileges,
-- SECURITY DEFINER search_path hardening, MyBookingsView explicit-column safety,
-- and anon customer RPC execution.
-- ============================================================================
BEGIN;

-- ============================================================================
-- T1: Allowlist Audit for ALL non-trigger SECURITY DEFINER functions in public
-- ============================================================================
DO $$
DECLARE
    v_unexpected_public TEXT[];
    v_unexpected_anon TEXT[];
    v_unexpected_auth TEXT[];
    v_public_anon_allowlist TEXT[] := ARRAY[
        'public.is_admin()',
        'public.get_platform_settings()',
        'public.get_nearby_cars(text, double precision, double precision, double precision, timestamp with time zone, integer)'
    ];
    v_auth_allowlist TEXT[] := ARRAY[
        'public.is_admin()',
        'public.get_agency_verification_status(uuid)',
        'public.get_platform_settings()',
        'public.get_nearby_cars(text, double precision, double precision, double precision, timestamp with time zone, integer)'
    ];
BEGIN
    SELECT array_agg(format('%s.%s(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)))
    INTO v_unexpected_public
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prosecdef IS TRUE
      AND p.prorettype <> 'pg_catalog.trigger'::regtype
      AND has_function_privilege('public', p.oid, 'execute')
      AND NOT (p.oid = ANY(v_public_anon_allowlist::regprocedure[]));

    ASSERT v_unexpected_public IS NULL,
        format('T1.a Failed: Unexpected SECURITY DEFINER functions executable by PUBLIC: %s', array_to_string(v_unexpected_public, ', '));

    SELECT array_agg(format('%s.%s(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)))
    INTO v_unexpected_anon
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prosecdef IS TRUE
      AND p.prorettype <> 'pg_catalog.trigger'::regtype
      AND has_function_privilege('anon', p.oid, 'execute')
      AND NOT (p.oid = ANY(v_public_anon_allowlist::regprocedure[]));

    ASSERT v_unexpected_anon IS NULL,
        format('T1.b Failed: Unexpected SECURITY DEFINER functions executable by anon: %s', array_to_string(v_unexpected_anon, ', '));

    SELECT array_agg(format('%s.%s(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)))
    INTO v_unexpected_auth
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.prosecdef IS TRUE
      AND p.prorettype <> 'pg_catalog.trigger'::regtype
      AND has_function_privilege('authenticated', p.oid, 'execute')
      AND NOT (p.oid = ANY(v_auth_allowlist::regprocedure[]));

    ASSERT v_unexpected_auth IS NULL,
        format('T1.c Failed: Unexpected SECURITY DEFINER functions executable by authenticated: %s', array_to_string(v_unexpected_auth, ', '));

    -- Verify RLS helper functions retain required grants
    ASSERT has_function_privilege('anon', 'public.is_admin()', 'execute'),
        'T1.d Failed: anon requires EXECUTE on public.is_admin() for RLS policies';
    ASSERT has_function_privilege('authenticated', 'public.is_admin()', 'execute'),
        'T1.e Failed: authenticated requires EXECUTE on public.is_admin() for RLS policies';
    ASSERT NOT has_function_privilege('anon', 'public.get_agency_verification_status(uuid)', 'execute'),
        'T1.f Failed: anon must NOT execute get_agency_verification_status(uuid)';
    ASSERT has_function_privilege('authenticated', 'public.get_agency_verification_status(uuid)', 'execute'),
        'T1.g Failed: authenticated requires EXECUTE on get_agency_verification_status(uuid)';
END $$;

-- ============================================================================
-- T2: Exhaustive service_role-only verification for 16 admin_*, 16 agency_*,
--     6 agency auth/session helpers, and 9 internal/cron/metrics functions
-- ============================================================================
DO $$
DECLARE
    v_service_only_sigs TEXT[] := ARRAY[
        -- 16 admin_* functions
        'public.admin_get_dashboard_data(text)',
        'public.admin_verify_payment(uuid, text, text)',
        'public.admin_verify_agency(uuid, text, text)',
        'public.admin_update_platform_settings(jsonb, text)',
        'public.admin_manage_agency_perks(uuid, boolean, integer, numeric, text, boolean, text)',
        'public.admin_handle_complaint(uuid, text, text, text)',
        'public.admin_reassign_booking(uuid, uuid, text)',
        'public.admin_allow_refund(uuid, text)',
        'public.admin_reset_agency_pin(uuid, text, text)',
        'public.admin_mark_payout_sent(uuid, text, text, text)',
        'public.admin_upsert_catalog_car(text, text, text, integer, text, text, text, text)',
        'public.admin_delete_catalog_car(uuid, text)',
        'public.admin_reject_payment(uuid, text, text)',
        'public.admin_resolve_dispute(uuid, text, numeric, text, text)',
        'public.admin_upsert_platform_bank(uuid, text, text, text, text, text, text, text, integer, boolean, text)',
        'public.admin_toggle_platform_bank(uuid, boolean, text)',
        -- 6 agency auth/session functions
        'public.create_agency_session(uuid, integer)',
        'public.verify_agency_session_token(text)',
        'public.revoke_agency_session(text)',
        'public.verify_agency_credentials(uuid, text, text)',
        'public.register_agency_by_phone(text, text, text, text, double precision, double precision, boolean)',
        'public.login_agency_by_phone(text, text)',
        -- 16 agency_* functions
        'public.agency_get_cars(uuid, text, text)',
        'public.agency_add_catalog_car(uuid, text, uuid, text, text, text, text, text, numeric, integer, integer, text, numeric, text)',
        'public.agency_update_car(uuid, text, uuid, numeric, text, numeric, text)',
        'public.agency_delete_car(uuid, text, uuid, text)',
        'public.agency_update_profile(uuid, text, text, text, text, double precision, double precision, text, text)',
        'public.agency_change_pin(uuid, text, text, text)',
        'public.agency_delete_account(uuid, text, text)',
        'public.agency_get_bookings(uuid, text, text)',
        'public.agency_respond_precheck(uuid, text, uuid, text, text, text)',
        'public.agency_confirm_booking(uuid, text, uuid, text, text)',
        'public.agency_reject_booking(uuid, text, uuid, text, text)',
        'public.agency_mark_ready_for_pickup(uuid, text, uuid, text)',
        'public.agency_report_customer_issue(uuid, text, uuid, text, text, text)',
        'public.agency_confirm_car_delivery(uuid, text, uuid, jsonb, text)',
        'public.agency_mark_rental_in_progress(uuid, text, uuid, text)',
        'public.agency_confirm_car_return(uuid, text, uuid, jsonb, boolean, text)',
        -- 9 internal/cron/metrics functions
        'public.log_audit_event(text, text, text, text, text, jsonb, text)',
        'public.recalculate_agency_trust_score(uuid)',
        'public.verify_admin_pin(text)',
        'public.is_admin_or_pin(text)',
        'public.transition_booking_status(uuid, text, text, text, text, text)',
        'public.settle_booking_internal(uuid, numeric, numeric)',
        'public.expire_stale_pending_bookings(integer)',
        'public.auto_complete_returned_bookings(integer)',
        'public.get_operational_metrics()',
        -- Server-routed customer & voucher RPCs (service_role only after 0021-0026)
        'public.create_booking(uuid, text, text, text, integer, timestamp with time zone, uuid, text, text, text, date, text, text)',
        'public.cancel_pending_booking(uuid, text)',
        'public.get_customer_booking_by_phone(text, text)',
        'public.get_customer_bookings_by_token(text)',
        'public.request_full_refund(uuid, text, text, text, text, text)',
        'public.submit_booking_review(uuid, text, text, integer, text)',
        'public.submit_booking_complaint(uuid, text, text, text, text, text)',
        'public.submit_payment_receipt_atomic(uuid, text, text, uuid, text, text, text, text, text, text)',
        'public.get_booking_voucher_for_customer_v1(text, text, text)',
        'public.agency_verify_booking_voucher_v1(uuid, text, text, uuid)'
    ];
    v_sig TEXT;
BEGIN
    FOREACH v_sig IN ARRAY v_service_only_sigs LOOP
        ASSERT NOT has_function_privilege('public', v_sig, 'execute'),
            format('T2.a Failed: PUBLIC must NOT execute %s', v_sig);
        ASSERT NOT has_function_privilege('anon', v_sig, 'execute'),
            format('T2.b Failed: anon must NOT execute %s', v_sig);
        ASSERT NOT has_function_privilege('authenticated', v_sig, 'execute'),
            format('T2.c Failed: authenticated must NOT execute %s', v_sig);
        ASSERT has_function_privilege('service_role', v_sig, 'execute'),
            format('T2.d Failed: service_role MUST execute %s', v_sig);
    END LOOP;
END $$;

-- ============================================================================
-- T3: Table & Column Privilege Matrix across ALL 15 tables
-- ============================================================================
DO $$
DECLARE
    v_all_tables TEXT[] := ARRAY[
        'cities', 'platform_admins', 'platform_banks', 'platform_settings',
        'agencies', 'agency_sessions', 'car_catalog', 'agency_cars',
        'bookings', 'booking_status_history', 'idempotency_keys', 'payouts',
        'agency_reviews', 'booking_complaints', 'audit_logs'
    ];
    v_anon_no_select TEXT[] := ARRAY[
        'platform_admins', 'agency_sessions', 'bookings', 'booking_status_history',
        'idempotency_keys', 'payouts', 'booking_complaints', 'audit_logs'
    ];
    v_t TEXT;
BEGIN
    -- Zero direct INSERT/UPDATE/DELETE for anon & authenticated on every table
    FOREACH v_t IN ARRAY v_all_tables LOOP
        ASSERT NOT has_table_privilege('anon', 'public.' || v_t, 'insert'),
            format('T3.1.a Failed: anon must NOT INSERT on %s', v_t);
        ASSERT NOT has_table_privilege('anon', 'public.' || v_t, 'update'),
            format('T3.1.b Failed: anon must NOT UPDATE on %s', v_t);
        ASSERT NOT has_table_privilege('anon', 'public.' || v_t, 'delete'),
            format('T3.1.c Failed: anon must NOT DELETE on %s', v_t);
        ASSERT NOT has_table_privilege('authenticated', 'public.' || v_t, 'insert'),
            format('T3.1.d Failed: authenticated must NOT INSERT on %s', v_t);
        ASSERT NOT has_table_privilege('authenticated', 'public.' || v_t, 'update'),
            format('T3.1.e Failed: authenticated must NOT UPDATE on %s', v_t);
        ASSERT NOT has_table_privilege('authenticated', 'public.' || v_t, 'delete'),
            format('T3.1.f Failed: authenticated must NOT DELETE on %s', v_t);
        ASSERT has_table_privilege('service_role', 'public.' || v_t, 'select, insert, update, delete'),
            format('T3.1.g Failed: service_role must have full privileges on %s', v_t);
    END LOOP;

    FOREACH v_t IN ARRAY v_anon_no_select LOOP
        ASSERT NOT has_table_privilege('anon', 'public.' || v_t, 'select'),
            format('T3.2 Failed: anon must NOT have SELECT on %s', v_t);
    END LOOP;

    -- Sensitive columns denied even after table-level & column-level grants
    ASSERT NOT has_column_privilege('authenticated', 'public.bookings', 'customer_refund_rib', 'select'),
        'T3.3.a Failed: authenticated must NOT select bookings.customer_refund_rib';
    ASSERT NOT has_column_privilege('authenticated', 'public.bookings', 'customer_access_token_hash', 'select'),
        'T3.3.b Failed: authenticated must NOT select bookings.customer_access_token_hash';
    ASSERT NOT has_column_privilege('authenticated', 'public.bookings', 'receipt_url', 'select'),
        'T3.3.c Failed: authenticated must NOT select private bookings.receipt_url';
    ASSERT NOT has_column_privilege('authenticated', 'public.payouts', 'recipient_rib', 'select'),
        'T3.3.d Failed: authenticated must NOT select payouts.recipient_rib';
    ASSERT NOT has_column_privilege('authenticated', 'public.platform_admins', 'pin_hash', 'select'),
        'T3.3.e Failed: authenticated must NOT select platform_admins.pin_hash';
    ASSERT NOT has_column_privilege('anon', 'public.agencies', 'commission_override', 'select'),
        'T3.3.f Failed: anon must NOT select agencies.commission_override';
    ASSERT NOT has_column_privilege('authenticated', 'public.agencies', 'commission_override', 'select'),
        'T3.3.g Failed: authenticated must NOT select agencies.commission_override';
    ASSERT NOT has_column_privilege('anon', 'public.agencies', 'warning_count', 'select'),
        'T3.3.h Failed: anon must NOT select agencies.warning_count';
    ASSERT NOT has_column_privilege('anon', 'public.agencies', 'strike_count', 'select'),
        'T3.3.i Failed: anon must NOT select agencies.strike_count';
    ASSERT NOT has_column_privilege('anon', 'public.agencies', 'owner_id', 'select'),
        'T3.3.j Failed: anon must NOT select agencies.owner_id';

    -- Safe columns used by MyBookingsView remain accessible to authenticated
    ASSERT has_column_privilege('authenticated', 'public.bookings', 'booking_code', 'select'),
        'T3.4.a Failed: authenticated requires SELECT on bookings.booking_code';
    ASSERT has_column_privilege('authenticated', 'public.bookings', 'customer_phone', 'select'),
        'T3.4.b Failed: authenticated requires SELECT on bookings.customer_phone';
    ASSERT has_column_privilege('authenticated', 'public.bookings', 'selected_bank_code', 'select'),
        'T3.4.c Failed: authenticated requires SELECT on bookings.selected_bank_code';
    ASSERT has_column_privilege('authenticated', 'public.bookings', 'created_at', 'select'),
        'T3.4.d Failed: authenticated requires SELECT on bookings.created_at';
END $$;

-- T3.5: Explicit information_schema.column_privileges audit (proves zero residual column grants)
DO $$
DECLARE
    v_unexpected_dml TEXT[];
    v_unexpected_cols TEXT[];
BEGIN
    SELECT array_agg(format('%s:%s.%s(%s)', grantee, table_name, column_name, privilege_type))
    INTO v_unexpected_dml
    FROM information_schema.column_privileges
    WHERE table_schema = 'public'
      AND grantee IN ('PUBLIC', 'anon', 'authenticated')
      AND privilege_type <> 'SELECT';

    ASSERT v_unexpected_dml IS NULL,
        format('T3.5.a Failed: Unexpected non-SELECT column privileges found: %s', array_to_string(v_unexpected_dml, ', '));

    SELECT array_agg(format('%s:%s.%s', grantee, table_name, column_name))
    INTO v_unexpected_cols
    FROM information_schema.column_privileges
    WHERE table_schema = 'public'
      AND grantee IN ('PUBLIC', 'anon', 'authenticated')
      AND privilege_type = 'SELECT'
      AND (
          grantee = 'PUBLIC'
          OR table_name IN ('agency_sessions', 'idempotency_keys')
          OR (grantee = 'anon' AND table_name IN ('platform_admins', 'bookings', 'booking_status_history', 'payouts', 'booking_complaints', 'audit_logs'))
          OR (table_name = 'platform_admins' AND column_name = 'pin_hash')
          OR (table_name = 'payouts' AND column_name = 'recipient_rib')
          OR (table_name = 'bookings' AND column_name IN ('customer_refund_rib', 'customer_access_token_hash', 'receipt_url'))
          OR (table_name = 'agencies' AND column_name IN (
              'pin_hash', 'bank_name', 'bank_account_holder', 'bank_rib',
              'commission_override', 'strike_count', 'last_strike_at',
              'warning_count', 'cancelled_by_agency_count'
          ))
          OR (grantee = 'anon' AND table_name = 'agencies' AND column_name IN (
              'owner_id', 'phone', 'whatsapp_phone', 'commercial_register'
          ))
      );

    ASSERT v_unexpected_cols IS NULL,
        format('T3.5.b Failed: Forbidden column_privileges remain after 0010: %s', array_to_string(v_unexpected_cols, ', '));
END $$;

-- ============================================================================
-- T4: search_path Audit for ALL SECURITY DEFINER functions in public
-- ============================================================================
DO $$
DECLARE
    v_missing_sp TEXT[];
    v_unsafe_pgtemp TEXT[];
BEGIN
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
        format('T4.a Failed: SECURITY DEFINER functions missing explicit search_path: %s', array_to_string(v_missing_sp, ', '));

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
        format('T4.b Failed: SECURITY DEFINER functions must not include pg_temp in search_path: %s', array_to_string(v_unsafe_pgtemp, ', '));
END $$;

-- ============================================================================
-- T5: Runtime Role Simulation (authenticated MyBookingsView + tenant isolation + anon)
-- ============================================================================
DO $$
DECLARE
    v_catalog_id UUID;
    v_agency_id UUID;
    v_car_id UUID;
    v_bank_id UUID;
    v_cust_a UUID := '11111111-1111-4111-8111-111111111111'::UUID;
    v_cust_b UUID := '22222222-2222-4222-8222-222222222222'::UUID;
    v_count INTEGER;
    v_joined_agency TEXT;
    v_joined_brand TEXT;
    v_is_adm BOOLEAN;
BEGIN
    INSERT INTO auth.users (id, email)
    VALUES (v_cust_a, 'cust-a-t5@karya.test'), (v_cust_b, 'cust-b-t5@karya.test')
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.cities (slug, name_ar, name_fr, latitude, longitude, is_active)
    VALUES ('t5-city', 'مدينة T5', 'T5 City', 33.5731, -7.5898, true)
    ON CONFLICT (slug) DO NOTHING;

    INSERT INTO public.platform_banks (code, short_name, display_name_ar, account_holder_name, rib, is_active)
    VALUES ('T5BANK', 'T5', 'بنك T5', 'Karya SARL', '000000000000000000000005', true)
    RETURNING id INTO v_bank_id;

    INSERT INTO public.car_catalog (brand, model, category, seats, default_fuel, default_transmission)
    VALUES ('T5Brand', 'T5Model', 'Économique', 5, 'diesel', 'manual')
    RETURNING id INTO v_catalog_id;

    INSERT INTO public.agencies (name, phone, city, verification_status)
    VALUES ('وكالة T5', '0661000095', 't5-city', 'verified')
    RETURNING id INTO v_agency_id;

    INSERT INTO public.agency_cars (agency_id, catalog_id, brand, model, daily_price, deposit_amount, city, status, primary_image_url)
    VALUES (v_agency_id, v_catalog_id, 'T5Brand', 'T5Model', 250, 0, 't5-city', 'available', 'https://example.com/t5-car.jpg')
    RETURNING id INTO v_car_id;

    INSERT INTO public.bookings (
        booking_code, agency_car_id, agency_id, customer_user_id,
        customer_name, customer_cin, customer_phone,
        days, daily_price, deposit_amount, delivery_at, return_at,
        total_amount, commission_rate, commission_amount, agency_payout_amount,
        platform_bank_id, status
    ) VALUES
    (
        'KRY-T5-A', v_car_id, v_agency_id, v_cust_a,
        'زبون أ', 'AA100001', '0661000001',
        3, 250, 0, NOW() + INTERVAL '10 days', NOW() + INTERVAL '13 days',
        750, 0.1000, 75, 675, v_bank_id, 'pending_payment'
    ),
    (
        'KRY-T5-B', v_car_id, v_agency_id, v_cust_b,
        'زبون ب', 'BB200002', '0661000002',
        3, 250, 0, NOW() + INTERVAL '20 days', NOW() + INTERVAL '23 days',
        750, 0.1000, 75, 675, v_bank_id, 'pending_payment'
    );

    -- Verify service_role can execute is_admin()
    EXECUTE 'SET LOCAL ROLE service_role';
    SELECT public.is_admin() INTO v_is_adm;
    ASSERT v_is_adm IS FALSE, 'T5.0 Failed: is_admin() must execute cleanly under service_role';
    EXECUTE 'RESET ROLE';

    -- Simulate authenticated Customer A
    PERFORM set_config('request.jwt.claims', json_build_object('sub', v_cust_a::TEXT, 'role', 'authenticated')::TEXT, true);
    EXECUTE 'SET LOCAL ROLE authenticated';

    SELECT public.is_admin() INTO v_is_adm;
    ASSERT v_is_adm IS FALSE, 'T5.0b Failed: is_admin() must execute cleanly under authenticated';

    -- Explicit safe column query matching all 24 MyBookingsView bookings columns + embedded agency/car joins
    -- succeeds & respects tenant isolation
    SELECT COUNT(*), MAX(q.agency_name), MAX(q.car_brand)
    INTO v_count, v_joined_agency, v_joined_brand
    FROM (
        SELECT
            b.id,
            b.booking_code,
            b.agency_id,
            b.agency_car_id,
            b.pickup_location,
            b.days,
            b.daily_price,
            b.deposit_amount,
            b.min_license_years_required,
            b.rental_terms_snapshot,
            b.total_amount,
            b.commission_amount,
            b.agency_payout_amount,
            b.delivery_at,
            b.status,
            b.customer_phone,
            b.selected_bank_code,
            b.agency_ack_status,
            b.dispute_flag,
            b.rejected_reason,
            b.refund_allowed_by_admin,
            b.delivery_checklist,
            b.return_checklist,
            b.created_at,
            a.name AS agency_name,
            c.brand AS car_brand,
            c.model AS car_model,
            c.primary_image_url AS car_image,
            c.city AS car_city
        FROM public.bookings b
        LEFT JOIN public.agencies a ON a.id = b.agency_id
        LEFT JOIN public.agency_cars c ON c.id = b.agency_car_id
        WHERE b.booking_code IN ('KRY-T5-A', 'KRY-T5-B')
    ) q;

    ASSERT v_count = 1 AND v_joined_agency = 'وكالة T5' AND v_joined_brand = 'T5Brand',
        format('T5.1 Failed: Authenticated Customer A expected 1 isolated booking with joined agency/car, got count=%s', v_count);

    -- Wildcard SELECT * must fail with insufficient_privilege (42501)
    BEGIN
        PERFORM * FROM public.bookings LIMIT 1;
        RAISE EXCEPTION 'T5.2 Expected insufficient_privilege on SELECT * FROM public.bookings';
    EXCEPTION
        WHEN insufficient_privilege THEN
            NULL;
    END;

    -- Excluded sensitive columns on bookings must fail with insufficient_privilege (42501)
    BEGIN
        PERFORM receipt_url FROM public.bookings LIMIT 1;
        RAISE EXCEPTION 'T5.2b Expected insufficient_privilege on bookings.receipt_url';
    EXCEPTION
        WHEN insufficient_privilege THEN
            NULL;
    END;

    BEGIN
        PERFORM customer_refund_rib FROM public.bookings LIMIT 1;
        RAISE EXCEPTION 'T5.2c Expected insufficient_privilege on bookings.customer_refund_rib';
    EXCEPTION
        WHEN insufficient_privilege THEN
            NULL;
    END;

    BEGIN
        PERFORM customer_access_token_hash FROM public.bookings LIMIT 1;
        RAISE EXCEPTION 'T5.2d Expected insufficient_privilege on bookings.customer_access_token_hash';
    EXCEPTION
        WHEN insufficient_privilege THEN
            NULL;
    END;

    -- Direct UPDATE on agencies must fail with insufficient_privilege
    BEGIN
        UPDATE public.agencies SET trust_score = 100 WHERE id = v_agency_id;
        RAISE EXCEPTION 'T5.3 Expected insufficient_privilege on direct UPDATE public.agencies';
    EXCEPTION
        WHEN insufficient_privilege THEN
            NULL;
    END;

    -- Direct SELECT of restricted agencies.commission_override must fail with insufficient_privilege
    BEGIN
        PERFORM commission_override FROM public.agencies LIMIT 1;
        RAISE EXCEPTION 'T5.3b Expected insufficient_privilege on agencies.commission_override';
    EXCEPTION
        WHEN insufficient_privilege THEN
            NULL;
    END;

    -- Direct execution of admin_* and agency_* RPCs by authenticated must fail with insufficient_privilege
    BEGIN
        PERFORM public.admin_get_dashboard_data(NULL);
        RAISE EXCEPTION 'T5.3c Expected insufficient_privilege on authenticated admin_get_dashboard_data';
    EXCEPTION
        WHEN insufficient_privilege THEN
            NULL;
    END;

    BEGIN
        PERFORM public.agency_get_cars(v_agency_id, NULL, NULL);
        RAISE EXCEPTION 'T5.3d Expected insufficient_privilege on authenticated agency_get_cars';
    EXCEPTION
        WHEN insufficient_privilege THEN
            NULL;
    END;

    EXECUTE 'RESET ROLE';

    -- Simulate anon read checks
    PERFORM set_config('request.jwt.claims', '', true);
    EXECUTE 'SET LOCAL ROLE anon';

    SELECT public.is_admin() INTO v_is_adm;
    ASSERT v_is_adm IS FALSE, 'T5.3e Failed: is_admin() must execute cleanly under anon';

    SELECT COUNT(*) INTO v_count FROM public.platform_banks WHERE id = v_bank_id AND is_active = true;
    ASSERT v_count = 1, 'T5.4 Failed: anon must be able to read active platform_banks';

    SELECT COUNT(*) INTO v_count FROM public.car_catalog WHERE id = v_catalog_id;
    ASSERT v_count = 1, 'T5.5 Failed: anon must be able to read car_catalog';

    BEGIN
        PERFORM id FROM public.bookings LIMIT 1;
        RAISE EXCEPTION 'T5.6 Expected insufficient_privilege for anon SELECT on public.bookings';
    EXCEPTION
        WHEN insufficient_privilege THEN
            NULL;
    END;

    BEGIN
        PERFORM commission_override FROM public.agencies LIMIT 1;
        RAISE EXCEPTION 'T5.7 Expected insufficient_privilege for anon SELECT on agencies.commission_override';
    EXCEPTION
        WHEN insufficient_privilege THEN
            NULL;
    END;

    EXECUTE 'RESET ROLE';
END $$;

-- ============================================================================
-- T6: Runtime anon Customer RPC Lifecycle (proves internal SECURITY DEFINER
--     calls to log_audit_event / transition_booking_status / trust recalculation
--     continue working after revoking direct EXECUTE from PUBLIC/anon)
-- ============================================================================
DO $$
DECLARE
    v_catalog_id UUID;
    v_agency_id UUID;
    v_car_id UUID;
    v_bank_id UUID;
    v_booking_id UUID;
    v_booking_code TEXT;
    v_receipt_result JSONB;
    v_replay_result JSONB;
    v_customer_token_hash TEXT;
    v_replay_blocked BOOLEAN := false;
    v_wrong_owner_blocked BOOLEAN := false;
    v_receipt_path TEXT;
    v_receipt_ok BOOLEAN;
    v_review_ok BOOLEAN;
    v_lookup_status TEXT;
    v_db_status TEXT;
BEGIN
    INSERT INTO public.platform_settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

    INSERT INTO public.cities (slug, name_ar, name_fr, latitude, longitude, is_active)
    VALUES ('t6-city', 'مدينة T6', 'T6 City', 33.5731, -7.5898, true)
    ON CONFLICT (slug) DO NOTHING;

    INSERT INTO public.platform_banks (code, short_name, display_name_ar, account_holder_name, rib, is_active)
    VALUES ('T6BANK', 'T6', 'بنك T6', 'Karya SARL', '000000000000000000000006', true)
    RETURNING id INTO v_bank_id;

    INSERT INTO public.car_catalog (brand, model, category, seats, default_fuel, default_transmission)
    VALUES ('T6Brand', 'T6Model', 'Économique', 5, 'diesel', 'manual')
    RETURNING id INTO v_catalog_id;

    INSERT INTO public.agencies (name, phone, city, verification_status)
    VALUES ('وكالة T6', '0661000096', 't6-city', 'verified')
    RETURNING id INTO v_agency_id;

    INSERT INTO public.agency_cars (agency_id, catalog_id, brand, model, daily_price, deposit_amount, city, status, primary_image_url)
    VALUES (v_agency_id, v_catalog_id, 'T6Brand', 'T6Model', 300, 0, 't6-city', 'available', 'https://example.com/t6-car.jpg')
    RETURNING id INTO v_car_id;

    -- Anon cannot directly execute server-routed create_booking after 0026
    PERFORM set_config('request.jwt.claims', '', true);
    EXECUTE 'SET LOCAL ROLE anon';

    BEGIN
        PERFORM public.create_booking(
            v_car_id,
            'زبون T6',
            'T6CIN99',
            '0661000099',
            3,
            NOW() + INTERVAL '14 days',
            v_bank_id,
            NULL,
            NULL,
            'T6-LIC-1',
            '2020-01-01'::DATE,
            'الدار البيضاء',
            't6-anon-denied'
        );
        RAISE EXCEPTION 'T6.0 Expected insufficient_privilege for anon create_booking';
    EXCEPTION
        WHEN insufficient_privilege THEN
            NULL;
    END;

    EXECUTE 'RESET ROLE';
    EXECUTE 'SET LOCAL ROLE service_role';

    SELECT c.booking_id, c.booking_code
    INTO v_booking_id, v_booking_code
    FROM public.create_booking(
        v_car_id,
        'زبون T6',
        'T6CIN99',
        '0661000099',
        3,
        NOW() + INTERVAL '14 days',
        v_bank_id,
        NULL,
        NULL,
        'T6-LIC-1',
        '2020-01-01'::DATE,
        'الدار البيضاء',
        't6-create-idem-1'
    ) c;

    ASSERT v_booking_id IS NOT NULL AND v_booking_code IS NOT NULL,
        'T6.1 Failed: service_role create_booking must succeed and invoke internal log_audit_event safely';

    EXECUTE 'RESET ROLE';

    SELECT customer_access_token_hash
      INTO v_customer_token_hash
      FROM public.bookings
     WHERE id = v_booking_id;

    v_receipt_path := 'receipts/' || v_booking_code || '/44444444-4444-4444-8444-444444444444.jpg';

    INSERT INTO storage.objects (bucket_id, name, metadata)
    VALUES ('payment-receipts', v_receipt_path, jsonb_build_object('size', 1024));

    SELECT public.submit_payment_receipt_atomic(
        v_booking_id,
        v_booking_code,
        v_customer_token_hash,
        v_bank_id,
        v_receipt_path,
        repeat('b', 64),
        repeat('a', 64),
        'T6-REF-1001',
        'زبون T6',
        'bank'
    ) INTO v_receipt_result;

    v_receipt_ok := (v_receipt_result ->> 'ok')::BOOLEAN;
    ASSERT v_receipt_ok IS TRUE,
        'T6.2 Failed: atomic service-side receipt submission must succeed';

    -- A retry with the same owner/key/payload returns the first committed result,
    -- even if the client obtained a new upload path after an ambiguous response.
    SELECT public.submit_payment_receipt_atomic(
        v_booking_id,
        v_booking_code,
        v_customer_token_hash,
        v_bank_id,
        'receipts/' || v_booking_code || '/55555555-5555-4555-8555-555555555555.jpg',
        repeat('b', 64),
        repeat('a', 64),
        'T6-REF-1001',
        'زبون T6',
        'bank'
    ) INTO v_replay_result;

    ASSERT v_replay_result ->> 'receiptUrl' = v_receipt_path,
        'T6.2.a Failed: idempotent replay must return the first committed receipt path';

    -- Ownership must be proven before any idempotency result can be disclosed.
    BEGIN
        PERFORM public.submit_payment_receipt_atomic(
            v_booking_id,
            v_booking_code,
            repeat('0', 64),
            v_bank_id,
            v_receipt_path,
            repeat('b', 64),
            repeat('a', 64),
            'T6-REF-1001',
            'زبون T6',
            'bank'
        );
    EXCEPTION WHEN insufficient_privilege THEN
        v_wrong_owner_blocked := true;
    END;
    ASSERT v_wrong_owner_blocked,
        'T6.2.b Failed: invalid customer token hash must block idempotency replay';

    -- A globally reused key with a different payload is a conflict.
    BEGIN
        PERFORM public.submit_payment_receipt_atomic(
            v_booking_id,
            v_booking_code,
            v_customer_token_hash,
            v_bank_id,
            v_receipt_path,
            repeat('b', 64),
            repeat('c', 64),
            'T6-REF-1001',
            'زبون T6',
            'bank'
        );
    EXCEPTION WHEN unique_violation THEN
        v_replay_blocked := true;
    END;
    ASSERT v_replay_blocked,
        'T6.2.c Failed: idempotency key must be bound to the original request hash';

    EXECUTE 'SET LOCAL ROLE service_role';
    SELECT g.status
      INTO v_lookup_status
      FROM public.get_customer_booking_by_phone(v_booking_code, '0661000099') g;

    ASSERT v_lookup_status = 'payment_uploaded',
        format('T6.2b Failed: expected payment_uploaded via get_customer_booking_by_phone, got %s', v_lookup_status);

    EXECUTE 'RESET ROLE';

    SELECT status INTO v_db_status FROM public.bookings WHERE id = v_booking_id;
    ASSERT v_db_status = 'payment_uploaded',
        format('T6.2c Failed: expected payment_uploaded in bookings table, got %s', v_db_status);

    -- Complete booking via service/superuser to test service_role submit_booking_review -> recalculate_agency_trust_score
    PERFORM set_config('karya.allow_internal_booking_mutation', 'on', true);
    UPDATE public.bookings SET status = 'payment_verified' WHERE id = v_booking_id;
    UPDATE public.bookings SET status = 'car_delivered' WHERE id = v_booking_id;
    UPDATE public.bookings SET status = 'completed' WHERE id = v_booking_id;
    PERFORM set_config('karya.allow_internal_booking_mutation', 'off', true);

    EXECUTE 'SET LOCAL ROLE service_role';
    SELECT public.submit_booking_review(
        v_booking_id,
        v_booking_code,
        '0661000099',
        5,
        'تجربة ممتازة'
    ) INTO v_review_ok;
    EXECUTE 'RESET ROLE';

    ASSERT v_review_ok IS TRUE,
        'T6.3 Failed: service_role submit_booking_review must succeed and invoke recalculate_agency_trust_score internally';
END $$;

ROLLBACK;
