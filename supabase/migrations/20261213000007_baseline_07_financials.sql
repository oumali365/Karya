-- ============================================================================
-- Karya Migration 0007: Financial & Accounting Hardening
-- Implements transfer reference deduplication, channel flexibility, admin receipt rejection,
-- payout reference enforcement, unified settlement, and dispute resolution equations.
-- Preserves 0001..0006 untouched while safely upgrading functions and constraints.
-- ============================================================================
BEGIN;

-- 1. BOOKINGS & PAYOUTS ENHANCEMENTS
ALTER TABLE public.bookings
    ADD COLUMN IF NOT EXISTS transfer_reference TEXT,
    ADD COLUMN IF NOT EXISTS sender_account_name TEXT,
    ADD COLUMN IF NOT EXISTS transfer_channel_type TEXT NOT NULL DEFAULT 'bank',
    ADD COLUMN IF NOT EXISTS payment_rejection_reason TEXT,
    ADD COLUMN IF NOT EXISTS settled_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS retained_commission_amount NUMERIC(10,2),
    ADD COLUMN IF NOT EXISTS refunded_amount NUMERIC(10,2);

-- Unique partial index for transfer reference deduplication per bank/channel
CREATE UNIQUE INDEX IF NOT EXISTS uniq_booking_bank_transfer_ref
    ON public.bookings (platform_bank_id, UPPER(TRIM(transfer_reference)))
    WHERE transfer_reference IS NOT NULL
      AND TRIM(transfer_reference) <> ''
      AND status NOT IN ('cancelled', 'rejected');

-- Settlement equation constraint: retained + refunded = commission_amount when settled
ALTER TABLE public.bookings
    DROP CONSTRAINT IF EXISTS bookings_settlement_equation_check;

ALTER TABLE public.bookings
    ADD CONSTRAINT bookings_settlement_equation_check
    CHECK (settled_at IS NULL OR (COALESCE(retained_commission_amount, 0) + COALESCE(refunded_amount, 0) = commission_amount));

-- Platform banks channel type support
ALTER TABLE public.platform_banks
    ADD COLUMN IF NOT EXISTS channel_type TEXT NOT NULL DEFAULT 'bank';

-- Revoke direct select on sensitive RIB columns from anon/authenticated
REVOKE SELECT (customer_refund_rib) ON public.bookings FROM anon, authenticated;
REVOKE SELECT (recipient_rib) ON public.payouts FROM anon, authenticated;

-- 2. SYNCED LIFECYCLE GUARD & ENGINE (Adds payment_uploaded -> pending_payment, rejected -> payment_uploaded, disputed reset)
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

-- 3. UNIFIED SETTLEMENT INTERNAL FUNCTION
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

-- 4. SUBMIT PAYMENT RECEIPT (Drop legacy 5-arg signature to prevent overload ambiguity)
DROP FUNCTION IF EXISTS public.submit_payment_receipt(UUID, TEXT, UUID, TEXT, TEXT);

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
            RAISE EXCEPTION 'مرجع التحويل البنكي هذا مستخدم بالفعل في حجز آخر.';
    END;

    PERFORM set_config('karya.allow_internal_booking_mutation', 'off', true);

    IF v_booking.status IN ('pending_payment', 'rejected') THEN
        PERFORM public.transition_booking_status(
            p_booking_id,
            'payment_uploaded',
            'customer',
            v_booking.customer_phone,
            'إرفاق وصل التحويل البنكي أو مرجع الأداء لتأكيد الحجز'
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

-- 5. ADMIN REJECT PAYMENT RECEIPT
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

-- 6. ADMIN RESOLVE DISPUTE
CREATE OR REPLACE FUNCTION public.admin_resolve_dispute(
    p_booking_id UUID,
    p_resolution TEXT, -- 'resolved_agency', 'resolved_customer', 'resolved_split'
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

-- 7. ADMIN MARK PAYOUT SENT (Supports transfer reference & settles refund conservation equation)
DROP FUNCTION IF EXISTS public.admin_mark_payout_sent(UUID, TEXT, TEXT);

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

-- 8. SYNCED AGENCY CAR RETURN & AUTO-COMPLETION CRON HELPER (Settles completed bookings)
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

-- 9. ADMIN PLATFORM BANK UPSERT & TOGGLE (Guarded by is_admin_or_pin)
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

-- 10. LEAST-PRIVILEGE EXECUTION GRANTS
REVOKE ALL ON FUNCTION public.transition_booking_status(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.transition_booking_status(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.settle_booking_internal(UUID, NUMERIC, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_booking_internal(UUID, NUMERIC, NUMERIC) TO service_role;

REVOKE ALL ON FUNCTION public.auto_complete_returned_bookings(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.auto_complete_returned_bookings(INTEGER) TO service_role;

GRANT EXECUTE ON FUNCTION public.submit_payment_receipt(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO anon, authenticated, service_role;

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

COMMIT;
