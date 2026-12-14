-- ============================================================================
-- Karya Forward Migration 0015: Stage 1.7 — Agency Account Closure Integrity
-- Prevent hard deletion while disputed bookings or unresolved complaints exist.
-- Preserve historical booking and complaint records after a permitted closure.
-- ============================================================================
BEGIN;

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
BEGIN
    v_agency := public.verify_agency_credentials(p_agency_id, p_pin, p_session_token);

    IF v_agency.pin_hash IS NULL
       OR v_agency.pin_hash <> extensions.crypt(TRIM(COALESCE(p_pin, '')), v_agency.pin_hash) THEN
        RAISE EXCEPTION 'الرمز السري غير صحيح لتأكيد حذف الوكالة.';
    END IF;

    -- A disputed booking remains an unresolved operational obligation even
    -- when it is not in one of the ordinary active-rental lifecycle states.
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

    -- Complaints can remain open after a booking has reached a terminal status.
    -- Check both references to tolerate historical rows with a missing agency_id.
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
        jsonb_build_object('closure_guard', 'stage_1_7')
    );

    DELETE FROM public.agencies WHERE id = v_agency.id;
    RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.agency_delete_account(UUID, TEXT, TEXT)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_delete_account(UUID, TEXT, TEXT)
TO service_role;

COMMIT;
