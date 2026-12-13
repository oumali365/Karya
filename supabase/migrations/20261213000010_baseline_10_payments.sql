-- ============================================================================
-- Karya Migration 0018: Partner Deposit Policy (0–3000 MAD)
-- Allows each partner to choose any deposit amount from 0 to 3000 MAD.
-- Historical booking snapshots are intentionally preserved.
-- ============================================================================
BEGIN;

-- Keep legacy settings columns for compatibility with existing clients.
-- deposit_options represents suggested presets only, not an exhaustive list.
UPDATE public.platform_settings
SET
    deposit_options = '[0, 1000, 2000, 3000]'::JSONB,
    max_deposit_amount = LEAST(3000, COALESCE(max_deposit_amount, 3000)),
    allow_zero_deposit = true,
    updated_at = NOW()
WHERE id = 1;

-- A new car must explicitly receive a partner-selected deposit.
-- Do not silently assign a deposit amount through a database default.
ALTER TABLE public.agency_cars
    ALTER COLUMN deposit_amount DROP DEFAULT;

CREATE OR REPLACE FUNCTION public.enforce_car_deposit_policy()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_max_deposit NUMERIC(10,2);
BEGIN
    SELECT LEAST(3000, COALESCE(max_deposit_amount, 3000))
    INTO v_max_deposit
    FROM public.platform_settings
    WHERE id = 1;
    v_max_deposit := COALESCE(v_max_deposit, 3000);

    IF NEW.deposit_amount IS NULL
       OR NEW.deposit_amount < 0
       OR NEW.deposit_amount > v_max_deposit THEN
        RAISE EXCEPTION
            'قيمة الضمانة المالية يجب أن تكون بين 0 و% درهم، ويختار الشريك المبلغ حسب الخدمة.',
            v_max_deposit
            USING ERRCODE = 'check_violation';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_car_deposit_policy ON public.agency_cars;
CREATE TRIGGER trg_enforce_car_deposit_policy
    BEFORE INSERT OR UPDATE OF deposit_amount ON public.agency_cars
    FOR EACH ROW
    EXECUTE FUNCTION public.enforce_car_deposit_policy();

COMMENT ON FUNCTION public.enforce_car_deposit_policy() IS
'Enforces any partner-selected amount from 0 through the configured maximum, capped at 3000 MAD.';

COMMENT ON COLUMN public.agency_cars.deposit_amount IS
'Partner-selected service deposit in MAD; new or changed values must be between 0 and the configured maximum (capped at 3000).';


-- Enforce the partner-selected deposit on every newly created booking.
-- The value is copied from the car record so clients cannot submit a different
-- deposit snapshot. Historical bookings remain untouched.
CREATE OR REPLACE FUNCTION public.enforce_booking_deposit_policy()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_car_deposit NUMERIC(10,2);
    v_max_deposit NUMERIC(10,2);
BEGIN
    SELECT LEAST(3000, COALESCE(max_deposit_amount, 3000))
    INTO v_max_deposit
    FROM public.platform_settings
    WHERE id = 1;
    v_max_deposit := COALESCE(v_max_deposit, 3000);

    IF NEW.agency_car_id IS NOT NULL THEN
        SELECT deposit_amount
        INTO v_car_deposit
        FROM public.agency_cars
        WHERE id = NEW.agency_car_id
        FOR SHARE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'السيارة المرتبطة بالحجز غير موجودة.'
                USING ERRCODE = 'foreign_key_violation';
        END IF;

        IF v_car_deposit IS NULL OR v_car_deposit < 0 OR v_car_deposit > v_max_deposit THEN
            RAISE EXCEPTION
                'لا يمكن إنشاء حجز لهذه السيارة قبل تحديد ضمانة بين 0 و% درهم.',
                v_max_deposit
                USING ERRCODE = 'check_violation';
        END IF;

        NEW.deposit_amount := v_car_deposit;
    ELSIF NEW.deposit_amount IS NULL
       OR NEW.deposit_amount < 0
       OR NEW.deposit_amount > v_max_deposit THEN
        RAISE EXCEPTION
            'ضمانة الحجز يجب أن تكون بين 0 و% درهم.',
            v_max_deposit
            USING ERRCODE = 'check_violation';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_booking_deposit_policy ON public.bookings;
CREATE TRIGGER trg_enforce_booking_deposit_policy
    BEFORE INSERT ON public.bookings
    FOR EACH ROW
    EXECUTE FUNCTION public.enforce_booking_deposit_policy();

COMMENT ON FUNCTION public.enforce_booking_deposit_policy() IS
'Validates new booking deposits against the linked car deposit and snapshots the authoritative partner-selected value. Historical booking rows are not rewritten.';

