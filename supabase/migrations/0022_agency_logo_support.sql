-- ============================================================================
-- Karya Forward Migration 0022: Agency Logo Support (Zero-Trust Storage + DB)
-- 1. Adds nullable agencies.logo_url constrained to canonical storage object paths.
-- 2. Creates public-read-only 'agency-logos' Storage bucket (writes via server).
-- 3. Extends get_nearby_cars to expose agency_logo_url (no PII).
-- 4. Adds service_role-only agency_set_logo_v1 RPC with ownership & audit trail.
-- 5. Preserves logo_url in agency_update_profile_v2 JSONB response.
-- ============================================================================
BEGIN;

-- 1. Additive nullable column on public.agencies (leaves existing rows untouched)
ALTER TABLE public.agencies
    ADD COLUMN IF NOT EXISTS logo_url TEXT;

ALTER TABLE public.agencies
    DROP CONSTRAINT IF EXISTS agencies_logo_url_format_chk;

ALTER TABLE public.agencies
    ADD CONSTRAINT agencies_logo_url_format_chk
    CHECK (
        logo_url IS NULL
        OR logo_url ~ '^logos/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|webp|jpg)$'
    );

-- 2. Storage bucket for agency logos (public read only; writes strictly via server service_role)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'agency-logos',
    'agency-logos',
    true,
    2097152,
    ARRAY['image/png', 'image/webp', 'image/jpeg']
)
ON CONFLICT (id) DO UPDATE
SET public = EXCLUDED.public,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

DROP POLICY IF EXISTS "agency_logos_public_read" ON storage.objects;
CREATE POLICY "agency_logos_public_read"
ON storage.objects FOR SELECT
USING (bucket_id = 'agency-logos');

-- 3. Extend public.get_nearby_cars to return agency_logo_url
DROP FUNCTION IF EXISTS public.get_nearby_cars(
    TEXT,
    DOUBLE PRECISION,
    DOUBLE PRECISION,
    DOUBLE PRECISION,
    TIMESTAMPTZ,
    INTEGER
);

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
    agency_logo_url TEXT,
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
SET search_path = pg_catalog, public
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
        a.logo_url AS agency_logo_url,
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

REVOKE ALL ON FUNCTION public.get_nearby_cars(TEXT, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, TIMESTAMPTZ, INTEGER)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_nearby_cars(TEXT, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, TIMESTAMPTZ, INTEGER)
TO anon, authenticated, service_role;

-- 4. Server-only RPC for setting/clearing an agency logo with ownership & audit trail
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

REVOKE ALL ON FUNCTION public.agency_set_logo_v1(UUID, TEXT, TEXT)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_set_logo_v1(UUID, TEXT, TEXT)
TO service_role;

-- 5. Keep logo_url in agency_update_profile_v2 snapshot without altering its parameters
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

REVOKE ALL ON FUNCTION public.agency_update_profile_v2(UUID, TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_update_profile_v2(UUID, TEXT, TEXT, TEXT, DOUBLE PRECISION, DOUBLE PRECISION, TEXT, TEXT)
TO service_role;

SELECT public.log_audit_event(
    'system',
    'migration_0022',
    'agency_logo_support_added',
    'system',
    '0022',
    jsonb_build_object('bucket', 'agency-logos', 'rpc', 'agency_set_logo_v1')
);

COMMIT;
