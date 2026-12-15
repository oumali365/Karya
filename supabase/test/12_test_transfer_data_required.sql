-- ============================================================================
-- Karya SQL Test Suite: 12_test_transfer_data_required.sql
-- Verifies legacy submit_payment_receipt removal (0026) and server-side
-- required transfer reference & sender name validation in atomic RPC (0021).
-- ============================================================================
BEGIN;

DO $$
DECLARE
    v_definition TEXT;
    v_reference_rejected BOOLEAN := false;
    v_sender_rejected BOOLEAN := false;
BEGIN
    ASSERT to_regprocedure('public.submit_payment_receipt(uuid,text,uuid,text,text)') IS NULL,
        'Test 1.0 Failed: legacy 5-arg submit_payment_receipt must be dropped';
    ASSERT to_regprocedure('public.submit_payment_receipt(uuid,text,uuid,text,text,text,text,text)') IS NULL,
        'Test 1.0b Failed: legacy 8-arg submit_payment_receipt must be dropped';

    SELECT pg_get_functiondef(
        'public.submit_payment_receipt_atomic(uuid,text,text,uuid,text,text,text,text,text,text)'::regprocedure
    ) INTO v_definition;

    ASSERT position('v_clean_ref = ''''' IN v_definition) > 0,
        'Test 1.1 Failed: submit_payment_receipt_atomic must reject an empty normalized transfer reference';
    ASSERT position('v_clean_sender = ''''' IN v_definition) > 0,
        'Test 1.2 Failed: submit_payment_receipt_atomic must reject an empty normalized sender name';
    ASSERT position('booking_receipt_submissions' IN v_definition) > 0,
        'Test 1.3 Failed: submit_payment_receipt_atomic must use atomic submission ledger';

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
        'Test 2 Failed: whitespace-only transfer reference must be rejected before booking lookup';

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
        'Test 3 Failed: whitespace-only sender name must be rejected before bank or booking lookup';

    ASSERT NOT has_function_privilege(
        'anon',
        'public.submit_payment_receipt_atomic(uuid,text,text,uuid,text,text,text,text,text,text)',
        'execute'
    ), 'Test 4 Failed: atomic receipt RPC must not be executable by anon';
    ASSERT NOT has_function_privilege(
        'authenticated',
        'public.submit_payment_receipt_atomic(uuid,text,text,uuid,text,text,text,text,text,text)',
        'execute'
    ), 'Test 4.a Failed: atomic receipt RPC must not be executable by authenticated';
    ASSERT has_function_privilege(
        'service_role',
        'public.submit_payment_receipt_atomic(uuid,text,text,uuid,text,text,text,text,text,text)',
        'execute'
    ), 'Test 4.b Failed: atomic receipt RPC must be executable by service_role';
END $$;

ROLLBACK;
