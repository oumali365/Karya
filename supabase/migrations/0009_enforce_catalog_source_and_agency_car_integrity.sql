-- ============================================================================
-- Karya Migration 0009: Catalog Source Enforcement & Agency Car Integrity
-- Phase 02 / Batch 01:
-- 1. Enforces mandatory catalog_id on public.agency_cars with ON DELETE RESTRICT
--    and safe non-destructive migration compatibility for legacy NULL rows.
-- 2. Adds BEFORE INSERT OR UPDATE trigger preventing NULL catalog_id or
--    independent brand/model overrides outside public.car_catalog.
-- 3. Protects referenced car_catalog entries inside admin_delete_catalog_car.
-- 4. Hardens public.agency_add_catalog_car and public.agency_update_car with
--    strict server-side catalog lookup and attribute validation.
-- ============================================================================
BEGIN;

-- 1. INDEX & FOREIGN KEY HARDENING (ON DELETE RESTRICT)
CREATE INDEX IF NOT EXISTS idx_agency_cars_catalog
    ON public.agency_cars(catalog_id);

DO $$
DECLARE
    v_conname TEXT;
BEGIN
    FOR v_conname IN
        SELECT con.conname
        FROM pg_constraint con
        JOIN pg_class rel ON rel.oid = con.conrelid
        JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
        WHERE nsp.nspname = 'public'
          AND rel.relname = 'agency_cars'
          AND con.contype = 'f'
          AND con.confrelid = 'public.car_catalog'::regclass
    LOOP
        EXECUTE format('ALTER TABLE public.agency_cars DROP CONSTRAINT %I', v_conname);
    END LOOP;
END $$;

ALTER TABLE public.agency_cars
    ADD CONSTRAINT agency_cars_catalog_id_fkey
    FOREIGN KEY (catalog_id) REFERENCES public.car_catalog(id) ON DELETE RESTRICT;

-- 2. NON-DESTRUCTIVE NOT NULL & RANGE INTEGRITY ON public.agency_cars
DO $$
DECLARE
    v_null_catalog_count BIGINT := 0;
    v_bad_seats_count BIGINT := 0;
    v_bad_year_count BIGINT := 0;
    v_bad_price_count BIGINT := 0;
BEGIN
    ALTER TABLE public.agency_cars
        DROP CONSTRAINT IF EXISTS agency_cars_catalog_id_not_null,
        DROP CONSTRAINT IF EXISTS agency_cars_seats_range_check,
        DROP CONSTRAINT IF EXISTS agency_cars_model_year_range_check,
        DROP CONSTRAINT IF EXISTS agency_cars_daily_price_valid_check;

    SELECT COUNT(*) INTO v_null_catalog_count
    FROM public.agency_cars
    WHERE catalog_id IS NULL;

    IF v_null_catalog_count = 0 THEN
        ALTER TABLE public.agency_cars
            ALTER COLUMN catalog_id SET NOT NULL,
            ADD CONSTRAINT agency_cars_catalog_id_not_null CHECK (catalog_id IS NOT NULL);
    ELSE
        -- Safe compatibility strategy: block all NEW/UPDATED NULL catalog_id rows
        -- immediately without deleting or fabricating historical agency inventory.
        ALTER TABLE public.agency_cars
            ADD CONSTRAINT agency_cars_catalog_id_not_null CHECK (catalog_id IS NOT NULL) NOT VALID;
        RAISE WARNING 'Karya 0009 compatibility notice: % historical row(s) in public.agency_cars have NULL catalog_id. New inserts/updates require a valid catalog_id; remediate legacy rows explicitly against public.car_catalog before validating agency_cars_catalog_id_not_null.', v_null_catalog_count;
    END IF;

    SELECT COUNT(*) INTO v_bad_seats_count
    FROM public.agency_cars
    WHERE seats IS NULL OR seats < 2 OR seats > 9;

    IF v_bad_seats_count = 0 THEN
        ALTER TABLE public.agency_cars
            ADD CONSTRAINT agency_cars_seats_range_check CHECK (seats >= 2 AND seats <= 9);
    ELSE
        ALTER TABLE public.agency_cars
            ADD CONSTRAINT agency_cars_seats_range_check CHECK (seats >= 2 AND seats <= 9) NOT VALID;
    END IF;

    SELECT COUNT(*) INTO v_bad_year_count
    FROM public.agency_cars
    WHERE model_year IS NOT NULL AND (model_year < 2015 OR model_year > 2100);

    IF v_bad_year_count = 0 THEN
        ALTER TABLE public.agency_cars
            ADD CONSTRAINT agency_cars_model_year_range_check
            CHECK (model_year IS NULL OR (model_year >= 2015 AND model_year <= 2100));
    ELSE
        ALTER TABLE public.agency_cars
            ADD CONSTRAINT agency_cars_model_year_range_check
            CHECK (model_year IS NULL OR (model_year >= 2015 AND model_year <= 2100)) NOT VALID;
    END IF;

    SELECT COUNT(*) INTO v_bad_price_count
    FROM public.agency_cars
    WHERE daily_price IS NULL OR daily_price = 'NaN'::NUMERIC OR daily_price <= 0 OR daily_price > 100000;

    IF v_bad_price_count = 0 THEN
        ALTER TABLE public.agency_cars
            ADD CONSTRAINT agency_cars_daily_price_valid_check
            CHECK (daily_price <> 'NaN'::NUMERIC AND daily_price > 0 AND daily_price <= 100000);
    ELSE
        ALTER TABLE public.agency_cars
            ADD CONSTRAINT agency_cars_daily_price_valid_check
            CHECK (daily_price <> 'NaN'::NUMERIC AND daily_price > 0 AND daily_price <= 100000) NOT VALID;
    END IF;
