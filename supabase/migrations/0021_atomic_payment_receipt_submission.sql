-- ============================================================================
-- Karya Migration 0021: Atomic, ownership-bound payment receipt submission
-- Replaces the process-local lease + legacy RPC with one PostgreSQL transaction.
-- No financial calculations or create_booking behavior are changed.
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.booking_receipt_submissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    idempotency_key TEXT NOT NULL UNIQUE,
    booking_id UUID NOT NULL REFERENCES public.bookings(id) ON DELETE RESTRICT,
    request_hash TEXT NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
    status TEXT NOT NULL DEFAULT 'processing'
        CHECK (status IN ('processing', 'succeeded')),
    response_json JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    completed_at TIMESTAMPTZ,
    CONSTRAINT booking_receipt_submissions_completion_check
        CHECK (
            (status = 'processing' AND response_json IS NULL AND completed_at IS NULL)
            OR
            (status = 'succeeded' AND response_json IS NOT NULL AND completed_at IS NOT NULL)
        )
);

CREATE INDEX IF NOT EXISTS idx_booking_receipt_submissions_booking
    ON public.booking_receipt_submissions (booking_id, created_at DESC);

ALTER TABLE public.booking_receipt_submissions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.booking_receipt_submissions FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.submit_payment_receipt_atomic(
    p_booking_id UUID,
    p_booking_code TEXT,
    p_customer_access_token_hash TEXT,
    p_platform_bank_id UUID,
    p_receipt_url TEXT,
    p_idempotency_key TEXT,
    p_request_hash TEXT,
    p_transfer_reference TEXT,
    p_sender_account_name TEXT,
    p_transfer_channel_type TEXT DEFAULT 'bank'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
SET lock_timeout = '2s'
SET statement_timeout = '8s'
AS $function$
DECLARE
    v_booking public.bookings;
    v_bank public.platform_banks;
    v_existing public.booking_receipt_submissions;
    v_submission_id UUID;
    v_clean_code TEXT := upper(trim(coalesce(p_booking_code, '')));
    v_clean_path TEXT := trim(coalesce(p_receipt_url, ''));
    v_clean_idem TEXT := lower(trim(coalesce(p_idempotency_key, '')));
    v_clean_hash TEXT := lower(trim(coalesce(p_request_hash, '')));
    v_clean_token_hash TEXT := lower(trim(coalesce(p_customer_access_token_hash, '')));
    v_clean_ref TEXT := trim(coalesce(p_transfer_reference, ''));
    v_clean_sender TEXT := trim(coalesce(p_sender_account_name, ''));
    v_clean_channel TEXT := trim(coalesce(p_transfer_channel_type, ''));
    v_response JSONB;
    v_object_size NUMERIC;
BEGIN
    -- Validate syntax before touching persistent state.
    IF p_booking_id IS NULL
       OR v_clean_code !~ '^KRY-[A-Z0-9]{4,12}$'
       OR v_clean_idem !~ '^[0-9a-f]{64}$'
       OR v_clean_hash !~ '^[0-9a-f]{64}$'
       OR v_clean_token_hash !~ '^[0-9a-f]{64}$'
       OR p_platform_bank_id IS NULL
       OR v_clean_ref = '' OR length(v_clean_ref) > 120
       OR v_clean_sender = '' OR length(v_clean_sender) > 120
       OR v_clean_channel NOT IN ('bank', 'payment_agency', 'virement_instantane')
       OR v_clean_path !~ (
          '^receipts/' || v_clean_code ||
          '/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\.(jpg|png|pdf)$'
       )
    THEN
        RAISE EXCEPTION 'بيانات إرسال وصل الدفع غير صالحة.';
    END IF;

    -- Global lock order starts with the booking. Ownership is checked before
    -- reading or disclosing any idempotency result.
    SELECT b.*
      INTO v_booking
      FROM public.bookings AS b
     WHERE b.id = p_booking_id
     FOR UPDATE;

    IF NOT FOUND
       OR upper(trim(v_booking.booking_code)) <> v_clean_code
       OR v_booking.customer_access_token_hash IS NULL
       OR v_booking.customer_access_token_hash <> v_clean_token_hash
    THEN
        RAISE EXCEPTION 'تعذر التحقق من ملكية الحجز أو أن الحجز غير متاح.'
            USING ERRCODE = '42501';
    END IF;

    -- Replay is allowed only after ownership proof and exact payload binding.
    SELECT s.*
      INTO v_existing
      FROM public.booking_receipt_submissions AS s
     WHERE s.idempotency_key = v_clean_idem
     FOR UPDATE;

    IF FOUND THEN
        IF v_existing.booking_id <> p_booking_id
           OR v_existing.request_hash <> v_clean_hash
        THEN
            RAISE EXCEPTION 'مفتاح الإرسال مستخدم بالفعل لطلب مختلف.'
                USING ERRCODE = '23505';
        END IF;

        IF v_existing.status = 'succeeded' THEN
            RETURN v_existing.response_json;
        END IF;

        -- A processing row cannot normally survive a transaction boundary.
        -- Treat any such row as uncertain; never steal or replay it blindly.
        RAISE EXCEPTION 'طلب تسجيل وصل الدفع قيد المعالجة أو يحتاج إلى مراجعة.'
            USING ERRCODE = '55P03';
    END IF;

    IF v_booking.status <> 'pending_payment' THEN
        RAISE EXCEPTION 'لا يمكن تسجيل وصل الدفع في حالة الحجز الحالية.'
            USING ERRCODE = '23514';
    END IF;

    IF v_booking.expires_at IS NOT NULL
       AND v_booking.expires_at <= clock_timestamp()
    THEN
        RAISE EXCEPTION 'انتهت مهلة إرفاق وصل الدفع لهذا الحجز.'
            USING ERRCODE = '23514';
    END IF;

    SELECT pb.*
      INTO v_bank
      FROM public.platform_banks AS pb
     WHERE pb.id = p_platform_bank_id
       AND pb.is_active = true;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'البنك أو قناة الأداء المختارة غير متاحة.'
            USING ERRCODE = '23514';
    END IF;

    -- Verify the exact object in the private receipt bucket; a client-supplied
    -- path or upload metadata alone is not proof that the object exists.
    SELECT (o.metadata ->> 'size')::NUMERIC
      INTO v_object_size
      FROM storage.objects AS o
     WHERE o.bucket_id = 'payment-receipts'
       AND o.name = v_clean_path;

    IF NOT FOUND OR v_object_size IS NULL OR v_object_size <= 0 OR v_object_size > 5242880 THEN
        RAISE EXCEPTION 'ملف إثبات الدفع غير موجود أو حجمه غير صالح.'
            USING ERRCODE = '23514';
    END IF;

    -- Insert under a globally unique key. A concurrent insert of the same key
    -- waits for the winner; after conflict we read and compare the committed row.
    INSERT INTO public.booking_receipt_submissions (
        idempotency_key, booking_id, request_hash, status
    )
    VALUES (v_clean_idem, p_booking_id, v_clean_hash, 'processing')
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING id INTO v_submission_id;

    IF v_submission_id IS NULL THEN
        SELECT s.*
          INTO v_existing
          FROM public.booking_receipt_submissions AS s
         WHERE s.idempotency_key = v_clean_idem
         FOR UPDATE;

        IF NOT FOUND
           OR v_existing.booking_id <> p_booking_id
           OR v_existing.request_hash <> v_clean_hash
        THEN
            RAISE EXCEPTION 'مفتاح الإرسال مستخدم بالفعل لطلب مختلف.'
                USING ERRCODE = '23505';
        END IF;

        IF v_existing.status = 'succeeded' THEN
            RETURN v_existing.response_json;
        END IF;

        RAISE EXCEPTION 'طلب تسجيل وصل الدفع قيد المعالجة أو يحتاج إلى مراجعة.'
            USING ERRCODE = '55P03';
    END IF;

    PERFORM pg_catalog.set_config('karya.allow_internal_booking_mutation', 'on', true);

    BEGIN
        UPDATE public.bookings
           SET platform_bank_id = v_bank.id,
               selected_bank_code = v_bank.code,
               receipt_url = v_clean_path,
               receipt_uploaded_at = clock_timestamp(),
               transfer_reference = v_clean_ref,
               sender_account_name = v_clean_sender,
               transfer_channel_type = v_clean_channel,
               payment_rejection_reason = NULL,
               expires_at = NULL,
               updated_at = clock_timestamp()
         WHERE id = p_booking_id;
    EXCEPTION
        WHEN unique_violation THEN
            PERFORM pg_catalog.set_config('karya.allow_internal_booking_mutation', 'off', true);
            RAISE EXCEPTION 'مرجع التحويل البنكي هذا مستخدم بالفعل في حجز آخر لنفس البنك.'
                USING ERRCODE = '23505';
    END;

    PERFORM pg_catalog.set_config('karya.allow_internal_booking_mutation', 'off', true);

    -- Existing lifecycle engine remains the single authority for status history,
    -- audit logging and the pending_payment -> payment_uploaded transition.
    PERFORM public.transition_booking_status(
        p_booking_id,
        'payment_uploaded',
        'customer',
        v_booking.customer_phone,
        'إرفاق وصل التحويل البنكي ومرجع الأداء الإلزامي لتأكيد الحجز'
    );

    v_response := pg_catalog.jsonb_build_object(
        'ok', true,
        'bookingId', p_booking_id,
        'bookingCode', v_clean_code,
        'status', 'payment_uploaded',
        'receiptUrl', v_clean_path
    );

    UPDATE public.booking_receipt_submissions
       SET status = 'succeeded',
           response_json = v_response,
           completed_at = clock_timestamp()
     WHERE id = v_submission_id;

    RETURN v_response;
END;
$function$;

-- The old public RPC is no longer an alternate write path.
REVOKE EXECUTE ON FUNCTION public.submit_payment_receipt(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT)
    FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.submit_payment_receipt_atomic(
    UUID, TEXT, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_payment_receipt_atomic(
    UUID, TEXT, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT
) TO service_role;

COMMIT;
