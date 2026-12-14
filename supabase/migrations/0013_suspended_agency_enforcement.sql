-- ============================================================================
-- Karya Forward Migration 0013: Stage 1.1 — Suspended Agency Enforcement
-- 1. Introduces canonical suspension predicate public.is_agency_suspended(TEXT, TEXT)
--    matching verification_status = 'suspended' OR restriction_level = 'suspended'.
-- 2. Enforces suspension centrally in:
--    - public.verify_agency_session_token
--    - public.verify_agency_credentials (protects all 16 agency_* RPCs)
--    - public.login_agency_by_phone
-- 3. Revokes all active rows in public.agency_sessions inside the same transaction
--    whenever an agency becomes suspended via:
--    - public.admin_verify_agency
--    - public.admin_manage_agency_perks
--    - public.admin_handle_complaint (explicit 'suspension' or >= 3 warnings)
-- 4. Never resurrects previously revoked sessions when lifting suspension.
-- 5. Preserves pending agencies, new agency registrations, authorized admin actions,
--    service_role-only grants, and SET search_path without pg_temp.
-- ============================================================================
BEGIN;

-- 1. CANONICAL SUSPENSION PREDICATE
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

-- 2. ENFORCE SUSPENSION IN AGENCY SESSION TOKEN VERIFICATION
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

-- 3. ENFORCE SUSPENSION IN CENTRAL AGENCY CREDENTIALS VERIFIER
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

-- 4. REJECT SUSPENDED AGENCY LOGIN BY PHONE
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

-- 5. ADMIN VERIFY AGENCY: REVOKE ACTIVE SESSIONS ON SUSPENSION, NEVER RESURRECT ON UNSUSPEND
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

-- 6. ADMIN MANAGE AGENCY PERKS: REVOKE ACTIVE SESSIONS ON SUSPENSION, NEVER RESURRECT ON UNSUSPEND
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

-- 7. ADMIN HANDLE COMPLAINT: REVOKE ACTIVE SESSIONS ON EXPLICIT SUSPENSION OR 3-STRIKE AUTO-SUSPENSION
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

-- 8. ZERO-TRUST FUNCTION GRANTS (STRICTLY service_role ONLY)
REVOKE ALL ON FUNCTION public.is_agency_suspended(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_agency_suspended(TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.verify_agency_session_token(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_agency_session_token(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.verify_agency_credentials(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_agency_credentials(UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.login_agency_by_phone(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.login_agency_by_phone(TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_verify_agency(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_verify_agency(UUID, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_manage_agency_perks(UUID, BOOLEAN, INTEGER, NUMERIC, TEXT, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_manage_agency_perks(UUID, BOOLEAN, INTEGER, NUMERIC, TEXT, BOOLEAN, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.admin_handle_complaint(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_handle_complaint(UUID, TEXT, TEXT, TEXT) TO service_role;

-- 9. AUDIT LOG ENTRY
SELECT public.log_audit_event(
    'system',
    'migration_0013',
    'suspended_agency_enforcement_applied',
    'system',
    '0013',
    jsonb_build_object(
        'stage', '1.1',
        'enforced_functions', ARRAY[
            'is_agency_suspended',
            'verify_agency_session_token',
            'verify_agency_credentials',
            'login_agency_by_phone',
            'admin_verify_agency',
            'admin_manage_agency_perks',
            'admin_handle_complaint'
        ]
    )
);

COMMIT;
