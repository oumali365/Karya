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
