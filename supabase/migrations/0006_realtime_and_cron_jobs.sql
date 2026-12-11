-- ============================================================================
-- Karya Migration 0006: Non-PII Realtime Broadcast, Stale Draft Cleanup & Ops Metrics
-- ============================================================================
BEGIN;

-- 1. NON-PII REALTIME BROADCAST SIGNALING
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

-- 2. IDEMPOTENT STALE PENDING BOOKINGS CLEANUP (CRON)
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

-- 3. OPERATIONAL MONITORING METRICS FOR ADMIN CONSOLE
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

REVOKE ALL ON FUNCTION public.expire_stale_pending_bookings(INTEGER) FROM anon, authenticated, public;
GRANT EXECUTE ON FUNCTION public.expire_stale_pending_bookings(INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.get_operational_metrics() FROM anon, public;
GRANT EXECUTE ON FUNCTION public.get_operational_metrics() TO authenticated, service_role;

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
