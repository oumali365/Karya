-- ============================================================================
-- Karya SQL Test Suite: 12_test_transfer_data_required.sql
-- Server-side required transfer reference and sender name validation
-- ============================================================================
BEGIN;

DO $$
DECLARE
    v_definition TEXT;
    v_reference_rejected BOOLEAN := false;
    v_sender_rejected BOOLEAN := false;
BEGIN
    SELECT pg_get_functiondef(
        'public.submit_payment_receipt(uuid,text,uuid,text,text,text,text,text)'::regprocedure
    ) INTO v_definition;

    ASSERT position('v_clean_ref IS NULL' IN v_definition) > 0,
        'Test 1.1 Failed: submit_payment_receipt must reject an empty normalized transfer reference';
    ASSERT position('v_clean_sender IS NULL' IN v_definition) > 0,
        'Test 1.2 Failed: submit_payment_receipt must reject an empty normalized sender name';
    ASSERT position('idempotency_keys' IN v_definition) > 0,
        'Test 1.3 Failed: submit_payment_receipt must retain its idempotency handling';

    BEGIN
        PERFORM public.submit_payment_receipt(
            gen_random_uuid(),
            'KRY-TRANSFER-REQUIRED',
            gen_random_uuid(),
            'receipts/KRY-TRANSFER-REQUIRED/test.png',
            NULL,
            '   ',
            'Test Sender',
            'bank'
        );
    EXCEPTION WHEN OTHERS THEN
        v_reference_rejected := position('مرجع التحويل البنكي حقل إلزامي' IN SQLERRM) > 0;
    END;
    ASSERT v_reference_rejected,
        'Test 2 Failed: whitespace-only transfer reference must be rejected before booking lookup';

    BEGIN
        PERFORM public.submit_payment_receipt(
            gen_random_uuid(),
            'KRY-TRANSFER-REQUIRED',
            gen_random_uuid(),
            'receipts/KRY-TRANSFER-REQUIRED/test.png',
            NULL,
            'REF-REQUIRED-001',
            '   ',
            'bank'
        );
    EXCEPTION WHEN OTHERS THEN
        v_sender_rejected := position('اسم صاحب الحساب أو المرسل حقل إلزامي' IN SQLERRM) > 0;
    END;
    ASSERT v_sender_rejected,
        'Test 3 Failed: whitespace-only sender name must be rejected before bank or booking lookup';

    ASSERT NOT has_function_privilege(
        'anon',
        'public.submit_payment_receipt(uuid,text,uuid,text,text,text,text,text)',
        'execute'
    ), 'Test 4 Failed: legacy submit_payment_receipt must not remain executable by anon';
    ASSERT NOT has_function_privilege(
        'service_role',
        'public.submit_payment_receipt(uuid,text,uuid,text,text,text,text,text)',
        'execute'
    ), 'Test 4.a Failed: legacy submit_payment_receipt must not remain executable by service_role';
    ASSERT NOT has_function_privilege(
        'anon',
        'public.submit_payment_receipt_atomic(uuid,text,text,uuid,text,text,text,text,text,text)',
        'execute'
    ), 'Test 4.b Failed: atomic receipt RPC must not be executable by anon';
    ASSERT has_function_privilege(
        'service_role',
        'public.submit_payment_receipt_atomic(uuid,text,text,uuid,text,text,text,text,text,text)',
        'execute'
    ), 'Test 4.c Failed: atomic receipt RPC must be executable by service_role';
END $$;

ROLLBACK;
