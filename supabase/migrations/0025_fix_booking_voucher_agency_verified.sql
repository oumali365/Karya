-- ============================================================================
-- Migration 0025: Fix agency_verified column reference in get_booking_voucher_for_customer_v1
-- Replaces a.is_verified with (a.verification_status = 'verified') as agency_verified
-- to resolve CI database-integration error while preserving all handover protocols,
-- security checks, and checklist return fields.
-- ============================================================================
BEGIN;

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
        RAISE EXCEPTION 'رمز الحجز مطلوب لعرض بطاقة الحجز الموثّقة.';
    END IF;

    IF v_clean_hash = '' AND LENGTH(v_clean_phone) < 8 THEN
        RAISE EXCEPTION 'تعذر التحقق من ملكية الحجز. يرجى استخدام رابط الحجز أو رقم الهاتف.';
    END IF;

    SELECT
        b.id,
        b.booking_code,
        b.status,
        b.days,
        b.daily_price,
        b.total_amount,
        b.commission_amount,
        b.agency_payout_amount,
        b.deposit_amount,
        b.min_license_years_required,
        b.delivery_at,
        b.return_at,
        b.pickup_location,
        b.rental_terms_snapshot,
        b.customer_access_token_hash,
        b.customer_phone,
        b.updated_at,
        COALESCE(b.voucher_verified_count, 0) AS voucher_verified_count,
        b.voucher_last_verified_at,
        b.delivery_checklist,
        b.return_checklist,
        b.agency_id,
        a.name AS agency_name,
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
        'voucher_last_verified_at', v_booking.voucher_last_verified_at,
        'delivery_checklist', v_booking.delivery_checklist,
        'return_checklist', v_booking.return_checklist
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_booking_voucher_for_customer_v1(TEXT, TEXT, TEXT)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_booking_voucher_for_customer_v1(TEXT, TEXT, TEXT)
TO service_role;

SELECT public.log_audit_event(
    'system',
    'migration_0025',
    'fix_booking_voucher_agency_verified',
    'system',
    '0025',
    jsonb_build_object('fixed_column', 'verification_status')
);

COMMIT;
