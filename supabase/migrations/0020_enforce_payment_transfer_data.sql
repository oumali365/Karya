-- ============================================================================
-- MIGRATION 0020: Enforce Server-Side Transfer Data Validation for submit_payment_receipt
-- ============================================================================
-- Reference: 01_ENGINEERING_GOLDEN_RULES.md (Rule 1 & 2) & 07_FINANCIAL_POLICY.md
-- Description: Enforces non-empty p_transfer_reference and p_sender_account_name after TRIM.
--              The existing unique index separately normalizes transfer references with UPPER(TRIM).
-- ============================================================================

BEGIN;

CREATE OR REPLACE FUNCTION public.submit_payment_receipt(
    p_booking_id UUID,
    p_booking_code TEXT,
    p_platform_bank_id UUID,
    p_receipt_url TEXT,
    p_idempotency_key TEXT DEFAULT NULL,
    p_transfer_reference TEXT DEFAULT NULL,
    p_sender_account_name TEXT DEFAULT NULL,
    p_transfer_channel_type TEXT DEFAULT 'bank'
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_bank RECORD;
    v_booking public.bookings;
    v_clean_path TEXT := TRIM(COALESCE(p_receipt_url, ''));
    v_clean_code TEXT := UPPER(TRIM(COALESCE(p_booking_code, '')));
    v_clean_idem TEXT := NULLIF(TRIM(COALESCE(p_idempotency_key, '')), '');
    v_clean_ref TEXT := NULLIF(TRIM(COALESCE(p_transfer_reference, '')), '');
    v_clean_sender TEXT := NULLIF(TRIM(COALESCE(p_sender_account_name, '')), '');
    v_clean_channel TEXT := COALESCE(NULLIF(TRIM(COALESCE(p_transfer_channel_type, '')), ''), 'bank');
BEGIN
    IF v_clean_path = '' OR v_clean_path LIKE '..%' OR v_clean_path NOT LIKE ('receipts/' || v_clean_code || '%') THEN
        RAISE EXCEPTION 'مسار وصل التحويل البنكي غير صالح أو لا يطابق رمز الحجز.';
    END IF;

    -- Enforce mandatory transfer reference and sender account name per financial policy
    IF v_clean_ref IS NULL THEN
        RAISE EXCEPTION 'مرجع التحويل البنكي حقل إلزامي لا يمكن تركه فارغاً.';
    END IF;

    IF v_clean_sender IS NULL THEN
        RAISE EXCEPTION 'اسم صاحب الحساب أو المرسل حقل إلزامي لا يمكن تركه فارغاً.';
    END IF;

    IF v_clean_idem IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.idempotency_keys
        WHERE scope = 'submit_payment_receipt' AND idempotency_key = v_clean_idem AND expires_at > NOW()
    ) THEN
        RETURN true;
    END IF;

    SELECT * INTO v_bank
    FROM public.platform_banks
    WHERE id = p_platform_bank_id AND is_active = true;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'البنك أو قناة الأداء المختارة غير متاحة';
    END IF;

    SELECT * INTO v_booking
    FROM public.bookings
    WHERE id = p_booking_id
      AND UPPER(TRIM(booking_code)) = v_clean_code
      AND status IN ('pending_payment', 'payment_uploaded', 'rejected')
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'الحجز غير موجود أو لا يمكن تعديل وصل الدفع في هذه المرحلة';
    END IF;

    PERFORM pg_catalog.set_config('karya.allow_internal_booking_mutation', 'on', true);

    BEGIN
        UPDATE public.bookings
        SET
            platform_bank_id = v_bank.id,
            selected_bank_code = v_bank.code,
            receipt_url = v_clean_path,
            receipt_uploaded_at = NOW(),
            transfer_reference = v_clean_ref,
            sender_account_name = v_clean_sender,
            transfer_channel_type = v_clean_channel,
            payment_rejection_reason = NULL,
            expires_at = NULL,
            updated_at = NOW()
        WHERE id = p_booking_id;
    EXCEPTION
        WHEN unique_violation THEN
            PERFORM pg_catalog.set_config('karya.allow_internal_booking_mutation', 'off', true);
            RAISE EXCEPTION 'مرجع التحويل البنكي هذا مستخدم بالفعل في حجز آخر لنفس البنك.';
    END;

    PERFORM pg_catalog.set_config('karya.allow_internal_booking_mutation', 'off', true);

    IF v_booking.status IN ('pending_payment', 'rejected') THEN
        PERFORM public.transition_booking_status(
            p_booking_id,
            'payment_uploaded',
            'customer',
            v_booking.customer_phone,
            'إرفاق وصل التحويل البنكي ومرجع الأداء الإلزامي لتأكيد الحجز'
        );
    END IF;

    IF v_clean_idem IS NOT NULL THEN
        INSERT INTO public.idempotency_keys (scope, idempotency_key, response_json)
        VALUES ('submit_payment_receipt', v_clean_idem, jsonb_build_object('ok', true))
        ON CONFLICT (scope, idempotency_key) DO NOTHING;
    END IF;

    RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.submit_payment_receipt(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT)
    FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_payment_receipt(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT)
    TO service_role;

COMMIT;
