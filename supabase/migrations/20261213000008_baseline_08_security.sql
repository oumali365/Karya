-- ============================================================================
-- Karya Migration 0008: Security & RLS Execution Verification Hardening
-- Enforces zero-trust function permissions, locks down core lifecycle & settlement RPCs,
-- and verifies sensitive column revocations across all core tables.
-- ============================================================================
BEGIN;

-- 1. LOCK DOWN CORE LIFECYCLE, SETTLEMENT, CRON & SESSION INTERNAL RPCs TO service_role ONLY
REVOKE ALL ON FUNCTION public.transition_booking_status(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transition_booking_status(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.settle_booking_internal(UUID, NUMERIC, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_booking_internal(UUID, NUMERIC, NUMERIC) TO service_role;

REVOKE ALL ON FUNCTION public.auto_complete_returned_bookings(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auto_complete_returned_bookings(INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.expire_stale_pending_bookings(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_stale_pending_bookings(INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.verify_admin_pin(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_admin_pin(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.create_agency_session(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_agency_session(UUID, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.verify_agency_session_token(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_agency_session_token(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.revoke_agency_session(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_agency_session(TEXT) TO service_role;

-- 2. LOCK DOWN ADMIN RPCs FROM PUBLIC / ANON (Guarded inside by is_admin_or_pin)
REVOKE ALL ON FUNCTION public.admin_reject_payment(UUID, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_reject_payment(UUID, TEXT, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_resolve_dispute(UUID, TEXT, NUMERIC, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_resolve_dispute(UUID, TEXT, NUMERIC, TEXT, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_mark_payout_sent(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_mark_payout_sent(UUID, TEXT, TEXT, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_upsert_platform_bank(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, BOOLEAN, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_upsert_platform_bank(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, BOOLEAN, TEXT) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.admin_toggle_platform_bank(UUID, BOOLEAN, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_toggle_platform_bank(UUID, BOOLEAN, TEXT) TO authenticated, service_role;

-- 3. VERIFY SENSITIVE COLUMN & TABLE REVOCATIONS
REVOKE SELECT (customer_refund_rib, customer_access_token_hash) ON public.bookings FROM anon, authenticated;
REVOKE SELECT (recipient_rib) ON public.payouts FROM anon, authenticated;
REVOKE SELECT (pin_hash, bank_name, bank_account_holder, bank_rib) ON public.agencies FROM anon, authenticated;
REVOKE SELECT (phone, whatsapp_phone, commercial_register) ON public.agencies FROM anon;
REVOKE SELECT (pin_hash) ON public.platform_admins FROM anon, authenticated;

-- 4. LOG HARDENING EVENT USING CANONICAL audit_logs SCHEMA
SELECT public.log_audit_event(
    'system',
    'migration_0008',
    'security_rls_verification_applied',
    'system',
    '0008',
    jsonb_build_object(
        'status', 'success',
        'hardened_functions', ARRAY[
            'transition_booking_status',
            'settle_booking_internal',
            'auto_complete_returned_bookings',
            'expire_stale_pending_bookings',
            'verify_admin_pin',
            'create_agency_session',
            'verify_agency_session_token',
            'revoke_agency_session',
            'admin_reject_payment',
            'admin_resolve_dispute',
            'admin_mark_payout_sent',
            'admin_upsert_platform_bank',
            'admin_toggle_platform_bank'
        ]
    )
);

COMMIT;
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
-- ============================================================================
-- Karya Migration 0010: Track A — Zero-Trust Permissions & RLS Grants Lockdown
-- 1. Explicitly revokes all column-level and table-level privileges on all 15
--    public tables from PUBLIC, anon, and authenticated, then grants
--    least-privilege SELECT (full or column-scoped) and full service_role access.
-- 2. Restricts all admin_*, agency_*, agency auth/session, and internal/cron
--    functions strictly to service_role.
-- 3. Restricts RLS helper & customer/public RPCs to explicit allowlisted roles
--    (is_admin + 10 customer RPCs -> anon, authenticated, service_role;
--     get_agency_verification_status -> authenticated, service_role).
-- 4. Sets ALTER DEFAULT PRIVILEGES so future functions in public do not grant
--    EXECUTE to PUBLIC automatically.
-- 5. Preserves 0001..0009 and all 7 trigger functions completely untouched.
-- ============================================================================
BEGIN;

-- ----------------------------------------------------------------------------
-- 1. TABLE & COLUMN PRIVILEGES LOCKDOWN (ALL 15 PUBLIC TABLES)
-- ----------------------------------------------------------------------------
-- Explicitly clear any pre-existing column-level privileges before table-level revokes
DO $$
DECLARE
    v_col RECORD;
BEGIN
    FOR v_col IN
        SELECT table_schema, table_name, column_name
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name IN (
              'cities', 'platform_admins', 'platform_banks', 'platform_settings',
              'agencies', 'agency_sessions', 'car_catalog', 'agency_cars',
              'bookings', 'booking_status_history', 'idempotency_keys', 'payouts',
              'agency_reviews', 'booking_complaints', 'audit_logs'
          )
    LOOP
        EXECUTE format(
            'REVOKE ALL (%I) ON TABLE %I.%I FROM PUBLIC, anon, authenticated',
            v_col.column_name,
            v_col.table_schema,
            v_col.table_name
        );
    END LOOP;
END $$;

REVOKE ALL ON TABLE
    public.cities,
    public.platform_admins,
    public.platform_banks,
    public.platform_settings,
    public.agencies,
    public.agency_sessions,
    public.car_catalog,
    public.agency_cars,
    public.bookings,
    public.booking_status_history,
    public.idempotency_keys,
    public.payouts,
    public.agency_reviews,
    public.booking_complaints,
    public.audit_logs
FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE
    public.cities,
    public.platform_admins,
    public.platform_banks,
    public.platform_settings,
    public.agencies,
    public.agency_sessions,
    public.car_catalog,
    public.agency_cars,
    public.bookings,
    public.booking_status_history,
    public.idempotency_keys,
    public.payouts,
    public.agency_reviews,
    public.booking_complaints,
    public.audit_logs
TO service_role;

-- Public & authenticated read-only reference/catalog tables (filtered by RLS)
GRANT SELECT ON TABLE
    public.cities,
    public.platform_banks,
    public.platform_settings,
    public.car_catalog,
    public.agency_cars,
    public.agency_reviews
TO anon, authenticated;

-- Admin-only read tables (filtered by RLS via public.is_admin())
GRANT SELECT ON TABLE
    public.booking_status_history,
    public.booking_complaints,
    public.audit_logs
TO authenticated;

-- Column-scoped SELECT on platform_admins (excludes pin_hash; zero anon access)
GRANT SELECT (
    user_id,
    email,
    full_name,
    created_at
) ON public.platform_admins TO authenticated;

-- Column-scoped SELECT on agencies:
-- anon excludes owner_id, pin_hash, bank_name, bank_account_holder, bank_rib,
-- phone, whatsapp_phone, commercial_register, commission_override,
-- strike_count, last_strike_at, warning_count, cancelled_by_agency_count.
GRANT SELECT (
    id,
    name,
    city,
    address,
    latitude,
    longitude,
    terms_accepted_at,
    verification_status,
    rating_avg,
    rating_count,
    trust_score,
    is_trusted_badge,
    boost_priority,
    restriction_level,
    completed_bookings_count,
    additional_terms,
    created_at,
    updated_at
) ON public.agencies TO anon;

-- authenticated excludes pin_hash, bank_name, bank_account_holder, bank_rib,
-- commission_override, strike_count, last_strike_at, warning_count, cancelled_by_agency_count.
GRANT SELECT (
    id,
    owner_id,
    name,
    phone,
    whatsapp_phone,
    city,
    address,
    latitude,
    longitude,
    terms_accepted_at,
    commercial_register,
    verification_status,
    rating_avg,
    rating_count,
    trust_score,
    is_trusted_badge,
    boost_priority,
    restriction_level,
    completed_bookings_count,
    additional_terms,
    created_at,
    updated_at
) ON public.agencies TO authenticated;

-- Column-scoped SELECT on bookings (authenticated only; excludes
-- customer_refund_rib, customer_access_token_hash, and private receipt_url;
-- zero anon direct table access).
GRANT SELECT (
    id,
    booking_code,
    agency_car_id,
    agency_id,
    customer_user_id,
    customer_name,
    customer_cin,
    customer_phone,
    customer_email,
    customer_license_number,
    customer_license_issue_date,
    pickup_location,
    days,
    daily_price,
    deposit_amount,
    deposit_policy_snapshot,
    min_license_years_required,
    rental_terms_snapshot,
    delivery_at,
    return_at,
    delivery_notes,
    total_amount,
    commission_rate,
    commission_amount,
    agency_payout_amount,
    platform_bank_id,
    selected_bank_code,
    receipt_uploaded_at,
    status,
    agency_ack_status,
    agency_ack_at,
    agency_ack_note,
    reassigned_from_agency_id,
    reassigned_at,
    expires_at,
    dispute_flag,
    refund_allowed_by_admin,
    customer_confirmed_pickup,
    agency_confirmed_handover,
    payment_verified_at,
    agency_confirmed_at,
    ready_for_pickup_at,
    delivered_at,
    rental_started_at,
    returned_at,
    completed_at,
    rejected_reason,
    delivery_checklist,
    return_checklist,
    refund_reason,
    refunded_at,
    created_at,
    updated_at,
    transfer_reference,
    sender_account_name,
    transfer_channel_type,
    payment_rejection_reason,
    settled_at,
    retained_commission_amount,
    refunded_amount
) ON public.bookings TO authenticated;

-- Column-scoped SELECT on payouts (authenticated only; excludes recipient_rib).
GRANT SELECT (
    id,
    booking_id,
    transfer_type,
    agency_id,
    amount,
    recipient_name,
    recipient_bank,
    bank_transfer_reference,
    status,
    notes,
    sent_at,
    created_at
) ON public.payouts TO authenticated;

-- Note: agency_sessions and idempotency_keys intentionally have ZERO grants for PUBLIC, anon, authenticated.
-- Note: No INSERT, UPDATE, or DELETE grants remain on any public table for PUBLIC, anon, or authenticated.

-- ----------------------------------------------------------------------------
-- 2. RLS HELPER FUNCTIONS (ALLOWLISTED)
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_agency_verification_status(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_agency_verification_status(uuid) TO authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 3. PUBLIC & CUSTOMER RPCs (ALLOWLISTED — 10 FUNCTIONS)
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.get_platform_settings() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_platform_settings() TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_nearby_cars(text, double precision, double precision, double precision, timestamptz, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_nearby_cars(text, double precision, double precision, double precision, timestamptz, integer) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.create_booking(uuid, text, text, text, integer, timestamptz, uuid, text, text, text, date, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_booking(uuid, text, text, text, integer, timestamptz, uuid, text, text, text, date, text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.submit_payment_receipt(uuid, text, uuid, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_payment_receipt(uuid, text, uuid, text, text, text, text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.cancel_pending_booking(uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cancel_pending_booking(uuid, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_customer_booking_by_phone(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_customer_booking_by_phone(text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_customer_bookings_by_token(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_customer_bookings_by_token(text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.request_full_refund(uuid, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.request_full_refund(uuid, text, text, text, text, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.submit_booking_review(uuid, text, text, integer, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_booking_review(uuid, text, text, integer, text) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.submit_booking_complaint(uuid, text, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_booking_complaint(uuid, text, text, text, text, text) TO anon, authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 4. ADMIN RPCs LOCKDOWN (16 FUNCTIONS — STRICTLY service_role ONLY)
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.admin_get_dashboard_data(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_dashboard_data(text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_verify_payment(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_verify_payment(uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_verify_agency(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_verify_agency(uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_update_platform_settings(jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_platform_settings(jsonb, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_manage_agency_perks(uuid, boolean, integer, numeric, text, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_manage_agency_perks(uuid, boolean, integer, numeric, text, boolean, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_handle_complaint(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_handle_complaint(uuid, text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_reassign_booking(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reassign_booking(uuid, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_allow_refund(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_allow_refund(uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_reset_agency_pin(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reset_agency_pin(uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_mark_payout_sent(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_mark_payout_sent(uuid, text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_upsert_catalog_car(text, text, text, integer, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_upsert_catalog_car(text, text, text, integer, text, text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_delete_catalog_car(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_catalog_car(uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_reject_payment(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reject_payment(uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_resolve_dispute(uuid, text, numeric, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_resolve_dispute(uuid, text, numeric, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_upsert_platform_bank(uuid, text, text, text, text, text, text, text, integer, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_upsert_platform_bank(uuid, text, text, text, text, text, text, text, integer, boolean, text) TO service_role;

REVOKE ALL ON FUNCTION public.admin_toggle_platform_bank(uuid, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_toggle_platform_bank(uuid, boolean, text) TO service_role;

-- ----------------------------------------------------------------------------
-- 5. AGENCY AUTH, SESSION & AGENCY RPCs LOCKDOWN (22 FUNCTIONS — service_role ONLY)
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.create_agency_session(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_agency_session(uuid, integer) TO service_role;

REVOKE ALL ON FUNCTION public.verify_agency_session_token(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_agency_session_token(text) TO service_role;

REVOKE ALL ON FUNCTION public.revoke_agency_session(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_agency_session(text) TO service_role;

REVOKE ALL ON FUNCTION public.verify_agency_credentials(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_agency_credentials(uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.register_agency_by_phone(text, text, text, text, double precision, double precision, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_agency_by_phone(text, text, text, text, double precision, double precision, boolean) TO service_role;

REVOKE ALL ON FUNCTION public.login_agency_by_phone(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.login_agency_by_phone(text, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_get_cars(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_get_cars(uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_add_catalog_car(uuid, text, uuid, text, text, text, text, text, numeric, integer, integer, text, numeric, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_add_catalog_car(uuid, text, uuid, text, text, text, text, text, numeric, integer, integer, text, numeric, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_update_car(uuid, text, uuid, numeric, text, numeric, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_update_car(uuid, text, uuid, numeric, text, numeric, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_delete_car(uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_delete_car(uuid, text, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_update_profile(uuid, text, text, text, text, double precision, double precision, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_update_profile(uuid, text, text, text, text, double precision, double precision, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_change_pin(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_change_pin(uuid, text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_delete_account(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_delete_account(uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_get_bookings(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_get_bookings(uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_respond_precheck(uuid, text, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_respond_precheck(uuid, text, uuid, text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_confirm_booking(uuid, text, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_confirm_booking(uuid, text, uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_reject_booking(uuid, text, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_reject_booking(uuid, text, uuid, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_mark_ready_for_pickup(uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_mark_ready_for_pickup(uuid, text, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_report_customer_issue(uuid, text, uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_report_customer_issue(uuid, text, uuid, text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_confirm_car_delivery(uuid, text, uuid, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_confirm_car_delivery(uuid, text, uuid, jsonb, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_mark_rental_in_progress(uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_mark_rental_in_progress(uuid, text, uuid, text) TO service_role;

REVOKE ALL ON FUNCTION public.agency_confirm_car_return(uuid, text, uuid, jsonb, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_confirm_car_return(uuid, text, uuid, jsonb, boolean, text) TO service_role;

-- ----------------------------------------------------------------------------
-- 6. INTERNAL, LIFECYCLE, CRON & METRICS FUNCTIONS LOCKDOWN (9 FUNCTIONS — service_role ONLY)
-- ----------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.log_audit_event(text, text, text, text, text, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.log_audit_event(text, text, text, text, text, jsonb, text) TO service_role;

REVOKE ALL ON FUNCTION public.recalculate_agency_trust_score(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recalculate_agency_trust_score(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.verify_admin_pin(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_admin_pin(text) TO service_role;

REVOKE ALL ON FUNCTION public.is_admin_or_pin(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin_or_pin(text) TO service_role;

REVOKE ALL ON FUNCTION public.transition_booking_status(uuid, text, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transition_booking_status(uuid, text, text, text, text, text) TO service_role;

REVOKE ALL ON FUNCTION public.settle_booking_internal(uuid, numeric, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_booking_internal(uuid, numeric, numeric) TO service_role;

REVOKE ALL ON FUNCTION public.expire_stale_pending_bookings(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_stale_pending_bookings(integer) TO service_role;

REVOKE ALL ON FUNCTION public.auto_complete_returned_bookings(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auto_complete_returned_bookings(integer) TO service_role;

REVOKE ALL ON FUNCTION public.get_operational_metrics() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_operational_metrics() TO service_role;

-- Revoke execute on rls_auto_enable if present
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proname = 'rls_auto_enable'
    ) THEN
        REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;
    END IF;
END $$;

-- ----------------------------------------------------------------------------
-- 7. DEFAULT PRIVILEGES HARDENING (PREVENT IMPLICIT PUBLIC EXECUTE ON NEW FUNCTIONS)
-- ----------------------------------------------------------------------------
ALTER DEFAULT PRIVILEGES IN SCHEMA public
    REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

COMMIT;
-- ============================================================================
-- Karya Migration 0011 (SEC-001 RECONCILED): Distributed Rate Limiting (Atomic RPC)
-- 1. Safely creates or reconciles public.rate_limit_buckets without dropping rows,
--    reconciling updated_at default, CHECK constraints, expiry index, RLS, and grants.
-- 2. Implements atomic row-locked check_rate_limit() with exponential cooldown
--    up to 30 minutes (1,800,000 ms), SET search_path = pg_catalog, public,
--    explicit pg_catalog qualification for built-in functions, and automatic
--    window expiration + bounded opportunistic cleanup.
-- 3. Implements reset_rate_limit() and cleanup_expired_rate_limits().
-- 4. Restricts table and all RPCs strictly to service_role (zero-trust 0010).
-- ============================================================================
BEGIN;

-- Revoke CREATE on schema public from PUBLIC, anon, authenticated to prevent
-- insecure schema object creation under search_path resolution.
REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated;

-- 1. RATE LIMIT BUCKETS TABLE (Server/service_role only, safe for pre-existing tables)
CREATE TABLE IF NOT EXISTS public.rate_limit_buckets (
    rate_key TEXT PRIMARY KEY,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    reset_at TIMESTAMPTZ NOT NULL,
    blocked_until TIMESTAMPTZ NOT NULL DEFAULT '-infinity'::TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    CONSTRAINT rate_limit_buckets_attempt_count_check CHECK (attempt_count >= 0),
    CONSTRAINT rate_limit_buckets_key_length_check CHECK (pg_catalog.char_length(rate_key) BETWEEN 1 AND 256)
);

-- Reconcile updated_at default if table pre-existed with a different default
ALTER TABLE public.rate_limit_buckets
    ALTER COLUMN updated_at SET DEFAULT pg_catalog.clock_timestamp();

-- Reconcile expected CHECK constraints via catalog inspection (never by name alone)
DO $$
DECLARE
    v_table_oid OID;
    v_attempt_attnum SMALLINT;
    v_key_attnum SMALLINT;
    v_valid_count INTEGER;
    v_unvalidated_name TEXT;
    v_canonical_conname TEXT;
    v_canonical_contype CHAR(1);
    v_canonical_condef TEXT;
    v_bad_rows BIGINT;
BEGIN
    SELECT c.oid
    INTO v_table_oid
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'rate_limit_buckets'
      AND c.relkind IN ('r', 'p');

    IF v_table_oid IS NULL THEN
        RAISE EXCEPTION 'Expected table public.rate_limit_buckets does not exist';
    END IF;

    SELECT attnum INTO v_attempt_attnum
    FROM pg_catalog.pg_attribute
    WHERE attrelid = v_table_oid AND attname = 'attempt_count' AND NOT attisdropped;

    SELECT attnum INTO v_key_attnum
    FROM pg_catalog.pg_attribute
    WHERE attrelid = v_table_oid AND attname = 'rate_key' AND NOT attisdropped;

    IF v_attempt_attnum IS NULL OR v_key_attnum IS NULL THEN
        RAISE EXCEPTION 'public.rate_limit_buckets is missing required columns attempt_count or rate_key';
    END IF;

    -- A.1: Reconcile attempt_count >= 0 (rate_limit_buckets_attempt_count_check)
    SELECT COUNT(*)
    INTO v_valid_count
    FROM pg_catalog.pg_constraint con
    WHERE con.conrelid = v_table_oid
      AND con.contype = 'c'
      AND con.convalidated IS TRUE
      AND con.conkey = ARRAY[v_attempt_attnum]::SMALLINT[]
      AND pg_catalog.replace(
              pg_catalog.lower(
                  pg_catalog.regexp_replace(
                      pg_catalog.btrim(pg_catalog.pg_get_constraintdef(con.oid)),
                      '\s+', ' ', 'g'
                  )
              ),
              'pg_catalog.', ''
          ) IN (
              'check ((attempt_count >= 0))',
              'check (attempt_count >= 0)',
              'check ((0 <= attempt_count))',
              'check (0 <= attempt_count)'
          );

    IF v_valid_count = 0 THEN
        -- Preflight row check: fail safely with remediation guidance without altering/deleting rows
        SELECT COUNT(*) INTO v_bad_rows
        FROM public.rate_limit_buckets
        WHERE attempt_count IS NULL OR attempt_count < 0;

        IF v_bad_rows > 0 THEN
            RAISE EXCEPTION
                'Cannot reconcile rate_limit_buckets_attempt_count_check: % existing row(s) violate (attempt_count >= 0). Preflight remediation required before applying migration 0011: inspect and fix or archive invalid rows manually; migration rolled back with all rows preserved.',
                v_bad_rows;
        END IF;

        -- Check for an equivalent CHECK constraint that is NOT VALID
        SELECT con.conname
        INTO v_unvalidated_name
        FROM pg_catalog.pg_constraint con
        WHERE con.conrelid = v_table_oid
          AND con.contype = 'c'
          AND con.convalidated IS FALSE
          AND con.conkey = ARRAY[v_attempt_attnum]::SMALLINT[]
          AND pg_catalog.replace(
                  pg_catalog.lower(
                      pg_catalog.regexp_replace(
                          pg_catalog.btrim(pg_catalog.pg_get_constraintdef(con.oid)),
                          '\s+', ' ', 'g'
                      )
                  ),
                  'pg_catalog.', ''
              ) IN (
                  'check ((attempt_count >= 0))',
                  'check (attempt_count >= 0)',
                  'check ((0 <= attempt_count))',
                  'check (0 <= attempt_count)'
              )
        ORDER BY (con.conname = 'rate_limit_buckets_attempt_count_check') DESC, con.conname
        LIMIT 1;

        IF v_unvalidated_name IS NOT NULL THEN
            EXECUTE pg_catalog.format(
                'ALTER TABLE public.rate_limit_buckets VALIDATE CONSTRAINT %I',
                v_unvalidated_name
            );
        ELSE
            -- Explicitly replace canonical-name CHECK constraint if misdefined; never drop unrelated constraints
            SELECT con.conname, con.contype, pg_catalog.pg_get_constraintdef(con.oid)
            INTO v_canonical_conname, v_canonical_contype, v_canonical_condef
            FROM pg_catalog.pg_constraint con
            WHERE con.conrelid = v_table_oid
              AND con.conname = 'rate_limit_buckets_attempt_count_check';

            IF v_canonical_conname IS NOT NULL THEN
                IF v_canonical_contype IS DISTINCT FROM 'c' THEN
                    RAISE EXCEPTION
                        'Canonical constraint name rate_limit_buckets_attempt_count_check exists with non-CHECK type (%): %',
                        v_canonical_contype, v_canonical_condef;
                END IF;

                ALTER TABLE public.rate_limit_buckets
                    DROP CONSTRAINT rate_limit_buckets_attempt_count_check;
            END IF;

            ALTER TABLE public.rate_limit_buckets
                ADD CONSTRAINT rate_limit_buckets_attempt_count_check CHECK (attempt_count >= 0);
        END IF;
    END IF;

    -- Whenever an equivalent valid CHECK exists (including under another name), ensure the canonical
    -- name is not occupied by a non-CHECK constraint and remove only a misdefined CHECK at that name
    SELECT con.conname, con.contype, pg_catalog.pg_get_constraintdef(con.oid)
    INTO v_canonical_conname, v_canonical_contype, v_canonical_condef
    FROM pg_catalog.pg_constraint con
    WHERE con.conrelid = v_table_oid
      AND con.conname = 'rate_limit_buckets_attempt_count_check'
      AND NOT COALESCE(
          (
              con.contype = 'c'
              AND con.convalidated IS TRUE
              AND con.conkey = ARRAY[v_attempt_attnum]::SMALLINT[]
              AND pg_catalog.replace(
                      pg_catalog.lower(
                          pg_catalog.regexp_replace(
                              pg_catalog.btrim(pg_catalog.pg_get_constraintdef(con.oid)),
                              '\s+', ' ', 'g'
                          )
                      ),
                      'pg_catalog.', ''
                  ) IN (
                      'check ((attempt_count >= 0))',
                      'check (attempt_count >= 0)',
                      'check ((0 <= attempt_count))',
                      'check (0 <= attempt_count)'
                  )
          ),
          FALSE
      );

    IF v_canonical_conname IS NOT NULL THEN
        IF v_canonical_contype IS DISTINCT FROM 'c' THEN
            RAISE EXCEPTION
                'Canonical constraint name rate_limit_buckets_attempt_count_check exists with non-CHECK type (%): %',
                v_canonical_contype, v_canonical_condef;
        END IF;

        ALTER TABLE public.rate_limit_buckets
            DROP CONSTRAINT rate_limit_buckets_attempt_count_check;
    END IF;

    -- A.2: Reconcile char_length(rate_key) BETWEEN 1 AND 256 (rate_limit_buckets_key_length_check)
    SELECT COUNT(*)
    INTO v_valid_count
    FROM pg_catalog.pg_constraint con
    WHERE con.conrelid = v_table_oid
      AND con.contype = 'c'
      AND con.convalidated IS TRUE
      AND con.conkey = ARRAY[v_key_attnum]::SMALLINT[]
      AND pg_catalog.replace(
              pg_catalog.lower(
                  pg_catalog.regexp_replace(
                      pg_catalog.btrim(pg_catalog.pg_get_constraintdef(con.oid)),
                      '\s+', ' ', 'g'
                  )
              ),
              'pg_catalog.', ''
          ) IN (
              'check (((char_length(rate_key) >= 1) and (char_length(rate_key) <= 256)))',
              'check ((char_length(rate_key) >= 1) and (char_length(rate_key) <= 256))',
              'check (char_length(rate_key) >= 1 and char_length(rate_key) <= 256)',
              'check (((char_length(rate_key) <= 256) and (char_length(rate_key) >= 1)))',
              'check ((char_length(rate_key) <= 256) and (char_length(rate_key) >= 1))',
              'check (((1 <= char_length(rate_key)) and (char_length(rate_key) <= 256)))',
              'check ((1 <= char_length(rate_key)) and (char_length(rate_key) <= 256))',
              'check ((char_length(rate_key) between 1 and 256))',
              'check (char_length(rate_key) between 1 and 256)'
          );

    IF v_valid_count = 0 THEN
        -- Preflight row check: fail safely with remediation guidance without altering/deleting rows
        SELECT COUNT(*) INTO v_bad_rows
        FROM public.rate_limit_buckets
        WHERE rate_key IS NULL
           OR pg_catalog.char_length(rate_key) < 1
           OR pg_catalog.char_length(rate_key) > 256;

        IF v_bad_rows > 0 THEN
            RAISE EXCEPTION
                'Cannot reconcile rate_limit_buckets_key_length_check: % existing row(s) violate (pg_catalog.char_length(rate_key) BETWEEN 1 AND 256). Preflight remediation required before applying migration 0011: inspect and fix or archive invalid rows manually; migration rolled back with all rows preserved.',
                v_bad_rows;
        END IF;

        -- Check for an equivalent CHECK constraint that is NOT VALID
        SELECT con.conname
        INTO v_unvalidated_name
        FROM pg_catalog.pg_constraint con
        WHERE con.conrelid = v_table_oid
          AND con.contype = 'c'
          AND con.convalidated IS FALSE
          AND con.conkey = ARRAY[v_key_attnum]::SMALLINT[]
          AND pg_catalog.replace(
                  pg_catalog.lower(
                      pg_catalog.regexp_replace(
                          pg_catalog.btrim(pg_catalog.pg_get_constraintdef(con.oid)),
                          '\s+', ' ', 'g'
                      )
                  ),
                  'pg_catalog.', ''
              ) IN (
                  'check (((char_length(rate_key) >= 1) and (char_length(rate_key) <= 256)))',
                  'check ((char_length(rate_key) >= 1) and (char_length(rate_key) <= 256))',
                  'check (char_length(rate_key) >= 1 and char_length(rate_key) <= 256)',
                  'check (((char_length(rate_key) <= 256) and (char_length(rate_key) >= 1)))',
                  'check ((char_length(rate_key) <= 256) and (char_length(rate_key) >= 1))',
                  'check (((1 <= char_length(rate_key)) and (char_length(rate_key) <= 256)))',
                  'check ((1 <= char_length(rate_key)) and (char_length(rate_key) <= 256))',
                  'check ((char_length(rate_key) between 1 and 256))',
                  'check (char_length(rate_key) between 1 and 256)'
              )
        ORDER BY (con.conname = 'rate_limit_buckets_key_length_check') DESC, con.conname
        LIMIT 1;

        IF v_unvalidated_name IS NOT NULL THEN
            EXECUTE pg_catalog.format(
                'ALTER TABLE public.rate_limit_buckets VALIDATE CONSTRAINT %I',
                v_unvalidated_name
            );
        ELSE
            -- Explicitly replace canonical-name CHECK constraint if misdefined; never drop unrelated constraints
            SELECT con.conname, con.contype, pg_catalog.pg_get_constraintdef(con.oid)
            INTO v_canonical_conname, v_canonical_contype, v_canonical_condef
            FROM pg_catalog.pg_constraint con
            WHERE con.conrelid = v_table_oid
              AND con.conname = 'rate_limit_buckets_key_length_check';

            IF v_canonical_conname IS NOT NULL THEN
                IF v_canonical_contype IS DISTINCT FROM 'c' THEN
                    RAISE EXCEPTION
                        'Canonical constraint name rate_limit_buckets_key_length_check exists with non-CHECK type (%): %',
                        v_canonical_contype, v_canonical_condef;
                END IF;

                ALTER TABLE public.rate_limit_buckets
                    DROP CONSTRAINT rate_limit_buckets_key_length_check;
            END IF;

            ALTER TABLE public.rate_limit_buckets
                ADD CONSTRAINT rate_limit_buckets_key_length_check CHECK (pg_catalog.char_length(rate_key) BETWEEN 1 AND 256);
        END IF;
    END IF;

    -- Whenever an equivalent valid CHECK exists (including under another name), ensure the canonical
    -- name is not occupied by a non-CHECK constraint and remove only a misdefined CHECK at that name
    SELECT con.conname, con.contype, pg_catalog.pg_get_constraintdef(con.oid)
    INTO v_canonical_conname, v_canonical_contype, v_canonical_condef
    FROM pg_catalog.pg_constraint con
    WHERE con.conrelid = v_table_oid
      AND con.conname = 'rate_limit_buckets_key_length_check'
      AND NOT COALESCE(
          (
              con.contype = 'c'
              AND con.convalidated IS TRUE
              AND con.conkey = ARRAY[v_key_attnum]::SMALLINT[]
              AND pg_catalog.replace(
                      pg_catalog.lower(
                          pg_catalog.regexp_replace(
                              pg_catalog.btrim(pg_catalog.pg_get_constraintdef(con.oid)),
                              '\s+', ' ', 'g'
                          )
                      ),
                      'pg_catalog.', ''
                  ) IN (
                      'check (((char_length(rate_key) >= 1) and (char_length(rate_key) <= 256)))',
                      'check ((char_length(rate_key) >= 1) and (char_length(rate_key) <= 256))',
                      'check (char_length(rate_key) >= 1 and char_length(rate_key) <= 256)',
                      'check (((char_length(rate_key) <= 256) and (char_length(rate_key) >= 1)))',
                      'check ((char_length(rate_key) <= 256) and (char_length(rate_key) >= 1))',
                      'check (((1 <= char_length(rate_key)) and (char_length(rate_key) <= 256)))',
                      'check ((1 <= char_length(rate_key)) and (char_length(rate_key) <= 256))',
                      'check ((char_length(rate_key) between 1 and 256))',
                      'check (char_length(rate_key) between 1 and 256)'
                  )
          ),
          FALSE
      );

    IF v_canonical_conname IS NOT NULL THEN
        IF v_canonical_contype IS DISTINCT FROM 'c' THEN
            RAISE EXCEPTION
                'Canonical constraint name rate_limit_buckets_key_length_check exists with non-CHECK type (%): %',
                v_canonical_contype, v_canonical_condef;
        END IF;

        ALTER TABLE public.rate_limit_buckets
            DROP CONSTRAINT rate_limit_buckets_key_length_check;
    END IF;
END $$;

-- Reconcile expiry B-tree index strictly via catalog metadata (never by name alone)
DO $$
DECLARE
    v_table_oid OID;
    v_reset_attnum SMALLINT;
    v_blocked_attnum SMALLINT;
    v_equiv_idx_oid OID;
    v_equiv_idx_name TEXT;
    v_named_oid OID;
    v_named_relkind CHAR(1);
    v_named_indrelid OID;
    v_named_indisunique BOOLEAN;
    v_named_indisvalid BOOLEAN;
    v_named_indisready BOOLEAN;
    v_named_indislive BOOLEAN;
    v_named_has_constraints BOOLEAN := FALSE;
    v_named_has_deps BOOLEAN := FALSE;
    v_preserve_reason TEXT;
    v_v2_oid OID;
BEGIN
    SELECT c.oid
    INTO v_table_oid
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'rate_limit_buckets'
      AND c.relkind IN ('r', 'p');

    IF v_table_oid IS NULL THEN
        RAISE EXCEPTION 'Expected table public.rate_limit_buckets does not exist';
    END IF;

    SELECT attnum INTO v_reset_attnum
    FROM pg_catalog.pg_attribute
    WHERE attrelid = v_table_oid AND attname = 'reset_at' AND NOT attisdropped;

    SELECT attnum INTO v_blocked_attnum
    FROM pg_catalog.pg_attribute
    WHERE attrelid = v_table_oid AND attname = 'blocked_until' AND NOT attisdropped;

    IF v_reset_attnum IS NULL OR v_blocked_attnum IS NULL THEN
        RAISE EXCEPTION 'public.rate_limit_buckets is missing required index columns reset_at or blocked_until';
    END IF;

    -- Accept an existing index only when access method, ordered keys, ASC NULLS LAST,
    -- validity, readiness, liveness, non-uniqueness, predicate, expressions, and attribute counts match
    SELECT i.indexrelid, ic.relname
    INTO v_equiv_idx_oid, v_equiv_idx_name
    FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
    JOIN pg_catalog.pg_am am ON am.oid = ic.relam
    WHERE i.indrelid = v_table_oid
      AND am.amname = 'btree'
      AND i.indisvalid IS TRUE
      AND i.indisready IS TRUE
      AND i.indislive IS TRUE
      AND i.indisunique IS FALSE
      AND i.indpred IS NULL
      AND i.indexprs IS NULL
      AND i.indnatts = 2
      AND i.indnkeyatts = 2
      AND i.indkey = (v_reset_attnum::TEXT || ' ' || v_blocked_attnum::TEXT)::pg_catalog.int2vector
      AND i.indoption = '0 0'::pg_catalog.int2vector
    ORDER BY (ic.relname = 'idx_rate_limit_buckets_expiry') DESC, ic.relname
    LIMIT 1;

    -- Always inspect public.idx_rate_limit_buckets_expiry so an equivalent index under another name
    -- never silently conceals an invalid or non-equivalent object at the canonical name
    SELECT ic.oid, ic.relkind, i.indrelid, i.indisunique, i.indisvalid, i.indisready, i.indislive
    INTO v_named_oid, v_named_relkind, v_named_indrelid, v_named_indisunique, v_named_indisvalid, v_named_indisready, v_named_indislive
    FROM pg_catalog.pg_class ic
    JOIN pg_catalog.pg_namespace n ON n.oid = ic.relnamespace
    LEFT JOIN pg_catalog.pg_index i ON i.indexrelid = ic.oid
    WHERE n.nspname = 'public'
      AND ic.relname = 'idx_rate_limit_buckets_expiry';

    IF v_equiv_idx_oid IS NOT NULL AND (v_named_oid IS NULL OR v_named_oid = v_equiv_idx_oid) THEN
        RETURN;
    END IF;

    IF v_named_oid IS NULL THEN
        CREATE INDEX idx_rate_limit_buckets_expiry
            ON public.rate_limit_buckets USING btree (reset_at ASC NULLS LAST, blocked_until ASC NULLS LAST);
        RETURN;
    END IF;

    -- Only drop/replace public.idx_rate_limit_buckets_expiry if it is a non-unique index on rate_limit_buckets
    -- with zero owning constraints and zero pg_depend dependents
    IF v_named_relkind IN ('i', 'I') AND v_named_indrelid = v_table_oid THEN
        SELECT EXISTS (
            SELECT 1
            FROM pg_catalog.pg_constraint con
            WHERE con.conindid = v_named_oid
        ) INTO v_named_has_constraints;

        SELECT EXISTS (
            SELECT 1
            FROM pg_catalog.pg_depend dep
            WHERE dep.refclassid = 'pg_catalog.pg_class'::pg_catalog.regclass
              AND dep.refobjid = v_named_oid
              AND dep.deptype <> 'p'
        ) INTO v_named_has_deps;

        IF NOT COALESCE(v_named_indisunique, FALSE) AND NOT v_named_has_constraints AND NOT v_named_has_deps THEN
            DROP INDEX public.idx_rate_limit_buckets_expiry;

            IF v_equiv_idx_oid IS NOT NULL THEN
                RAISE NOTICE
                    'Dropped invalid or non-equivalent index public.idx_rate_limit_buckets_expiry; retaining equivalent valid index public.% (oid=%).',
                    v_equiv_idx_name, v_equiv_idx_oid;
                RETURN;
            END IF;

            CREATE INDEX idx_rate_limit_buckets_expiry
                ON public.rate_limit_buckets USING btree (reset_at ASC NULLS LAST, blocked_until ASC NULLS LAST);
            RETURN;
        END IF;
    END IF;

    -- Cannot prove public.idx_rate_limit_buckets_expiry is safe to drop; preserve it and capture exact reason
    IF v_named_relkind NOT IN ('i', 'I') THEN
        v_preserve_reason := pg_catalog.format('non-index relation (relkind=%s)', v_named_relkind);
    ELSIF v_named_indrelid IS DISTINCT FROM v_table_oid THEN
        v_preserve_reason := pg_catalog.format('belongs to another relation (indrelid=%s)', COALESCE(v_named_indrelid::TEXT, 'NULL'));
    ELSIF COALESCE(v_named_indisunique, FALSE) THEN
        v_preserve_reason := 'unique index (indisunique=true)';
    ELSIF v_named_has_constraints AND v_named_has_deps THEN
        v_preserve_reason := 'constraint-owned and has pg_depend dependents';
    ELSIF v_named_has_constraints THEN
        v_preserve_reason := 'constraint-owned';
    ELSE
        v_preserve_reason := 'has pg_depend dependents';
    END IF;

    IF v_equiv_idx_oid IS NOT NULL THEN
        RAISE NOTICE
            'Preserving invalid or non-equivalent public.idx_rate_limit_buckets_expiry (reason: %; valid=%, ready=%, live=%); equivalent valid index public.% (oid=%) remains active.',
            v_preserve_reason,
            COALESCE(v_named_indisvalid::TEXT, 'N/A'),
            COALESCE(v_named_indisready::TEXT, 'N/A'),
            COALESCE(v_named_indislive::TEXT, 'N/A'),
            v_equiv_idx_name,
            v_equiv_idx_oid;
        RETURN;
    END IF;

    -- Safe replacement strategy when same-named object cannot be dropped safely and no equivalent index exists yet
    SELECT ic.oid
    INTO v_v2_oid
    FROM pg_catalog.pg_class ic
    JOIN pg_catalog.pg_namespace n ON n.oid = ic.relnamespace
    WHERE n.nspname = 'public'
      AND ic.relname = 'idx_rate_limit_buckets_expiry_v2';

    IF v_v2_oid IS NOT NULL THEN
        RAISE EXCEPTION
            'Cannot reconcile expiry index: public.idx_rate_limit_buckets_expiry is invalid or non-equivalent and cannot be dropped safely (%), and replacement name public.idx_rate_limit_buckets_expiry_v2 already exists',
            v_preserve_reason;
    END IF;

    CREATE INDEX idx_rate_limit_buckets_expiry_v2
        ON public.rate_limit_buckets USING btree (reset_at ASC NULLS LAST, blocked_until ASC NULLS LAST);

    RAISE NOTICE
        'Preserved invalid or non-equivalent public.idx_rate_limit_buckets_expiry (%); created safe replacement index public.idx_rate_limit_buckets_expiry_v2.',
        v_preserve_reason;
END $$;

ALTER TABLE public.rate_limit_buckets ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.rate_limit_buckets FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.rate_limit_buckets TO service_role;

-- 2. ATOMIC RATE LIMIT CHECK & INCREMENT RPC
-- Uses INSERT ... ON CONFLICT DO NOTHING + SELECT ... FOR UPDATE loop so
-- concurrent requests on a cold or expired key serialize safely at row level.
CREATE OR REPLACE FUNCTION public.check_rate_limit(
    p_key TEXT,
    p_max_attempts INTEGER DEFAULT 8,
    p_window_ms INTEGER DEFAULT 900000
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_clean_key TEXT := NULLIF(pg_catalog.lower(pg_catalog.btrim(COALESCE(p_key, ''))), '');
    v_max_attempts INTEGER := GREATEST(1, LEAST(1000, COALESCE(p_max_attempts, 8)));
    v_window_ms INTEGER := GREATEST(1000, LEAST(86400000, COALESCE(p_window_ms, 900000)));
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_window INTERVAL := pg_catalog.make_interval(secs => (v_window_ms::DOUBLE PRECISION / 1000.0));
    v_bucket public.rate_limit_buckets%ROWTYPE;
    v_next_count INTEGER;
    v_excess INTEGER;
    v_cooldown_ms INTEGER;
    v_blocked_until TIMESTAMPTZ;
    v_retry_after_sec INTEGER;
BEGIN
    IF v_clean_key IS NULL OR pg_catalog.char_length(v_clean_key) > 256 THEN
        RAISE EXCEPTION 'Invalid rate limit key';
    END IF;

    -- Bounded opportunistic cleanup (~5% of calls) without lock contention
    IF pg_catalog.random() < 0.05 THEN
        DELETE FROM public.rate_limit_buckets
        WHERE rate_key IN (
            SELECT b.rate_key
            FROM public.rate_limit_buckets b
            WHERE b.reset_at < v_now - INTERVAL '1 hour'
              AND b.blocked_until < v_now
            LIMIT 25
            FOR UPDATE SKIP LOCKED
        );
    END IF;

    LOOP
        INSERT INTO public.rate_limit_buckets (
            rate_key, attempt_count, reset_at, blocked_until, updated_at
        )
        VALUES (
            v_clean_key, 0, v_now + v_window, '-infinity'::TIMESTAMPTZ, v_now
        )
        ON CONFLICT (rate_key) DO NOTHING;

        SELECT * INTO v_bucket
        FROM public.rate_limit_buckets
        WHERE rate_key = v_clean_key
        FOR UPDATE;

        EXIT WHEN FOUND;
    END LOOP;

    -- 1. Enforce active cooldown block before window reset
    IF v_bucket.blocked_until > v_now THEN
        v_retry_after_sec := GREATEST(
            1,
            pg_catalog.ceil(pg_catalog.date_part('epoch', v_bucket.blocked_until - v_now))::INTEGER
        );
        RETURN pg_catalog.jsonb_build_object(
            'allowed', false,
            'retry_after_sec', v_retry_after_sec,
            'remaining', 0
        );
    END IF;

    -- 2. Start fresh window if previous window expired
    IF v_bucket.reset_at <= v_now THEN
        UPDATE public.rate_limit_buckets
        SET
            attempt_count = 1,
            reset_at = v_now + v_window,
            blocked_until = '-infinity'::TIMESTAMPTZ,
            updated_at = v_now
        WHERE rate_key = v_clean_key;

        RETURN pg_catalog.jsonb_build_object(
            'allowed', true,
            'retry_after_sec', 0,
            'remaining', GREATEST(0, v_max_attempts - 1)
        );
    END IF;

    -- 3. Increment within active window
    v_next_count := v_bucket.attempt_count + 1;

    IF v_next_count > v_max_attempts THEN
        v_excess := v_next_count - v_max_attempts;
        v_cooldown_ms := LEAST(
            1800000,
            (30000 * pg_catalog.power(2, LEAST(6, v_excess - 1)))::INTEGER
        );
        v_blocked_until := v_now + pg_catalog.make_interval(secs => (v_cooldown_ms::DOUBLE PRECISION / 1000.0));

        UPDATE public.rate_limit_buckets
        SET
            attempt_count = v_next_count,
            blocked_until = v_blocked_until,
            updated_at = v_now
        WHERE rate_key = v_clean_key;

        RETURN pg_catalog.jsonb_build_object(
            'allowed', false,
            'retry_after_sec', GREATEST(1, pg_catalog.ceil(v_cooldown_ms::DOUBLE PRECISION / 1000.0)::INTEGER),
            'remaining', 0
        );
    END IF;

    UPDATE public.rate_limit_buckets
    SET
        attempt_count = v_next_count,
        updated_at = v_now
    WHERE rate_key = v_clean_key;

    RETURN pg_catalog.jsonb_build_object(
        'allowed', true,
        'retry_after_sec', 0,
        'remaining', GREATEST(0, v_max_attempts - v_next_count)
    );
END;
$$;

-- 3. RATE LIMIT RESET RPC (Cleared upon valid authentication)
CREATE OR REPLACE FUNCTION public.reset_rate_limit(p_key TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_clean_key TEXT := NULLIF(pg_catalog.lower(pg_catalog.btrim(COALESCE(p_key, ''))), '');
BEGIN
    IF v_clean_key IS NULL OR pg_catalog.char_length(v_clean_key) > 256 THEN
        RETURN false;
    END IF;

    DELETE FROM public.rate_limit_buckets
    WHERE rate_key = v_clean_key;

    RETURN FOUND;
END;
$$;

-- 4. EXPLICIT CLEANUP RPC (Optional manual/scheduled maintenance)
CREATE OR REPLACE FUNCTION public.cleanup_expired_rate_limits(p_limit INTEGER DEFAULT 500)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_deleted INTEGER := 0;
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
    WITH doomed AS (
        SELECT rate_key
        FROM public.rate_limit_buckets
        WHERE reset_at < v_now - INTERVAL '1 hour'
          AND blocked_until < v_now
        ORDER BY reset_at ASC
        LIMIT GREATEST(1, LEAST(5000, COALESCE(p_limit, 500)))
        FOR UPDATE SKIP LOCKED
    )
    DELETE FROM public.rate_limit_buckets b
    USING doomed d
    WHERE b.rate_key = d.rate_key;

    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    RETURN v_deleted;
END;
$$;

-- 5. ZERO-TRUST PERMISSIONS (Strictly service_role only)
REVOKE ALL ON FUNCTION public.check_rate_limit(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_rate_limit(TEXT, INTEGER, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.reset_rate_limit(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_rate_limit(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.cleanup_expired_rate_limits(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_rate_limits(INTEGER) TO service_role;

COMMIT;
-- ============================================================================
-- Karya Forward Migration 0012: Admin Session Tracking & Immediate Revocation
-- 1. Adds server-only public.admin_sessions table (hashed tokens only, RLS enabled).
-- 2. Adds service_role-only SECURITY DEFINER helpers (register_admin_session,
--    revoke_admin_session, cleanup_expired_admin_sessions) with canonical
--    SET search_path = pg_catalog, public and zero PUBLIC/anon/authenticated grants.
-- 3. Does NOT touch migrations 0001..0011 and does NOT insert any credentials.
-- ============================================================================
BEGIN;

CREATE TABLE IF NOT EXISTS public.admin_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    token_hash TEXT UNIQUE NOT NULL,
    auth_mode TEXT NOT NULL DEFAULT 'pin' CHECK (auth_mode IN ('pin', 'supabase')),
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    CONSTRAINT admin_sessions_token_hash_len CHECK (pg_catalog.char_length(token_hash) = 64)
);

CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires
    ON public.admin_sessions (expires_at);

ALTER TABLE public.admin_sessions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.admin_sessions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.admin_sessions TO service_role;

CREATE OR REPLACE FUNCTION public.register_admin_session(
    p_token_hash TEXT,
    p_expires_at TIMESTAMPTZ,
    p_auth_mode TEXT DEFAULT 'pin'
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_clean_hash TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_token_hash, '')));
    v_mode TEXT := CASE WHEN p_auth_mode = 'supabase' THEN 'supabase' ELSE 'pin' END;
BEGIN
    IF pg_catalog.char_length(v_clean_hash) <> 64 OR p_expires_at IS NULL THEN
        RETURN false;
    END IF;

    INSERT INTO public.admin_sessions (token_hash, auth_mode, expires_at)
    VALUES (v_clean_hash, v_mode, p_expires_at)
    ON CONFLICT (token_hash) DO NOTHING;

    IF pg_catalog.random() < 0.05 THEN
        DELETE FROM public.admin_sessions
        WHERE id IN (
            SELECT id
            FROM public.admin_sessions
            WHERE expires_at < pg_catalog.clock_timestamp() - INTERVAL '1 day'
            ORDER BY expires_at ASC
            LIMIT 25
            FOR UPDATE SKIP LOCKED
        );
    END IF;

    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.revoke_admin_session(
    p_token_hash TEXT,
    p_expires_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_clean_hash TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_token_hash, '')));
    v_effective_expiry TIMESTAMPTZ := COALESCE(
        p_expires_at,
        pg_catalog.clock_timestamp() + INTERVAL '8 hours'
    );
BEGIN
    IF pg_catalog.char_length(v_clean_hash) <> 64 THEN
        RETURN false;
    END IF;

    INSERT INTO public.admin_sessions (token_hash, auth_mode, expires_at, revoked_at)
    VALUES (v_clean_hash, 'pin', v_effective_expiry, pg_catalog.clock_timestamp())
    ON CONFLICT (token_hash) DO UPDATE
    SET revoked_at = COALESCE(public.admin_sessions.revoked_at, pg_catalog.clock_timestamp());

    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.cleanup_expired_admin_sessions(
    p_limit INTEGER DEFAULT 500
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_limit INTEGER := GREATEST(1, LEAST(5000, COALESCE(p_limit, 500)));
    v_deleted INTEGER := 0;
BEGIN
    WITH expired AS (
        SELECT id
        FROM public.admin_sessions
        WHERE expires_at < pg_catalog.clock_timestamp() - INTERVAL '1 day'
        ORDER BY expires_at ASC
        LIMIT v_limit
        FOR UPDATE SKIP LOCKED
    )
    DELETE FROM public.admin_sessions s
    USING expired e
    WHERE s.id = e.id;

    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.register_admin_session(TEXT, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_admin_session(TEXT, TIMESTAMPTZ, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.revoke_admin_session(TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_admin_session(TEXT, TIMESTAMPTZ) TO service_role;

REVOKE ALL ON FUNCTION public.cleanup_expired_admin_sessions(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_admin_sessions(INTEGER) TO service_role;

COMMIT;
