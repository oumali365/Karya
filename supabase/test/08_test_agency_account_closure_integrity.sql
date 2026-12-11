-- ============================================================================
-- Karya SQL Test Suite: 08_test_agency_account_closure_integrity.sql
-- Stage 1.7: unresolved disputes and complaints must block agency deletion.
-- ============================================================================
BEGIN;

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

ROLLBACK;