-- Intentionally do not rewrite historical bookings or legacy car rows.
-- Existing legacy car rows remain unchanged; this migration only validates
-- newly inserted cars, changed deposit values, and newly created bookings.


-- Update the already-deployed RPC default as well as the source migration.
-- Omitted deposit values must reach the explicit NULL validation, never default to zero.
CREATE OR REPLACE FUNCTION public.agency_add_catalog_car(
    p_agency_id UUID,
    p_pin TEXT DEFAULT NULL,
    p_catalog_id UUID DEFAULT NULL,
    p_brand TEXT DEFAULT NULL,
    p_model TEXT DEFAULT NULL,
    p_image_url TEXT DEFAULT NULL,
    p_fuel_type TEXT DEFAULT 'diesel',
    p_transmission TEXT DEFAULT 'manual',
    p_daily_price NUMERIC DEFAULT NULL,
    p_model_year INTEGER DEFAULT 2025,
    p_seats INTEGER DEFAULT 5,
    p_color TEXT DEFAULT NULL,
    p_deposit_amount NUMERIC DEFAULT NULL,
    p_session_token TEXT DEFAULT NULL
)
RETURNS public.agency_cars
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_agency public.agencies;
    v_catalog public.car_catalog;
    v_settings public.platform_settings;
    v_brand TEXT;
    v_model TEXT;
    v_img TEXT;
    v_gallery TEXT[];
    v_fuel TEXT;
    v_transmission TEXT;
    v_daily_price NUMERIC(10,2);
    v_deposit NUMERIC(10,2);
    v_max_deposit NUMERIC(10,2) := 3000;
    v_max_year INTEGER := EXTRACT(YEAR FROM NOW())::INTEGER + 2;
    v_seats INTEGER;
    v_color TEXT;
    v_inserted public.agency_cars;
