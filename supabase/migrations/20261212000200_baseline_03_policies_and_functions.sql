-- ============================================================================
-- Karya Baseline 03: Functions, Triggers, RLS Policies & Zero-Trust Grants
-- Consolidated final state from migrations 0002..0021.
-- Scope:
--   1. Schema public CREATE revocation.
--   2. All 75 active final functions (helpers, 7 trigger functions, lifecycle &
--      settlement engine, public/customer RPCs, atomic receipt RPC, legacy
--      revoked receipt RPC, agency auth/session/ops RPCs, admin RPCs, rate
--      limiting & admin session RPCs).
--      (Excludes the 3 dropped functions: submit_payment_receipt(5 args),
--       admin_mark_payout_sent(3 args), enforce_catalog_max_limit()).
--   3. All 10 final triggers on public tables + function comments.
--   4. RLS enablement on all 18 public tables + 25 public policies (on 13
--      tables) + 5 default-deny tables + 4 storage.objects policies.
--   5. Complete table, column, and function REVOKE/GRANT matrix +
--      ALTER DEFAULT PRIVILEGES.
-- ============================================================================
BEGIN;

-- ----------------------------------------------------------------------------
-- 1. SCHEMA HARDENING (0011)
-- ----------------------------------------------------------------------------
REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 2. CORE, SECURITY & RLS HELPER FUNCTIONS
-- ----------------------------------------------------------------------------
-- 2.1 Audit log helper (0002)
CREATE OR REPLACE FUNCTION public.log_audit_event(
    p_actor_role TEXT,
    p_actor_id TEXT,
    p_action TEXT,
    p_entity_type TEXT,
    p_entity_id TEXT,
    p_details JSONB DEFAULT '{}'::JSONB,
    p_correlation_id TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    INSERT INTO public.audit_logs (
        actor_role,
        actor_id,
        action,
        entity_type,
        entity_id,
        correlation_id,
        details
    )
    VALUES (
        p_actor_role,
        p_actor_id,
        p_action,
        p_entity_type,
        p_entity_id,
        p_correlation_id,
        COALESCE(p_details, '{}'::JSONB)
    );
END;
$$;

-- 2.2 Agency trust score recalculation (0002)
CREATE OR REPLACE FUNCTION public.recalculate_agency_trust_score(p_agency_id UUID)
RETURNS NUMERIC
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_ag public.agencies;
    v_zero_cars INTEGER := 0;
    v_score NUMERIC := 70;
BEGIN
    SELECT * INTO v_ag FROM public.agencies WHERE id = p_agency_id;
    IF NOT FOUND THEN
        RETURN 0;
    END IF;

    IF v_ag.restriction_level = 'suspended' OR v_ag.verification_status = 'suspended' THEN
        UPDATE public.agencies SET trust_score = 0 WHERE id = p_agency_id;
        RETURN 0;
    END IF;

    SELECT COUNT(*) INTO v_zero_cars
    FROM public.agency_cars
    WHERE agency_id = p_agency_id AND status = 'available' AND deposit_amount = 0;

    v_score := CASE WHEN v_ag.verification_status = 'verified' THEN 70 ELSE 45 END;
    v_score := v_score + LEAST(15, GREATEST(0, COALESCE(v_ag.completed_bookings_count, 0)) * 2);

    IF COALESCE(v_ag.rating_count, 0) > 0 THEN
        v_score := v_score + ROUND((COALESCE(v_ag.rating_avg, 5.0) - 3.5) * 8);
    END IF;

    IF v_zero_cars > 0 THEN
        v_score := v_score + 3;
    END IF;

    v_score := v_score
        - GREATEST(0, COALESCE(v_ag.cancelled_by_agency_count, 0)) * 6
        - GREATEST(0, COALESCE(v_ag.strike_count, 0)) * 8
        - GREATEST(0, COALESCE(v_ag.warning_count, 0)) * 10;

    IF v_ag.restriction_level = 'restricted' THEN
        v_score := v_score - 20;
    END IF;

    v_score := GREATEST(0, LEAST(100, ROUND(v_score)));

    UPDATE public.agencies SET trust_score = v_score WHERE id = p_agency_id;
    RETURN v_score;
END;
$$;

-- 2.3 Admin & agency status helpers (0002, 0013)
CREATE OR REPLACE FUNCTION public.verify_admin_pin(p_pin TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_clean_pin TEXT := NULLIF(TRIM(COALESCE(p_pin, '')), '');
BEGIN
    IF v_clean_pin IS NULL THEN
        RETURN false;
    END IF;

    RETURN EXISTS (
        SELECT 1
        FROM public.platform_admins
        WHERE pin_hash IS NOT NULL
          AND pin_hash = extensions.crypt(v_clean_pin, pin_hash)
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.platform_admins
        WHERE user_id = auth.uid()
           OR (
               NULLIF(auth.jwt() ->> 'email', '') IS NOT NULL
               AND LOWER(email) = LOWER(auth.jwt() ->> 'email')
           )
    );
$$;

CREATE OR REPLACE FUNCTION public.is_admin_or_pin(p_admin_pin TEXT DEFAULT NULL)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
BEGIN
    IF COALESCE(auth.role(), '') = 'service_role'
       OR COALESCE(auth.jwt() ->> 'role', '') = 'service_role'
       OR COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role'
       OR current_setting('karya.server_admin_verified', true) = 'on' THEN
        RETURN true;
    END IF;
    IF public.is_admin() THEN
        RETURN true;
    END IF;
    IF NULLIF(TRIM(COALESCE(p_admin_pin, '')), '') IS NOT NULL THEN
        RETURN public.verify_admin_pin(p_admin_pin);
    END IF;
    RETURN false;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_agency_verification_status(p_agency_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT verification_status FROM public.agencies WHERE id = p_agency_id;
$$;

-- Canonical agency suspension predicate (0013)
CREATE OR REPLACE FUNCTION public.is_agency_suspended(
    p_verification_status TEXT,
    p_restriction_level TEXT
)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SET search_path = pg_catalog, public
AS $$
    SELECT COALESCE(p_verification_status, '') = 'suspended'
        OR COALESCE(p_restriction_level, 'none') = 'suspended';
$$;

-- ----------------------------------------------------------------------------
-- 3. TRIGGER FUNCTIONS & TRIGGERS (7 FUNCTIONS, 10 TRIGGERS)
-- ----------------------------------------------------------------------------
-- 3.1 updated_at trigger (0002)
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    NEW.updated_at = NOW();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_agencies_updated_at ON public.agencies;
CREATE TRIGGER trg_agencies_updated_at
    BEFORE UPDATE ON public.agencies
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_agency_cars_updated_at ON public.agency_cars;
CREATE TRIGGER trg_agency_cars_updated_at
    BEFORE UPDATE ON public.agency_cars
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_bookings_updated_at ON public.bookings;
CREATE TRIGGER trg_bookings_updated_at
    BEFORE UPDATE ON public.bookings
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_platform_settings_updated_at ON public.platform_settings;
CREATE TRIGGER trg_platform_settings_updated_at
    BEFORE UPDATE ON public.platform_settings
    FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 3.2 Deterministic stored return_at trigger (0002)
CREATE OR REPLACE FUNCTION public.compute_booking_return_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.delivery_at IS NULL OR NEW.days IS NULL THEN
        RAISE EXCEPTION 'تاريخ التسليم وعدد الأيام مطلوبان لحساب نهاية الكراء.';
    END IF;
    NEW.return_at := NEW.delivery_at + make_interval(hours => NEW.days * 24);
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bookings_compute_return_at ON public.bookings;
CREATE TRIGGER trg_bookings_compute_return_at
    BEFORE INSERT OR UPDATE OF delivery_at, days ON public.bookings
    FOR EACH ROW EXECUTE FUNCTION public.compute_booking_return_at();

-- 3.3 Partner deposit policy enforcement on agency_cars & bookings (0018)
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

-- 3.4 Catalog identity consistency trigger on agency_cars (0009)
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

-- 3.5 Booking lifecycle guard trigger (0007 final version)
CREATE OR REPLACE FUNCTION public.guard_booking_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_valid BOOLEAN := false;
BEGIN
    IF NEW.status IS DISTINCT FROM OLD.status THEN
        v_valid := CASE OLD.status
            WHEN 'pending_payment' THEN NEW.status IN ('payment_uploaded', 'cancelled')
            WHEN 'payment_uploaded' THEN NEW.status IN ('pending_payment', 'payment_verified', 'confirmed', 'rejected', 'refund_requested', 'cancelled')
            WHEN 'payment_verified' THEN NEW.status IN ('confirmed', 'ready_for_pickup', 'car_delivered', 'rejected', 'refund_requested', 'disputed', 'cancelled')
            WHEN 'confirmed' THEN NEW.status IN ('ready_for_pickup', 'car_delivered', 'rejected', 'refund_requested', 'disputed', 'cancelled')
            WHEN 'ready_for_pickup' THEN NEW.status IN ('car_delivered', 'disputed', 'refund_requested', 'cancelled')
            WHEN 'car_delivered' THEN NEW.status IN ('rental_in_progress', 'returned', 'completed', 'disputed')
            WHEN 'rental_in_progress' THEN NEW.status IN ('returned', 'completed', 'disputed')
            WHEN 'returned' THEN NEW.status IN ('completed', 'disputed')
            WHEN 'completed' THEN NEW.status IN ('disputed')
            WHEN 'refund_requested' THEN NEW.status IN ('refunded', 'payment_verified', 'disputed')
            WHEN 'rejected' THEN NEW.status IN ('payment_uploaded', 'refund_requested', 'refunded', 'payment_verified')
            WHEN 'disputed' THEN NEW.status IN ('completed', 'refund_requested', 'refunded', 'cancelled')
            ELSE false
        END;

        IF NOT v_valid THEN
            RAISE EXCEPTION 'انتقال غير مسموح في حالة الحجز من % إلى %.', OLD.status, NEW.status;
        END IF;
    END IF;

    IF public.is_admin()
       OR current_setting('karya.allow_internal_booking_mutation', true) = 'on' THEN
        RETURN NEW;
    END IF;

    IF (NEW.agency_id IS DISTINCT FROM OLD.agency_id
        OR NEW.agency_car_id IS DISTINCT FROM OLD.agency_car_id
        OR NEW.days IS DISTINCT FROM OLD.days
        OR NEW.daily_price IS DISTINCT FROM OLD.daily_price
        OR NEW.total_amount <> OLD.total_amount
        OR NEW.deposit_amount <> OLD.deposit_amount
        OR NEW.deposit_policy_snapshot IS DISTINCT FROM OLD.deposit_policy_snapshot
        OR NEW.min_license_years_required <> OLD.min_license_years_required
        OR NEW.rental_terms_snapshot IS DISTINCT FROM OLD.rental_terms_snapshot
        OR NEW.commission_rate <> OLD.commission_rate
        OR NEW.commission_amount <> OLD.commission_amount
        OR NEW.agency_payout_amount <> OLD.agency_payout_amount
        OR NEW.customer_phone <> OLD.customer_phone
        OR NEW.settled_at IS DISTINCT FROM OLD.settled_at
        OR NEW.retained_commission_amount IS DISTINCT FROM OLD.retained_commission_amount
        OR NEW.refunded_amount IS DISTINCT FROM OLD.refunded_amount
        OR NEW.status IS DISTINCT FROM OLD.status)
    THEN
        RAISE EXCEPTION 'غير مصرح بتعديل البيانات المالية أو الضمانة المالية أو حالة الحجز خارج محرك الحجوزات.';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_booking_update ON public.bookings;
CREATE TRIGGER trg_guard_booking_update
    BEFORE UPDATE ON public.bookings
    FOR EACH ROW EXECUTE FUNCTION public.guard_booking_update();

-- 3.6 Non-PII realtime broadcast trigger (0006)
CREATE OR REPLACE FUNCTION public.karya_emit_booking_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_payload JSONB;
BEGIN
    v_payload := jsonb_build_object(
        'event_type', 'booking_updated',
        'scope', 'booking',
        'booking_id', NEW.id,
        'agency_id', NEW.agency_id,
        'status', NEW.status,
        'ts', EXTRACT(EPOCH FROM NOW())::BIGINT
    );

    BEGIN
        PERFORM pg_notify('karya_booking_events', v_payload::TEXT);
        IF to_regprocedure('realtime.send(jsonb,text,text,boolean)') IS NOT NULL THEN
            PERFORM realtime.send(v_payload, 'booking_updated', 'karya:booking-events', false);
        END IF;
    EXCEPTION
        WHEN OTHERS THEN
            NULL;
    END;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_bookings_broadcast_event ON public.bookings;
CREATE TRIGGER trg_bookings_broadcast_event
    AFTER INSERT OR UPDATE OF status, agency_ack_status, agency_id ON public.bookings
    FOR EACH ROW EXECUTE FUNCTION public.karya_emit_booking_event();

-- ----------------------------------------------------------------------------
-- 4. LIFECYCLE, SETTLEMENT, CRON & OPS METRICS INTERNAL FUNCTIONS
-- ----------------------------------------------------------------------------
-- 4.1 Unified atomic booking lifecycle engine (0007 final version)
CREATE OR REPLACE FUNCTION public.transition_booking_status(
    p_booking_id UUID,
    p_target_status TEXT,
    p_actor_role TEXT,
    p_actor_id TEXT DEFAULT NULL,
    p_reason TEXT DEFAULT NULL,
    p_correlation_id TEXT DEFAULT NULL
)
RETURNS public.bookings
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_booking public.bookings;
    v_updated public.bookings;
    v_valid_transition BOOLEAN := false;
    v_actor_allowed BOOLEAN := false;
BEGIN
    IF p_actor_role NOT IN ('customer', 'agency', 'admin', 'system') THEN
        RAISE EXCEPTION 'دور المنفذ غير صالح.';
    END IF;

    SELECT * INTO v_booking
    FROM public.bookings
    WHERE id = p_booking_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'الحجز غير موجود.';
    END IF;

    IF v_booking.status = p_target_status THEN
        RETURN v_booking;
    END IF;

    v_valid_transition := CASE v_booking.status
        WHEN 'pending_payment' THEN p_target_status IN ('payment_uploaded', 'cancelled')
        WHEN 'payment_uploaded' THEN p_target_status IN ('pending_payment', 'payment_verified', 'confirmed', 'rejected', 'refund_requested', 'cancelled')
        WHEN 'payment_verified' THEN p_target_status IN ('confirmed', 'ready_for_pickup', 'car_delivered', 'rejected', 'refund_requested', 'disputed', 'cancelled')
        WHEN 'confirmed' THEN p_target_status IN ('ready_for_pickup', 'car_delivered', 'rejected', 'refund_requested', 'disputed', 'cancelled')
        WHEN 'ready_for_pickup' THEN p_target_status IN ('car_delivered', 'disputed', 'refund_requested', 'cancelled')
        WHEN 'car_delivered' THEN p_target_status IN ('rental_in_progress', 'returned', 'completed', 'disputed')
        WHEN 'rental_in_progress' THEN p_target_status IN ('returned', 'completed', 'disputed')
        WHEN 'returned' THEN p_target_status IN ('completed', 'disputed')
        WHEN 'completed' THEN p_target_status IN ('disputed')
        WHEN 'refund_requested' THEN p_target_status IN ('refunded', 'payment_verified', 'disputed')
        WHEN 'rejected' THEN p_target_status IN ('payment_uploaded', 'refund_requested', 'refunded', 'payment_verified')
        WHEN 'disputed' THEN p_target_status IN ('completed', 'refund_requested', 'refunded', 'cancelled')
        ELSE false
    END;

    IF NOT v_valid_transition THEN
        RAISE EXCEPTION 'انتقال غير مسموح في حالة الحجز من % إلى %.', v_booking.status, p_target_status;
    END IF;

    v_actor_allowed := CASE p_actor_role
        WHEN 'customer' THEN p_target_status IN ('payment_uploaded', 'refund_requested', 'cancelled')
        WHEN 'agency' THEN p_target_status IN ('confirmed', 'ready_for_pickup', 'car_delivered', 'rental_in_progress', 'returned', 'completed', 'rejected', 'disputed')
        WHEN 'admin' THEN true
        WHEN 'system' THEN p_target_status IN ('cancelled', 'rental_in_progress', 'completed')
        ELSE false
    END;

    IF NOT v_actor_allowed THEN
        RAISE EXCEPTION 'ليس لديك صلاحية تنفيذ هذا الانتقال (% -> %).', v_booking.status, p_target_status;
    END IF;

    PERFORM set_config('karya.allow_internal_booking_mutation', 'on', true);

    UPDATE public.bookings
    SET
        status = p_target_status,
        expires_at = CASE WHEN p_target_status <> 'pending_payment' THEN NULL ELSE expires_at END,
        payment_verified_at = CASE WHEN p_target_status = 'payment_verified' THEN COALESCE(payment_verified_at, NOW()) ELSE payment_verified_at END,
        agency_confirmed_at = CASE WHEN p_target_status = 'confirmed' THEN COALESCE(agency_confirmed_at, NOW()) ELSE agency_confirmed_at END,
        ready_for_pickup_at = CASE WHEN p_target_status = 'ready_for_pickup' THEN COALESCE(ready_for_pickup_at, NOW()) ELSE ready_for_pickup_at END,
        delivered_at = CASE WHEN p_target_status = 'car_delivered' THEN COALESCE(delivered_at, NOW()) ELSE delivered_at END,
        rental_started_at = CASE WHEN p_target_status = 'rental_in_progress' THEN COALESCE(rental_started_at, NOW()) ELSE rental_started_at END,
        returned_at = CASE WHEN p_target_status IN ('returned', 'completed') THEN COALESCE(returned_at, NOW()) ELSE returned_at END,
        completed_at = CASE WHEN p_target_status = 'completed' THEN COALESCE(completed_at, NOW()) ELSE completed_at END,
        refunded_at = CASE WHEN p_target_status = 'refunded' THEN COALESCE(refunded_at, NOW()) ELSE refunded_at END,
        settled_at = CASE WHEN p_target_status = 'disputed' THEN NULL ELSE settled_at END,
        retained_commission_amount = CASE WHEN p_target_status = 'disputed' THEN NULL ELSE retained_commission_amount END,
        refunded_amount = CASE WHEN p_target_status = 'disputed' THEN NULL ELSE refunded_amount END,
        updated_at = NOW()
    WHERE id = p_booking_id
    RETURNING * INTO v_updated;

    PERFORM set_config('karya.allow_internal_booking_mutation', 'off', true);

    INSERT INTO public.booking_status_history (
        booking_id,
        from_status,
        to_status,
        actor_role,
        actor_id,
        reason,
        correlation_id
    ) VALUES (
        p_booking_id,
        v_booking.status,
        p_target_status,
        p_actor_role,
        p_actor_id,
        NULLIF(TRIM(COALESCE(p_reason, '')), ''),
        p_correlation_id
    );

    PERFORM public.log_audit_event(
        p_actor_role,
        p_actor_id,
        'booking_status_' || p_target_status,
        'booking',
        p_booking_id::TEXT,
        jsonb_build_object(
            'from_status', v_booking.status,
            'to_status', p_target_status,
            'reason', NULLIF(TRIM(COALESCE(p_reason, '')), '')
        ),
        p_correlation_id
    );

    RETURN v_updated;
END;
$$;

-- 4.2 Unified settlement internal function (0007)
CREATE OR REPLACE FUNCTION public.settle_booking_internal(
    p_booking_id UUID,
    p_retained_amount NUMERIC(10,2),
    p_refunded_amount NUMERIC(10,2)
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_booking public.bookings;
    v_retained NUMERIC(10,2) := ROUND(COALESCE(p_retained_amount, 0), 2);
    v_refunded NUMERIC(10,2) := ROUND(COALESCE(p_refunded_amount, 0), 2);
BEGIN
    SELECT * INTO v_booking FROM public.bookings WHERE id = p_booking_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'الحجز غير موجود للتسوية المحاسبية';
    END IF;

    IF v_retained < 0 OR v_refunded < 0 OR (v_retained + v_refunded) <> v_booking.commission_amount THEN
        RAISE EXCEPTION 'معادلة الحفظ المحاسبي غير متطابقة: المجموع المحتفظ به والمسترجع يجب أن يساوي عمولة العربون (10٪).';
    END IF;

    PERFORM set_config('karya.allow_internal_booking_mutation', 'on', true);

    UPDATE public.bookings
    SET
        settled_at = NOW(),
        retained_commission_amount = v_retained,
        refunded_amount = v_refunded,
        updated_at = NOW()
    WHERE id = p_booking_id;

    PERFORM set_config('karya.allow_internal_booking_mutation', 'off', true);
END;
$$;

-- 4.3 Stale pending bookings cleanup cron (0006)
CREATE OR REPLACE FUNCTION public.expire_stale_pending_bookings(p_limit INTEGER DEFAULT 100)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_rec RECORD;
    v_count INTEGER := 0;
BEGIN
    FOR v_rec IN
        SELECT id
        FROM public.bookings
        WHERE status = 'pending_payment'
          AND expires_at IS NOT NULL
          AND expires_at < NOW()
        ORDER BY expires_at ASC
        LIMIT GREATEST(1, LEAST(500, COALESCE(p_limit, 100)))
        FOR UPDATE SKIP LOCKED
    LOOP
        PERFORM public.transition_booking_status(
            v_rec.id,
            'cancelled',
            'system',
            'cron_expire_pending',
            'انتهت مهلة إرفاق وصل الدفع تلقائياً (ساعتان)'
        );
        v_count := v_count + 1;
    END LOOP;

    DELETE FROM public.idempotency_keys WHERE expires_at < NOW();
    DELETE FROM public.agency_sessions WHERE expires_at < NOW() - INTERVAL '7 days';

    RETURN v_count;
END;
$$;

-- 4.4 Auto-complete returned bookings cron helper (0007)
CREATE OR REPLACE FUNCTION public.auto_complete_returned_bookings(p_limit INTEGER DEFAULT 100)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_rec RECORD;
    v_count INTEGER := 0;
BEGIN
    FOR v_rec IN
        SELECT b.id, b.commission_amount
        FROM public.bookings b
        WHERE b.status = 'returned'
          AND b.returned_at IS NOT NULL
          AND b.returned_at < NOW() - INTERVAL '48 hours'
          AND NOT EXISTS (
              SELECT 1 FROM public.booking_complaints bc
              WHERE bc.booking_id = b.id
                AND bc.status IN ('open', 'under_review')
          )
        ORDER BY b.returned_at ASC
        LIMIT GREATEST(1, LEAST(500, COALESCE(p_limit, 100)))
        FOR UPDATE OF b SKIP LOCKED
    LOOP
        PERFORM public.settle_booking_internal(v_rec.id, v_rec.commission_amount, 0);
        PERFORM public.transition_booking_status(
            v_rec.id,
            'completed',
            'system',
            'cron_auto_complete',
            'إغلاق وتسوية تلقائية بعد مرور 48 ساعة من إرجاع السيارة دون نزاع'
        );
        v_count := v_count + 1;
    END LOOP;

    RETURN v_count;
END;
$$;

-- 4.5 Operational monitoring metrics (0006)
CREATE OR REPLACE FUNCTION public.get_operational_metrics()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_pending_15m INTEGER := 0;
    v_pending_30m INTEGER := 0;
    v_stale_drafts INTEGER := 0;
    v_open_complaints INTEGER := 0;
    v_pending_payouts INTEGER := 0;
BEGIN
    IF NOT public.is_admin_or_pin(NULL) THEN
        RAISE EXCEPTION 'غير مصرح لك بالوصول لمؤشرات التشغيل.';
    END IF;

    SELECT COUNT(*) INTO v_pending_15m
    FROM public.bookings
    WHERE status = 'payment_uploaded' AND receipt_uploaded_at < NOW() - INTERVAL '15 minutes';

    SELECT COUNT(*) INTO v_pending_30m
    FROM public.bookings
    WHERE status IN ('payment_uploaded', 'payment_verified') AND updated_at < NOW() - INTERVAL '30 minutes';

    SELECT COUNT(*) INTO v_stale_drafts
    FROM public.bookings
    WHERE status = 'pending_payment' AND expires_at IS NOT NULL AND expires_at < NOW();

    SELECT COUNT(*) INTO v_open_complaints
    FROM public.booking_complaints
    WHERE status IN ('open', 'under_review');

    SELECT COUNT(*) INTO v_pending_payouts
    FROM public.payouts
    WHERE status = 'pending';

    RETURN jsonb_build_object(
        'pending_receipts_over_15m', v_pending_15m,
        'pending_actions_over_30m', v_pending_30m,
        'stale_drafts_to_expire', v_stale_drafts,
        'open_complaints', v_open_complaints,
        'pending_payouts', v_pending_payouts,
        'checked_at', NOW()
    );
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. PUBLIC, CUSTOMER & PAYMENT RECEIPT RPCs
-- ----------------------------------------------------------------------------
-- 5.1 Public settings read (0004)
CREATE OR REPLACE FUNCTION public.get_platform_settings()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT row_to_json(s)::JSONB
    FROM public.platform_settings s
    WHERE s.id = 1;
$$;

-- 5.2 Nearby cars availability search (0004)
CREATE OR REPLACE FUNCTION public.get_nearby_cars(
    p_city TEXT DEFAULT NULL,
    p_lat DOUBLE PRECISION DEFAULT NULL,
    p_lng DOUBLE PRECISION DEFAULT NULL,
    p_radius_km DOUBLE PRECISION DEFAULT 50,
    p_pickup_at TIMESTAMPTZ DEFAULT NULL,
    p_days INTEGER DEFAULT 3
)
RETURNS TABLE (
    car_id UUID,
    brand TEXT,
    model TEXT,
    model_year INTEGER,
    fuel_type TEXT,
    transmission TEXT,
    seats INTEGER,
    primary_image_url TEXT,
    gallery_images TEXT[],
    daily_price NUMERIC,
    deposit_amount NUMERIC,
    city TEXT,
    agency_id UUID,
    agency_name TEXT,
    agency_rating NUMERIC,
    agency_rating_count INTEGER,
    agency_trusted_badge BOOLEAN,
    agency_trust_score NUMERIC,
    agency_boost_priority INTEGER,
    agency_restriction_level TEXT,
    agency_additional_terms TEXT,
    distance_km DOUBLE PRECISION,
    is_booked BOOLEAN,
    booked_until TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT
        c.id AS car_id,
        c.brand,
        c.model,
        c.model_year,
        c.fuel_type,
        c.transmission,
        c.seats,
        c.primary_image_url,
        c.gallery_images,
        c.daily_price,
        COALESCE(c.deposit_amount, 0)::NUMERIC AS deposit_amount,
        c.city,
        a.id AS agency_id,
        a.name AS agency_name,
        a.rating_avg AS agency_rating,
        a.rating_count AS agency_rating_count,
        COALESCE(a.is_trusted_badge, false) AS agency_trusted_badge,
        COALESCE(a.trust_score, 70.00) AS agency_trust_score,
        COALESCE(a.boost_priority, 0) AS agency_boost_priority,
        COALESCE(a.restriction_level, 'none') AS agency_restriction_level,
        a.additional_terms AS agency_additional_terms,
        CASE
            WHEN p_lat IS NOT NULL AND p_lng IS NOT NULL
                 AND COALESCE(c.latitude, a.latitude) IS NOT NULL
                 AND COALESCE(c.longitude, a.longitude) IS NOT NULL
            THEN (
                6371 * acos(
                    LEAST(1.0, GREATEST(-1.0,
                        cos(radians(p_lat)) * cos(radians(COALESCE(c.latitude, a.latitude))) *
                        cos(radians(COALESCE(c.longitude, a.longitude)) - radians(p_lng)) +
                        sin(radians(p_lat)) * sin(radians(COALESCE(c.latitude, a.latitude)))
                    ))
                )
            )
            ELSE NULL
        END AS distance_km,
        COALESCE(bk.is_booked, false) AS is_booked,
        bk.booked_until
    FROM public.agency_cars c
    JOIN public.agencies a ON a.id = c.agency_id
    LEFT JOIN LATERAL (
        SELECT
            true AS is_booked,
            MAX(b.return_at) AS booked_until
        FROM public.bookings b
        WHERE b.agency_car_id = c.id
          AND (
              b.status IN ('payment_uploaded', 'payment_verified', 'confirmed', 'ready_for_pickup', 'car_delivered', 'rental_in_progress', 'refund_requested')
              OR (b.status = 'pending_payment' AND (b.expires_at IS NULL OR b.expires_at > NOW()))
          )
          AND b.delivery_at < (
              COALESCE(p_pickup_at, NOW()) + make_interval(hours => GREATEST(COALESCE(p_days, 3), 3) * 24)
          )
          AND b.return_at > COALESCE(p_pickup_at, NOW())
        GROUP BY b.agency_car_id
    ) bk ON true
    WHERE c.status = 'available'
      AND a.verification_status = 'verified'
      AND COALESCE(a.restriction_level, 'none') <> 'suspended'
      AND (p_city IS NULL OR LOWER(c.city) = LOWER(p_city))
    ORDER BY
        COALESCE(bk.is_booked, false) ASC,
        COALESCE(a.is_trusted_badge, false) DESC,
        COALESCE(a.boost_priority, 0) DESC,
        COALESCE(a.trust_score, 70) DESC,
        distance_km ASC NULLS LAST,
        c.created_at DESC;
$$;

-- 5.3 Atomic create_booking (0004)
CREATE OR REPLACE FUNCTION public.create_booking(
    p_agency_car_id UUID,
    p_customer_name TEXT,
    p_customer_cin TEXT,
    p_customer_phone TEXT,
    p_days INTEGER,
    p_delivery_at TIMESTAMPTZ,
    p_platform_bank_id UUID DEFAULT NULL,
    p_customer_email TEXT DEFAULT NULL,
    p_delivery_notes TEXT DEFAULT NULL,
    p_customer_license_number TEXT DEFAULT NULL,
    p_customer_license_issue_date DATE DEFAULT NULL,
    p_pickup_location TEXT DEFAULT NULL,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS TABLE (
    booking_id UUID,
    booking_code TEXT,
    total_amount NUMERIC,
    commission_amount NUMERIC,
    agency_payout_amount NUMERIC,
    deposit_amount NUMERIC,
    min_license_years_required INTEGER,
    bank_code TEXT,
    bank_holder_name TEXT,
    bank_rib TEXT,
    customer_access_token TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_settings RECORD;
    v_min_years INTEGER := 2;
    v_car RECORD;
    v_bank_id UUID := NULL;
    v_bank_code TEXT := NULL;
    v_bank_holder TEXT := NULL;
    v_bank_rib TEXT := NULL;
    v_comm_rate NUMERIC(5,4) := 0.1000;
    v_total NUMERIC(10,2);
    v_commission NUMERIC(10,2);
    v_payout NUMERIC(10,2);
    v_deposit NUMERIC(10,2);
    v_code TEXT;
    v_booking_id UUID;
    v_norm_phone TEXT := REGEXP_REPLACE(COALESCE(p_customer_phone, ''), '[^0-9]', '', 'g');
    v_norm_cin TEXT := UPPER(TRIM(COALESCE(p_customer_cin, '')));
    v_pending_count INTEGER;
    v_end_at TIMESTAMPTZ;
    v_policy_snapshot JSONB;
    v_clean_idem TEXT := NULLIF(TRIM(COALESCE(p_idempotency_key, '')), '');
    v_existing_idem RECORD;
    v_plain_token TEXT;
    v_token_hash TEXT;
    v_stale_id UUID;
BEGIN
    -- 1. Idempotency replay check
    IF v_clean_idem IS NOT NULL THEN
        SELECT response_json INTO v_existing_idem
        FROM public.idempotency_keys
        WHERE scope = 'create_booking' AND idempotency_key = v_clean_idem AND expires_at > NOW();
        IF FOUND THEN
            RETURN QUERY SELECT
                (v_existing_idem.response_json ->> 'booking_id')::UUID,
                v_existing_idem.response_json ->> 'booking_code',
                (v_existing_idem.response_json ->> 'total_amount')::NUMERIC,
                (v_existing_idem.response_json ->> 'commission_amount')::NUMERIC,
                (v_existing_idem.response_json ->> 'agency_payout_amount')::NUMERIC,
                (v_existing_idem.response_json ->> 'deposit_amount')::NUMERIC,
                (v_existing_idem.response_json ->> 'min_license_years_required')::INTEGER,
                v_existing_idem.response_json ->> 'bank_code',
                v_existing_idem.response_json ->> 'bank_holder_name',
                v_existing_idem.response_json ->> 'bank_rib',
                v_existing_idem.response_json ->> 'customer_access_token';
            RETURN;
        END IF;
    END IF;

    SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
    IF FOUND THEN
        v_min_years := COALESCE(v_settings.min_license_years, 2);
        v_comm_rate := COALESCE(v_settings.default_commission_rate, 0.1000);
    END IF;

    IF p_days IS NULL OR p_days < 3 OR p_days > 90 THEN
        RAISE EXCEPTION 'الحد الأدنى للكراء هو 3 أيام (من 3 إلى 90 يوماً)';
    END IF;

    IF NULLIF(TRIM(COALESCE(p_customer_name, '')), '') IS NULL
       OR LENGTH(v_norm_phone) < 8
       OR LENGTH(v_norm_cin) < 4
       OR NULLIF(TRIM(COALESCE(p_customer_license_number, '')), '') IS NULL THEN
        RAISE EXCEPTION 'يرجى استيفاء جميع بيانات العميل ورخصة السياقة المطلوبة.';
    END IF;

    IF p_customer_license_issue_date IS NULL
       OR p_customer_license_issue_date > CURRENT_DATE
       OR p_customer_license_issue_date > (CURRENT_DATE - make_interval(years => v_min_years)) THEN
        RAISE EXCEPTION 'يجب أن تكون لديك رخصة سياقة منذ % على الأقل (% شهراً) لإتمام الحجز.',
            CASE WHEN v_min_years = 2 THEN 'سنتين' ELSE v_min_years::TEXT || ' سنوات' END,
            v_min_years * 12;
    END IF;

    -- 2. Lock target car row atomically BEFORE checking availability
    SELECT
        c.*,
        a.verification_status,
        COALESCE(a.restriction_level, 'none') AS agency_restriction_level,
        a.commission_override,
        a.additional_terms AS agency_additional_terms
    INTO v_car
    FROM public.agency_cars c
    JOIN public.agencies a ON a.id = c.agency_id
    WHERE c.id = p_agency_car_id
    FOR UPDATE OF c;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'السيارة غير موجودة';
    END IF;

    IF v_car.status <> 'available' THEN
        RAISE EXCEPTION 'عذراً، هذه السيارة غير متاحة حالياً';
    END IF;

    IF v_car.verification_status <> 'verified' OR v_car.agency_restriction_level = 'suspended' THEN
        RAISE EXCEPTION 'هذه الوكالة غير متاحة للحجز حالياً';
    END IF;

    -- 3. Expire stale pending_payment drafts for this car via lifecycle engine
    FOR v_stale_id IN
        SELECT b.id
        FROM public.bookings b
        WHERE b.agency_car_id = v_car.id
          AND b.status = 'pending_payment'
          AND b.expires_at IS NOT NULL
          AND b.expires_at < NOW()
    LOOP
        PERFORM public.transition_booking_status(
            v_stale_id,
            'cancelled',
            'system',
            'auto_expire',
            'انتهت مهلة إرفاق وصل الدفع (ساعتان)'
        );
    END LOOP;

    -- 4. Limit active pending drafts per customer
    SELECT COUNT(*) INTO v_pending_count
    FROM public.bookings b
    WHERE b.status IN ('pending_payment', 'payment_uploaded')
      AND (
          (LENGTH(v_norm_phone) >= 8 AND REGEXP_REPLACE(b.customer_phone, '[^0-9]', '', 'g') = v_norm_phone)
          OR (LENGTH(v_norm_cin) >= 4 AND UPPER(TRIM(b.customer_cin)) = v_norm_cin)
      );

    IF v_pending_count >= 2 THEN
        RAISE EXCEPTION 'لديك طلبان قيد المعالجة حالياً. يرجى إتمامهما أو انتظار المراجعة قبل إنشاء حجز جديد.';
    END IF;

    v_end_at := p_delivery_at + make_interval(hours => p_days * 24);
    IF EXISTS (
        SELECT 1
        FROM public.bookings b
        WHERE b.agency_car_id = v_car.id
          AND (
              b.status IN ('payment_uploaded', 'payment_verified', 'confirmed', 'ready_for_pickup', 'car_delivered', 'rental_in_progress', 'refund_requested')
              OR (b.status = 'pending_payment' AND (b.expires_at IS NULL OR b.expires_at > NOW()))
          )
          AND b.delivery_at < v_end_at
          AND b.return_at > p_delivery_at
    ) THEN
        RAISE EXCEPTION 'CAR_NOT_AVAILABLE: عذراً، هذه السيارة محجوزة بالفعل في التواريخ المختارة. يرجى اختيار تاريخ آخر أو سيارة بديلة.';
    END IF;

    IF p_platform_bank_id IS NOT NULL THEN
        SELECT id, code, account_holder_name, rib
        INTO v_bank_id, v_bank_code, v_bank_holder, v_bank_rib
        FROM public.platform_banks
        WHERE id = p_platform_bank_id AND is_active = true;
    END IF;

    -- Server-computed pricing (never trusting client calculations)
    v_comm_rate := COALESCE(v_car.commission_override, v_comm_rate, 0.1000);
    v_total := ROUND(v_car.daily_price * p_days, 2);
    v_commission := ROUND(v_total * v_comm_rate, 2);
    v_payout := v_total - v_commission;
    v_deposit := COALESCE(v_car.deposit_amount, 0);

    IF v_deposit < 0 OR v_deposit > LEAST(3000, COALESCE(v_settings.max_deposit_amount, 3000)) THEN
        RAISE EXCEPTION 'قيمة الضمانة المالية لهذه السيارة تتجاوز السقف المعتمد حالياً (% درهم).', LEAST(3000, COALESCE(v_settings.max_deposit_amount, 3000));
    END IF;

    v_code := 'KRY-' || UPPER(SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 6));
    v_plain_token := encode(extensions.gen_random_bytes(24), 'hex');
    v_token_hash := encode(extensions.digest(v_plain_token, 'sha256'), 'hex');

    v_policy_snapshot := jsonb_build_object(
        'deposit_amount', v_deposit,
        'deposit_tier_label', CASE WHEN v_deposit = 0 THEN 'بدون ضمانة مالية' ELSE 'ضمانة مالية: ' || v_deposit::TEXT || ' درهم' END,
        'allow_check_guarantee', COALESCE(v_settings.allow_check_guarantee, false),
        'cheque_policy_note', COALESCE(v_settings.cheque_policy_note, ''),
        'min_license_years', v_min_years,
        'captured_at', NOW()
    );

    BEGIN
        INSERT INTO public.bookings (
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
            customer_access_token_hash,
            expires_at,
            status
        ) VALUES (
            v_code,
            v_car.id,
            v_car.agency_id,
            auth.uid(),
            TRIM(p_customer_name),
            v_norm_cin,
            TRIM(p_customer_phone),
            p_customer_email,
            UPPER(TRIM(p_customer_license_number)),
            p_customer_license_issue_date,
            NULLIF(TRIM(COALESCE(p_pickup_location, '')), ''),
            p_days,
            v_car.daily_price,
            v_deposit,
            v_policy_snapshot,
            v_min_years,
            v_car.agency_additional_terms,
            p_delivery_at,
            v_end_at,
            p_delivery_notes,
            v_total,
            v_comm_rate,
            v_commission,
            v_payout,
            v_bank_id,
            v_bank_code,
            v_token_hash,
            NOW() + INTERVAL '2 hours',
            'pending_payment'
        )
        RETURNING id INTO v_booking_id;
    EXCEPTION
        WHEN exclusion_violation THEN
            RAISE EXCEPTION 'CAR_NOT_AVAILABLE: عذراً، هذه السيارة محجوزة بالفعل في التواريخ المختارة. يرجى اختيار تاريخ آخر أو سيارة بديلة.';
    END;

    INSERT INTO public.booking_status_history (
        booking_id, from_status, to_status, actor_role, actor_id, reason
    ) VALUES (
        v_booking_id, NULL, 'pending_payment', 'customer', v_norm_phone, 'إنشاء مسودة الحجز'
    );

    PERFORM public.log_audit_event(
        'customer',
        v_norm_phone,
        'booking_created',
        'booking',
        v_booking_id::TEXT,
        jsonb_build_object('booking_code', v_code, 'deposit_amount', v_deposit, 'daily_price', v_car.daily_price)
    );

    IF v_clean_idem IS NOT NULL THEN
        INSERT INTO public.idempotency_keys (scope, idempotency_key, response_json)
        VALUES (
            'create_booking',
            v_clean_idem,
            jsonb_build_object(
                'booking_id', v_booking_id,
                'booking_code', v_code,
                'total_amount', v_total,
                'commission_amount', v_commission,
                'agency_payout_amount', v_payout,
                'deposit_amount', v_deposit,
                'min_license_years_required', v_min_years,
                'bank_code', v_bank_code,
                'bank_holder_name', v_bank_holder,
                'bank_rib', v_bank_rib,
                'customer_access_token', v_plain_token
            )
        )
        ON CONFLICT (scope, idempotency_key) DO NOTHING;
    END IF;

    RETURN QUERY SELECT
        v_booking_id,
        v_code,
        v_total,
        v_commission,
        v_payout,
        v_deposit,
        v_min_years,
        v_bank_code,
        v_bank_holder,
        v_bank_rib,
        v_plain_token;
END;
$$;

-- 5.4 Legacy submit_payment_receipt (0020 definition; all EXECUTE revoked per 0021)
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

-- 5.5 Atomic, ownership-bound payment receipt submission (0021)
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

-- 5.6 Cancel pending booking draft (0004)
CREATE OR REPLACE FUNCTION public.cancel_pending_booking(
    p_booking_id UUID,
    p_booking_code TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_booking public.bookings;
BEGIN
    SELECT * INTO v_booking
    FROM public.bookings
    WHERE id = p_booking_id
      AND UPPER(TRIM(booking_code)) = UPPER(TRIM(p_booking_code))
      AND status = 'pending_payment'
    FOR UPDATE;

    IF NOT FOUND THEN
        RETURN false;
    END IF;

    PERFORM public.transition_booking_status(
        v_booking.id,
        'cancelled',
        'customer',
        v_booking.customer_phone,
        'إلغاء مسودة الحجز قبل الدفع'
    );

    RETURN true;
END;
$$;

-- 5.7 Customer lookup by booking code + phone (0004)
CREATE OR REPLACE FUNCTION public.get_customer_booking_by_phone(
    p_booking_code TEXT,
    p_customer_phone TEXT
)
RETURNS TABLE (
    booking_id UUID,
    booking_code TEXT,
    car_label TEXT,
    car_image TEXT,
    agency_id UUID,
    agency_name TEXT,
    city TEXT,
    days INTEGER,
    daily_price NUMERIC,
    deposit_amount NUMERIC,
    min_license_years_required INTEGER,
    rental_terms_snapshot TEXT,
    total_amount NUMERIC,
    commission_amount NUMERIC,
    agency_payout_amount NUMERIC,
    delivery_at TIMESTAMPTZ,
    status TEXT,
    agency_ack_status TEXT,
    dispute_flag TEXT,
    rejected_reason TEXT,
    refund_allowed_by_admin BOOLEAN,
    delivery_checklist JSONB,
    return_checklist JSONB,
    has_review BOOLEAN
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT
        b.id AS booking_id,
        b.booking_code,
        COALESCE(c.brand || ' ' || c.model, 'سيارة اقتصادية') AS car_label,
        COALESCE(c.primary_image_url, '') AS car_image,
        b.agency_id,
        COALESCE(a.name, 'وكالة معتمدة') AS agency_name,
        COALESCE(c.city, a.city, 'Casablanca') AS city,
        b.days,
        b.daily_price,
        COALESCE(b.deposit_amount, 0) AS deposit_amount,
        COALESCE(b.min_license_years_required, 2) AS min_license_years_required,
        b.rental_terms_snapshot,
        b.total_amount,
        b.commission_amount,
        b.agency_payout_amount,
        b.delivery_at,
        b.status,
        b.agency_ack_status,
        b.dispute_flag,
        b.rejected_reason,
        COALESCE(b.refund_allowed_by_admin, false) AS refund_allowed_by_admin,
        b.delivery_checklist,
        b.return_checklist,
        EXISTS (SELECT 1 FROM public.agency_reviews r WHERE r.booking_id = b.id) AS has_review
    FROM public.bookings b
    LEFT JOIN public.agency_cars c ON c.id = b.agency_car_id
    LEFT JOIN public.agencies a ON a.id = b.agency_id
    WHERE UPPER(TRIM(b.booking_code)) = UPPER(TRIM(p_booking_code))
      AND REGEXP_REPLACE(b.customer_phone, '[^0-9]', '', 'g') = REGEXP_REPLACE(p_customer_phone, '[^0-9]', '', 'g');
$$;

-- 5.8 Cross-device tracking via access token (0004)
CREATE OR REPLACE FUNCTION public.get_customer_bookings_by_token(
    p_access_token TEXT
)
RETURNS TABLE (
    booking_id UUID,
    booking_code TEXT,
    car_label TEXT,
    car_image TEXT,
    agency_id UUID,
    agency_name TEXT,
    city TEXT,
    days INTEGER,
    daily_price NUMERIC,
    deposit_amount NUMERIC,
    min_license_years_required INTEGER,
    rental_terms_snapshot TEXT,
    total_amount NUMERIC,
    commission_amount NUMERIC,
    agency_payout_amount NUMERIC,
    delivery_at TIMESTAMPTZ,
    status TEXT,
    agency_ack_status TEXT,
    dispute_flag TEXT,
    rejected_reason TEXT,
    refund_allowed_by_admin BOOLEAN,
    delivery_checklist JSONB,
    return_checklist JSONB,
    has_review BOOLEAN
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, extensions
AS $$
    SELECT
        b.id AS booking_id,
        b.booking_code,
        COALESCE(c.brand || ' ' || c.model, 'سيارة اقتصادية') AS car_label,
        COALESCE(c.primary_image_url, '') AS car_image,
        b.agency_id,
        COALESCE(a.name, 'وكالة معتمدة') AS agency_name,
        COALESCE(c.city, a.city, 'Casablanca') AS city,
        b.days,
        b.daily_price,
        COALESCE(b.deposit_amount, 0) AS deposit_amount,
        COALESCE(b.min_license_years_required, 2) AS min_license_years_required,
        b.rental_terms_snapshot,
        b.total_amount,
        b.commission_amount,
        b.agency_payout_amount,
        b.delivery_at,
        b.status,
        b.agency_ack_status,
        b.dispute_flag,
        b.rejected_reason,
        COALESCE(b.refund_allowed_by_admin, false) AS refund_allowed_by_admin,
        b.delivery_checklist,
        b.return_checklist,
        EXISTS (SELECT 1 FROM public.agency_reviews r WHERE r.booking_id = b.id) AS has_review
    FROM public.bookings b
    LEFT JOIN public.agency_cars c ON c.id = b.agency_car_id
    LEFT JOIN public.agencies a ON a.id = b.agency_id
    WHERE NULLIF(TRIM(COALESCE(p_access_token, '')), '') IS NOT NULL
      AND b.customer_access_token_hash = encode(extensions.digest(TRIM(p_access_token), 'sha256'), 'hex');
$$;

-- 5.9 Customer full refund request (0004)
CREATE OR REPLACE FUNCTION public.request_full_refund(
    p_booking_id UUID,
    p_booking_code TEXT,
    p_customer_rib TEXT,
    p_reason TEXT,
    p_customer_phone TEXT DEFAULT NULL,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_booking public.bookings;
    v_payout_id UUID;
    v_norm_input_phone TEXT := REGEXP_REPLACE(COALESCE(p_customer_phone, ''), '[^0-9]', '', 'g');
    v_norm_db_phone TEXT;
    v_is_refund_eligible BOOLEAN := false;
    v_clean_idem TEXT := NULLIF(TRIM(COALESCE(p_idempotency_key, '')), '');
    v_existing RECORD;
BEGIN
    IF v_clean_idem IS NOT NULL THEN
        SELECT response_json INTO v_existing
        FROM public.idempotency_keys
        WHERE scope = 'request_full_refund' AND idempotency_key = v_clean_idem AND expires_at > NOW();
        IF FOUND THEN
            RETURN (v_existing.response_json ->> 'payout_id')::UUID;
        END IF;
    END IF;

    SELECT * INTO v_booking
    FROM public.bookings
    WHERE id = p_booking_id AND UPPER(TRIM(booking_code)) = UPPER(TRIM(p_booking_code))
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'بيانات الحجز غير صحيحة';
    END IF;

    v_norm_db_phone := REGEXP_REPLACE(COALESCE(v_booking.customer_phone, ''), '[^0-9]', '', 'g');
    IF LENGTH(v_norm_input_phone) >= 6 AND v_norm_input_phone <> v_norm_db_phone THEN
        RAISE EXCEPTION 'رقم الهاتف المدخل غير مطابق لرقم العميل المسجل في الحجز.';
    END IF;

    IF v_booking.status NOT IN ('payment_uploaded', 'payment_verified', 'confirmed', 'rejected') THEN
        RAISE EXCEPTION 'لا يمكن طلب الاسترجاع في هذه الحالة';
    END IF;

    IF v_booking.dispute_flag IS NOT NULL THEN
        RAISE EXCEPTION 'تم تسجيل مخالفة على الحجز من طرف الوكالة (عدم تطابق الرخصة أو عدم الحضور)، ولا يحق استرجاع التسبيق تلقائياً.';
    END IF;

    v_is_refund_eligible :=
        v_booking.status = 'rejected'
        OR v_booking.agency_ack_status = 'unavailable'
        OR COALESCE(v_booking.refund_allowed_by_admin, false) = true
        OR (v_booking.status IN ('payment_verified', 'confirmed') AND NOW() > v_booking.delivery_at);

    IF NOT v_is_refund_eligible THEN
        RAISE EXCEPTION 'لا يمكن طلب استرجاع التسبيق ما دامت الوكالة ملتزمة بتوفير السيارة في الموعد المحدد.';
    END IF;

    PERFORM set_config('karya.allow_internal_booking_mutation', 'on', true);
    UPDATE public.bookings
    SET customer_refund_rib = TRIM(p_customer_rib),
        refund_reason = p_reason,
        updated_at = NOW()
    WHERE id = p_booking_id;
    PERFORM set_config('karya.allow_internal_booking_mutation', 'off', true);

    PERFORM public.transition_booking_status(
        p_booking_id,
        'refund_requested',
        'customer',
        v_norm_db_phone,
        p_reason
    );

    INSERT INTO public.payouts (
        booking_id,
        transfer_type,
        agency_id,
        amount,
        recipient_name,
        recipient_bank,
        recipient_rib,
        status,
        notes
    ) VALUES (
        v_booking.id,
        'customer_refund',
        v_booking.agency_id,
        v_booking.commission_amount,
        v_booking.customer_name,
        COALESCE(v_booking.selected_bank_code, 'Customer Bank'),
        TRIM(p_customer_rib),
        'pending',
        'استرجاع كامل مبلغ التسبيق (10%) للعميل لعدم تسليم السيارة: ' || COALESCE(p_reason, '')
    )
    RETURNING id INTO v_payout_id;

    IF v_clean_idem IS NOT NULL THEN
        INSERT INTO public.idempotency_keys (scope, idempotency_key, response_json)
        VALUES ('request_full_refund', v_clean_idem, jsonb_build_object('payout_id', v_payout_id))
        ON CONFLICT (scope, idempotency_key) DO NOTHING;
    END IF;

    RETURN v_payout_id;
END;
$$;

-- 5.10 Customer booking review (0004; duplicate blocked by agency_reviews.booking_id UNIQUE)
CREATE OR REPLACE FUNCTION public.submit_booking_review(
    p_booking_id UUID,
    p_booking_code TEXT,
    p_customer_phone TEXT,
    p_rating INTEGER,
    p_comment TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_booking RECORD;
    v_norm_input_phone TEXT := REGEXP_REPLACE(COALESCE(p_customer_phone, ''), '[^0-9]', '', 'g');
    v_norm_db_phone TEXT;
    v_avg NUMERIC(3,2);
    v_cnt INTEGER;
BEGIN
    IF p_rating < 1 OR p_rating > 5 THEN
        RAISE EXCEPTION 'التقييم يجب أن يكون بين 1 و 5 نجوم.';
    END IF;

    SELECT * INTO v_booking
    FROM public.bookings
    WHERE id = p_booking_id AND UPPER(TRIM(booking_code)) = UPPER(TRIM(p_booking_code));

    IF NOT FOUND THEN
        RAISE EXCEPTION 'بيانات الحجز غير صحيحة.';
    END IF;

    v_norm_db_phone := REGEXP_REPLACE(COALESCE(v_booking.customer_phone, ''), '[^0-9]', '', 'g');
    IF LENGTH(v_norm_input_phone) < 6 OR v_norm_input_phone <> v_norm_db_phone THEN
        RAISE EXCEPTION 'تعذر التحقق من رقم هاتف صاحب الحجز.';
    END IF;

    IF v_booking.status NOT IN ('returned', 'completed') THEN
        RAISE EXCEPTION 'لا يمكن تقييم الوكالة قبل إرجاع السيارة وإغلاق الحجز.';
    END IF;

    IF v_booking.agency_id IS NULL THEN
        RAISE EXCEPTION 'الوكالة غير مرتبطة بهذا الحجز.';
    END IF;

    INSERT INTO public.agency_reviews (booking_id, agency_id, rating, comment)
    VALUES (v_booking.id, v_booking.agency_id, p_rating, NULLIF(TRIM(COALESCE(p_comment, '')), ''));

    SELECT ROUND(AVG(rating)::NUMERIC, 2), COUNT(*)::INTEGER
    INTO v_avg, v_cnt
    FROM public.agency_reviews
    WHERE agency_id = v_booking.agency_id;

    UPDATE public.agencies
    SET rating_avg = COALESCE(v_avg, 5.00),
        rating_count = COALESCE(v_cnt, 0)
    WHERE id = v_booking.agency_id;

    PERFORM public.recalculate_agency_trust_score(v_booking.agency_id);
    RETURN true;
END;
$$;

-- 5.11 Customer booking complaint (0004)
CREATE OR REPLACE FUNCTION public.submit_booking_complaint(
    p_booking_id UUID,
    p_booking_code TEXT,
    p_customer_phone TEXT,
    p_complaint_type TEXT,
    p_description TEXT,
    p_evidence_note TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_booking RECORD;
    v_norm_input_phone TEXT := REGEXP_REPLACE(COALESCE(p_customer_phone, ''), '[^0-9]', '', 'g');
    v_norm_db_phone TEXT;
    v_complaint_id UUID;
BEGIN
    IF p_complaint_type NOT IN ('off_platform_solicitation', 'deposit_mismatch', 'car_condition', 'hidden_fees', 'other') THEN
        RAISE EXCEPTION 'نوع البلاغ غير صالح.';
    END IF;

    IF LENGTH(TRIM(COALESCE(p_description, ''))) < 5 THEN
        RAISE EXCEPTION 'يرجى كتابة وصف واضح للمخالفة.';
    END IF;

    SELECT * INTO v_booking
    FROM public.bookings
    WHERE id = p_booking_id AND UPPER(TRIM(booking_code)) = UPPER(TRIM(p_booking_code));

    IF NOT FOUND THEN
        RAISE EXCEPTION 'بيانات الحجز غير صحيحة.';
    END IF;

    v_norm_db_phone := REGEXP_REPLACE(COALESCE(v_booking.customer_phone, ''), '[^0-9]', '', 'g');
    IF LENGTH(v_norm_input_phone) < 6 OR v_norm_input_phone <> v_norm_db_phone THEN
        RAISE EXCEPTION 'تعذر التحقق من رقم هاتف صاحب الحجز.';
    END IF;

    INSERT INTO public.booking_complaints (
        booking_id,
        booking_code,
        agency_id,
        reporter_role,
        complaint_type,
        description,
        evidence_note
    ) VALUES (
        v_booking.id,
        v_booking.booking_code,
        v_booking.agency_id,
        'customer',
        p_complaint_type,
        TRIM(p_description),
        NULLIF(TRIM(COALESCE(p_evidence_note, '')), '')
    )
    RETURNING id INTO v_complaint_id;

    PERFORM public.log_audit_event(
        'customer',
        v_norm_db_phone,
        'complaint_submitted',
        'booking_complaint',
        v_complaint_id::TEXT,
        jsonb_build_object('booking_code', v_booking.booking_code, 'type', p_complaint_type)
    );

    RETURN v_complaint_id;
END;
$$;

-- ----------------------------------------------------------------------------
-- 6. AGENCY AUTH, SESSIONS, FLEET & BOOKING RPCs (service_role ONLY)
-- ----------------------------------------------------------------------------
-- 6.1 Agency session helpers (0005, 0013)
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

-- 6.2 Agency registration & login (0005, 0013)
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

-- 6.3 Agency fleet & profile RPCs (0005, 0009, 0014, 0016, 0017, 0018)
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

-- Partner deposit policy + catalog enforcement (0018)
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

-- Hardened agency_update_car (0009)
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

-- Serialized car deletion protecting active and disputed bookings (0016)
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

    -- Match create_booking's row lock so a booking cannot be inserted between
    -- the active-booking check and the car deletion.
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

-- Agency profile lifecycle closure v2 (0014)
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
        additional_terms = NULLIF(TRIM(COALESCE(p_additional_terms, '')), '')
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

-- Agency closure integrity with scoped internal booking mutation for ON DELETE SET NULL (0017)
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

    -- Keep all unresolved obligations as hard blockers.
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

    -- The FK's ON DELETE SET NULL must detach historical bookings from the
    -- agency. Reuse the existing internal-mutation gate for this one DELETE
    -- statement only, then restore its previous transaction-local value.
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

-- 6.4 Agency bookings & PII disclosure guard (0005, 0007)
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

-- Synced agency_confirm_car_return settling completed bookings (0007)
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

-- ----------------------------------------------------------------------------
-- 7. ADMIN RPCs (16 FUNCTIONS — service_role ONLY)
-- ----------------------------------------------------------------------------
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

-- Revokes active agency sessions on suspension (0013)
CREATE OR REPLACE FUNCTION public.admin_verify_agency(
    p_agency_id UUID,
    p_status TEXT,
    p_admin_pin TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
    v_agency public.agencies;
    v_revoked_sessions INTEGER := 0;
BEGIN
    IF NOT public.is_admin_or_pin(p_admin_pin) THEN
        RAISE EXCEPTION 'غير مصرح لك بهذه العملية';
    END IF;

    IF p_status IS NULL OR p_status NOT IN ('pending', 'verified', 'suspended') THEN
        RAISE EXCEPTION 'حالة التوثيق غير صالحة';
    END IF;

    UPDATE public.agencies
    SET
        verification_status = p_status,
        restriction_level = CASE
            WHEN p_status = 'suspended' THEN 'suspended'
            WHEN p_status = 'verified' AND restriction_level = 'suspended' THEN 'none'
            WHEN p_status = 'pending' AND public.is_agency_suspended(verification_status, restriction_level) THEN 'suspended'
            ELSE restriction_level
        END,
        updated_at = NOW()
    WHERE id = p_agency_id
    RETURNING * INTO v_agency;

    IF NOT FOUND THEN
        RETURN false;
    END IF;

    IF public.is_agency_suspended(v_agency.verification_status, v_agency.restriction_level) THEN
        UPDATE public.agency_sessions
        SET revoked_at = NOW()
        WHERE agency_id = p_agency_id
          AND revoked_at IS NULL;
        GET DIAGNOSTICS v_revoked_sessions = ROW_COUNT;
    END IF;

    PERFORM public.recalculate_agency_trust_score(p_agency_id);
    PERFORM public.log_audit_event(
        'admin',
        'admin',
        'agency_verification_changed',
        'agency',
        p_agency_id::TEXT,
        jsonb_build_object(
            'status', p_status,
            'restriction_level', v_agency.restriction_level,
            'revoked_sessions_count', v_revoked_sessions
        )
    );
    RETURN true;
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

-- Revokes active agency sessions on suspension (0013)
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
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
    v_agency public.agencies;
    v_revoked_sessions INTEGER := 0;
BEGIN
    IF NOT public.is_admin_or_pin(p_admin_pin) THEN
        RAISE EXCEPTION 'غير مصرح لك بهذه العملية.';
    END IF;

    IF p_restriction_level IS NOT NULL AND p_restriction_level NOT IN ('none', 'restricted', 'suspended') THEN
        RAISE EXCEPTION 'مستوى التقييد غير صالح.';
    END IF;

    UPDATE public.agencies
    SET
        is_trusted_badge = CASE
            WHEN p_restriction_level = 'suspended' AND p_is_trusted_badge IS NULL THEN false
            ELSE COALESCE(p_is_trusted_badge, is_trusted_badge)
        END,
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
        strike_count = CASE WHEN p_reset_warnings THEN 0 ELSE strike_count END,
        updated_at = NOW()
    WHERE id = p_agency_id
    RETURNING * INTO v_agency;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'الوكالة غير موجودة.';
    END IF;

    IF public.is_agency_suspended(v_agency.verification_status, v_agency.restriction_level) THEN
        UPDATE public.agency_sessions
        SET revoked_at = NOW()
        WHERE agency_id = p_agency_id
          AND revoked_at IS NULL;
        GET DIAGNOSTICS v_revoked_sessions = ROW_COUNT;
    END IF;

    PERFORM public.recalculate_agency_trust_score(p_agency_id);
    PERFORM public.log_audit_event(
        'admin',
        'admin',
        'agency_perks_updated',
        'agency',
        p_agency_id::TEXT,
        jsonb_build_object(
            'is_trusted_badge', p_is_trusted_badge,
            'boost_priority', p_boost_priority,
            'restriction_level', p_restriction_level,
            'resulting_verification_status', v_agency.verification_status,
            'resulting_restriction_level', v_agency.restriction_level,
            'reset_warnings', p_reset_warnings,
            'revoked_sessions_count', v_revoked_sessions
        )
    );
    RETURN true;
END;
$$;

-- Revokes active agency sessions on explicit or 3-strike suspension (0013)
CREATE OR REPLACE FUNCTION public.admin_handle_complaint(
    p_complaint_id UUID,
    p_enforcement_action TEXT,
    p_admin_note TEXT DEFAULT NULL,
    p_admin_pin TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
    v_complaint RECORD;
    v_warnings INTEGER;
    v_agency public.agencies;
    v_revoked_sessions INTEGER := 0;
BEGIN
    IF NOT public.is_admin_or_pin(p_admin_pin) THEN
        RAISE EXCEPTION 'غير مصرح لك بهذه العملية.';
    END IF;

    IF p_enforcement_action IS NULL OR p_enforcement_action NOT IN ('none', 'warning', 'restriction', 'suspension', 'dismissed') THEN
        RAISE EXCEPTION 'إجراء المعالجة غير صالح.';
    END IF;

    SELECT * INTO v_complaint
    FROM public.booking_complaints
    WHERE id = p_complaint_id
    FOR UPDATE;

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
            last_strike_at = NOW(),
            updated_at = NOW()
        WHERE id = v_complaint.agency_id
        RETURNING * INTO v_agency;

        v_warnings := COALESCE(v_agency.warning_count, 0);

        IF p_enforcement_action = 'suspension' OR v_warnings >= 3 THEN
            UPDATE public.agencies
            SET
                restriction_level = 'suspended',
                verification_status = 'suspended',
                is_trusted_badge = false,
                updated_at = NOW()
            WHERE id = v_complaint.agency_id
            RETURNING * INTO v_agency;
        ELSIF p_enforcement_action = 'restriction' OR v_warnings >= 2 THEN
            UPDATE public.agencies
            SET
                restriction_level = CASE
                    WHEN verification_status = 'suspended' OR restriction_level = 'suspended' THEN 'suspended'
                    ELSE 'restricted'
                END,
                is_trusted_badge = false,
                updated_at = NOW()
            WHERE id = v_complaint.agency_id
            RETURNING * INTO v_agency;
        END IF;

        IF v_agency.id IS NOT NULL
           AND public.is_agency_suspended(v_agency.verification_status, v_agency.restriction_level) THEN
            UPDATE public.agency_sessions
            SET revoked_at = NOW()
            WHERE agency_id = v_complaint.agency_id
              AND revoked_at IS NULL;
            GET DIAGNOSTICS v_revoked_sessions = ROW_COUNT;
        END IF;

        PERFORM public.recalculate_agency_trust_score(v_complaint.agency_id);
    END IF;

    PERFORM public.log_audit_event(
        'admin',
        'admin',
        'complaint_handled',
        'booking_complaint',
        p_complaint_id::TEXT,
        jsonb_build_object(
            'action', p_enforcement_action,
            'agency_id', v_complaint.agency_id,
            'revoked_sessions_count', v_revoked_sessions
        )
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

-- 4-arg admin_mark_payout_sent with transfer reference & refund settlement equation (0007)
CREATE OR REPLACE FUNCTION public.admin_mark_payout_sent(
    p_payout_id UUID,
    p_admin_pin TEXT DEFAULT NULL,
    p_idempotency_key TEXT DEFAULT NULL,
    p_bank_transfer_reference TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_payout RECORD;
    v_booking public.bookings;
    v_clean_idem TEXT := NULLIF(TRIM(COALESCE(p_idempotency_key, '')), '');
    v_clean_ref TEXT := NULLIF(TRIM(COALESCE(p_bank_transfer_reference, '')), '');
    v_refunded NUMERIC(10,2);
    v_retained NUMERIC(10,2);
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
    SET
        status = 'sent',
        sent_at = COALESCE(sent_at, NOW()),
        bank_transfer_reference = COALESCE(v_clean_ref, bank_transfer_reference)
    WHERE id = p_payout_id
    RETURNING * INTO v_payout;

    IF NOT FOUND THEN
        RETURN false;
    END IF;

    IF v_payout.transfer_type = 'customer_refund' AND v_payout.booking_id IS NOT NULL THEN
        SELECT * INTO v_booking FROM public.bookings WHERE id = v_payout.booking_id FOR UPDATE;
        IF FOUND THEN
            v_refunded := LEAST(v_booking.commission_amount, ROUND(v_payout.amount, 2));
            v_retained := ROUND(v_booking.commission_amount - v_refunded, 2);
            PERFORM public.settle_booking_internal(v_booking.id, v_retained, v_refunded);
            IF v_booking.status <> 'refunded' THEN
                PERFORM public.transition_booking_status(v_payout.booking_id, 'refunded', 'admin', 'admin', 'تحويل مبلغ الاسترجاع');
            END IF;
        END IF;
    END IF;

    PERFORM public.log_audit_event(
        'admin',
        'admin',
        'payout_sent',
        'payout',
        p_payout_id::TEXT,
        jsonb_build_object(
            'booking_id', v_payout.booking_id,
            'bank_transfer_reference', v_clean_ref
        )
    );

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

-- Protects referenced catalog entries (0009)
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

-- Admin reject payment receipt (0007)
CREATE OR REPLACE FUNCTION public.admin_reject_payment(
    p_booking_id UUID,
    p_reason TEXT,
    p_admin_pin TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_booking public.bookings;
    v_clean_reason TEXT := TRIM(COALESCE(p_reason, ''));
BEGIN
    IF NOT public.is_admin_or_pin(p_admin_pin) THEN
        RAISE EXCEPTION 'غير مصرح لك بهذه العملية';
    END IF;

    IF v_clean_reason = '' THEN
        RAISE EXCEPTION 'سبب رفض وصل الدفع إلزامي';
    END IF;

    SELECT * INTO v_booking
    FROM public.bookings
    WHERE id = p_booking_id AND status = 'payment_uploaded'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'الحجز غير موجود أو ليس في حالة وصل مرفوع بانتظار التحقق';
    END IF;

    PERFORM set_config('karya.allow_internal_booking_mutation', 'on', true);

    UPDATE public.bookings
    SET
        payment_rejection_reason = v_clean_reason,
        expires_at = NOW() + INTERVAL '24 hours',
        updated_at = NOW()
    WHERE id = p_booking_id;

    PERFORM set_config('karya.allow_internal_booking_mutation', 'off', true);

    PERFORM public.transition_booking_status(
        p_booking_id,
        'pending_payment',
        'admin',
        'admin',
        'رفض وصل التحويل إدارياً: ' || v_clean_reason
    );

    PERFORM public.log_audit_event(
        'admin',
        'admin',
        'admin_reject_payment',
        'booking',
        p_booking_id::TEXT,
        jsonb_build_object('reason', v_clean_reason)
    );

    RETURN true;
END;
$$;

-- Admin resolve dispute (0007)
CREATE OR REPLACE FUNCTION public.admin_resolve_dispute(
    p_booking_id UUID,
    p_resolution TEXT,
    p_refund_amount NUMERIC(10,2) DEFAULT 0,
    p_reason TEXT DEFAULT NULL,
    p_admin_pin TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_booking public.bookings;
    v_clean_res TEXT := LOWER(TRIM(COALESCE(p_resolution, '')));
    v_refund NUMERIC(10,2) := ROUND(GREATEST(0, COALESCE(p_refund_amount, 0)), 2);
    v_retained NUMERIC(10,2);
    v_payout_id UUID;
BEGIN
    IF NOT public.is_admin_or_pin(p_admin_pin) THEN
        RAISE EXCEPTION 'غير مصرح لك بهذه العملية';
    END IF;

    IF v_clean_res NOT IN ('resolved_agency', 'resolved_customer', 'resolved_split') THEN
        RAISE EXCEPTION 'نوع حسم النزاع غير صالح';
    END IF;

    SELECT * INTO v_booking
    FROM public.bookings
    WHERE id = p_booking_id AND status = 'disputed'
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'الحجز غير موجود أو ليس في حالة نزاع قائمة';
    END IF;

    IF v_clean_res = 'resolved_agency' THEN
        v_retained := v_booking.commission_amount;
        v_refund := 0;
        PERFORM public.settle_booking_internal(p_booking_id, v_retained, v_refund);
        PERFORM public.transition_booking_status(
            p_booking_id,
            'completed',
            'admin',
            'admin',
            'حسم النزاع لصالح الوكالة: ' || COALESCE(p_reason, 'تم الاعتماد إدارياً')
        );
    ELSIF v_clean_res = 'resolved_customer' THEN
        v_refund := v_booking.commission_amount;
        v_retained := 0;
        INSERT INTO public.payouts (
            booking_id, transfer_type, agency_id, amount, status,
            recipient_name, recipient_bank, recipient_rib, notes
        )
        VALUES (
            p_booking_id,
            'customer_refund',
            v_booking.agency_id,
            v_refund,
            'pending',
            v_booking.customer_name,
            COALESCE(v_booking.selected_bank_code, 'Customer Bank'),
            COALESCE(NULLIF(TRIM(COALESCE(v_booking.customer_refund_rib, '')), ''), 'غير متوفر'),
            'حسم النزاع لصالح العميل باسترداد كامل العربون: ' || COALESCE(p_reason, 'استرداد إداري')
        )
        RETURNING id INTO v_payout_id;

        PERFORM set_config('karya.allow_internal_booking_mutation', 'on', true);
        UPDATE public.bookings
        SET refund_allowed_by_admin = true,
            refund_reason = COALESCE(NULLIF(TRIM(COALESCE(p_reason, '')), ''), refund_reason),
            updated_at = NOW()
        WHERE id = p_booking_id;
        PERFORM set_config('karya.allow_internal_booking_mutation', 'off', true);

        PERFORM public.transition_booking_status(
            p_booking_id,
            'refund_requested',
            'admin',
            'admin',
            'حسم النزاع لصالح العميل باسترداد كامل العربون: ' || COALESCE(p_reason, 'استرداد إداري')
        );
    ELSIF v_clean_res = 'resolved_split' THEN
        IF v_refund <= 0 OR v_refund >= v_booking.commission_amount THEN
            RAISE EXCEPTION 'مبلغ الاسترداد المقترح يجب أن يكون أكبر من 0 وأقل من إجمالي العربون في حسم التقسيم';
        END IF;
        v_retained := v_booking.commission_amount - v_refund;
        INSERT INTO public.payouts (
            booking_id, transfer_type, agency_id, amount, status,
            recipient_name, recipient_bank, recipient_rib, notes
        )
        VALUES (
            p_booking_id,
            'customer_refund',
            v_booking.agency_id,
            v_refund,
            'pending',
            v_booking.customer_name,
            COALESCE(v_booking.selected_bank_code, 'Customer Bank'),
            COALESCE(NULLIF(TRIM(COALESCE(v_booking.customer_refund_rib, '')), ''), 'غير متوفر'),
            'حسم النزاع بتقسيم العربون (استرداد جزئي للعميل): ' || COALESCE(p_reason, 'تسوية إدارية جزئية')
        )
        RETURNING id INTO v_payout_id;

        PERFORM set_config('karya.allow_internal_booking_mutation', 'on', true);
        UPDATE public.bookings
        SET refund_allowed_by_admin = true,
            refund_reason = COALESCE(NULLIF(TRIM(COALESCE(p_reason, '')), ''), refund_reason),
            updated_at = NOW()
        WHERE id = p_booking_id;
        PERFORM set_config('karya.allow_internal_booking_mutation', 'off', true);

        PERFORM public.transition_booking_status(
            p_booking_id,
            'refund_requested',
            'admin',
            'admin',
            'حسم النزاع بتقسيم العربون (استرداد جزئي للعميل): ' || COALESCE(p_reason, 'تسوية إدارية جزئية')
        );
    END IF;

    PERFORM public.log_audit_event(
        'admin',
        'admin',
        'admin_resolve_dispute',
        'booking',
        p_booking_id::TEXT,
        jsonb_build_object(
            'resolution', v_clean_res,
            'refund_amount', v_refund,
            'retained_amount', v_retained,
            'payout_id', v_payout_id,
            'reason', p_reason
        )
    );

    RETURN true;
END;
$$;

-- Admin platform bank upsert & toggle (0007)
CREATE OR REPLACE FUNCTION public.admin_upsert_platform_bank(
    p_id UUID DEFAULT NULL,
    p_code TEXT DEFAULT NULL,
    p_short_name TEXT DEFAULT NULL,
    p_display_name_ar TEXT DEFAULT NULL,
    p_account_holder_name TEXT DEFAULT NULL,
    p_rib TEXT DEFAULT NULL,
    p_logo_url TEXT DEFAULT NULL,
    p_channel_type TEXT DEFAULT 'bank',
    p_sort_order INTEGER DEFAULT 0,
    p_is_active BOOLEAN DEFAULT true,
    p_admin_pin TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
    v_bank_id UUID;
    v_clean_code TEXT := UPPER(TRIM(COALESCE(p_code, '')));
    v_clean_short TEXT := TRIM(COALESCE(p_short_name, ''));
    v_clean_name TEXT := TRIM(COALESCE(p_display_name_ar, ''));
    v_clean_holder TEXT := TRIM(COALESCE(p_account_holder_name, ''));
    v_clean_rib TEXT := TRIM(COALESCE(p_rib, ''));
BEGIN
    IF NOT public.is_admin_or_pin(p_admin_pin) THEN
        RAISE EXCEPTION 'غير مصرح لك بهذه العملية';
    END IF;

    IF v_clean_code = '' OR v_clean_short = '' OR v_clean_name = '' OR v_clean_holder = '' OR v_clean_rib = '' THEN
        RAISE EXCEPTION 'جميع حقول البنك أو قناة الأداء إلزامية';
    END IF;

    IF p_id IS NOT NULL THEN
        UPDATE public.platform_banks
        SET
            code = v_clean_code,
            short_name = v_clean_short,
            display_name_ar = v_clean_name,
            account_holder_name = v_clean_holder,
            rib = v_clean_rib,
            logo_url = COALESCE(p_logo_url, logo_url),
            channel_type = COALESCE(p_channel_type, channel_type),
            sort_order = COALESCE(p_sort_order, sort_order),
            is_active = COALESCE(p_is_active, is_active)
        WHERE id = p_id
        RETURNING id INTO v_bank_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'البنك المراد تحديثه غير موجود';
        END IF;
    ELSE
        INSERT INTO public.platform_banks (
            code, short_name, display_name_ar, account_holder_name, rib, logo_url, channel_type, sort_order, is_active
        ) VALUES (
            v_clean_code, v_clean_short, v_clean_name, v_clean_holder, v_clean_rib, p_logo_url, COALESCE(p_channel_type, 'bank'), COALESCE(p_sort_order, 0), COALESCE(p_is_active, true)
        )
        RETURNING id INTO v_bank_id;
    END IF;

    PERFORM public.log_audit_event(
        'admin',
        'admin',
        'platform_bank_upserted',
        'platform_bank',
        v_bank_id::TEXT,
        jsonb_build_object('code', v_clean_code, 'is_active', COALESCE(p_is_active, true))
    );

    RETURN v_bank_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_toggle_platform_bank(
    p_bank_id UUID,
    p_is_active BOOLEAN,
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

    UPDATE public.platform_banks
    SET is_active = p_is_active
    WHERE id = p_bank_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'البنك غير موجود';
    END IF;

    PERFORM public.log_audit_event(
        'admin',
        'admin',
        'platform_bank_toggled',
        'platform_bank',
        p_bank_id::TEXT,
        jsonb_build_object('is_active', p_is_active)
    );

    RETURN true;
END;
$$;

-- ----------------------------------------------------------------------------
-- 8. DISTRIBUTED RATE LIMITING & ADMIN SESSION RPCs (0011, 0012 — service_role ONLY)
-- ----------------------------------------------------------------------------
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

-- ----------------------------------------------------------------------------
-- 9. ROW LEVEL SECURITY ENABLEMENT (ALL 18 PUBLIC TABLES)
-- ----------------------------------------------------------------------------
-- 13 tables with explicit policies + 5 default-deny tables (agency_sessions,
-- idempotency_keys, rate_limit_buckets, admin_sessions, booking_receipt_submissions).
ALTER TABLE public.cities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_banks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agencies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agency_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.car_catalog ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agency_cars ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.booking_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agency_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.booking_complaints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rate_limit_buckets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.booking_receipt_submissions ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- 10. RLS POLICIES (25 PUBLIC POLICIES + 4 STORAGE.OBJECTS POLICIES = 29 TOTAL)
-- ----------------------------------------------------------------------------
-- 10.1 Public read & admin policies on reference/catalog/reviews (0003)
DROP POLICY IF EXISTS "cities_public_read" ON public.cities;
CREATE POLICY "cities_public_read" ON public.cities
    FOR SELECT USING (is_active = true);

DROP POLICY IF EXISTS "platform_banks_public_read" ON public.platform_banks;
CREATE POLICY "platform_banks_public_read" ON public.platform_banks
    FOR SELECT USING (is_active = true OR public.is_admin());
DROP POLICY IF EXISTS "platform_banks_admin_all" ON public.platform_banks;
CREATE POLICY "platform_banks_admin_all" ON public.platform_banks
    FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "platform_settings_public_read" ON public.platform_settings;
CREATE POLICY "platform_settings_public_read" ON public.platform_settings
    FOR SELECT USING (true);
DROP POLICY IF EXISTS "platform_settings_admin_all" ON public.platform_settings;
CREATE POLICY "platform_settings_admin_all" ON public.platform_settings
    FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "catalog_public_read" ON public.car_catalog;
CREATE POLICY "catalog_public_read" ON public.car_catalog
    FOR SELECT USING (true);
DROP POLICY IF EXISTS "catalog_admin_all" ON public.car_catalog;
CREATE POLICY "catalog_admin_all" ON public.car_catalog
    FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "agency_reviews_public_read" ON public.agency_reviews;
CREATE POLICY "agency_reviews_public_read" ON public.agency_reviews
    FOR SELECT USING (true);
DROP POLICY IF EXISTS "agency_reviews_admin_all" ON public.agency_reviews;
CREATE POLICY "agency_reviews_admin_all" ON public.agency_reviews
    FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- 10.2 Admins & audit / internal read policies (0003)
DROP POLICY IF EXISTS "admins_self_read" ON public.platform_admins;
CREATE POLICY "admins_self_read" ON public.platform_admins
    FOR SELECT TO authenticated
    USING (
        auth.uid() = user_id
        OR (
            NULLIF(auth.jwt() ->> 'email', '') IS NOT NULL
            AND LOWER(email) = LOWER(auth.jwt() ->> 'email')
        )
    );

DROP POLICY IF EXISTS "audit_logs_admin_read" ON public.audit_logs;
CREATE POLICY "audit_logs_admin_read" ON public.audit_logs
    FOR SELECT USING (public.is_admin());

DROP POLICY IF EXISTS "booking_history_admin_read" ON public.booking_status_history;
CREATE POLICY "booking_history_admin_read" ON public.booking_status_history
    FOR SELECT USING (public.is_admin());

DROP POLICY IF EXISTS "complaints_admin_all" ON public.booking_complaints;
CREATE POLICY "complaints_admin_all" ON public.booking_complaints
    FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- 10.3 Agencies & agency_cars policies (0003)
DROP POLICY IF EXISTS "agencies_public_read_verified" ON public.agencies;
CREATE POLICY "agencies_public_read_verified" ON public.agencies
    FOR SELECT USING (verification_status = 'verified' OR owner_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "agencies_owner_insert" ON public.agencies;
CREATE POLICY "agencies_owner_insert" ON public.agencies
    FOR INSERT WITH CHECK (auth.uid() = owner_id AND verification_status = 'pending');

DROP POLICY IF EXISTS "agencies_owner_update" ON public.agencies;
CREATE POLICY "agencies_owner_update" ON public.agencies
    FOR UPDATE USING (auth.uid() = owner_id OR public.is_admin())
    WITH CHECK (
        public.is_admin()
        OR (auth.uid() = owner_id AND verification_status = public.get_agency_verification_status(id))
    );

DROP POLICY IF EXISTS "cars_public_read_available" ON public.agency_cars;
CREATE POLICY "cars_public_read_available" ON public.agency_cars
    FOR SELECT USING (
        (
            status = 'available'
            AND EXISTS (
                SELECT 1 FROM public.agencies a
                WHERE a.id = agency_cars.agency_id AND a.verification_status = 'verified'
            )
        )
        OR EXISTS (
            SELECT 1 FROM public.agencies a
            WHERE a.id = agency_cars.agency_id AND a.owner_id = auth.uid()
        )
        OR public.is_admin()
    );

DROP POLICY IF EXISTS "cars_agency_insert" ON public.agency_cars;
CREATE POLICY "cars_agency_insert" ON public.agency_cars
    FOR INSERT WITH CHECK (
        EXISTS (SELECT 1 FROM public.agencies a WHERE a.id = agency_id AND a.owner_id = auth.uid())
    );

DROP POLICY IF EXISTS "cars_agency_update" ON public.agency_cars;
CREATE POLICY "cars_agency_update" ON public.agency_cars
    FOR UPDATE
    USING (
        EXISTS (SELECT 1 FROM public.agencies a WHERE a.id = agency_id AND a.owner_id = auth.uid())
        OR public.is_admin()
    )
    WITH CHECK (
        EXISTS (SELECT 1 FROM public.agencies a WHERE a.id = agency_id AND a.owner_id = auth.uid())
        OR public.is_admin()
    );

DROP POLICY IF EXISTS "cars_agency_delete" ON public.agency_cars;
CREATE POLICY "cars_agency_delete" ON public.agency_cars
    FOR DELETE USING (
        EXISTS (SELECT 1 FROM public.agencies a WHERE a.id = agency_id AND a.owner_id = auth.uid())
        OR public.is_admin()
    );

-- 10.4 Bookings & payouts policies (0003)
DROP POLICY IF EXISTS "bookings_agency_read" ON public.bookings;
CREATE POLICY "bookings_agency_read" ON public.bookings
    FOR SELECT TO authenticated
    USING (
        status IN ('payment_verified', 'confirmed', 'ready_for_pickup', 'car_delivered', 'rental_in_progress')
        AND EXISTS (
            SELECT 1 FROM public.agencies a
            WHERE a.id = bookings.agency_id AND a.owner_id = auth.uid()
        )
    );

DROP POLICY IF EXISTS "bookings_customer_read" ON public.bookings;
CREATE POLICY "bookings_customer_read" ON public.bookings
    FOR SELECT TO authenticated
    USING (
        customer_user_id = auth.uid()
        OR (
            NULLIF(auth.jwt() ->> 'phone', '') IS NOT NULL
            AND customer_phone = (auth.jwt() ->> 'phone')
        )
        OR (
            NULLIF(auth.jwt() ->> 'email', '') IS NOT NULL
            AND NULLIF(TRIM(COALESCE(customer_email, '')), '') IS NOT NULL
            AND LOWER(customer_email) = LOWER(auth.jwt() ->> 'email')
        )
    );

DROP POLICY IF EXISTS "bookings_admin_all" ON public.bookings;
CREATE POLICY "bookings_admin_all" ON public.bookings
    FOR ALL TO authenticated
    USING (public.is_admin())
    WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "payouts_agency_read" ON public.payouts;
CREATE POLICY "payouts_agency_read" ON public.payouts
    FOR SELECT USING (
        EXISTS (
            SELECT 1 FROM public.agencies a
            WHERE a.id = payouts.agency_id AND a.owner_id = auth.uid()
        )
        OR public.is_admin()
    );

DROP POLICY IF EXISTS "payouts_admin_all" ON public.payouts;
CREATE POLICY "payouts_admin_all" ON public.payouts
    FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- 10.5 Storage object policies (0003)
DROP POLICY IF EXISTS "car_photos_public_read" ON storage.objects;
DROP POLICY IF EXISTS "car_photos_agency_upload" ON storage.objects;
DROP POLICY IF EXISTS "car_photos_agency_delete" ON storage.objects;
DROP POLICY IF EXISTS "receipts_anyone_upload" ON storage.objects;
DROP POLICY IF EXISTS "receipts_admin_read" ON storage.objects;
DROP POLICY IF EXISTS "car_photos_admin_insert" ON storage.objects;
DROP POLICY IF EXISTS "car_photos_admin_delete" ON storage.objects;

CREATE POLICY "car_photos_public_read"
ON storage.objects FOR SELECT
USING (bucket_id = 'car-photos');

CREATE POLICY "car_photos_admin_insert"
ON storage.objects FOR INSERT
TO authenticated
WITH CHECK (bucket_id = 'car-photos' AND public.is_admin());

CREATE POLICY "car_photos_admin_delete"
ON storage.objects FOR DELETE
TO authenticated
USING (bucket_id = 'car-photos' AND public.is_admin());

CREATE POLICY "receipts_admin_read"
ON storage.objects FOR SELECT
TO authenticated
USING (bucket_id = 'payment-receipts' AND public.is_admin());

-- ----------------------------------------------------------------------------
-- 11. TABLE & COLUMN PRIVILEGES LOCKDOWN (ALL 18 PUBLIC TABLES)
--     Sources: 0010, 0011, 0012, 0021
-- ----------------------------------------------------------------------------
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
              'agencies', 'agency_sessions', 'admin_sessions', 'rate_limit_buckets',
              'car_catalog', 'agency_cars', 'bookings', 'booking_status_history',
              'idempotency_keys', 'payouts', 'agency_reviews', 'booking_complaints',
              'audit_logs', 'booking_receipt_submissions'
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
    public.admin_sessions,
    public.rate_limit_buckets,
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

-- 0021: booking_receipt_submissions revokes ALL privileges including service_role
REVOKE ALL ON TABLE public.booking_receipt_submissions
    FROM PUBLIC, anon, authenticated, service_role;

GRANT ALL ON TABLE
    public.cities,
    public.platform_admins,
    public.platform_banks,
    public.platform_settings,
    public.agencies,
    public.agency_sessions,
    public.admin_sessions,
    public.rate_limit_buckets,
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

-- Column-scoped SELECT on agencies (anon)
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

-- Column-scoped SELECT on agencies (authenticated)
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
-- customer_refund_rib, customer_access_token_hash, and private receipt_url)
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

-- Column-scoped SELECT on payouts (authenticated only; excludes recipient_rib)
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

-- ----------------------------------------------------------------------------
-- 12. FUNCTION EXECUTION GRANTS & REVOCATIONS (0010, 0011, 0012, 0013..0021)
-- ----------------------------------------------------------------------------
-- 12.1 RLS helper functions (allowlisted)
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_agency_verification_status(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_agency_verification_status(UUID) TO authenticated, service_role;

-- 12.2 Public & customer RPCs (allowlisted: 9 functions -> anon, authenticated, service_role)
REVOKE ALL ON FUNCTION public.get_platform_settings() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_platform_settings() TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_nearby_cars(TEXT, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, TIMESTAMPTZ, INTEGER) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_nearby_cars(TEXT, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, TIMESTAMPTZ, INTEGER) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.create_booking(UUID, TEXT, TEXT, TEXT, INTEGER, TIMESTAMPTZ, UUID, TEXT, TEXT, TEXT, DATE, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_booking(UUID, TEXT, TEXT, TEXT, INTEGER, TIMESTAMPTZ, UUID, TEXT, TEXT, TEXT, DATE, TEXT, TEXT) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.cancel_pending_booking(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.cancel_pending_booking(UUID, TEXT) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_customer_booking_by_phone(TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_customer_booking_by_phone(TEXT, TEXT) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.get_customer_bookings_by_token(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_customer_bookings_by_token(TEXT) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.request_full_refund(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.request_full_refund(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.submit_booking_review(UUID, TEXT, TEXT, INTEGER, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_booking_review(UUID, TEXT, TEXT, INTEGER, TEXT) TO anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.submit_booking_complaint(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_booking_complaint(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated, service_role;

-- 12.3 Payment receipt RPCs (0021)
-- Legacy RPC: revoked from ALL roles (including service_role)
REVOKE ALL ON FUNCTION public.submit_payment_receipt(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT)
    FROM PUBLIC, anon, authenticated, service_role;

-- Atomic receipt RPC: strictly service_role ONLY
REVOKE ALL ON FUNCTION public.submit_payment_receipt_atomic(
    UUID, TEXT, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT
) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_payment_receipt_atomic(
    UUID, TEXT, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT
) TO service_role;

-- 12.4 Admin RPCs (16 functions — strictly service_role ONLY)
REVOKE ALL ON FUNCTION public.admin_get_dashboard_data(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_get_dashboard_data(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_verify_payment(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_verify_payment(UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_verify_agency(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_verify_agency(UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_update_platform_settings(JSONB, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_update_platform_settings(JSONB, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_manage_agency_perks(UUID, BOOLEAN, INTEGER, NUMERIC, TEXT, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_manage_agency_perks(UUID, BOOLEAN, INTEGER, NUMERIC, TEXT, BOOLEAN, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_handle_complaint(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_handle_complaint(UUID, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_reassign_booking(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reassign_booking(UUID, UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_allow_refund(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_allow_refund(UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_reset_agency_pin(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reset_agency_pin(UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_mark_payout_sent(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_mark_payout_sent(UUID, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_upsert_catalog_car(TEXT, TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_upsert_catalog_car(TEXT, TEXT, TEXT, INTEGER, TEXT, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_delete_catalog_car(UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_delete_catalog_car(UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_reject_payment(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reject_payment(UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_resolve_dispute(UUID, TEXT, NUMERIC, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_resolve_dispute(UUID, TEXT, NUMERIC, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_upsert_platform_bank(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_upsert_platform_bank(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER, BOOLEAN, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_toggle_platform_bank(UUID, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_toggle_platform_bank(UUID, BOOLEAN, TEXT) TO service_role;

-- 12.5 Agency auth, session, suspension & operations RPCs (24 functions — strictly service_role ONLY)
REVOKE ALL ON FUNCTION public.is_agency_suspended(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_agency_suspended(TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.create_agency_session(UUID, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_agency_session(UUID, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.verify_agency_session_token(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_agency_session_token(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.revoke_agency_session(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_agency_session(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.verify_agency_credentials(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_agency_credentials(UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.register_agency_by_phone(TEXT, TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_agency_by_phone(TEXT, TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, BOOLEAN) TO service_role;

REVOKE ALL ON FUNCTION public.login_agency_by_phone(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.login_agency_by_phone(TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_get_cars(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_get_cars(UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_add_catalog_car(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, INTEGER, INTEGER, TEXT, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_add_catalog_car(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, NUMERIC, INTEGER, INTEGER, TEXT, NUMERIC, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_update_car(UUID, TEXT, UUID, NUMERIC, TEXT, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_update_car(UUID, TEXT, UUID, NUMERIC, TEXT, NUMERIC, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_delete_car(UUID, TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_delete_car(UUID, TEXT, UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_update_profile(UUID, TEXT, TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_update_profile(UUID, TEXT, TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_update_profile_v2(UUID, TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_update_profile_v2(UUID, TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_change_pin(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_change_pin(UUID, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_delete_account(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_delete_account(UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_get_bookings(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_get_bookings(UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_respond_precheck(UUID, TEXT, UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_respond_precheck(UUID, TEXT, UUID, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_confirm_booking(UUID, TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_confirm_booking(UUID, TEXT, UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_reject_booking(UUID, TEXT, UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_reject_booking(UUID, TEXT, UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_mark_ready_for_pickup(UUID, TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_mark_ready_for_pickup(UUID, TEXT, UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_report_customer_issue(UUID, TEXT, UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_report_customer_issue(UUID, TEXT, UUID, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_confirm_car_delivery(UUID, TEXT, UUID, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_confirm_car_delivery(UUID, TEXT, UUID, JSONB, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_mark_rental_in_progress(UUID, TEXT, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_mark_rental_in_progress(UUID, TEXT, UUID, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.agency_confirm_car_return(UUID, TEXT, UUID, JSONB, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_confirm_car_return(UUID, TEXT, UUID, JSONB, BOOLEAN, TEXT) TO service_role;

-- 12.6 Internal, lifecycle, cron, rate-limiting & admin-session RPCs (15 functions — strictly service_role ONLY)
REVOKE ALL ON FUNCTION public.log_audit_event(TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.log_audit_event(TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.recalculate_agency_trust_score(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recalculate_agency_trust_score(UUID) TO service_role;

REVOKE ALL ON FUNCTION public.verify_admin_pin(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_admin_pin(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.is_admin_or_pin(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin_or_pin(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.transition_booking_status(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transition_booking_status(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.settle_booking_internal(UUID, NUMERIC, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_booking_internal(UUID, NUMERIC, NUMERIC) TO service_role;

REVOKE ALL ON FUNCTION public.expire_stale_pending_bookings(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_stale_pending_bookings(INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.auto_complete_returned_bookings(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auto_complete_returned_bookings(INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.get_operational_metrics() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_operational_metrics() TO service_role;

REVOKE ALL ON FUNCTION public.check_rate_limit(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_rate_limit(TEXT, INTEGER, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.reset_rate_limit(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_rate_limit(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.cleanup_expired_rate_limits(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_rate_limits(INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.register_admin_session(TEXT, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_admin_session(TEXT, TIMESTAMPTZ, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.revoke_admin_session(TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_admin_session(TEXT, TIMESTAMPTZ) TO service_role;

REVOKE ALL ON FUNCTION public.cleanup_expired_admin_sessions(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_admin_sessions(INTEGER) TO service_role;

-- 12.7 Trigger function post-0010 parity (0018 enforce_booking_deposit_policy created after 0010 default privileges)
REVOKE ALL ON FUNCTION public.enforce_booking_deposit_policy() FROM PUBLIC, anon, authenticated;

-- 12.8 Revoke execute on rls_auto_enable if present (0010)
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

-- 12.9 Default privileges hardening (0010: prevent implicit PUBLIC EXECUTE on future functions)
ALTER DEFAULT PRIVILEGES IN SCHEMA public
    REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

COMMIT;
