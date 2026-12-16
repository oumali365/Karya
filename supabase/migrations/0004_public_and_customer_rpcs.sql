-- ============================================================================
-- Karya Core Migration 0004: Public Discovery & Customer Server-Routed RPCs
-- Includes get_platform_settings, get_nearby_cars (with agency_logo_url),
-- atomic booking/receipt/refund/review/complaint RPCs, and customer voucher RPC.
-- Legacy submit_payment_receipt overloads are intentionally omitted.
-- ============================================================================
BEGIN;

CREATE OR REPLACE FUNCTION public.get_platform_settings()
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
    SELECT row_to_json(s)::JSONB
    FROM public.platform_settings s
    WHERE s.id = 1;
$$;

-- Real date-overlap availability search using stored return_at (includes agency_logo_url)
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

-- Atomic create_booking with FOR UPDATE lock + EXCLUDE 23P01 handling + Idempotency + Access Token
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
SET search_path = pg_catalog, public, extensions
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

    IF p_delivery_at IS NULL OR p_delivery_at < NOW() - INTERVAL '10 minutes' THEN
        RAISE EXCEPTION 'تاريخ ووقت استلام السيارة يجب أن يكون في الحاضر أو المستقبل.';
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

-- Atomic, ownership-bound payment receipt submission (replaces legacy submit_payment_receipt)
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

    SELECT (o.metadata ->> 'size')::NUMERIC
      INTO v_object_size
      FROM storage.objects AS o
     WHERE o.bucket_id = 'payment-receipts'
       AND o.name = v_clean_path;

    IF NOT FOUND OR v_object_size IS NULL OR v_object_size <= 0 OR v_object_size > 5242880 THEN
        RAISE EXCEPTION 'ملف إثبات الدفع غير موجود أو حجمه غير صالح.'
            USING ERRCODE = '23514';
    END IF;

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

