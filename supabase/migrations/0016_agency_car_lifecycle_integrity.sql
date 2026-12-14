-- ============================================================================
-- Karya Forward Migration 0016: Stage 1.8 — Agency Car Lifecycle Integrity
-- Serialize car deletion against booking creation and protect disputed bookings.
-- ============================================================================
BEGIN;

CREATE OR REPLACE FUNCTION public.agency_delete_car(
    p_agency_id UUID,
    p_pin TEXT DEFAULT NULL,
    p_car_id UUID DEFAULT NULL,
    p_session_token TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, extensions
AS $$
DECLARE
    v_agency public.agencies;
    v_car public.agency_cars;
    v_deleted INTEGER;
BEGIN
    v_agency := public.verify_agency_credentials(p_agency_id, p_pin, p_session_token);

    IF p_car_id IS NULL THEN
        RAISE EXCEPTION 'معرف السيارة مطلوب.';
    END IF;

    -- Match create_booking's row lock so a booking cannot be inserted between
    -- the active-booking check and the car deletion.
    SELECT *
    INTO v_car
    FROM public.agency_cars
    WHERE id = p_car_id
      AND agency_id = v_agency.id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'السيارة غير موجودة ضمن أسطول وكالتك.';
    END IF;

    IF EXISTS (
        SELECT 1
        FROM public.bookings b
        WHERE b.agency_car_id = v_car.id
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
        RAISE EXCEPTION 'لا يمكن حذف سيارة مرتبطة بحجوزات نشطة أو نزاعات غير محسومة. يمكنك جعلها غير متاحة مؤقتاً.';
    END IF;

    DELETE FROM public.agency_cars
    WHERE id = v_car.id
      AND agency_id = v_agency.id;

    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    RETURN v_deleted > 0;
END;
$$;

REVOKE ALL ON FUNCTION public.agency_delete_car(UUID, TEXT, UUID, TEXT)
FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.agency_delete_car(UUID, TEXT, UUID, TEXT)
TO service_role;

COMMIT;
