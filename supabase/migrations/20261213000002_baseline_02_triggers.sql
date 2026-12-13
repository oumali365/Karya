-- ============================================================================
-- Karya Migration 0002: Triggers, Trust Scoring, Audit Logs & Lifecycle Engine
-- ============================================================================
BEGIN;

-- 1. AUDIT LOG HELPER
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

-- 2. AGENCY TRUST SCORE RECALCULATION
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

-- 3. UPDATED_AT TRIGGER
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

-- 4. DETERMINISTIC STORED return_at TRIGGER (24h per day, server-computed)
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

-- 5. CATALOG MAX LIMIT (50 MODELS)
CREATE OR REPLACE FUNCTION public.enforce_catalog_max_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_count INTEGER;
BEGIN
    SELECT COUNT(*) INTO v_count FROM public.car_catalog;
    IF v_count >= 50 THEN
        RAISE EXCEPTION 'تم بلوغ الحد الأقصى للكتالوج المركزي (50 سيارة اقتصادية). يرجى حذف موديل قديم قبل إضافة جديد.';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_car_catalog_max_limit ON public.car_catalog;
CREATE TRIGGER trg_car_catalog_max_limit
    BEFORE INSERT ON public.car_catalog
    FOR EACH ROW EXECUTE FUNCTION public.enforce_catalog_max_limit();

-- 6. DEPOSIT POLICY ENFORCEMENT ON AGENCY CARS (0 / 1000 / 2000 / 3000 DH)
CREATE OR REPLACE FUNCTION public.enforce_car_deposit_policy()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_settings RECORD;
    v_allowed BOOLEAN := false;
BEGIN
    SELECT * INTO v_settings FROM public.platform_settings WHERE id = 1;
    IF NOT FOUND THEN
        IF NEW.deposit_amount NOT IN (0, 1000, 2000, 3000) THEN
            RAISE EXCEPTION 'قيمة الضمانة المالية يجب أن تكون من الخيارات المعتمدة (0، 1000، 2000، 3000 درهم).';
        END IF;
        RETURN NEW;
    END IF;

    IF NEW.deposit_amount < 0 OR NEW.deposit_amount > LEAST(3000, COALESCE(v_settings.max_deposit_amount, 3000)) THEN
        RAISE EXCEPTION 'الحد الأقصى للضمانة المالية المعتمدة هو % درهم.', LEAST(3000, COALESCE(v_settings.max_deposit_amount, 3000));
    END IF;

    IF NEW.deposit_amount = 0 AND NOT v_settings.allow_zero_deposit THEN
        RAISE EXCEPTION 'خيار الكراء بدون ضمانة مالية غير مفعل حالياً في إعدادات المنصة.';
    END IF;

    SELECT EXISTS (
        SELECT 1
        FROM jsonb_array_elements_text(v_settings.deposit_options) elem
        WHERE elem::NUMERIC = NEW.deposit_amount
    ) INTO v_allowed;

    IF NOT v_allowed THEN
        RAISE EXCEPTION 'يرجى اختيار الضمانة المالية من الخيارات المعتمدة في المنصة فقط.';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_enforce_car_deposit_policy ON public.agency_cars;
CREATE TRIGGER trg_enforce_car_deposit_policy
    BEFORE INSERT OR UPDATE OF deposit_amount ON public.agency_cars
    FOR EACH ROW EXECUTE FUNCTION public.enforce_car_deposit_policy();

-- 7. ADMIN HELPER FUNCTIONS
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

-- 8. BOOKING LIFECYCLE GUARD TRIGGER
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
            WHEN 'payment_uploaded' THEN NEW.status IN ('payment_verified', 'confirmed', 'rejected', 'refund_requested', 'cancelled')
            WHEN 'payment_verified' THEN NEW.status IN ('confirmed', 'ready_for_pickup', 'car_delivered', 'rejected', 'refund_requested', 'disputed', 'cancelled')
            WHEN 'confirmed' THEN NEW.status IN ('ready_for_pickup', 'car_delivered', 'rejected', 'refund_requested', 'disputed', 'cancelled')
            WHEN 'ready_for_pickup' THEN NEW.status IN ('car_delivered', 'disputed', 'refund_requested', 'cancelled')
            WHEN 'car_delivered' THEN NEW.status IN ('rental_in_progress', 'returned', 'completed', 'disputed')
            WHEN 'rental_in_progress' THEN NEW.status IN ('returned', 'completed', 'disputed')
            WHEN 'returned' THEN NEW.status IN ('completed', 'disputed')
            WHEN 'completed' THEN NEW.status IN ('disputed')
            WHEN 'refund_requested' THEN NEW.status IN ('refunded', 'payment_verified', 'disputed')
            WHEN 'rejected' THEN NEW.status IN ('refund_requested', 'refunded', 'payment_verified')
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

-- 9. UNIFIED ATOMIC BOOKING LIFECYCLE ENGINE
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
        WHEN 'payment_uploaded' THEN p_target_status IN ('payment_verified', 'confirmed', 'rejected', 'refund_requested', 'cancelled')
        WHEN 'payment_verified' THEN p_target_status IN ('confirmed', 'ready_for_pickup', 'car_delivered', 'rejected', 'refund_requested', 'disputed', 'cancelled')
        WHEN 'confirmed' THEN p_target_status IN ('ready_for_pickup', 'car_delivered', 'rejected', 'refund_requested', 'disputed', 'cancelled')
        WHEN 'ready_for_pickup' THEN p_target_status IN ('car_delivered', 'disputed', 'refund_requested', 'cancelled')
        WHEN 'car_delivered' THEN p_target_status IN ('rental_in_progress', 'returned', 'completed', 'disputed')
        WHEN 'rental_in_progress' THEN p_target_status IN ('returned', 'completed', 'disputed')
        WHEN 'returned' THEN p_target_status IN ('completed', 'disputed')
        WHEN 'completed' THEN p_target_status IN ('disputed')
        WHEN 'refund_requested' THEN p_target_status IN ('refunded', 'payment_verified', 'disputed')
        WHEN 'rejected' THEN p_target_status IN ('refund_requested', 'refunded', 'payment_verified')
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
        WHEN 'system' THEN p_target_status IN ('cancelled', 'rental_in_progress')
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

COMMIT;