-- Cancel pending booking draft via unified engine
CREATE OR REPLACE FUNCTION public.cancel_pending_booking(
    p_booking_id UUID,
    p_booking_code TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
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

-- Customer lookup by booking code + phone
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
SET search_path = pg_catalog, public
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

-- Cross-device tracking via signed/random access token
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
SET search_path = pg_catalog, public, extensions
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

-- Full 10% refund request (via lifecycle engine + idempotency)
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
SET search_path = pg_catalog, public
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

-- Customer review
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
SET search_path = pg_catalog, public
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

-- Customer complaint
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
SET search_path = pg_catalog, public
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

-- Verified Customer Booking Voucher Retrieval RPC (with handover checklists & verification_status check)
CREATE OR REPLACE FUNCTION public.get_booking_voucher_for_customer_v1(
    p_booking_code TEXT,
    p_customer_phone TEXT DEFAULT NULL,
    p_customer_access_token_hash TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
    v_clean_code TEXT := UPPER(TRIM(COALESCE(p_booking_code, '')));
    v_clean_phone TEXT := REGEXP_REPLACE(COALESCE(p_customer_phone, ''), '[^0-9]', '', 'g');
    v_clean_hash TEXT := LOWER(TRIM(COALESCE(p_customer_access_token_hash, '')));
    v_booking RECORD;
    v_token_match BOOLEAN := false;
    v_phone_match BOOLEAN := false;
    v_payment_verified_at TIMESTAMPTZ;
BEGIN
    IF v_clean_code = '' THEN
        RAISE EXCEPTION 'رمز الحجز مطلوب لعرض بطاقة الحجز الموثّقة.';
    END IF;

    IF v_clean_hash = '' AND LENGTH(v_clean_phone) < 8 THEN
        RAISE EXCEPTION 'تعذر التحقق من ملكية الحجز. يرجى استخدام رابط الحجز أو رقم الهاتف.';
    END IF;

    SELECT
        b.id,
        b.booking_code,
        b.status,
        b.days,
        b.daily_price,
        b.total_amount,
        b.commission_amount,
        b.agency_payout_amount,
        b.deposit_amount,
        b.min_license_years_required,
        b.delivery_at,
        b.return_at,
        b.pickup_location,
        b.rental_terms_snapshot,
        b.customer_access_token_hash,
        b.customer_phone,
        b.updated_at,
        COALESCE(b.voucher_verified_count, 0) AS voucher_verified_count,
        b.voucher_last_verified_at,
        b.delivery_checklist,
        b.return_checklist,
        b.agency_id,
        a.name AS agency_name,
        a.logo_url AS agency_logo_url,
        (a.verification_status = 'verified') AS agency_verified,
        COALESCE(a.is_trusted_badge, false) AS agency_trusted_badge,
        COALESCE(c.city, a.city, 'Casablanca') AS agency_city,
        COALESCE(NULLIF(TRIM(COALESCE(c.brand, '') || ' ' || COALESCE(c.model, '')), ''), 'سيارة مكراة') AS car_label,
        c.model_year AS car_model_year,
        c.fuel_type AS car_fuel_type,
        c.transmission AS car_transmission
    INTO v_booking
    FROM public.bookings b
    LEFT JOIN public.agencies a ON a.id = b.agency_id
    LEFT JOIN public.agency_cars c ON c.id = b.agency_car_id
    WHERE UPPER(TRIM(b.booking_code)) = v_clean_code
    LIMIT 1;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'تعذر العثور على الحجز المطلوب.';
    END IF;

    IF v_clean_hash <> '' AND v_booking.customer_access_token_hash IS NOT NULL THEN
        v_token_match := LOWER(TRIM(v_booking.customer_access_token_hash)) = v_clean_hash;
    END IF;

    IF LENGTH(v_clean_phone) >= 8 AND v_booking.customer_phone IS NOT NULL THEN
        v_phone_match := REGEXP_REPLACE(v_booking.customer_phone, '[^0-9]', '', 'g') = v_clean_phone;
    END IF;

    IF NOT v_token_match AND NOT v_phone_match THEN
        RAISE EXCEPTION 'تعذر التحقق من ملكية الحجز.';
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
        RAISE EXCEPTION 'بطاقة الحجز الموثّقة متاحة فقط بعد تأكيد العربون من إدارة المنصة.';
    END IF;

    SELECT l.created_at
    INTO v_payment_verified_at
    FROM public.audit_logs l
    WHERE l.entity_type = 'booking'
      AND l.entity_id = v_booking.id::TEXT
      AND l.action IN ('admin_verify_payment', 'payment_verified', 'transition_booking_status')
      AND (
          l.action <> 'transition_booking_status'
          OR COALESCE(l.details ->> 'to_status', '') = 'payment_verified'
      )
    ORDER BY l.created_at DESC
    LIMIT 1;

    RETURN jsonb_build_object(
        'booking_id', v_booking.id,
        'booking_code', v_booking.booking_code,
        'status', v_booking.status,
        'agency_id', v_booking.agency_id,
        'agency_name', v_booking.agency_name,
        'agency_logo_url', v_booking.agency_logo_url,
        'agency_verified', v_booking.agency_verified,
        'agency_trusted_badge', v_booking.agency_trusted_badge,
        'agency_city', v_booking.agency_city,
        'car_label', v_booking.car_label,
        'car_model_year', v_booking.car_model_year,
        'car_fuel_type', v_booking.car_fuel_type,
        'car_transmission', v_booking.car_transmission,
        'days', v_booking.days,
        'daily_price', v_booking.daily_price,
        'total_amount', v_booking.total_amount,
        'commission_amount', v_booking.commission_amount,
        'agency_payout_amount', v_booking.agency_payout_amount,
        'deposit_amount', v_booking.deposit_amount,
        'min_license_years_required', v_booking.min_license_years_required,
        'delivery_at', v_booking.delivery_at,
        'return_at', v_booking.return_at,
        'pickup_location', v_booking.pickup_location,
        'rental_terms_snapshot', v_booking.rental_terms_snapshot,
        'payment_verified_at', COALESCE(v_payment_verified_at, v_booking.updated_at),
        'voucher_verified_count', v_booking.voucher_verified_count,
        'voucher_last_verified_at', v_booking.voucher_last_verified_at,
        'delivery_checklist', v_booking.delivery_checklist,
        'return_checklist', v_booking.return_checklist
    );
END;
$$;

COMMIT;
