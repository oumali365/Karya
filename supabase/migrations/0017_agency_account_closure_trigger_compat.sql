-- ============================================================================
-- Karya Forward Migration 0017: Scope internal booking mutation to agency closure.
-- Migration 0015 exposed an interaction with guard_booking_update(): the
-- agency FK's ON DELETE SET NULL update is intentionally protected. Permit only
-- that internal cascade during this RPC and restore the previous GUC immediately.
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
    v_previous_internal_mutation TEXT;
BEGIN
    v_agency := public.verify_agency_credentials(p_agency_id, p_pin, p_session_token);

    IF v_agency.pin_hash IS NULL
       OR v_agency.pin_hash <> extensions.crypt(TRIM(COALESCE(p_pin, '')), v_agency.pin_hash) THEN
        RAISE EXCEPTION 'الرمز السري غير صحيح لتأكيد حذف الوكالة.';
    END IF;

    -- Keep all unresolved obligations as hard blockers.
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
        jsonb_build_object('closure_guard', 'stage_1_7', 'internal_booking_mutation', 'scoped')
    );

    -- The FK's ON DELETE SET NULL must detach historical bookings from the
    -- agency. Reuse the existing internal-mutation gate for this one DELETE
    -- statement only, then restore its previous transaction-local value.
    v_previous_internal_mutation :=
        current_setting('karya.allow_internal_booking_mutation', true);

    PERFORM set_config('karya.allow_internal_booking_mutation', 'on', true);
    DELETE FROM public.agencies WHERE id = v_agency.id;
    PERFORM set_config(
        'karya.allow_internal_booking_mutation',
        COALESCE(v_previous_internal_mutation, 'off'),
        true
    );

    RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.agency_delete_account(UUID, TEXT, TEXT)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_delete_account(UUID, TEXT, TEXT)
TO service_role;

COMMIT;
