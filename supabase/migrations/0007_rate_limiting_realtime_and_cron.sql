-- ============================================================================
-- Karya Core Migration 0007: Distributed Rate Limiting, Realtime & Cron Maintenance
-- Consolidates atomic row-locked rate limiting RPCs, non-PII booking realtime
-- broadcast signaling, stale pending draft expiration, 48h auto-completion, and metrics.
-- ============================================================================
BEGIN;

-- 1. ATOMIC DISTRIBUTED RATE LIMITING RPCs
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

-- 2. NON-PII REALTIME BROADCAST SIGNALING
CREATE OR REPLACE FUNCTION public.karya_emit_booking_event()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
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

-- 3. IDEMPOTENT STALE PENDING BOOKINGS CLEANUP & AUTO-COMPLETE CRON HELPERS
CREATE OR REPLACE FUNCTION public.expire_stale_pending_bookings(p_limit INTEGER DEFAULT 100)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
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

CREATE OR REPLACE FUNCTION public.auto_complete_returned_bookings(p_limit INTEGER DEFAULT 100)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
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

-- 4. OPERATIONAL MONITORING METRICS FOR ADMIN CONSOLE
CREATE OR REPLACE FUNCTION public.get_operational_metrics()
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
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

-- Optional pg_cron registration (runs safely only if pg_cron extension is installed)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
        PERFORM cron.unschedule('karya-expire-pending-bookings');
        PERFORM cron.schedule(
            'karya-expire-pending-bookings',
            '*/10 * * * *',
            'SELECT public.expire_stale_pending_bookings(100);'
        );
    END IF;
EXCEPTION
    WHEN OTHERS THEN
        NULL;
END;
$$;

COMMIT;
