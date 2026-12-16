-- ============================================================================
-- Karya Core Migration 0005: Agency Auth, Sessions, Fleet, Profile & Booking RPCs
-- Consolidates agency session auth, suspended-agency enforcement, catalog/deposit
-- guards, logo & v2 profile management, closure compatibility, and handover/QR RPCs.
-- ============================================================================
BEGIN;

-- 1. AGENCY SESSION MANAGEMENT & CREDENTIAL VERIFICATION
CREATE OR REPLACE FUNCTION public.create_agency_session(
    p_agency_id UUID,
    p_ttl_hours INTEGER DEFAULT 168
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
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
SET search_path = pg_catalog, public, extensions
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

    SELECT * INTO v_agency
    FROM public.agencies
    WHERE id = v_sess.agency_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'الوكالة غير موجودة.';
    END IF;

    IF public.is_agency_suspended(v_agency.verification_status, v_agency.restriction_level) THEN
        RAISE EXCEPTION 'حساب الوكالة موقوف حالياً ولا يمكن استخدام الجلسة.';
    END IF;

    UPDATE public.agency_sessions
    SET last_used_at = NOW()
    WHERE id = v_sess.id;

    RETURN v_agency;
END;
$$;

CREATE OR REPLACE FUNCTION public.revoke_agency_session(p_session_token TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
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

CREATE OR REPLACE FUNCTION public.verify_agency_credentials(
    p_agency_id UUID,
    p_pin TEXT DEFAULT NULL,
    p_session_token TEXT DEFAULT NULL
)
RETURNS public.agencies
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
    v_agency public.agencies;
BEGIN
    IF NULLIF(TRIM(COALESCE(p_session_token, '')), '') IS NOT NULL THEN
        v_agency := public.verify_agency_session_token(p_session_token);
        IF p_agency_id IS NOT NULL AND v_agency.id <> p_agency_id THEN
            RAISE EXCEPTION 'عدم تطابق هوية الوكالة مع الجلسة.';
        END IF;
        IF public.is_agency_suspended(v_agency.verification_status, v_agency.restriction_level) THEN
            RAISE EXCEPTION 'حساب الوكالة موقوف حالياً ولا يمكن تنفيذ عمليات الوكالة.';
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

    IF public.is_agency_suspended(v_agency.verification_status, v_agency.restriction_level) THEN
        RAISE EXCEPTION 'حساب الوكالة موقوف حالياً ولا يمكن تنفيذ عمليات الوكالة.';
    END IF;

    RETURN v_agency;
END;
$$;

-- 2. AGENCY REGISTRATION & LOGIN (Issues opaque session_token; blocks suspended accounts)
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
SET search_path = pg_catalog, public, extensions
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
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
    v_norm_phone TEXT := REGEXP_REPLACE(COALESCE(p_phone, ''), '[^0-9]', '', 'g');
    v_clean_pin TEXT := TRIM(COALESCE(p_pin, ''));
    v_agency RECORD;
    v_token TEXT;
BEGIN
    IF v_norm_phone = '' OR v_clean_pin = '' THEN
        RAISE EXCEPTION 'رقم الهاتف أو الرمز السري غير صحيح.';
    END IF;

    SELECT * INTO v_agency
    FROM public.agencies a
    WHERE REGEXP_REPLACE(a.phone, '[^0-9]', '', 'g') = v_norm_phone
      AND a.pin_hash IS NOT NULL
      AND a.pin_hash = extensions.crypt(v_clean_pin, a.pin_hash);

    IF NOT FOUND THEN
        RAISE EXCEPTION 'رقم الهاتف أو الرمز السري غير صحيح.';
    END IF;

    IF public.is_agency_suspended(v_agency.verification_status, v_agency.restriction_level) THEN
        RAISE EXCEPTION 'حساب الوكالة موقوف حالياً ولا يمكن تسجيل الدخول. يرجى التواصل مع إدارة المنصة.';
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

-- 3. AGENCY FLEET, PROFILE, LOGO, PIN & ACCOUNT CLOSURE RPCs
CREATE OR REPLACE FUNCTION public.agency_get_cars(
    p_agency_id UUID,
    p_pin TEXT DEFAULT NULL,
    p_session_token TEXT DEFAULT NULL
)
RETURNS SETOF public.agency_cars
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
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
    p_deposit_amount NUMERIC DEFAULT NULL,
    p_session_token TEXT DEFAULT NULL
)
RETURNS public.agency_cars
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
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
    v_agency := public.verify_agency_credentials(p_agency_id, p_pin, p_session_token);

    IF v_agency.restriction_level = 'suspended' OR v_agency.verification_status = 'suspended' THEN
        RAISE EXCEPTION 'حساب الوكالة موقوف حالياً ولا يمكن إضافة سيارات جديدة.';
    END IF;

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

    v_brand := TRIM(v_catalog.brand);
    v_model := TRIM(v_catalog.model);
    v_img := COALESCE(NULLIF(TRIM(COALESCE(v_catalog.image_url, '')), ''), '');
    v_gallery := CASE WHEN v_img <> '' THEN ARRAY[v_img] ELSE '{}'::TEXT[] END;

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
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
    v_agency public.agencies;
    v_daily_price NUMERIC(10,2) := NULL;
    v_deposit NUMERIC(10,2) := NULL;
    v_status TEXT := NULL;
    v_updated public.agency_cars;
BEGIN
    v_agency := public.verify_agency_credentials(p_agency_id, p_pin, p_session_token);

    IF p_car_id IS NULL THEN
        RAISE EXCEPTION 'معرف السيارة مطلوب.';
    END IF;

    IF p_daily_price IS NOT NULL THEN
        IF p_daily_price = 'NaN'::NUMERIC OR p_daily_price <= 0 OR p_daily_price > 100000 THEN
            RAISE EXCEPTION 'السعر اليومي يجب أن يكون أكبر من 0 درهم (وبحد أقصى 100000 درهم).';
        END IF;
        v_daily_price := ROUND(p_daily_price, 2);
        IF v_daily_price <= 0 THEN
            RAISE EXCEPTION 'السعر اليومي يجب أن يكون أكبر من 0 درهم.';
        END IF;
    END IF;

    IF p_deposit_amount IS NOT NULL THEN
        IF p_deposit_amount = 'NaN'::NUMERIC OR p_deposit_amount < 0 OR p_deposit_amount > 3000 THEN
            RAISE EXCEPTION 'قيمة الضمانة المالية غير صالحة.';
        END IF;
        v_deposit := ROUND(p_deposit_amount, 2);
    END IF;

    IF p_status IS NOT NULL THEN
        v_status := LOWER(TRIM(p_status));
        IF v_status NOT IN ('available', 'unavailable') THEN
            RAISE EXCEPTION 'حالة السيارة غير صالحة.';
        END IF;
    END IF;

    UPDATE public.agency_cars
    SET
        daily_price = COALESCE(v_daily_price, daily_price),
        status = COALESCE(v_status, status),
        deposit_amount = COALESCE(v_deposit, deposit_amount)
    WHERE id = p_car_id
      AND agency_id = v_agency.id
    RETURNING * INTO v_updated;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'السيارة غير موجودة ضمن أسطول وكالتك.';
    END IF;

    PERFORM public.recalculate_agency_trust_score(v_agency.id);
    PERFORM public.log_audit_event(
        'agency',
        v_agency.id::TEXT,
        'car_updated',
        'agency_car',
        p_car_id::TEXT,
        jsonb_build_object(
            'daily_price', v_updated.daily_price,
            'deposit_amount', v_updated.deposit_amount,
            'status', v_updated.status
        )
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
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
    v_agency public.agencies;
    v_car public.agency_cars;
    v_deleted INTEGER;
BEGIN
    v_agency := public.verify_agency_credentials(p_agency_id, p_pin, p_session_token);

    IF p_car_id IS NULL THEN
        RAISE EXCEPTION 'معرف السيارة مطلوب.';
    END IF;

    SELECT *
    INTO v_car
    FROM public.agency_cars
    WHERE id = p_car_id
      AND agency_id = v_agency.id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'السيارة غير موجودة ضمن أسطول وكالتك.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.bookings b
        WHERE b.agency_car_id = v_car.id
          AND (
              b.status IN (
                  'payment_uploaded',
                  'payment_verified',
                  'confirmed',
                  'ready_for_pickup',
                  'car_delivered',
                  'rental_in_progress',
                  'refund_requested',
                  'disputed'
              )
              OR (
                  b.status = 'pending_payment'
                  AND (b.expires_at IS NULL OR b.expires_at > NOW())
              )
          )
    ) THEN
        RAISE EXCEPTION 'لا يمكن حذف سيارة مرتبطة بحجوزات نشطة أو نزاعات غير محسومة. يمكنك جعلها غير متاحة مؤقتاً.';
    END IF;

    DELETE FROM public.agency_cars
    WHERE id = v_car.id
      AND agency_id = v_agency.id;

    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    RETURN v_deleted > 0;
END;
$$;

-- Legacy profile RPC signature preserved for backward compatibility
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
SET search_path = pg_catalog, public, extensions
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

CREATE OR REPLACE FUNCTION public.agency_update_profile_v2(
    p_agency_id UUID,
    p_name TEXT,
    p_phone TEXT,
    p_city TEXT,
    p_lat DOUBLE PRECISION,
    p_lng DOUBLE PRECISION,
    p_additional_terms TEXT,
    p_session_token TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
    v_agency public.agencies;
    v_updated public.agencies;
    v_norm_phone TEXT := REGEXP_REPLACE(COALESCE(p_phone, ''), '[^0-9]', '', 'g');
BEGIN
    v_agency := public.verify_agency_credentials(p_agency_id, NULL, p_session_token);

    IF LENGTH(TRIM(COALESCE(p_name, ''))) < 2 OR LENGTH(TRIM(COALESCE(p_name, ''))) > 120 THEN
        RAISE EXCEPTION 'اسم الوكالة غير صالح.';
    END IF;

    IF LENGTH(v_norm_phone) < 8 OR LENGTH(v_norm_phone) > 15 THEN
        RAISE EXCEPTION 'رقم الهاتف غير صالح.';
    END IF;

    IF NULLIF(TRIM(COALESCE(p_city, '')), '') IS NULL OR LENGTH(TRIM(p_city)) > 80 THEN
        RAISE EXCEPTION 'المدينة غير صالحة.';
    END IF;

    IF (p_lat IS NULL) <> (p_lng IS NULL)
       OR (p_lat IS NOT NULL AND (p_lat < -90 OR p_lat > 90))
       OR (p_lng IS NOT NULL AND (p_lng < -180 OR p_lng > 180)) THEN
        RAISE EXCEPTION 'إحداثيات الموقع غير صالحة.';
    END IF;

    IF LENGTH(COALESCE(p_additional_terms, '')) > 2000 THEN
        RAISE EXCEPTION 'الشروط الإضافية تتجاوز الطول المسموح.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.agencies a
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
        latitude = p_lat,
        longitude = p_lng,
        additional_terms = NULLIF(TRIM(COALESCE(p_additional_terms, '')), ''),
        updated_at = NOW()
    WHERE id = v_agency.id
    RETURNING * INTO v_updated;

    UPDATE public.agency_cars
    SET city = v_updated.city,
        latitude = v_updated.latitude,
        longitude = v_updated.longitude
    WHERE agency_id = v_updated.id;

    RETURN jsonb_build_object(
        'id', v_updated.id,
        'name', v_updated.name,
        'phone', v_updated.phone,
        'city', v_updated.city,
        'latitude', v_updated.latitude,
        'longitude', v_updated.longitude,
        'logo_url', v_updated.logo_url,
        'verification_status', v_updated.verification_status,
        'rating_avg', v_updated.rating_avg,
        'rating_count', v_updated.rating_count,
        'terms_accepted_at', v_updated.terms_accepted_at,
        'trust_score', v_updated.trust_score,
        'is_trusted_badge', v_updated.is_trusted_badge,
        'restriction_level', v_updated.restriction_level,
        'strike_count', v_updated.strike_count,
        'warning_count', v_updated.warning_count,
        'commission_override', v_updated.commission_override,
        'completed_bookings_count', v_updated.completed_bookings_count,
        'cancelled_by_agency_count', v_updated.cancelled_by_agency_count,
        'boost_priority', v_updated.boost_priority,
        'additional_terms', v_updated.additional_terms,
        'created_at', v_updated.created_at
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.agency_set_logo_v1(
    p_agency_id UUID,
    p_logo_path TEXT,
    p_session_token TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
    v_agency public.agencies;
    v_updated public.agencies;
    v_clean_logo TEXT := NULLIF(TRIM(COALESCE(p_logo_path, '')), '');
    v_expected_prefix TEXT;
BEGIN
    v_agency := public.verify_agency_credentials(p_agency_id, NULL, p_session_token);

    IF public.is_agency_suspended(v_agency.verification_status, v_agency.restriction_level) THEN
        RAISE EXCEPTION 'حساب الوكالة موقوف حالياً ولا يمكن تنفيذ هذه العملية.';
    END IF;

    IF v_clean_logo IS NOT NULL THEN
        v_clean_logo := LOWER(v_clean_logo);
        v_expected_prefix := 'logos/' || LOWER(v_agency.id::TEXT) || '/';

        IF v_clean_logo !~ '^logos/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|webp|jpg)$' THEN
            RAISE EXCEPTION 'مسار الشعار غير صالح.';
        END IF;

        IF LEFT(v_clean_logo, LENGTH(v_expected_prefix)) <> v_expected_prefix THEN
            RAISE EXCEPTION 'مسار الشعار لا يطابق هوية الوكالة.';
        END IF;
    END IF;

    UPDATE public.agencies
    SET
        logo_url = v_clean_logo,
        updated_at = NOW()
    WHERE id = v_agency.id
    RETURNING * INTO v_updated;

    PERFORM public.log_audit_event(
        'agency',
        v_agency.id::TEXT,
        CASE WHEN v_clean_logo IS NULL THEN 'agency_logo_removed' ELSE 'agency_logo_updated' END,
        'agency',
        v_agency.id::TEXT,
        jsonb_build_object(
            'previous_logo_url', v_agency.logo_url,
            'new_logo_url', v_clean_logo
        )
    );

    RETURN jsonb_build_object(
        'id', v_updated.id,
        'name', v_updated.name,
        'phone', v_updated.phone,
        'city', v_updated.city,
        'latitude', v_updated.latitude,
        'longitude', v_updated.longitude,
        'logo_url', v_updated.logo_url,
        'verification_status', v_updated.verification_status,
        'rating_avg', v_updated.rating_avg,
        'rating_count', v_updated.rating_count,
        'terms_accepted_at', v_updated.terms_accepted_at,
        'trust_score', v_updated.trust_score,
        'is_trusted_badge', v_updated.is_trusted_badge,
        'restriction_level', v_updated.restriction_level,
        'strike_count', v_updated.strike_count,
        'warning_count', v_updated.warning_count,
        'commission_override', v_updated.commission_override,
        'completed_bookings_count', v_updated.completed_bookings_count,
        'cancelled_by_agency_count', v_updated.cancelled_by_agency_count,
        'boost_priority', v_updated.boost_priority,
        'additional_terms', v_updated.additional_terms,
        'created_at', v_updated.created_at
    );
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
SET search_path = pg_catalog, public, extensions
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
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
    v_agency public.agencies;
    v_previous_internal_mutation TEXT;
BEGIN
    v_agency := public.verify_agency_credentials(p_agency_id, p_pin, p_session_token);

    IF v_agency.pin_hash IS NULL
       OR v_agency.pin_hash <> extensions.crypt(TRIM(COALESCE(p_pin, '')), v_agency.pin_hash) THEN
        RAISE EXCEPTION 'الرمز السري غير صحيح لتأكيد حذف الوكالة.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.bookings b
        WHERE b.agency_id = v_agency.id
          AND (
              b.status IN (
                  'payment_uploaded',
                  'payment_verified',
                  'confirmed',
                  'ready_for_pickup',
                  'car_delivered',
                  'rental_in_progress',
                  'refund_requested',
                  'disputed'
              )
              OR (
                  b.status = 'pending_payment'
                  AND (b.expires_at IS NULL OR b.expires_at > NOW())
              )
          )
    ) THEN
        RAISE EXCEPTION 'لا يمكن حذف الوكالة حالياً لوجود حجوزات نشطة أو نزاعات غير محسومة.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.booking_complaints bc
        LEFT JOIN public.bookings b ON b.id = bc.booking_id
        WHERE bc.status IN ('open', 'under_review')
          AND (bc.agency_id = v_agency.id OR b.agency_id = v_agency.id)
    ) THEN
        RAISE EXCEPTION 'لا يمكن حذف الوكالة حالياً لوجود شكاوى مفتوحة أو قيد المراجعة.';
    END IF;

    PERFORM public.log_audit_event(
        'agency',
        v_agency.id::TEXT,
        'agency_account_closed',
        'agency',
        v_agency.id::TEXT,
        jsonb_build_object('closure_guard', 'stage_1_7', 'internal_booking_mutation', 'scoped')
    );

    v_previous_internal_mutation :=
        current_setting('karya.allow_internal_booking_mutation', true);

    PERFORM set_config('karya.allow_internal_booking_mutation', 'on', true);
    DELETE FROM public.agencies WHERE id = v_agency.id;
    PERFORM set_config(
        'karya.allow_internal_booking_mutation',
        COALESCE(v_previous_internal_mutation, 'off'),
        true
    );

    RETURN true;
END;
$$;

-- 4. AGENCY BOOKINGS, PII MASKING, LIFECYCLE & QR VOUCHER VERIFICATION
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
SET search_path = pg_catalog, public, extensions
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
SET search_path = pg_catalog, public, extensions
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
SET search_path = pg_catalog, public, extensions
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
SET search_path = pg_catalog, public, extensions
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
SET search_path = pg_catalog, public, extensions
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
SET search_path = pg_catalog, public, extensions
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
SET search_path = pg_catalog, public, extensions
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
SET search_path = pg_catalog, public, extensions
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
SET search_path = pg_catalog, public, extensions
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

    IF v_target_status = 'completed' THEN
        PERFORM public.settle_booking_internal(p_booking_id, v_booking.commission_amount, 0);
    END IF;

    IF v_booking.status <> 'returned' THEN
        UPDATE public.agencies
        SET completed_bookings_count = COALESCE(completed_bookings_count, 0) + 1
        WHERE id = v_agency.id;
        PERFORM public.recalculate_agency_trust_score(v_agency.id);
    END IF;

    RETURN true;
END;
$$;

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
        'voucher_last_verified_at', v_verified_at,
        'delivery_checklist', v_booking.delivery_checklist,
        'return_checklist', v_booking.return_checklist
    );
END;
$$;

COMMIT;