END $$;

-- 3. DATABASE-LEVEL TRIGGER ENFORCING CATALOG IDENTITY CONSISTENCY
CREATE OR REPLACE FUNCTION public.enforce_agency_car_catalog_integrity()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_catalog public.car_catalog;
BEGIN
    IF TG_OP = 'INSERT'
       OR NEW.catalog_id IS DISTINCT FROM OLD.catalog_id
       OR NEW.brand IS DISTINCT FROM OLD.brand
       OR NEW.model IS DISTINCT FROM OLD.model THEN
        IF NEW.catalog_id IS NULL THEN
            RAISE EXCEPTION 'معرف الموديل في الكتالوج المركزي (catalog_id) إلزامي لكل سيارة وكالة.';
        END IF;

        SELECT * INTO v_catalog
        FROM public.car_catalog
        WHERE id = NEW.catalog_id;

        IF NOT FOUND
           OR NULLIF(TRIM(COALESCE(v_catalog.brand, '')), '') IS NULL
           OR NULLIF(TRIM(COALESCE(v_catalog.model, '')), '') IS NULL THEN
            RAISE EXCEPTION 'الموديل المرجعي غير موجود في الكتالوج المركزي للمنصة.';
        END IF;

        IF NULLIF(TRIM(COALESCE(NEW.brand, '')), '') IS NULL THEN
            NEW.brand := TRIM(v_catalog.brand);
        END IF;

        IF NULLIF(TRIM(COALESCE(NEW.model, '')), '') IS NULL THEN
            NEW.model := TRIM(v_catalog.model);
        END IF;

        IF LOWER(TRIM(NEW.brand)) <> LOWER(TRIM(v_catalog.brand))
           OR LOWER(TRIM(NEW.model)) <> LOWER(TRIM(v_catalog.model)) THEN
            RAISE EXCEPTION 'لا يمكن تعديل العلامة التجارية أو الموديل بشكل مستقل عن سجل الكتالوج المركزي.';
        END IF;

        -- Normalize canonical catalog casing
        NEW.brand := TRIM(v_catalog.brand);
        NEW.model := TRIM(v_catalog.model);
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_agency_car_catalog_integrity ON public.agency_cars;
CREATE TRIGGER trg_enforce_agency_car_catalog_integrity
    BEFORE INSERT OR UPDATE ON public.agency_cars
    FOR EACH ROW EXECUTE FUNCTION public.enforce_agency_car_catalog_integrity();

-- 4. PROTECT REFERENCED CATALOG ENTRIES IN admin_delete_catalog_car
CREATE OR REPLACE FUNCTION public.admin_delete_catalog_car(
    p_catalog_id UUID,
    p_admin_pin TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_ref_count INTEGER := 0;
BEGIN
    IF NOT public.is_admin_or_pin(p_admin_pin) THEN
        RAISE EXCEPTION 'غير مصرح لك بحذف موديل من الكتالوج.';
    END IF;

    IF p_catalog_id IS NULL THEN
        RAISE EXCEPTION 'معرف موديل الكتالوج مطلوب.';
    END IF;

    SELECT COUNT(*) INTO v_ref_count
    FROM public.agency_cars
    WHERE catalog_id = p_catalog_id;

    IF v_ref_count > 0 THEN
        RAISE EXCEPTION 'لا يمكن حذف هذا الموديل من الكتالوج لوجود % سيارة مرتبطة به لدى الوكالات.', v_ref_count;
    END IF;

    DELETE FROM public.car_catalog WHERE id = p_catalog_id;
    IF FOUND THEN
        PERFORM public.log_audit_event(
            'admin',
            'admin',
            'catalog_car_deleted',
            'car_catalog',
            p_catalog_id::TEXT,
            '{}'::JSONB
        );
        RETURN true;
    END IF;

    RETURN false;
END;
$$;

REVOKE ALL ON FUNCTION public.admin_delete_catalog_car(UUID, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_delete_catalog_car(UUID, TEXT) TO authenticated, service_role;

-- 5. HARDENED agency_add_catalog_car RPC (Mandatory catalog_id, strict attribute validation)
-- Note: Parameters following p_pin DEFAULT NULL must retain defaults in PostgreSQL syntax;
-- p_catalog_id IS NULL is strictly rejected at runtime before any catalog lookup or insert.
-- Client-supplied p_brand, p_model, and p_image_url are ignored; brand, model, and default
-- image are derived strictly from public.car_catalog.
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

REVOKE ALL ON FUNCTION public.agency_add_catalog_car(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, INTEGER, INTEGER, TEXT, NUMERIC, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_add_catalog_car(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, INTEGER, INTEGER, TEXT, NUMERIC, TEXT) TO authenticated, service_role;

-- 6. HARDEN agency_update_car NUMERIC & STATUS VALIDATION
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

REVOKE ALL ON FUNCTION public.agency_update_car(UUID, TEXT, UUID, NUMERIC, TEXT, NUMERIC, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.agency_update_car(UUID, TEXT, UUID, NUMERIC, TEXT, NUMERIC, TEXT) TO authenticated, service_role;

COMMIT;
