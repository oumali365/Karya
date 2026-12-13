-- ============================================================================
-- Karya Migration 0005: Agency Session Management & Admin Server-Side RPCs
-- No PINs stored in browser; agency_sessions hashed tokens + service_role admin RPCs.
-- ============================================================================
BEGIN;

-- 1. AGENCY SESSION HELPERS
CREATE OR REPLACE FUNCTION public.create_agency_session(
    p_agency_id UUID,
    p_ttl_hours INTEGER DEFAULT 168
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_token TEXT := encode(extensions.gen_random_bytes(32), 'hex');
    v_hash TEXT := encode(extensions.digest(v_token, 'sha256'), 'hex');
BEGIN
    INSERT INTO public.agency_sessions (agency_id, token_hash, expires_at)
    VALUES (p_agency_id, v_hash, NOW() + make_interval(hours => GREATEST(1, COALESCE(p_ttl_hours, 168))));
    RETURN v_token;
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_agency_session_token(p_session_token TEXT)
RETURNS public.agencies
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_clean TEXT := NULLIF(TRIM(COALESCE(p_session_token, '')), '');
    v_hash TEXT;
    v_sess RECORD;
    v_agency public.agencies;
BEGIN
    IF v_clean IS NULL THEN
        RAISE EXCEPTION 'تعذر التحقق من جلسة الوكالة. يرجى إعادة تسجيل الدخول.';
    END IF;

    v_hash := encode(extensions.digest(v_clean, 'sha256'), 'hex');

    SELECT * INTO v_sess
    FROM public.agency_sessions
    WHERE token_hash = v_hash
      AND revoked_at IS NULL
      AND expires_at > NOW();

    IF NOT FOUND THEN
        RAISE EXCEPTION 'انتهت صلاحية جلسة الوكالة أو تم إلغاؤها. يرجى تسجيل الدخول مجدداً.';
    END IF;

    UPDATE public.agency_sessions
    SET last_used_at = NOW()
    WHERE id = v_sess.id;

    SELECT * INTO v_agency
    FROM public.agencies
    WHERE id = v_sess.agency_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'الوكالة غير موجودة.';
    END IF;

    RETURN v_agency;
END;
$$;

CREATE OR REPLACE FUNCTION public.revoke_agency_session(p_session_token TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_clean TEXT := NULLIF(TRIM(COALESCE(p_session_token, '')), '');
    v_hash TEXT;
BEGIN
    IF v_clean IS NULL THEN
        RETURN false;
    END IF;
    v_hash := encode(extensions.digest(v_clean, 'sha256'), 'hex');
    UPDATE public.agency_sessions
    SET revoked_at = NOW()
    WHERE token_hash = v_hash AND revoked_at IS NULL;
    RETURN FOUND;
END;
$$;

-- Verify agency credentials via session token, PIN, or owner_id
CREATE OR REPLACE FUNCTION public.verify_agency_credentials(
    p_agency_id UUID,
    p_pin TEXT DEFAULT NULL,
    p_session_token TEXT DEFAULT NULL
)
RETURNS public.agencies
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_agency public.agencies;
BEGIN
    IF NULLIF(TRIM(COALESCE(p_session_token, '')), '') IS NOT NULL THEN
        v_agency := public.verify_agency_session_token(p_session_token);
        IF p_agency_id IS NOT NULL AND v_agency.id <> p_agency_id THEN
            RAISE EXCEPTION 'عدم تطابق هوية الوكالة مع الجلسة.';
        END IF;
        RETURN v_agency;
    END IF;

    SELECT * INTO v_agency
    FROM public.agencies a
    WHERE a.id = p_agency_id
      AND (
          (NULLIF(TRIM(COALESCE(p_pin, '')), '') IS NOT NULL AND a.pin_hash IS NOT NULL AND a.pin_hash = extensions.crypt(TRIM(p_pin), a.pin_hash))
          OR a.owner_id = auth.uid()
      );

    IF NOT FOUND THEN
        RAISE EXCEPTION 'تعذر التحقق من صلاحية الوكالة. يرجى إعادة تسجيل الدخول.';
    END IF;

    RETURN v_agency;
END;
$$;

-- 2. AGENCY REGISTRATION & LOGIN (Issues opaque session_token)
CREATE OR REPLACE FUNCTION public.register_agency_by_phone(
    p_name TEXT,
    p_phone TEXT,
    p_city TEXT,
    p_pin TEXT,
    p_lat DOUBLE PRECISION DEFAULT NULL,
    p_lng DOUBLE PRECISION DEFAULT NULL,
    p_terms_accepted BOOLEAN DEFAULT false
)
RETURNS TABLE (
    id UUID,
    name TEXT,
    phone TEXT,
    city TEXT,
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    verification_status TEXT,
    rating_avg NUMERIC,
    rating_count INTEGER,
    terms_accepted_at TIMESTAMPTZ,
    trust_score NUMERIC,
    is_trusted_badge BOOLEAN,
    restriction_level TEXT,
    warning_count INTEGER,
    additional_terms TEXT,
    session_token TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_norm_phone TEXT := REGEXP_REPLACE(COALESCE(p_phone, ''), '[^0-9]', '', 'g');
    v_clean_pin TEXT := TRIM(COALESCE(p_pin, ''));
    v_agency RECORD;
    v_token TEXT;
BEGIN
    IF NOT COALESCE(p_terms_accepted, false) THEN
        RAISE EXCEPTION 'يجب الموافقة على الإقرار الإلزامي وسياسة المنصة قبل التسجيل.';
    END IF;

    IF LENGTH(TRIM(COALESCE(p_name, ''))) < 2 THEN
        RAISE EXCEPTION 'يرجى إدخال اسم الوكالة الصحيح.';
    END IF;

    IF LENGTH(v_norm_phone) < 9 THEN
        RAISE EXCEPTION 'يرجى إدخال رقم هاتف مغربي صحيح.';
    END IF;

    IF LENGTH(v_clean_pin) < 4 THEN
        RAISE EXCEPTION 'الرمز السري يجب أن يتكون من 4 رموز أو أرقام على الأقل.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.agencies a
        WHERE REGEXP_REPLACE(a.phone, '[^0-9]', '', 'g') = v_norm_phone
    ) THEN
        RAISE EXCEPTION 'رقم الهاتف هذا مسجل مسبقاً. يرجى تسجيل الدخول مباشرة.';
    END IF;

    INSERT INTO public.agencies (
        name, phone, city, latitude, longitude, pin_hash, terms_accepted_at,
        bank_name, bank_rib, verification_status
    ) VALUES (
        TRIM(p_name),
        TRIM(p_phone),
        TRIM(p_city),
        p_lat,
        p_lng,
        extensions.crypt(v_clean_pin, extensions.gen_salt('bf')),
        NOW(),
        '',
        '',
        'pending'
    )
    RETURNING * INTO v_agency;

    v_token := public.create_agency_session(v_agency.id, 168);

    RETURN QUERY SELECT
        v_agency.id,
        v_agency.name,
        v_agency.phone,
        v_agency.city,
        v_agency.latitude,
        v_agency.longitude,
        v_agency.verification_status,
        v_agency.rating_avg,
        v_agency.rating_count,
        v_agency.terms_accepted_at,
        v_agency.trust_score,
        v_agency.is_trusted_badge,
        v_agency.restriction_level,
        v_agency.warning_count,
        v_agency.additional_terms,
        v_token;
END;
$$;

CREATE OR REPLACE FUNCTION public.login_agency_by_phone(
    p_phone TEXT,
    p_pin TEXT
)
RETURNS TABLE (
    id UUID,
    name TEXT,
    phone TEXT,
    city TEXT,
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    verification_status TEXT,
    rating_avg NUMERIC,
    rating_count INTEGER,
    terms_accepted_at TIMESTAMPTZ,
    trust_score NUMERIC,
    is_trusted_badge BOOLEAN,
    restriction_level TEXT,
    warning_count INTEGER,
    additional_terms TEXT,
    session_token TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_norm_phone TEXT := REGEXP_REPLACE(COALESCE(p_phone, ''), '[^0-9]', '', 'g');
    v_clean_pin TEXT := TRIM(COALESCE(p_pin, ''));
    v_agency RECORD;
    v_token TEXT;
BEGIN
    SELECT * INTO v_agency
    FROM public.agencies a
    WHERE REGEXP_REPLACE(a.phone, '[^0-9]', '', 'g') = v_norm_phone
      AND a.pin_hash IS NOT NULL
      AND a.pin_hash = extensions.crypt(v_clean_pin, a.pin_hash);

    IF NOT FOUND THEN
        RAISE EXCEPTION 'رقم الهاتف أو الرمز السري غير صحيح.';
    END IF;

    v_token := public.create_agency_session(v_agency.id, 168);

    RETURN QUERY SELECT
        v_agency.id,
        v_agency.name,
        v_agency.phone,
        v_agency.city,
        v_agency.latitude,
        v_agency.longitude,
        v_agency.verification_status,
        v_agency.rating_avg,
        v_agency.rating_count,
        v_agency.terms_accepted_at,
        v_agency.trust_score,
        v_agency.is_trusted_badge,
        v_agency.restriction_level,
        v_agency.warning_count,
        v_agency.additional_terms,
        v_token;
END;
$$;

-- 3. AGENCY FLEET & PROFILE RPCs
CREATE OR REPLACE FUNCTION public.agency_get_cars(
    p_agency_id UUID,
    p_pin TEXT DEFAULT NULL,
    p_session_token TEXT DEFAULT NULL
)
RETURNS SETOF public.agency_cars
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_agency public.agencies;
BEGIN
    v_agency := public.verify_agency_credentials(p_agency_id, p_pin, p_session_token);
    RETURN QUERY
    SELECT * FROM public.agency_cars
    WHERE agency_id = v_agency.id
    ORDER BY created_at DESC;
END;
$$;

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
    p_deposit_amount NUMERIC DEFAULT 0,
    p_session_token TEXT DEFAULT NULL
)
RETURNS public.agency_cars
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_agency public.agencies;
    v_catalog RECORD;
    v_brand TEXT;
    v_model TEXT;
    v_img TEXT;
    v_seats INTEGER;
    v_inserted public.agency_cars;
BEGIN
    v_agency := public.verify_agency_credentials(p_agency_id, p_pin, p_session_token);

    IF v_agency.restriction_level = 'suspended' OR v_agency.verification_status = 'suspended' THEN
        RAISE EXCEPTION 'حساب الوكالة موقوف حالياً ولا يمكن إضافة سيارات جديدة.';
    END IF;

    IF p_daily_price IS NULL OR p_daily_price <= 0 THEN
        RAISE EXCEPTION 'يرجى إدخال سعر يومي صالح أكبر من 0 درهم.';
    END IF;

    IF p_catalog_id IS NOT NULL THEN
        SELECT * INTO v_catalog FROM public.car_catalog WHERE id = p_catalog_id;
    END IF;

    v_brand := COALESCE(v_catalog.brand, NULLIF(TRIM(p_brand), ''));
    v_model := COALESCE(v_catalog.model, NULLIF(TRIM(p_model), ''));
    v_img := COALESCE(NULLIF(TRIM(v_catalog.image_url), ''), NULLIF(TRIM(p_image_url), ''));
    v_seats := COALESCE(v_catalog.seats, p_seats, 5);

    IF v_brand IS NULL OR v_model IS NULL OR v_img IS NULL THEN
        RAISE EXCEPTION 'يجب اختيار السيارة من الكتالوج المركزي للمنصة.';
    END IF;

    INSERT INTO public.agency_cars (
        agency_id, catalog_id, brand, model, model_year, color, fuel_type, transmission,
        seats, primary_image_url, gallery_images, daily_price, deposit_amount, city, latitude, longitude, status
    ) VALUES (
        v_agency.id, v_catalog.id, v_brand, v_model, p_model_year, NULLIF(TRIM(COALESCE(p_color, '')), ''),
        p_fuel_type, p_transmission, v_seats, v_img, ARRAY[v_img], p_daily_price,
        COALESCE(p_deposit_amount, 0), v_agency.city, v_agency.latitude, v_agency.longitude, 'available'
    )
    RETURNING * INTO v_inserted;

    PERFORM public.recalculate_agency_trust_score(v_agency.id);
    PERFORM public.log_audit_event(
        'agency', v_agency.id::TEXT, 'car_added', 'agency_car', v_inserted.id::TEXT,
        jsonb_build_object('daily_price', p_daily_price, 'deposit_amount', COALESCE(p_deposit_amount, 0))
    );

    RETURN v_inserted;
END;
$$;

CREATE OR REPLACE FUNCTION public.agency_update_car(
    p_agency_id UUID,
    p_pin TEXT DEFAULT NULL,
    p_car_id UUID DEFAULT NULL,
    p_daily_price NUMERIC DEFAULT NULL,
    p_status TEXT DEFAULT NULL,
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
    v_updated public.agency_cars;
BEGIN
    v_agency := public.verify_agency_credentials(p_agency_id, p_pin, p_session_token);

    IF p_daily_price IS NOT NULL AND p_daily_price <= 0 THEN
        RAISE EXCEPTION 'السعر اليومي يجب أن يكون أكبر من 0 درهم.';
    END IF;

    UPDATE public.agency_cars
    SET
        daily_price = COALESCE(p_daily_price, daily_price),
        status = COALESCE(p_status, status),
        deposit_amount = COALESCE(p_deposit_amount, deposit_amount)
    WHERE id = p_car_id
      AND agency_id = v_agency.id
    RETURNING * INTO v_updated;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'السيارة غير موجودة ضمن أسطول وكالتك.';
    END IF;

    PERFORM public.recalculate_agency_trust_score(v_agency.id);
    PERFORM public.log_audit_event(
        'agency', v_agency.id::TEXT, 'car_updated', 'agency_car', p_car_id::TEXT,
        jsonb_build_object('daily_price', v_updated.daily_price, 'deposit_amount', v_updated.deposit_amount, 'status', v_updated.status)
    );

    RETURN v_updated;
END;
$$;

CREATE OR REPLACE FUNCTION public.agency_delete_car(
    p_agency_id UUID,
    p_pin TEXT DEFAULT NULL,
    p_car_id UUID DEFAULT NULL,
    p_session_token TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_agency public.agencies;
    v_deleted INTEGER;
BEGIN
    v_agency := public.verify_agency_credentials(p_agency_id, p_pin, p_session_token);

    IF EXISTS (
        SELECT 1 FROM public.bookings
        WHERE agency_car_id = p_car_id
          AND (
              status IN ('payment_uploaded', 'payment_verified', 'confirmed', 'ready_for_pickup', 'car_delivered', 'rental_in_progress', 'refund_requested')
              OR (status = 'pending_payment' AND (expires_at IS NULL OR expires_at > NOW()))
          )
    ) THEN
        RAISE EXCEPTION 'لا يمكن حذف سيارة مرتبطة بحجوزات نشطة حالياً. يمكنك جعلها غير متاحة مؤقتاً.';
    END IF;

    DELETE FROM public.agency_cars
    WHERE id = p_car_id AND agency_id = v_agency.id;

    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    RETURN v_deleted > 0;
END;
$$;

CREATE OR REPLACE FUNCTION public.agency_update_profile(
    p_agency_id UUID,
    p_pin TEXT DEFAULT NULL,
    p_name TEXT DEFAULT NULL,
    p_phone TEXT DEFAULT NULL,
    p_city TEXT DEFAULT NULL,
    p_lat DOUBLE PRECISION DEFAULT NULL,
    p_lng DOUBLE PRECISION DEFAULT NULL,
    p_additional_terms TEXT DEFAULT NULL,
    p_session_token TEXT DEFAULT NULL
)
RETURNS TABLE (
    id UUID,
    name TEXT,
    phone TEXT,
    city TEXT,
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    verification_status TEXT,
    rating_avg NUMERIC,
    rating_count INTEGER,
    terms_accepted_at TIMESTAMPTZ,
    trust_score NUMERIC,
    is_trusted_badge BOOLEAN,
    restriction_level TEXT,
    warning_count INTEGER,
    additional_terms TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_agency public.agencies;
    v_norm_phone TEXT := REGEXP_REPLACE(COALESCE(p_phone, ''), '[^0-9]', '', 'g');
    v_updated public.agencies;
BEGIN
    v_agency := public.verify_agency_credentials(p_agency_id, p_pin, p_session_token);

    IF EXISTS (
        SELECT 1 FROM public.agencies a
        WHERE a.id <> v_agency.id
          AND REGEXP_REPLACE(a.phone, '[^0-9]', '', 'g') = v_norm_phone
    ) THEN
        RAISE EXCEPTION 'رقم الهاتف مستعمل من طرف وكالة أخرى.';
    END IF;

    UPDATE public.agencies
    SET
        name = TRIM(p_name),
        phone = TRIM(p_phone),
        city = TRIM(p_city),
        latitude = COALESCE(p_lat, latitude),
        longitude = COALESCE(p_lng, longitude),
        additional_terms = CASE
            WHEN p_additional_terms IS NULL THEN additional_terms
            ELSE NULLIF(TRIM(p_additional_terms), '')
        END
    WHERE public.agencies.id = v_agency.id
    RETURNING * INTO v_updated;

    UPDATE public.agency_cars
    SET city = v_updated.city, latitude = v_updated.latitude, longitude = v_updated.longitude
    WHERE agency_id = v_updated.id;

    RETURN QUERY SELECT
        v_updated.id, v_updated.name, v_updated.phone, v_updated.city,
        v_updated.latitude, v_updated.longitude, v_updated.verification_status,
        v_updated.rating_avg, v_updated.rating_count, v_updated.terms_accepted_at,
        v_updated.trust_score, v_updated.is_trusted_badge, v_updated.restriction_level,
        v_updated.warning_count, v_updated.additional_terms;
END;
$$;

CREATE OR REPLACE FUNCTION public.agency_change_pin(
    p_agency_id UUID,
    p_current_pin TEXT,
    p_new_pin TEXT,
    p_session_token TEXT DEFAULT NULL
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_agency public.agencies;
    v_clean_new TEXT := TRIM(COALESCE(p_new_pin, ''));
BEGIN
    v_agency := public.verify_agency_credentials(p_agency_id, p_current_pin, p_session_token);

    IF v_agency.pin_hash IS NULL OR v_agency.pin_hash <> extensions.crypt(TRIM(COALESCE(p_current_pin, '')), v_agency.pin_hash) THEN
        RAISE EXCEPTION 'الرمز السري الحالي غير صحيح.';
    END IF;

    IF LENGTH(v_clean_new) < 4 THEN
        RAISE EXCEPTION 'الرمز السري الجديد يجب أن يتكون من 4 أرقام أو رموز على الأقل.';
    END IF;

    IF v_clean_new = TRIM(COALESCE(p_current_pin, '')) THEN
        RAISE EXCEPTION 'الرمز السري الجديد يجب أن يكون مختلفاً عن الرمز الحالي.';
    END IF;

    UPDATE public.agencies
    SET pin_hash = extensions.crypt(v_clean_new, extensions.gen_salt('bf'))
    WHERE id = v_agency.id;

    -- Revoke all prior agency sessions upon PIN rotation and issue fresh session token
    UPDATE public.agency_sessions
    SET revoked_at = NOW()
    WHERE agency_id = v_agency.id AND revoked_at IS NULL;

    PERFORM public.log_audit_event('agency', v_agency.id::TEXT, 'agency_pin_changed', 'agency', v_agency.id::TEXT, '{}'::JSONB);

    RETURN public.create_agency_session(v_agency.id, 168);
END;
$$;

CREATE OR REPLACE FUNCTION public.agency_delete_account(
    p_agency_id UUID,
    p_pin TEXT,
    p_session_token TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_agency public.agencies;
BEGIN
    v_agency := public.verify_agency_credentials(p_agency_id, p_pin, p_session_token);

    IF v_agency.pin_hash IS NULL OR v_agency.pin_hash <> extensions.crypt(TRIM(COALESCE(p_pin, '')), v_agency.pin_hash) THEN
        RAISE EXCEPTION 'الرمز السري غير صحيح لتأكيد حذف الوكالة.';
    END IF;

    IF EXISTS (
        SELECT 1 FROM public.bookings
        WHERE agency_id = v_agency.id
          AND (
              status IN ('payment_uploaded', 'payment_verified', 'confirmed', 'ready_for_pickup', 'car_delivered', 'rental_in_progress', 'refund_requested')
              OR (status = 'pending_payment' AND (expires_at IS NULL OR expires_at > NOW()))
          )
    ) THEN
        RAISE EXCEPTION 'لا يمكن حذف الوكالة حالياً لوجود حجوزات نشطة قيد التنفيذ أو المراجعة.';
    END IF;

    DELETE FROM public.agencies WHERE id = v_agency.id;
    RETURN true;
END;
$$;

-- 4. AGENCY BOOKINGS & PII DISCLOSURE GUARD
CREATE OR REPLACE FUNCTION public.agency_get_bookings(
    p_agency_id UUID,
    p_pin TEXT DEFAULT NULL,
    p_session_token TEXT DEFAULT NULL
)
RETURNS TABLE (
    id UUID,
    booking_code TEXT,
    agency_car_id UUID,
    customer_name TEXT,
    customer_cin TEXT,
    customer_phone TEXT,
    customer_license_number TEXT,
    customer_license_issue_date DATE,
    pickup_location TEXT,
    days INTEGER,
    daily_price NUMERIC,
    deposit_amount NUMERIC,
    min_license_years_required INTEGER,
    total_amount NUMERIC,
    commission_amount NUMERIC,
    agency_payout_amount NUMERIC,
    delivery_at TIMESTAMPTZ,
    status TEXT,
    selected_bank_code TEXT,
    receipt_url TEXT,
    created_at TIMESTAMPTZ,
    car_brand TEXT,
    car_model TEXT,
    car_image TEXT,
    car_city TEXT,
    agency_ack_status TEXT,
    agency_ack_at TIMESTAMPTZ,
    agency_ack_note TEXT,
    reassigned_at TIMESTAMPTZ,
    dispute_flag TEXT,
    rejected_reason TEXT,
    delivery_checklist JSONB,
    return_checklist JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_agency public.agencies;
BEGIN
    v_agency := public.verify_agency_credentials(p_agency_id, p_pin, p_session_token);

    RETURN QUERY
    SELECT
        b.id,
        b.booking_code,
        b.agency_car_id,
        CASE
            WHEN b.status NOT IN ('payment_verified', 'confirmed', 'ready_for_pickup', 'car_delivered', 'rental_in_progress') THEN 'عميل محمي الخصوصية'
            ELSE b.customer_name
        END AS customer_name,
        CASE
            WHEN b.status NOT IN ('payment_verified', 'confirmed', 'ready_for_pickup', 'car_delivered', 'rental_in_progress') THEN '••••••••'
            ELSE b.customer_cin
        END AS customer_cin,
        CASE
            WHEN b.status NOT IN ('payment_verified', 'confirmed', 'ready_for_pickup', 'car_delivered', 'rental_in_progress') THEN 'محجوب لحماية الخصوصية'
            ELSE b.customer_phone
        END AS customer_phone,
        CASE
            WHEN b.status NOT IN ('payment_verified', 'confirmed', 'ready_for_pickup', 'car_delivered', 'rental_in_progress') THEN NULL::TEXT
            ELSE b.customer_license_number
        END AS customer_license_number,
        CASE
            WHEN b.status NOT IN ('payment_verified', 'confirmed', 'ready_for_pickup', 'car_delivered', 'rental_in_progress') THEN NULL::DATE
            ELSE b.customer_license_issue_date
        END AS customer_license_issue_date,
        CASE
            WHEN b.status NOT IN ('payment_verified', 'confirmed', 'ready_for_pickup', 'car_delivered', 'rental_in_progress') THEN COALESCE(c.city, v_agency.city)
            ELSE b.pickup_location
        END AS pickup_location,
        b.days,
        b.daily_price,
        COALESCE(b.deposit_amount, 0) AS deposit_amount,
        COALESCE(b.min_license_years_required, 2) AS min_license_years_required,
        b.total_amount,
        b.commission_amount,
        b.agency_payout_amount,
        b.delivery_at,
        b.status,
        b.selected_bank_code,
        NULL::TEXT AS receipt_url,
        b.created_at,
        c.brand AS car_brand,
        c.model AS car_model,
        c.primary_image_url AS car_image,
        COALESCE(c.city, v_agency.city) AS car_city,
        b.agency_ack_status,
        b.agency_ack_at,
        b.agency_ack_note,
        b.reassigned_at,
        b.dispute_flag,
        b.rejected_reason,
        b.delivery_checklist,
        b.return_checklist
    FROM public.bookings b
    LEFT JOIN public.agency_cars c ON c.id = b.agency_car_id
    WHERE b.agency_id = v_agency.id
      AND b.status IN (
          'payment_uploaded', 'payment_verified', 'confirmed', 'ready_for_pickup',
          'car_delivered', 'rental_in_progress', 'returned', 'completed',
          'refund_requested', 'refunded', 'rejected', 'disputed'
      )
    ORDER BY
        CASE
            WHEN b.status = 'payment_uploaded' THEN 0
            WHEN b.status IN ('payment_verified', 'confirmed', 'ready_for_pickup') THEN 1
            WHEN b.status IN ('car_delivered', 'rental_in_progress') THEN 2
            ELSE 3
        END,
        b.created_at DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.agency_respond_precheck(
    p_agency_id UUID,
    p_pin TEXT DEFAULT NULL,
    p_booking_id UUID DEFAULT NULL,
    p_ack_status TEXT DEFAULT NULL,
    p_note TEXT DEFAULT NULL,
    p_session_token TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_agency public.agencies;
    v_booking RECORD;
BEGIN
    v_agency := public.verify_agency_credentials(p_agency_id, p_pin, p_session_token);

    IF p_ack_status NOT IN ('available', 'unavailable') THEN
        RAISE EXCEPTION 'حالة الاستجابة غير صالحة.';
    END IF;

    SELECT * INTO v_booking
    FROM public.bookings
    WHERE id = p_booking_id AND agency_id = v_agency.id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'الحجز غير موجود.';
    END IF;

    IF v_booking.status NOT IN ('payment_uploaded', 'payment_verified', 'confirmed') THEN
        RAISE EXCEPTION 'لا يمكن تعديل التوفر في هذه المرحلة.';
    END IF;

    PERFORM set_config('karya.allow_internal_booking_mutation', 'on', true);
    UPDATE public.bookings
    SET
        agency_ack_status = p_ack_status,
        agency_ack_at = NOW(),
        agency_ack_note = NULLIF(TRIM(COALESCE(p_note, '')), ''),
        updated_at = NOW()
    WHERE id = p_booking_id;
    PERFORM set_config('karya.allow_internal_booking_mutation', 'off', true);

    IF p_ack_status = 'available' AND v_booking.status = 'payment_verified' THEN
        PERFORM public.transition_booking_status(p_booking_id, 'confirmed', 'agency', v_agency.id::TEXT, p_note);
    END IF;

    IF p_ack_status = 'unavailable' AND v_booking.agency_ack_status <> 'unavailable' THEN
        UPDATE public.agencies
        SET
            strike_count = COALESCE(strike_count, 0) + 1,
            cancelled_by_agency_count = COALESCE(cancelled_by_agency_count, 0) + 1,
            last_strike_at = NOW()
        WHERE id = v_agency.id;
        PERFORM public.recalculate_agency_trust_score(v_agency.id);
    END IF;

    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.agency_confirm_booking(
    p_agency_id UUID,
    p_pin TEXT DEFAULT NULL,
    p_booking_id UUID DEFAULT NULL,
    p_note TEXT DEFAULT NULL,
    p_session_token TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_agency public.agencies;
    v_booking RECORD;
BEGIN
    v_agency := public.verify_agency_credentials(p_agency_id, p_pin, p_session_token);

    SELECT * INTO v_booking
    FROM public.bookings
    WHERE id = p_booking_id AND agency_id = v_agency.id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'الحجز غير موجود.';
    END IF;

    IF v_booking.status NOT IN ('payment_uploaded', 'payment_verified') THEN
        RAISE EXCEPTION 'لا يمكن تأكيد هذا الحجز في حالته الحالية.';
    END IF;

    PERFORM set_config('karya.allow_internal_booking_mutation', 'on', true);
    UPDATE public.bookings
    SET
        agency_ack_status = 'available',
        agency_ack_at = NOW(),
        agency_ack_note = COALESCE(NULLIF(TRIM(COALESCE(p_note, '')), ''), agency_ack_note),
        updated_at = NOW()
    WHERE id = p_booking_id;
    PERFORM set_config('karya.allow_internal_booking_mutation', 'off', true);

    IF v_booking.status = 'payment_verified' THEN
        PERFORM public.transition_booking_status(p_booking_id, 'confirmed', 'agency', v_agency.id::TEXT, p_note);
    ELSE
        PERFORM public.log_audit_event('agency', v_agency.id::TEXT, 'booking_precheck_confirmed', 'booking', p_booking_id::TEXT, '{}'::JSONB);
    END IF;

    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.agency_reject_booking(
    p_agency_id UUID,
    p_pin TEXT DEFAULT NULL,
    p_booking_id UUID DEFAULT NULL,
    p_reason TEXT DEFAULT NULL,
    p_session_token TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_agency public.agencies;
    v_booking RECORD;
    v_clean_reason TEXT := COALESCE(NULLIF(TRIM(COALESCE(p_reason, '')), ''), 'اعتذرت الوكالة عن عدم توفر السيارة.');
BEGIN
    v_agency := public.verify_agency_credentials(p_agency_id, p_pin, p_session_token);

    SELECT * INTO v_booking
    FROM public.bookings
    WHERE id = p_booking_id AND agency_id = v_agency.id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'الحجز غير موجود.';
    END IF;

    IF v_booking.status NOT IN ('payment_uploaded', 'payment_verified', 'confirmed') THEN
        RAISE EXCEPTION 'لا يمكن رفض الحجز في هذه المرحلة.';
    END IF;

    PERFORM set_config('karya.allow_internal_booking_mutation', 'on', true);
    UPDATE public.bookings
    SET
        agency_ack_status = 'unavailable',
        agency_ack_at = NOW(),
        rejected_reason = v_clean_reason,
        agency_ack_note = v_clean_reason,
        refund_allowed_by_admin = true,
        updated_at = NOW()
    WHERE id = p_booking_id;
    PERFORM set_config('karya.allow_internal_booking_mutation', 'off', true);

    PERFORM public.transition_booking_status(p_booking_id, 'rejected', 'agency', v_agency.id::TEXT, v_clean_reason);

    UPDATE public.agencies
    SET
        strike_count = COALESCE(strike_count, 0) + 1,
        cancelled_by_agency_count = COALESCE(cancelled_by_agency_count, 0) + 1,
        last_strike_at = NOW()
    WHERE id = v_agency.id;

    PERFORM public.recalculate_agency_trust_score(v_agency.id);
    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.agency_mark_ready_for_pickup(
    p_agency_id UUID,
    p_pin TEXT DEFAULT NULL,
    p_booking_id UUID DEFAULT NULL,
    p_session_token TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_agency public.agencies;
    v_booking RECORD;
BEGIN
    v_agency := public.verify_agency_credentials(p_agency_id, p_pin, p_session_token);

    SELECT * INTO v_booking
    FROM public.bookings
    WHERE id = p_booking_id AND agency_id = v_agency.id
    FOR UPDATE;

    IF NOT FOUND OR v_booking.status NOT IN ('payment_verified', 'confirmed') THEN
        RAISE EXCEPTION 'يجب أن يكون الحجز مؤكد الدفع أولاً قبل تجهيز السيارة للاستلام.';
    END IF;

    PERFORM set_config('karya.allow_internal_booking_mutation', 'on', true);
    UPDATE public.bookings
    SET agency_ack_status = 'available', updated_at = NOW()
    WHERE id = p_booking_id;
    PERFORM set_config('karya.allow_internal_booking_mutation', 'off', true);

    PERFORM public.transition_booking_status(p_booking_id, 'ready_for_pickup', 'agency', v_agency.id::TEXT, 'تجهيز السيارة للاستلام');
    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.agency_report_customer_issue(
    p_agency_id UUID,
    p_pin TEXT DEFAULT NULL,
    p_booking_id UUID DEFAULT NULL,
    p_issue_type TEXT DEFAULT NULL,
    p_note TEXT DEFAULT NULL,
    p_session_token TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_agency public.agencies;
    v_booking RECORD;
BEGIN
    v_agency := public.verify_agency_credentials(p_agency_id, p_pin, p_session_token);

    IF p_issue_type NOT IN ('invalid_license', 'customer_no_show') THEN
        RAISE EXCEPTION 'نوع التبليغ غير صالح.';
    END IF;

    SELECT * INTO v_booking
    FROM public.bookings
    WHERE id = p_booking_id AND agency_id = v_agency.id
    FOR UPDATE;

    IF NOT FOUND OR v_booking.status NOT IN ('payment_verified', 'confirmed', 'ready_for_pickup') THEN
        RAISE EXCEPTION 'يمكن التبليغ فقط على الحجوزات المؤكدة قبل التسليم.';
    END IF;

    PERFORM set_config('karya.allow_internal_booking_mutation', 'on', true);
    UPDATE public.bookings
    SET
        dispute_flag = p_issue_type,
        agency_ack_note = COALESCE(NULLIF(TRIM(COALESCE(p_note, '')), ''), agency_ack_note),
        updated_at = NOW()
    WHERE id = p_booking_id;
    PERFORM set_config('karya.allow_internal_booking_mutation', 'off', true);

    PERFORM public.log_audit_event('agency', v_agency.id::TEXT, 'customer_issue_reported', 'booking', p_booking_id::TEXT, jsonb_build_object('issue_type', p_issue_type));
    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.agency_confirm_car_delivery(
    p_agency_id UUID,
    p_pin TEXT DEFAULT NULL,
    p_booking_id UUID DEFAULT NULL,
    p_checklist JSONB DEFAULT NULL,
    p_session_token TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_agency public.agencies;
    v_booking RECORD;
BEGIN
    v_agency := public.verify_agency_credentials(p_agency_id, p_pin, p_session_token);

    SELECT * INTO v_booking
    FROM public.bookings
    WHERE id = p_booking_id AND agency_id = v_agency.id
    FOR UPDATE;

    IF NOT FOUND OR v_booking.status NOT IN ('payment_verified', 'confirmed', 'ready_for_pickup') THEN
        RAISE EXCEPTION 'لا يمكن تأكيد التسليم قبل تأكيد دفع التسبيق من الإدارة.';
    END IF;

    PERFORM set_config('karya.allow_internal_booking_mutation', 'on', true);
    UPDATE public.bookings
    SET
        agency_confirmed_handover = true,
        delivery_checklist = COALESCE(p_checklist, delivery_checklist),
        updated_at = NOW()
    WHERE id = p_booking_id;
    PERFORM set_config('karya.allow_internal_booking_mutation', 'off', true);

    PERFORM public.transition_booking_status(p_booking_id, 'car_delivered', 'agency', v_agency.id::TEXT, 'توثيق تسليم السيارة');
    RETURN v_booking.id;
END;
$$;

CREATE OR REPLACE FUNCTION public.agency_mark_rental_in_progress(
    p_agency_id UUID,
    p_pin TEXT DEFAULT NULL,
    p_booking_id UUID DEFAULT NULL,
    p_session_token TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_agency public.agencies;
    v_booking RECORD;
BEGIN
    v_agency := public.verify_agency_credentials(p_agency_id, p_pin, p_session_token);

    SELECT * INTO v_booking
    FROM public.bookings
    WHERE id = p_booking_id AND agency_id = v_agency.id
    FOR UPDATE;

    IF NOT FOUND OR v_booking.status <> 'car_delivered' THEN
        RAISE EXCEPTION 'يجب توثيق تسليم السيارة أولاً.';
    END IF;

    PERFORM public.transition_booking_status(p_booking_id, 'rental_in_progress', 'agency', v_agency.id::TEXT, 'بداية سريان الكراء');
    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.agency_confirm_car_return(
    p_agency_id UUID,
    p_pin TEXT DEFAULT NULL,
    p_booking_id UUID DEFAULT NULL,
    p_return_checklist JSONB DEFAULT NULL,
    p_complete_immediately BOOLEAN DEFAULT true,
    p_session_token TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_agency public.agencies;
    v_booking RECORD;
    v_target_status TEXT;
BEGIN
    v_agency := public.verify_agency_credentials(p_agency_id, p_pin, p_session_token);

    SELECT * INTO v_booking
    FROM public.bookings
    WHERE id = p_booking_id AND agency_id = v_agency.id
    FOR UPDATE;

    IF NOT FOUND OR v_booking.status NOT IN ('car_delivered', 'rental_in_progress', 'returned') THEN
        RAISE EXCEPTION 'لا يمكن تأكيد إرجاع السيارة في هذه المرحلة.';
    END IF;

    v_target_status := CASE WHEN p_complete_immediately THEN 'completed' ELSE 'returned' END;

    PERFORM set_config('karya.allow_internal_booking_mutation', 'on', true);
    UPDATE public.bookings
    SET
        return_checklist = COALESCE(p_return_checklist, return_checklist),
        updated_at = NOW()
    WHERE id = p_booking_id;
    PERFORM set_config('karya.allow_internal_booking_mutation', 'off', true);

    PERFORM public.transition_booking_status(p_booking_id, v_target_status, 'agency', v_agency.id::TEXT, 'توثيق إرجاع السيارة');

    IF v_booking.status <> 'returned' THEN
        UPDATE public.agencies
        SET completed_bookings_count = COALESCE(completed_bookings_count, 0) + 1
        WHERE id = v_agency.id;
        PERFORM public.recalculate_agency_trust_score(v_agency.id);
    END IF;

    RETURN true;
END;
$$;

-- 5. ADMIN RPCs (Executed via Server API service_role or authenticated Supabase Admin)
CREATE OR REPLACE FUNCTION public.admin_get_dashboard_data(p_admin_pin TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_bookings JSONB;
    v_payouts JSONB;
    v_agencies JSONB;
    v_catalog JSONB;
    v_available_cars JSONB;
    v_settings JSONB;
    v_complaints JSONB;
    v_audit_logs JSONB;
BEGIN
    IF NOT public.is_admin_or_pin(p_admin_pin) THEN
        RAISE EXCEPTION 'غير مصرح لك بالوصول لبيانات الإدارة.';
    END IF;

    SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::JSONB) INTO v_bookings
    FROM (
        SELECT
            b.*,
            a.name AS agency_name,
            a.phone AS agency_phone,
            c.brand AS car_brand,
            c.model AS car_model,
            COALESCE(c.city, a.city) AS car_city
        FROM public.bookings b
        LEFT JOIN public.agencies a ON a.id = b.agency_id
        LEFT JOIN public.agency_cars c ON c.id = b.agency_car_id
        ORDER BY b.created_at DESC
    ) t;

    SELECT COALESCE(jsonb_agg(row_to_json(p)), '[]'::JSONB) INTO v_payouts
    FROM (
        SELECT * FROM public.payouts ORDER BY created_at DESC
    ) p;

    SELECT COALESCE(jsonb_agg(row_to_json(ag)), '[]'::JSONB) INTO v_agencies
    FROM (
        SELECT
            id, name, phone, city, verification_status, rating_avg, rating_count,
            terms_accepted_at, COALESCE(strike_count, 0) AS strike_count, last_strike_at,
            COALESCE(trust_score, 70) AS trust_score,
            COALESCE(is_trusted_badge, false) AS is_trusted_badge,
            COALESCE(boost_priority, 0) AS boost_priority,
            commission_override,
            COALESCE(warning_count, 0) AS warning_count,
            COALESCE(restriction_level, 'none') AS restriction_level,
            COALESCE(completed_bookings_count, 0) AS completed_bookings_count,
            COALESCE(cancelled_by_agency_count, 0) AS cancelled_by_agency_count,
            additional_terms,
            created_at
        FROM public.agencies
        ORDER BY created_at DESC
    ) ag;

    SELECT COALESCE(jsonb_agg(row_to_json(cat)), '[]'::JSONB) INTO v_catalog
    FROM (
        SELECT * FROM public.car_catalog ORDER BY brand ASC, model ASC
    ) cat;

    SELECT COALESCE(jsonb_agg(row_to_json(ac)), '[]'::JSONB) INTO v_available_cars
    FROM (
        SELECT
            c.id AS car_id,
            c.agency_id,
            a.name AS agency_name,
            a.phone AS agency_phone,
            c.brand,
            c.model,
            c.city,
            c.daily_price,
            COALESCE(c.deposit_amount, 0) AS deposit_amount
        FROM public.agency_cars c
        JOIN public.agencies a ON a.id = c.agency_id
        WHERE c.status = 'available'
          AND a.verification_status = 'verified'
          AND COALESCE(a.restriction_level, 'none') <> 'suspended'
        ORDER BY c.city ASC, c.daily_price ASC
    ) ac;

    SELECT row_to_json(s)::JSONB INTO v_settings
    FROM public.platform_settings s WHERE s.id = 1;

    SELECT COALESCE(jsonb_agg(row_to_json(cp)), '[]'::JSONB) INTO v_complaints
    FROM (
        SELECT
            bc.*,
            a.name AS agency_name
        FROM public.booking_complaints bc
        LEFT JOIN public.agencies a ON a.id = bc.agency_id
        ORDER BY bc.created_at DESC
        LIMIT 200
    ) cp;

    SELECT COALESCE(jsonb_agg(row_to_json(al)), '[]'::JSONB) INTO v_audit_logs
    FROM (
        SELECT * FROM public.audit_logs ORDER BY created_at DESC LIMIT 200
    ) al;

    RETURN jsonb_build_object(
        'bookings', v_bookings,
        'payouts', v_payouts,
        'agencies', v_agencies,
        'catalog', v_catalog,
        'available_cars', v_available_cars,
        'platform_settings', v_settings,
        'complaints', v_complaints,
        'audit_logs', v_audit_logs
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_verify_payment(
    p_booking_id UUID,
    p_admin_pin TEXT DEFAULT NULL,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_booking public.bookings;
    v_clean_idem TEXT := NULLIF(TRIM(COALESCE(p_idempotency_key, '')), '');
BEGIN
    IF NOT public.is_admin_or_pin(p_admin_pin) THEN
        RAISE EXCEPTION 'غير مصرح لك بهذه العملية';
    END IF;

    IF v_clean_idem IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.idempotency_keys
        WHERE scope = 'admin_verify_payment' AND idempotency_key = v_clean_idem AND expires_at > NOW()
    ) THEN
        RETURN true;
    END IF;

    SELECT * INTO v_booking FROM public.bookings WHERE id = p_booking_id FOR UPDATE;
    IF NOT FOUND OR v_booking.status <> 'payment_uploaded' THEN
        RAISE EXCEPTION 'الحجز غير جاهز للتحقق من الدفع';
    END IF;

    PERFORM public.transition_booking_status(p_booking_id, 'payment_verified', 'admin', 'admin', 'التحقق من استلام تسبيق 10%');

    IF v_clean_idem IS NOT NULL THEN
        INSERT INTO public.idempotency_keys (scope, idempotency_key, response_json)
        VALUES ('admin_verify_payment', v_clean_idem, jsonb_build_object('ok', true))
        ON CONFLICT (scope, idempotency_key) DO NOTHING;
    END IF;

    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_verify_agency(
    p_agency_id UUID,
    p_status TEXT,
    p_admin_pin TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
    IF NOT public.is_admin_or_pin(p_admin_pin) THEN
        RAISE EXCEPTION 'غير مصرح لك بهذه العملية';
    END IF;

    IF p_status NOT IN ('pending', 'verified', 'suspended') THEN
        RAISE EXCEPTION 'حالة التوثيق غير صالحة';
    END IF;

    UPDATE public.agencies
    SET
        verification_status = p_status,
        restriction_level = CASE
            WHEN p_status = 'suspended' THEN 'suspended'
            WHEN p_status = 'verified' AND restriction_level = 'suspended' THEN 'none'
            ELSE restriction_level
        END
    WHERE id = p_agency_id;

    PERFORM public.recalculate_agency_trust_score(p_agency_id);
    PERFORM public.log_audit_event('admin', 'admin', 'agency_verification_changed', 'agency', p_agency_id::TEXT, jsonb_build_object('status', p_status));
    RETURN FOUND;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_update_platform_settings(
    p_settings JSONB,
    p_admin_pin TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_updated public.platform_settings;
BEGIN
    IF NOT public.is_admin_or_pin(p_admin_pin) THEN
        RAISE EXCEPTION 'غير مصرح لك بتعديل إعدادات المنصة.';
    END IF;

    IF (p_settings ->> 'max_deposit_amount') IS NOT NULL
       AND ((p_settings ->> 'max_deposit_amount')::NUMERIC < 0 OR (p_settings ->> 'max_deposit_amount')::NUMERIC > 3000) THEN
        RAISE EXCEPTION 'الحد الأقصى للضمانة المالية يجب أن يكون بين 0 و 3000 درهم.';
    END IF;

    IF (p_settings ->> 'min_license_years') IS NOT NULL
       AND ((p_settings ->> 'min_license_years')::INTEGER < 1 OR (p_settings ->> 'min_license_years')::INTEGER > 10) THEN
        RAISE EXCEPTION 'أقدمية رخصة السياقة يجب أن تكون بين سنة و 10 سنوات.';
    END IF;

    UPDATE public.platform_settings
    SET
        deposit_options = COALESCE(p_settings -> 'deposit_options', deposit_options),
        max_deposit_amount = LEAST(3000, COALESCE((p_settings ->> 'max_deposit_amount')::NUMERIC, max_deposit_amount)),
        allow_zero_deposit = COALESCE((p_settings ->> 'allow_zero_deposit')::BOOLEAN, allow_zero_deposit),
        allow_check_guarantee = COALESCE((p_settings ->> 'allow_check_guarantee')::BOOLEAN, allow_check_guarantee),
        cheque_policy_note = COALESCE(NULLIF(p_settings ->> 'cheque_policy_note', ''), cheque_policy_note),
        min_license_years = COALESCE((p_settings ->> 'min_license_years')::INTEGER, min_license_years),
        quick_price_filters = COALESCE(p_settings -> 'quick_price_filters', quick_price_filters),
        price_alert_threshold_pct = COALESCE((p_settings ->> 'price_alert_threshold_pct')::NUMERIC, price_alert_threshold_pct),
        price_alert_min_sample = COALESCE((p_settings ->> 'price_alert_min_sample')::INTEGER, price_alert_min_sample),
        default_commission_rate = COALESCE((p_settings ->> 'default_commission_rate')::NUMERIC, default_commission_rate),
        ranking_weights = COALESCE(p_settings -> 'ranking_weights', ranking_weights),
        updated_at = NOW()
    WHERE id = 1
    RETURNING * INTO v_updated;

    PERFORM public.log_audit_event('admin', 'admin', 'platform_settings_updated', 'platform_settings', '1', p_settings);
    RETURN row_to_json(v_updated)::JSONB;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_manage_agency_perks(
    p_agency_id UUID,
    p_is_trusted_badge BOOLEAN DEFAULT NULL,
    p_boost_priority INTEGER DEFAULT NULL,
    p_commission_override NUMERIC DEFAULT NULL,
    p_restriction_level TEXT DEFAULT NULL,
    p_reset_warnings BOOLEAN DEFAULT false,
    p_admin_pin TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
    IF NOT public.is_admin_or_pin(p_admin_pin) THEN
        RAISE EXCEPTION 'غير مصرح لك بهذه العملية.';
    END IF;

    IF p_restriction_level IS NOT NULL AND p_restriction_level NOT IN ('none', 'restricted', 'suspended') THEN
        RAISE EXCEPTION 'مستوى التقييد غير صالح.';
    END IF;

    UPDATE public.agencies
    SET
        is_trusted_badge = COALESCE(p_is_trusted_badge, is_trusted_badge),
        boost_priority = COALESCE(p_boost_priority, boost_priority),
        commission_override = CASE
            WHEN p_commission_override IS NOT NULL AND p_commission_override <= 0 THEN NULL
            WHEN p_commission_override IS NOT NULL THEN p_commission_override
            ELSE commission_override
        END,
        restriction_level = COALESCE(p_restriction_level, restriction_level),
        verification_status = CASE
            WHEN p_restriction_level = 'suspended' THEN 'suspended'
            WHEN p_restriction_level = 'none' AND verification_status = 'suspended' THEN 'verified'
            ELSE verification_status
        END,
        warning_count = CASE WHEN p_reset_warnings THEN 0 ELSE warning_count END,
        strike_count = CASE WHEN p_reset_warnings THEN 0 ELSE strike_count END
    WHERE id = p_agency_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'الوكالة غير موجودة.';
    END IF;

    PERFORM public.recalculate_agency_trust_score(p_agency_id);
    PERFORM public.log_audit_event(
        'admin', 'admin', 'agency_perks_updated', 'agency', p_agency_id::TEXT,
        jsonb_build_object(
            'is_trusted_badge', p_is_trusted_badge,
            'boost_priority', p_boost_priority,
            'restriction_level', p_restriction_level,
            'reset_warnings', p_reset_warnings
        )
    );
    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_handle_complaint(
    p_complaint_id UUID,
    p_enforcement_action TEXT,
    p_admin_note TEXT DEFAULT NULL,
    p_admin_pin TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_complaint RECORD;
    v_warnings INTEGER;
BEGIN
    IF NOT public.is_admin_or_pin(p_admin_pin) THEN
        RAISE EXCEPTION 'غير مصرح لك بهذه العملية.';
    END IF;

    IF p_enforcement_action NOT IN ('none', 'warning', 'restriction', 'suspension', 'dismissed') THEN
        RAISE EXCEPTION 'إجراء المعالجة غير صالح.';
    END IF;

    SELECT * INTO v_complaint FROM public.booking_complaints WHERE id = p_complaint_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'الشكوى غير موجودة.';
    END IF;

    UPDATE public.booking_complaints
    SET
        status = CASE WHEN p_enforcement_action = 'dismissed' THEN 'dismissed' ELSE 'resolved' END,
        enforcement_action = p_enforcement_action,
        admin_note = NULLIF(TRIM(COALESCE(p_admin_note, '')), ''),
        resolved_at = NOW()
    WHERE id = p_complaint_id;

    IF v_complaint.agency_id IS NOT NULL AND p_enforcement_action IN ('warning', 'restriction', 'suspension') THEN
        UPDATE public.agencies
        SET
            warning_count = COALESCE(warning_count, 0) + 1,
            strike_count = COALESCE(strike_count, 0) + 1,
            last_strike_at = NOW()
        WHERE id = v_complaint.agency_id
        RETURNING warning_count INTO v_warnings;

        IF p_enforcement_action = 'suspension' OR COALESCE(v_warnings, 0) >= 3 THEN
            UPDATE public.agencies
            SET restriction_level = 'suspended', verification_status = 'suspended', is_trusted_badge = false
            WHERE id = v_complaint.agency_id;
        ELSIF p_enforcement_action = 'restriction' OR COALESCE(v_warnings, 0) >= 2 THEN
            UPDATE public.agencies
            SET restriction_level = 'restricted', is_trusted_badge = false
            WHERE id = v_complaint.agency_id;
        END IF;

        PERFORM public.recalculate_agency_trust_score(v_complaint.agency_id);
    END IF;

    PERFORM public.log_audit_event(
        'admin', 'admin', 'complaint_handled', 'booking_complaint', p_complaint_id::TEXT,
        jsonb_build_object('action', p_enforcement_action, 'agency_id', v_complaint.agency_id)
    );
    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_reassign_booking(
    p_booking_id UUID,
    p_target_car_id UUID,
    p_admin_pin TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_booking RECORD;
    v_target_car RECORD;
    v_end_at TIMESTAMPTZ;
BEGIN
    IF NOT public.is_admin_or_pin(p_admin_pin) THEN
        RAISE EXCEPTION 'غير مصرح لك بهذه العملية';
    END IF;

    SELECT * INTO v_booking
    FROM public.bookings
    WHERE id = p_booking_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'الحجز غير موجود.';
    END IF;

    IF v_booking.status NOT IN ('payment_uploaded', 'payment_verified', 'confirmed', 'rejected', 'refund_requested') THEN
        RAISE EXCEPTION 'لا يمكن تحويل الحجز في هذه المرحلة.';
    END IF;

    SELECT c.*, a.verification_status, COALESCE(a.restriction_level, 'none') AS restriction_level, a.name AS target_agency_name
    INTO v_target_car
    FROM public.agency_cars c
    JOIN public.agencies a ON a.id = c.agency_id
    WHERE c.id = p_target_car_id
    FOR UPDATE OF c;

    IF NOT FOUND OR v_target_car.status <> 'available' OR v_target_car.verification_status <> 'verified' OR v_target_car.restriction_level = 'suspended' THEN
        RAISE EXCEPTION 'السيارة أو الوكالة البديلة غير متاحة أو غير موثقة.';
    END IF;

    IF v_target_car.agency_id = v_booking.agency_id THEN
        RAISE EXCEPTION 'السيارة المختارة تابعة لنفس الوكالة الحالية.';
    END IF;

    v_end_at := v_booking.delivery_at + make_interval(hours => v_booking.days * 24);
    IF EXISTS (
        SELECT 1
        FROM public.bookings b
        WHERE b.agency_car_id = v_target_car.id
          AND b.id <> v_booking.id
          AND b.status IN ('payment_uploaded', 'payment_verified', 'confirmed', 'ready_for_pickup', 'car_delivered', 'rental_in_progress', 'refund_requested')
          AND b.delivery_at < v_end_at
          AND b.return_at > v_booking.delivery_at
    ) THEN
        RAISE EXCEPTION 'السيارة البديلة محجوزة في نفس التواريخ.';
    END IF;

    IF v_booking.agency_id IS NOT NULL AND v_booking.agency_ack_status <> 'unavailable' THEN
        UPDATE public.agencies
        SET
            strike_count = COALESCE(strike_count, 0) + 1,
            cancelled_by_agency_count = COALESCE(cancelled_by_agency_count, 0) + 1,
            last_strike_at = NOW()
        WHERE id = v_booking.agency_id;
        PERFORM public.recalculate_agency_trust_score(v_booking.agency_id);
    END IF;

    PERFORM set_config('karya.allow_internal_booking_mutation', 'on', true);

    BEGIN
        UPDATE public.bookings
        SET
            reassigned_from_agency_id = COALESCE(reassigned_from_agency_id, agency_id),
            reassigned_at = NOW(),
            agency_id = v_target_car.agency_id,
            agency_car_id = v_target_car.id,
            agency_ack_status = 'pending',
            agency_ack_at = NULL,
            agency_ack_note = 'تم تحويل الحجز إليكم من الإدارة لتلبية طلب العميل.',
            dispute_flag = NULL,
            refund_allowed_by_admin = false,
            updated_at = NOW()
        WHERE id = p_booking_id;
    EXCEPTION
        WHEN exclusion_violation THEN
            PERFORM set_config('karya.allow_internal_booking_mutation', 'off', true);
            RAISE EXCEPTION 'السيارة البديلة محجوزة في نفس التواريخ.';
    END;

    PERFORM set_config('karya.allow_internal_booking_mutation', 'off', true);

    IF v_booking.status IN ('refund_requested', 'rejected') THEN
        PERFORM public.transition_booking_status(p_booking_id, 'payment_verified', 'admin', 'admin', 'إعادة توجيه الحجز لوكالة بديلة');
    ELSE
        PERFORM public.log_audit_event('admin', 'admin', 'booking_reassigned', 'booking', p_booking_id::TEXT, jsonb_build_object('target_car_id', p_target_car_id));
    END IF;

    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_allow_refund(
    p_booking_id UUID,
    p_admin_pin TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
    IF NOT public.is_admin_or_pin(p_admin_pin) THEN
        RAISE EXCEPTION 'غير مصرح لك بهذه العملية';
    END IF;

    PERFORM set_config('karya.allow_internal_booking_mutation', 'on', true);
    UPDATE public.bookings
    SET refund_allowed_by_admin = true,
        updated_at = NOW()
    WHERE id = p_booking_id
      AND status IN ('payment_uploaded', 'payment_verified', 'confirmed', 'rejected');
    PERFORM set_config('karya.allow_internal_booking_mutation', 'off', true);

    IF NOT FOUND THEN
        RAISE EXCEPTION 'الحجز غير موجود أو لا يقبل فتح الاسترجاع في هذه المرحلة.';
    END IF;

    PERFORM public.log_audit_event('admin', 'admin', 'refund_allowed_by_admin', 'booking', p_booking_id::TEXT, '{}'::JSONB);
    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_reset_agency_pin(
    p_agency_id UUID,
    p_new_pin TEXT,
    p_admin_pin TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_clean_pin TEXT := TRIM(COALESCE(p_new_pin, ''));
BEGIN
    IF NOT public.is_admin_or_pin(p_admin_pin) THEN
        RAISE EXCEPTION 'غير مصرح لك بهذه العملية';
    END IF;

    IF LENGTH(v_clean_pin) < 4 THEN
        RAISE EXCEPTION 'الرمز السري المؤقت يجب أن يتكون من 4 أرقام أو رموز على الأقل.';
    END IF;

    UPDATE public.agencies
    SET pin_hash = extensions.crypt(v_clean_pin, extensions.gen_salt('bf'))
    WHERE id = p_agency_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'الوكالة غير موجودة.';
    END IF;

    -- Revoke existing agency sessions
    UPDATE public.agency_sessions
    SET revoked_at = NOW()
    WHERE agency_id = p_agency_id AND revoked_at IS NULL;

    PERFORM public.log_audit_event('admin', 'admin', 'agency_pin_reset', 'agency', p_agency_id::TEXT, '{}'::JSONB);
    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_mark_payout_sent(
    p_payout_id UUID,
    p_admin_pin TEXT DEFAULT NULL,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_payout RECORD;
    v_clean_idem TEXT := NULLIF(TRIM(COALESCE(p_idempotency_key, '')), '');
BEGIN
    IF NOT public.is_admin_or_pin(p_admin_pin) THEN
        RAISE EXCEPTION 'غير مصرح لك بهذه العملية';
    END IF;

    IF v_clean_idem IS NOT NULL AND EXISTS (
        SELECT 1 FROM public.idempotency_keys
        WHERE scope = 'admin_mark_payout_sent' AND idempotency_key = v_clean_idem AND expires_at > NOW()
    ) THEN
        RETURN true;
    END IF;

    UPDATE public.payouts
    SET status = 'sent', sent_at = NOW()
    WHERE id = p_payout_id
    RETURNING * INTO v_payout;

    IF NOT FOUND THEN
        RETURN false;
    END IF;

    IF v_payout.transfer_type = 'customer_refund' AND v_payout.booking_id IS NOT NULL THEN
        PERFORM public.transition_booking_status(v_payout.booking_id, 'refunded', 'admin', 'admin', 'تحويل مبلغ الاسترجاع');
    END IF;

    PERFORM public.log_audit_event('admin', 'admin', 'payout_sent', 'payout', p_payout_id::TEXT, jsonb_build_object('booking_id', v_payout.booking_id));

    IF v_clean_idem IS NOT NULL THEN
        INSERT INTO public.idempotency_keys (scope, idempotency_key, response_json)
        VALUES ('admin_mark_payout_sent', v_clean_idem, jsonb_build_object('ok', true))
        ON CONFLICT (scope, idempotency_key) DO NOTHING;
    END IF;

    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_upsert_catalog_car(
    p_brand TEXT,
    p_model TEXT,
    p_category TEXT DEFAULT 'Économique',
    p_seats INTEGER DEFAULT 5,
    p_default_fuel TEXT DEFAULT 'diesel',
    p_default_transmission TEXT DEFAULT 'manual',
    p_image_url TEXT DEFAULT NULL,
    p_admin_pin TEXT DEFAULT NULL
)
RETURNS public.car_catalog
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_row public.car_catalog;
BEGIN
    IF NOT public.is_admin_or_pin(p_admin_pin) THEN
        RAISE EXCEPTION 'غير مصرح لك بتعديل الكتالوج المركزي.';
    END IF;

    INSERT INTO public.car_catalog (
        brand, model, category, seats, default_fuel, default_transmission, image_url
    ) VALUES (
        TRIM(p_brand),
        TRIM(p_model),
        COALESCE(NULLIF(TRIM(p_category), ''), 'Économique'),
        COALESCE(p_seats, 5),
        COALESCE(NULLIF(TRIM(p_default_fuel), ''), 'diesel'),
        COALESCE(NULLIF(TRIM(p_default_transmission), ''), 'manual'),
        NULLIF(TRIM(COALESCE(p_image_url, '')), '')
    )
    ON CONFLICT (LOWER(TRIM(brand)), LOWER(TRIM(model)))
    DO UPDATE SET
        category = EXCLUDED.category,
        seats = EXCLUDED.seats,
        default_fuel = EXCLUDED.default_fuel,
        default_transmission = EXCLUDED.default_transmission,
        image_url = COALESCE(EXCLUDED.image_url, public.car_catalog.image_url)
    RETURNING * INTO v_row;

    RETURN v_row;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_delete_catalog_car(
    p_catalog_id UUID,
    p_admin_pin TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
    IF NOT public.is_admin_or_pin(p_admin_pin) THEN
        RAISE EXCEPTION 'غير مصرح لك بحذف موديل من الكتالوج.';
    END IF;

    DELETE FROM public.car_catalog WHERE id = p_catalog_id;
    RETURN FOUND;
END;
$$;

-- Restrict sensitive admin & agency RPCs from direct anon abuse
REVOKE ALL ON FUNCTION public.verify_admin_pin(TEXT) FROM anon, public;
GRANT EXECUTE ON FUNCTION public.verify_admin_pin(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.create_agency_session(UUID, INTEGER) FROM anon, authenticated, public;
GRANT EXECUTE ON FUNCTION public.create_agency_session(UUID, INTEGER) TO service_role;
REVOKE ALL ON FUNCTION public.verify_agency_session_token(TEXT) FROM anon, authenticated, public;
GRANT EXECUTE ON FUNCTION public.verify_agency_session_token(TEXT) TO service_role;
REVOKE ALL ON FUNCTION public.revoke_agency_session(TEXT) FROM anon, authenticated, public;
GRANT EXECUTE ON FUNCTION public.revoke_agency_session(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.register_agency_by_phone(TEXT, TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, BOOLEAN) FROM anon, public;
GRANT EXECUTE ON FUNCTION public.register_agency_by_phone(TEXT, TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, BOOLEAN) TO service_role;

REVOKE ALL ON FUNCTION public.login_agency_by_phone(TEXT, TEXT) FROM anon, public;
GRANT EXECUTE ON FUNCTION public.login_agency_by_phone(TEXT, TEXT) TO service_role;

GRANT EXECUTE ON FUNCTION public.agency_get_cars(UUID, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_add_catalog_car(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, INTEGER, INTEGER, TEXT, NUMERIC, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_update_car(UUID, TEXT, UUID, NUMERIC, TEXT, NUMERIC, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_delete_car(UUID, TEXT, UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_update_profile(UUID, TEXT, TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_change_pin(UUID, TEXT, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_delete_account(UUID, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_get_bookings(UUID, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_respond_precheck(UUID, TEXT, UUID, TEXT, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_confirm_booking(UUID, TEXT, UUID, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_reject_booking(UUID, TEXT, UUID, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_mark_ready_for_pickup(UUID, TEXT, UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_report_customer_issue(UUID, TEXT, UUID, TEXT, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_confirm_car_delivery(UUID, TEXT, UUID, JSONB, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_mark_rental_in_progress(UUID, TEXT, UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.agency_confirm_car_return(UUID, TEXT, UUID, JSONB, BOOLEAN, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_get_dashboard_data(TEXT) FROM anon, public;
REVOKE ALL ON FUNCTION public.admin_verify_payment(UUID, TEXT, TEXT) FROM anon, public;
REVOKE ALL ON FUNCTION public.admin_verify_agency(UUID, TEXT, TEXT) FROM anon, public;
REVOKE ALL ON FUNCTION public.admin_update_platform_settings(JSONB, TEXT) FROM anon, public;
REVOKE ALL ON FUNCTION public.admin_manage_agency_perks(UUID, BOOLEAN, INTEGER, NUMERIC, TEXT, BOOLEAN, TEXT) FROM anon, public;
REVOKE ALL ON FUNCTION public.admin_handle_complaint(UUID, TEXT, TEXT, TEXT) FROM anon, public;
REVOKE ALL ON FUNCTION public.admin_reassign_booking(UUID, UUID, TEXT) FROM anon, public;
REVOKE ALL ON FUNCTION public.admin_allow_refund(UUID, TEXT) FROM anon, public;
REVOKE ALL ON FUNCTION public.admin_reset_agency_pin(UUID, TEXT, TEXT) FROM anon, public;
REVOKE ALL ON FUNCTION public.admin_mark_payout_sent(UUID, TEXT, TEXT) FROM anon, public;
REVOKE ALL ON FUNCTION public.admin_upsert_catalog_car(TEXT, TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT, TEXT) FROM anon, public;
REVOKE ALL ON FUNCTION public.admin_delete_catalog_car(UUID, TEXT) FROM anon, public;

GRANT EXECUTE ON FUNCTION public.admin_get_dashboard_data(TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_verify_payment(UUID, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_verify_agency(UUID, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_update_platform_settings(JSONB, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_manage_agency_perks(UUID, BOOLEAN, INTEGER, NUMERIC, TEXT, BOOLEAN, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_handle_complaint(UUID, TEXT, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_reassign_booking(UUID, UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_allow_refund(UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_reset_agency_pin(UUID, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_mark_payout_sent(UUID, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_upsert_catalog_car(TEXT, TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_delete_catalog_car(UUID, TEXT) TO authenticated, service_role;

COMMIT;
