-- ============================================================================
-- Karya Core Migration 0006: Admin Session Management, Operations & Settlement RPCs
-- Consolidates admin_sessions tracking, suspended-agency revocation triggers,
-- financial rejection/dispute/payout settlement, catalog protection, & bank ops.
-- ============================================================================
BEGIN;

-- 1. ADMIN SESSION TRACKING & REVOCATION HELPERS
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

-- 2. ADMIN DASHBOARD & PAYMENT VERIFICATION / REJECTION
CREATE OR REPLACE FUNCTION public.admin_get_dashboard_data(p_admin_pin TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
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
SET search_path = pg_catalog, public, extensions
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

CREATE OR REPLACE FUNCTION public.admin_reject_payment(
    p_booking_id UUID,
    p_reason TEXT,
    p_admin_pin TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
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

-- 3. AGENCY GOVERNANCE (With instant active-session revocation on suspension)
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
SET search_path = pg_catalog, public, extensions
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

-- 4. REASSIGNMENT, REFUND AUTHORIZATION, PIN RESET, DISPUTE & PAYOUT SETTLEMENT
CREATE OR REPLACE FUNCTION public.admin_reassign_booking(
    p_booking_id UUID,
    p_target_car_id UUID,
    p_admin_pin TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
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
SET search_path = pg_catalog, public, extensions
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
SET search_path = pg_catalog, public, extensions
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
    p_idempotency_key TEXT DEFAULT NULL,
    p_bank_transfer_reference TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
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
SET search_path = pg_catalog, public, extensions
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
        IF v_booking.returned_at IS NULL AND v_booking.agency_id IS NOT NULL THEN
            UPDATE public.agencies
            SET completed_bookings_count = COALESCE(completed_bookings_count, 0) + 1
            WHERE id = v_booking.agency_id;
            PERFORM public.recalculate_agency_trust_score(v_booking.agency_id);
        END IF;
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
            COALESCE(
                NULLIF(TRIM(COALESCE(v_booking.customer_refund_rib, '')), ''),
                'بانتظار RIB العميل — هاتف: ' || COALESCE(NULLIF(TRIM(COALESCE(v_booking.customer_phone, '')), ''), 'غير مسجل')
            ),
            'حسم النزاع لصالح العميل باسترداد كامل العربون: ' || COALESCE(p_reason, 'استرداد إداري') ||
            CASE
                WHEN NULLIF(TRIM(COALESCE(v_booking.customer_refund_rib, '')), '') IS NULL
                THEN ' [تنبيه: يرجى تأكيد RIB العميل قبل تنفيذ التحويل]'
                ELSE ''
            END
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
            COALESCE(
                NULLIF(TRIM(COALESCE(v_booking.customer_refund_rib, '')), ''),
                'بانتظار RIB العميل — هاتف: ' || COALESCE(NULLIF(TRIM(COALESCE(v_booking.customer_phone, '')), ''), 'غير مسجل')
            ),
            'حسم النزاع بتقسيم العربون (استرداد جزئي للعميل): ' || COALESCE(p_reason, 'تسوية إدارية جزئية') ||
            CASE
                WHEN NULLIF(TRIM(COALESCE(v_booking.customer_refund_rib, '')), '') IS NULL
                THEN ' [تنبيه: يرجى تأكيد RIB العميل قبل تنفيذ التحويل]'
                ELSE ''
            END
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

-- 5. CATALOG & PLATFORM BANKS ADMINISTRATION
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
SET search_path = pg_catalog, public, extensions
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
SET search_path = pg_catalog, public, extensions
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
SET search_path = pg_catalog, public, extensions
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
SET search_path = pg_catalog, public, extensions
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

COMMIT;
