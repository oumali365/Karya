-- ============================================================================
-- Karya SQL Test Suite: 03_test_partner_deposit_policy.sql
-- Verifies partner-selected deposits from 0 to 3000 MAD, including decimals.
-- ============================================================================
BEGIN;

INSERT INTO public.platform_settings (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

-- Isolate the test from a lower production/admin-configured cap.
UPDATE public.platform_settings
SET max_deposit_amount = 3000
WHERE id = 1;

DO $$
DECLARE
    v_agency_id UUID;
    v_car_id UUID;
    v_catalog_id UUID;
    v_booking_id UUID;
    v_rejected BOOLEAN;
    v_amount NUMERIC(10,2);
    v_invalid_amount NUMERIC(10,2);
    v_booking_deposit NUMERIC(10,2);
    v_model TEXT;
BEGIN
    INSERT INTO public.agencies (name, phone, city, verification_status)
    VALUES (
        'وكالة اختبار سياسة الضمانة',
        'DEP-' || SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 8),
        'Casablanca',
        'verified'
    )
    RETURNING id INTO v_agency_id;

    -- Every agency car must reference a real, matching central catalog row.
    FOREACH v_amount IN ARRAY ARRAY[0.00, 1500.50, 2375.00, 3000.00]::NUMERIC[] LOOP
        v_model := 'Deposit-' || v_amount::TEXT;
        INSERT INTO public.car_catalog (brand, model, category, seats, default_fuel, default_transmission)
        VALUES ('TestBrand', v_model, 'Test', 5, 'diesel', 'manual')
        RETURNING id INTO v_catalog_id;

        INSERT INTO public.agency_cars (
            agency_id, catalog_id, brand, model, daily_price, deposit_amount,
            city, primary_image_url
        )
        VALUES (
            v_agency_id, v_catalog_id, 'TestBrand', v_model,
            250.00, v_amount, 'Casablanca', 'https://example.com/test-car.jpg'
        )
        RETURNING id INTO v_car_id;
    END LOOP;

    -- Values below zero and above the maximum must be rejected.
    FOREACH v_invalid_amount IN ARRAY ARRAY[-0.01, 3000.01]::NUMERIC[] LOOP
        v_model := 'Invalid-' || v_invalid_amount::TEXT;
        INSERT INTO public.car_catalog (brand, model, category, seats, default_fuel, default_transmission)
        VALUES ('TestBrand', v_model, 'Test', 5, 'diesel', 'manual')
        RETURNING id INTO v_catalog_id;

        v_rejected := false;
        BEGIN
            INSERT INTO public.agency_cars (
                agency_id, catalog_id, brand, model, daily_price, deposit_amount,
                city, primary_image_url
            )
            VALUES (
                v_agency_id, v_catalog_id, 'TestBrand', v_model,
                250.00, v_invalid_amount, 'Casablanca', 'https://example.com/test-car.jpg'
            );
        EXCEPTION
            WHEN check_violation THEN
                v_rejected := true;
        END;

        ASSERT v_rejected,
            'Deposit policy must reject invalid amount: ' || v_invalid_amount::TEXT;
    END LOOP;

    SELECT id INTO v_car_id
    FROM public.agency_cars
    WHERE agency_id = v_agency_id
      AND deposit_amount = 1500.50
    LIMIT 1;

    v_rejected := false;
    BEGIN
        UPDATE public.agency_cars
        SET deposit_amount = -1
        WHERE id = v_car_id;
    EXCEPTION
        WHEN check_violation THEN
            v_rejected := true;
    END;
    ASSERT v_rejected, 'Deposit policy must reject a negative deposit update.';

    -- A booking must snapshot the exact deposit selected on its linked car.
    INSERT INTO public.bookings (
        booking_code, agency_car_id, agency_id, customer_name, customer_cin,
        customer_phone, days, daily_price, deposit_amount, delivery_at, return_at,
        total_amount, commission_rate, commission_amount, agency_payout_amount, status
    )
    VALUES (
        'KRY-DEP-' || SUBSTRING(REPLACE(gen_random_uuid()::TEXT, '-', '') FROM 1 FOR 8),
        v_car_id, v_agency_id, 'Test Customer', 'DEP-CIN-01', '0661000000',
        3, 250, 1, NOW() + INTERVAL '5 days', NOW() + INTERVAL '8 days',
        750, 0.10, 75, 675, 'pending_payment'
    )
    RETURNING id, deposit_amount INTO v_booking_id, v_booking_deposit;

    ASSERT v_booking_id IS NOT NULL AND v_booking_deposit = 1500.50,
        'Booking must copy the linked car deposit instead of trusting client input.';
END;
$$;

ROLLBACK;
