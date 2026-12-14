-- ============================================================================
-- Karya Forward Migration 0014: Stage 1.6 — Agency Profile Lifecycle Closure
-- 1. Adds a profile update RPC with explicit nullable-field clearing semantics.
-- 2. Returns a complete, non-sensitive agency profile snapshot after update.
-- 3. Keeps execution restricted to service_role.
-- ============================================================================
BEGIN;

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

REVOKE ALL ON FUNCTION public.agency_update_profile_v2(UUID, TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_update_profile_v2(UUID, TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT)
TO service_role;

SELECT public.log_audit_event(
    'system',
    'migration_0014',
    'agency_profile_lifecycle_closure_added',
    'system',
    '0014',
    jsonb_build_object('rpc', 'agency_update_profile_v2', 'stage', '1.6')
);

COMMIT;
