-- ============================================================================
-- Karya Forward Migration 0023: Verified Booking Voucher + QR Support
-- 1. Adds additive non-destructive voucher verification tracking columns on
--    public.bookings (zero impact on existing bookings).
-- 2. Adds service_role-only RPC public.get_booking_voucher_for_customer_v1
--    enforcing ownership (token hash OR normalized phone) and confirmed-payment
--    status eligibility without exposing sensitive customer PII.
-- 3. Adds service_role-only RPC public.agency_verify_booking_voucher_v1
--    enforcing active non-suspended agency session, booking ownership, status
--    eligibility, PII masking after closure, counter increment, and audit log.
-- ============================================================================
BEGIN;

-- 1. Additive tracking columns on public.bookings (safe defaults for existing rows)
ALTER TABLE public.bookings
    ADD COLUMN IF NOT EXISTS voucher_verified_count INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS voucher_last_verified_at TIMESTAMPTZ NULL;

ALTER TABLE public.bookings
    DROP CONSTRAINT IF EXISTS bookings_voucher_verified_count_chk;

ALTER TABLE public.bookings
    ADD CONSTRAINT bookings_voucher_verified_count_chk
    CHECK (voucher_verified_count >= 0);

-- 2. Customer Voucher Retrieval RPC (service_role-only; called via /api/bookings/voucher)
CREATE OR REPLACE FUNCTION public.get_booking_voucher_for_customer_v1(
    p_booking_code TEXT,
    p_customer_phone TEXT DEFAULT NULL,
    p_customer_access_token_hash TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
    v_clean_code TEXT := UPPER(TRIM(COALESCE(p_booking_code, '')));
    v_clean_phone TEXT := REGEXP_REPLACE(COALESCE(p_customer_phone, ''), '[^0-9]', '', 'g');
    v_clean_hash TEXT := LOWER(TRIM(COALESCE(p_customer_access_token_hash, '')));
    v_booking RECORD;
    v_token_match BOOLEAN := false;
    v_phone_match BOOLEAN := false;
    v_payment_verified_at TIMESTAMPTZ;
BEGIN
    IF v_clean_code = '' THEN
        RAISE EXCEPTION 'يرجى إدخال رمز حجز صالح.';
    END IF;

    IF v_clean_hash = '' AND LENGTH(v_clean_phone) < 8 THEN
        RAISE EXCEPTION 'تعذر التحقق من ملكية الحجز. يرجى استخدام رابط الحجز أو رقم الهاتف.';
    END IF;

    SELECT
        b.id,
        b.booking_code,
        b.status,
        b.agency_id,
        b.agency_car_id,
        b.days,
        b.daily_price,
        COALESCE(b.deposit_amount, 0) AS deposit_amount,
        COALESCE(b.min_license_years_required, 2) AS min_license_years_required,
        b.rental_terms_snapshot,
        b.total_amount,
        b.commission_amount,
        b.agency_payout_amount,
        b.delivery_at,
        b.return_at,
        b.pickup_location,
        b.customer_phone,
        b.customer_access_token_hash,
        b.updated_at,
        COALESCE(b.voucher_verified_count, 0) AS voucher_verified_count,
        b.voucher_last_verified_at,
        COALESCE(a.name, 'وكالة معتمدة') AS agency_name,
        a.logo_url AS agency_logo_url,
        (a.verification_status = 'verified') AS agency_verified,
        COALESCE(a.is_trusted_badge, false) AS agency_trusted_badge,
        COALESCE(c.city, a.city, 'Casablanca') AS agency_city,
        COALESCE(NULLIF(TRIM(COALESCE(c.brand, '') || ' ' || COALESCE(c.model, '')), ''), 'سيارة مكراة') AS car_label,
        c.model_year AS car_model_year,
        c.fuel_type AS car_fuel_type,
        c.transmission AS car_transmission
    INTO v_booking
    FROM public.bookings b
    LEFT JOIN public.agencies a ON a.id = b.agency_id
    LEFT JOIN public.agency_cars c ON c.id = b.agency_car_id
    WHERE UPPER(TRIM(b.booking_code)) = v_clean_code
    LIMIT 1;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'تعذر العثور على الحجز المطلوب.';
    END IF;

    IF v_clean_hash <> '' AND v_booking.customer_access_token_hash IS NOT NULL THEN
        v_token_match := LOWER(TRIM(v_booking.customer_access_token_hash)) = v_clean_hash;
    END IF;

    IF LENGTH(v_clean_phone) >= 8 AND v_booking.customer_phone IS NOT NULL THEN
        v_phone_match := REGEXP_REPLACE(v_booking.customer_phone, '[^0-9]', '', 'g') = v_clean_phone;
    END IF;

    IF NOT v_token_match AND NOT v_phone_match THEN
        RAISE EXCEPTION 'تعذر التحقق من ملكية الحجز.';
    END IF;

    IF v_booking.status NOT IN (
        'payment_verified',
        'confirmed',
        'ready_for_pickup',
        'car_delivered',
        'rental_in_progress',
        'returned',
        'completed'
    ) THEN
        RAISE EXCEPTION 'بطاقة الحجز الموثّقة متاحة فقط بعد تأكيد العربون من إدارة المنصة.';
    END IF;

    SELECT l.created_at
    INTO v_payment_verified_at
    FROM public.audit_logs l
    WHERE l.entity_type = 'booking'
      AND l.entity_id = v_booking.id::TEXT
      AND l.action IN ('admin_verify_payment', 'payment_verified', 'transition_booking_status')
      AND (
          l.action <> 'transition_booking_status'
          OR COALESCE(l.details ->> 'to_status', '') = 'payment_verified'
      )
    ORDER BY l.created_at DESC
    LIMIT 1;

    RETURN jsonb_build_object(
        'booking_id', v_booking.id,
        'booking_code', v_booking.booking_code,
        'status', v_booking.status,
        'agency_id', v_booking.agency_id,
        'agency_name', v_booking.agency_name,
        'agency_logo_url', v_booking.agency_logo_url,
        'agency_verified', v_booking.agency_verified,
        'agency_trusted_badge', v_booking.agency_trusted_badge,
        'agency_city', v_booking.agency_city,
        'car_label', v_booking.car_label,
        'car_model_year', v_booking.car_model_year,
        'car_fuel_type', v_booking.car_fuel_type,
        'car_transmission', v_booking.car_transmission,
        'days', v_booking.days,
        'daily_price', v_booking.daily_price,
        'total_amount', v_booking.total_amount,
        'commission_amount', v_booking.commission_amount,
        'agency_payout_amount', v_booking.agency_payout_amount,
        'deposit_amount', v_booking.deposit_amount,
        'min_license_years_required', v_booking.min_license_years_required,
        'delivery_at', v_booking.delivery_at,
        'return_at', v_booking.return_at,
        'pickup_location', v_booking.pickup_location,
        'rental_terms_snapshot', v_booking.rental_terms_snapshot,
        'payment_verified_at', COALESCE(v_payment_verified_at, v_booking.updated_at),
        'voucher_verified_count', v_booking.voucher_verified_count,
        'voucher_last_verified_at', v_booking.voucher_last_verified_at
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_booking_voucher_for_customer_v1(TEXT, TEXT, TEXT)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_booking_voucher_for_customer_v1(TEXT, TEXT, TEXT)
TO service_role;

-- 3. Agency Voucher Verification RPC (service_role-only; enforces session & ownership)
CREATE OR REPLACE FUNCTION public.agency_verify_booking_voucher_v1(
    p_agency_id UUID,
    p_session_token TEXT,
    p_booking_code TEXT DEFAULT NULL,
    p_booking_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
    v_agency public.agencies;
    v_clean_code TEXT := NULLIF(UPPER(TRIM(COALESCE(p_booking_code, ''))), '');
    v_booking RECORD;
    v_next_count INTEGER;
    v_verified_at TIMESTAMPTZ := NOW();
    v_expose_pii BOOLEAN := false;
BEGIN
    v_agency := public.verify_agency_credentials(p_agency_id, NULL, p_session_token);

    IF public.is_agency_suspended(v_agency.verification_status, v_agency.restriction_level) THEN
        RAISE EXCEPTION 'حساب الوكالة موقوف حالياً ولا يمكن تنفيذ هذه العملية.';
    END IF;

    IF p_booking_id IS NULL AND v_clean_code IS NULL THEN
        RAISE EXCEPTION 'يرجى إدخال رمز الحجز أو مسح رمز التحقق QR.';
    END IF;

    SELECT
        b.*,
        COALESCE(NULLIF(TRIM(COALESCE(c.brand, '') || ' ' || COALESCE(c.model, '')), ''), 'سيارة مكراة') AS car_label,
        c.model_year AS car_model_year
    INTO v_booking
    FROM public.bookings b
    LEFT JOIN public.agency_cars c ON c.id = b.agency_car_id
    WHERE (p_booking_id IS NOT NULL AND b.id = p_booking_id)
       OR (p_booking_id IS NULL AND v_clean_code IS NOT NULL AND UPPER(TRIM(b.booking_code)) = v_clean_code)
    FOR UPDATE OF b;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'لم يتم العثور على حجز مطابق لهذا الرمز.';
    END IF;

    IF v_clean_code IS NOT NULL AND UPPER(TRIM(v_booking.booking_code)) <> v_clean_code THEN
        RAISE EXCEPTION 'رمز التحقق QR لا يطابق رمز الحجز المسجل.';
    END IF;

    IF v_booking.agency_id IS NULL OR v_booking.agency_id <> v_agency.id THEN
        RAISE EXCEPTION 'هذا الحجز لا يخص وكالتك ولا يمكن التحقق منه.';
    END IF;

    IF v_booking.status NOT IN (
        'payment_verified',
        'confirmed',
        'ready_for_pickup',
        'car_delivered',
        'rental_in_progress',
        'returned',
        'completed'
    ) THEN
        RAISE EXCEPTION 'الحجز غير مؤكد مالياً أو لم يعد صالحاً للتحقق (%).', v_booking.status;
    END IF;

    UPDATE public.bookings
    SET
        voucher_verified_count = COALESCE(voucher_verified_count, 0) + 1,
        voucher_last_verified_at = v_verified_at,
        updated_at = NOW()
    WHERE id = v_booking.id
    RETURNING voucher_verified_count INTO v_next_count;

    PERFORM public.log_audit_event(
        'agency',
        v_agency.id::TEXT,
        'agency_verify_booking_voucher',
        'booking',
        v_booking.id::TEXT,
        jsonb_build_object(
            'booking_code', v_booking.booking_code,
            'status', v_booking.status,
            'verified_count', v_next_count,
            'mode', CASE WHEN p_booking_id IS NOT NULL THEN 'qr_token' ELSE 'booking_code' END
        )
    );

    -- Enforce PII masking strictly after booking closure (returned / completed)
    v_expose_pii := v_booking.status IN (
        'payment_verified',
        'confirmed',
        'ready_for_pickup',
        'car_delivered',
        'rental_in_progress'
    );

    RETURN jsonb_build_object(
        'eligible', true,
        'booking_id', v_booking.id,
        'booking_code', v_booking.booking_code,
        'status', v_booking.status,
        'car_label', v_booking.car_label,
        'car_model_year', v_booking.car_model_year,
        'days', v_booking.days,
        'daily_price', v_booking.daily_price,
        'total_amount', v_booking.total_amount,
        'commission_amount', v_booking.commission_amount,
        'agency_payout_amount', v_booking.agency_payout_amount,
        'deposit_amount', COALESCE(v_booking.deposit_amount, 0),
        'min_license_years_required', COALESCE(v_booking.min_license_years_required, 2),
        'delivery_at', v_booking.delivery_at,
        'return_at', v_booking.return_at,
        'pickup_location', v_booking.pickup_location,
        'customer_name', CASE WHEN v_expose_pii THEN v_booking.customer_name ELSE NULL END,
        'customer_phone', CASE WHEN v_expose_pii THEN v_booking.customer_phone ELSE NULL END,
        'pii_masked', NOT v_expose_pii,
        'agency_id', v_agency.id,
        'agency_name', v_agency.name,
        'agency_logo_url', v_agency.logo_url,
        'voucher_verified_count', v_next_count,
        'voucher_last_verified_at', v_verified_at
    );
END;
$$;

REVOKE ALL ON FUNCTION public.agency_verify_booking_voucher_v1(UUID, TEXT, TEXT, UUID)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_verify_booking_voucher_v1(UUID, TEXT, TEXT, UUID)
TO service_role;

SELECT public.log_audit_event(
    'system',
    'migration_0023',
    'booking_voucher_support_added',
    'system',
    '0023',
    jsonb_build_object(
        'customer_rpc', 'get_booking_voucher_for_customer_v1',
        'agency_rpc', 'agency_verify_booking_voucher_v1'
    )
);

COMMIT;