BEGIN
    -- 1. Authenticate agency session / credentials and enforce standing
    v_agency := public.verify_agency_credentials(p_agency_id, p_pin, p_session_token);

    IF v_agency.restriction_level = 'suspended' OR v_agency.verification_status = 'suspended' THEN
        RAISE EXCEPTION 'حساب الوكالة موقوف حالياً ولا يمكن إضافة سيارات جديدة.';
    END IF;

    -- 2. Enforce mandatory catalog_id & verify existence in public.car_catalog
    IF p_catalog_id IS NULL THEN
        RAISE EXCEPTION 'معرف الموديل في الكتالوج المركزي (catalog_id) إلزامي ولا يمكن تركه فارغاً.';
    END IF;

    SELECT * INTO v_catalog
    FROM public.car_catalog
    WHERE id = p_catalog_id;

    IF NOT FOUND
       OR NULLIF(TRIM(COALESCE(v_catalog.brand, '')), '') IS NULL
       OR NULLIF(TRIM(COALESCE(v_catalog.model, '')), '') IS NULL THEN
        RAISE EXCEPTION 'الموديل المختار غير موجود في الكتالوج المركزي للمنصة أو غير صالح.';
    END IF;

    -- 3. Derive identity and authoritative catalog image strictly from car_catalog
    --    (Never substitute client-provided brand, model, or image_url).
    v_brand := TRIM(v_catalog.brand);
    v_model := TRIM(v_catalog.model);
    v_img := COALESCE(NULLIF(TRIM(COALESCE(v_catalog.image_url, '')), ''), '');
    v_gallery := CASE WHEN v_img <> '' THEN ARRAY[v_img] ELSE '{}'::TEXT[] END;

    -- 4. Validate agency-configurable commercial and specification fields
    IF p_daily_price IS NULL OR p_daily_price = 'NaN'::NUMERIC OR p_daily_price <= 0 OR p_daily_price > 100000 THEN
        RAISE EXCEPTION 'يرجى إدخال سعر يومي صالح أكبر من 0 درهم (وبحد أقصى 100000 درهم).';
    END IF;
    v_daily_price := ROUND(p_daily_price, 2);
    IF v_daily_price <= 0 THEN
        RAISE EXCEPTION 'يرجى إدخال سعر يومي صالح أكبر من 0 درهم.';
    END IF;

    IF p_deposit_amount IS NULL OR p_deposit_amount = 'NaN'::NUMERIC OR p_deposit_amount < 0 THEN
        RAISE EXCEPTION 'قيمة الضمانة المالية غير صالحة ولا يمكن أن تكون سالبة أو فارغة.';
    END IF;
    v_deposit := ROUND(p_deposit_amount, 2);

    SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
    IF FOUND THEN
        v_max_deposit := LEAST(3000, COALESCE(v_settings.max_deposit_amount, 3000));
    END IF;

    IF v_deposit > v_max_deposit THEN
        RAISE EXCEPTION 'الحد الأقصى للضمانة المالية المعتمدة هو % درهم.', v_max_deposit;
    END IF;

    IF p_model_year IS NULL OR p_model_year < 2015 OR p_model_year > v_max_year THEN
        RAISE EXCEPTION 'سنة الصنع يجب أن تكون بين 2015 و %.', v_max_year;
    END IF;

    v_fuel := LOWER(TRIM(COALESCE(p_fuel_type, '')));
    IF v_fuel NOT IN ('diesel', 'essence', 'hybrid', 'electric') THEN
        RAISE EXCEPTION 'نوع الوقود المختار غير مدعوم.';
    END IF;

    v_transmission := LOWER(TRIM(COALESCE(p_transmission, '')));
    IF v_transmission NOT IN ('manual', 'automatic') THEN
        RAISE EXCEPTION 'ناقل الحركة المختار غير مدعوم.';
    END IF;

    v_seats := COALESCE(p_seats, v_catalog.seats, 5);
    IF v_seats < 2 OR v_seats > 9 THEN
        RAISE EXCEPTION 'عدد المقاعد يجب أن يكون بين 2 و 9 مقاعد.';
    END IF;

    v_color := NULLIF(TRIM(COALESCE(p_color, '')), '');
    IF v_color IS NOT NULL AND CHAR_LENGTH(v_color) > 40 THEN
        RAISE EXCEPTION 'اسم اللون طويل جداً (الحد الأقصى 40 حرفاً).';
    END IF;

    -- 5. Insert authoritative catalog-linked agency vehicle
    INSERT INTO public.agency_cars (
        agency_id, catalog_id, brand, model, model_year, color, fuel_type, transmission,
        seats, primary_image_url, gallery_images, daily_price, deposit_amount, city, latitude, longitude, status
    ) VALUES (
        v_agency.id, v_catalog.id, v_brand, v_model, p_model_year, v_color,
        v_fuel, v_transmission, v_seats, v_img, v_gallery, v_daily_price,
        v_deposit, v_agency.city, v_agency.latitude, v_agency.longitude, 'available'
    )
    RETURNING * INTO v_inserted;

    PERFORM public.recalculate_agency_trust_score(v_agency.id);
    PERFORM public.log_audit_event(
        'agency',
        v_agency.id::TEXT,
        'car_added',
        'agency_car',
        v_inserted.id::TEXT,
        jsonb_build_object(
            'catalog_id', v_catalog.id,
            'brand', v_brand,
            'model', v_model,
            'daily_price', v_daily_price,
            'deposit_amount', v_deposit
        )
    );

    RETURN v_inserted;
END;
$$;

REVOKE ALL ON FUNCTION public.agency_add_catalog_car(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, INTEGER, INTEGER, TEXT, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_add_catalog_car(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, INTEGER, INTEGER, TEXT, NUMERIC, TEXT) TO service_role;

COMMIT;
-- ============================================================================
-- Karya Migration 0019: Remove the legacy 50-model central catalog cap
-- Scope: remove only the obsolete catalog INSERT trigger and its helper.
-- Existing catalog rows are preserved; no data is deleted or rewritten.
-- ============================================================================
BEGIN;

DROP TRIGGER IF EXISTS trg_car_catalog_max_limit ON public.car_catalog;
DROP FUNCTION IF EXISTS public.enforce_catalog_max_limit();

COMMIT;
-- ============================================================================
-- MIGRATION 0020: Enforce Server-Side Transfer Data Validation for submit_payment_receipt
-- ============================================================================
-- Reference: 01_ENGINEERING_GOLDEN_RULES.md (Rule 1 & 2) & 07_FINANCIAL_POLICY.md
-- Description: Enforces non-empty p_transfer_reference and p_sender_account_name after TRIM.
--              The existing unique index separately normalizes transfer references with UPPER(TRIM).
-- ============================================================================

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
SET search_path = public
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

    PERFORM set_config('karya.allow_internal_booking_mutation', 'on', true);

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
            PERFORM set_config('karya.allow_internal_booking_mutation', 'off', true);
            RAISE EXCEPTION 'مرجع التحويل البنكي هذا مستخدم بالفعل في حجز آخر لنفس البنك.';
    END;

    PERFORM set_config('karya.allow_internal_booking_mutation', 'off', true);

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

GRANT EXECUTE ON FUNCTION public.submit_payment_receipt(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated, service_role;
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
