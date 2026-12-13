-- ============================================================================
-- Karya Migration 0003: Strict RLS Policies, Column Revokes & Storage Hardening
-- payment-receipts is PRIVATE (public = false); car-photos deletes are server/admin-only.
-- ============================================================================
BEGIN;

-- 1. ENABLE RLS ON EVERY TABLE
ALTER TABLE public.cities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_admins ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_banks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.platform_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agencies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agency_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.car_catalog ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agency_cars ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.booking_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.agency_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.booking_complaints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- 2. PUBLIC READ POLICIES (Non-sensitive data only)
DROP POLICY IF EXISTS "cities_public_read" ON public.cities;
CREATE POLICY "cities_public_read" ON public.cities
    FOR SELECT USING (is_active = true);

DROP POLICY IF EXISTS "platform_banks_public_read" ON public.platform_banks;
CREATE POLICY "platform_banks_public_read" ON public.platform_banks
    FOR SELECT USING (is_active = true OR public.is_admin());
DROP POLICY IF EXISTS "platform_banks_admin_all" ON public.platform_banks;
CREATE POLICY "platform_banks_admin_all" ON public.platform_banks
    FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "platform_settings_public_read" ON public.platform_settings;
CREATE POLICY "platform_settings_public_read" ON public.platform_settings
    FOR SELECT USING (true);
DROP POLICY IF EXISTS "platform_settings_admin_all" ON public.platform_settings;
CREATE POLICY "platform_settings_admin_all" ON public.platform_settings
    FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "catalog_public_read" ON public.car_catalog;
CREATE POLICY "catalog_public_read" ON public.car_catalog
    FOR SELECT USING (true);
DROP POLICY IF EXISTS "catalog_admin_all" ON public.car_catalog;
CREATE POLICY "catalog_admin_all" ON public.car_catalog
    FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "agency_reviews_public_read" ON public.agency_reviews;
CREATE POLICY "agency_reviews_public_read" ON public.agency_reviews
    FOR SELECT USING (true);
DROP POLICY IF EXISTS "agency_reviews_admin_all" ON public.agency_reviews;
CREATE POLICY "agency_reviews_admin_all" ON public.agency_reviews
    FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- 3. ADMINS & AUDIT / INTERNAL TABLES
DROP POLICY IF EXISTS "admins_self_read" ON public.platform_admins;
CREATE POLICY "admins_self_read" ON public.platform_admins
    FOR SELECT TO authenticated
    USING (
        auth.uid() = user_id
        OR (
            NULLIF(auth.jwt() ->> 'email', '') IS NOT NULL
            AND LOWER(email) = LOWER(auth.jwt() ->> 'email')
        )
    );

DROP POLICY IF EXISTS "audit_logs_admin_read" ON public.audit_logs;
CREATE POLICY "audit_logs_admin_read" ON public.audit_logs
    FOR SELECT USING (public.is_admin());

DROP POLICY IF EXISTS "booking_history_admin_read" ON public.booking_status_history;
CREATE POLICY "booking_history_admin_read" ON public.booking_status_history
    FOR SELECT USING (public.is_admin());

DROP POLICY IF EXISTS "complaints_admin_all" ON public.booking_complaints;
CREATE POLICY "complaints_admin_all" ON public.booking_complaints
    FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- 4. AGENCIES & AGENCY CARS
DROP POLICY IF EXISTS "agencies_public_read_verified" ON public.agencies;
CREATE POLICY "agencies_public_read_verified" ON public.agencies
    FOR SELECT USING (verification_status = 'verified' OR owner_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "agencies_owner_insert" ON public.agencies;
CREATE POLICY "agencies_owner_insert" ON public.agencies
    FOR INSERT WITH CHECK (auth.uid() = owner_id AND verification_status = 'pending');

DROP POLICY IF EXISTS "agencies_owner_update" ON public.agencies;
CREATE POLICY "agencies_owner_update" ON public.agencies
    FOR UPDATE USING (auth.uid() = owner_id OR public.is_admin())
    WITH CHECK (
        public.is_admin()
        OR (auth.uid() = owner_id AND verification_status = public.get_agency_verification_status(id))
    );

DROP POLICY IF EXISTS "cars_public_read_available" ON public.agency_cars;
CREATE POLICY "cars_public_read_available" ON public.agency_cars
    FOR SELECT USING (
        (
            status = 'available'
            AND EXISTS (
                SELECT 1 FROM public.agencies a
                WHERE a.id = agency_cars.agency_id AND a.verification_status = 'verified'
            )
        )
        OR EXISTS (
            SELECT 1 FROM public.agencies a
            WHERE a.id = agency_cars.agency_id AND a.owner_id = auth.uid()
        )
        OR public.is_admin()
    );

DROP POLICY IF EXISTS "cars_agency_insert" ON public.agency_cars;
CREATE POLICY "cars_agency_insert" ON public.agency_cars
    FOR INSERT WITH CHECK (
        EXISTS (SELECT 1 FROM public.agencies a WHERE a.id = agency_id AND a.owner_id = auth.uid())
    );

DROP POLICY IF EXISTS "cars_agency_update" ON public.agency_cars;
CREATE POLICY "cars_agency_update" ON public.agency_cars
    FOR UPDATE
    USING (
        EXISTS (SELECT 1 FROM public.agencies a WHERE a.id = agency_id AND a.owner_id = auth.uid())
        OR public.is_admin()
    )
    WITH CHECK (
        EXISTS (SELECT 1 FROM public.agencies a WHERE a.id = agency_id AND a.owner_id = auth.uid())
        OR public.is_admin()
    );

DROP POLICY IF EXISTS "cars_agency_delete" ON public.agency_cars;
CREATE POLICY "cars_agency_delete" ON public.agency_cars
    FOR DELETE USING (
        EXISTS (SELECT 1 FROM public.agencies a WHERE a.id = agency_id AND a.owner_id = auth.uid())
        OR public.is_admin()
    );

-- 5. BOOKINGS & PAYOUTS
DROP POLICY IF EXISTS "bookings_agency_read" ON public.bookings;
CREATE POLICY "bookings_agency_read" ON public.bookings
    FOR SELECT TO authenticated
    USING (
        status IN ('payment_verified', 'confirmed', 'ready_for_pickup', 'car_delivered', 'rental_in_progress')
        AND EXISTS (
            SELECT 1 FROM public.agencies a
            WHERE a.id = bookings.agency_id AND a.owner_id = auth.uid()
        )
    );

DROP POLICY IF EXISTS "bookings_customer_read" ON public.bookings;
CREATE POLICY "bookings_customer_read" ON public.bookings
    FOR SELECT TO authenticated
    USING (
        customer_user_id = auth.uid()
        OR (
            NULLIF(auth.jwt() ->> 'phone', '') IS NOT NULL
            AND customer_phone = (auth.jwt() ->> 'phone')
        )
        OR (
            NULLIF(auth.jwt() ->> 'email', '') IS NOT NULL
            AND NULLIF(TRIM(COALESCE(customer_email, '')), '') IS NOT NULL
            AND LOWER(customer_email) = LOWER(auth.jwt() ->> 'email')
        )
    );

DROP POLICY IF EXISTS "bookings_admin_all" ON public.bookings;
CREATE POLICY "bookings_admin_all" ON public.bookings
    FOR ALL TO authenticated
    USING (public.is_admin())
    WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "payouts_agency_read" ON public.payouts;
CREATE POLICY "payouts_agency_read" ON public.payouts
    FOR SELECT USING (
        EXISTS (
            SELECT 1 FROM public.agencies a
            WHERE a.id = payouts.agency_id AND a.owner_id = auth.uid()
        )
        OR public.is_admin()
    );

DROP POLICY IF EXISTS "payouts_admin_all" ON public.payouts;
CREATE POLICY "payouts_admin_all" ON public.payouts
    FOR ALL USING (public.is_admin()) WITH CHECK (public.is_admin());

-- 6. COLUMN & TABLE PRIVILEGES HARDENING
REVOKE SELECT (pin_hash, bank_name, bank_account_holder, bank_rib) ON public.agencies FROM anon, authenticated;
REVOKE SELECT (phone, whatsapp_phone, commercial_register) ON public.agencies FROM anon;
REVOKE SELECT (pin_hash) ON public.platform_admins FROM anon, authenticated;
REVOKE SELECT (customer_access_token_hash) ON public.bookings FROM anon, authenticated;

REVOKE ALL ON public.agency_sessions FROM anon, authenticated;
REVOKE ALL ON public.idempotency_keys FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.booking_status_history FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.audit_logs FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.booking_complaints FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.agency_reviews FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.bookings FROM anon;
REVOKE INSERT, UPDATE, DELETE ON public.payouts FROM anon;

-- 7. STORAGE BUCKETS & POLICIES
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
    ('car-photos', 'car-photos', true, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp']),
    ('payment-receipts', 'payment-receipts', false, 5242880, ARRAY['image/jpeg', 'image/png', 'application/pdf'])
ON CONFLICT (id) DO UPDATE
SET public = EXCLUDED.public,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

-- Clear legacy permissive policies
DROP POLICY IF EXISTS "car_photos_public_read" ON storage.objects;
DROP POLICY IF EXISTS "car_photos_agency_upload" ON storage.objects;
DROP POLICY IF EXISTS "car_photos_agency_delete" ON storage.objects;
DROP POLICY IF EXISTS "receipts_anyone_upload" ON storage.objects;
DROP POLICY IF EXISTS "receipts_admin_read" ON storage.objects;
DROP POLICY IF EXISTS "car_photos_admin_insert" ON storage.objects;
DROP POLICY IF EXISTS "car_photos_admin_delete" ON storage.objects;

-- car-photos: Public read; writes/deletes strictly restricted to authenticated admins or server service_role
CREATE POLICY "car_photos_public_read"
ON storage.objects FOR SELECT
USING (bucket_id = 'car-photos');

CREATE POLICY "car_photos_admin_insert"
ON storage.objects FOR INSERT
TO authenticated
WITH CHECK (bucket_id = 'car-photos' AND public.is_admin());

CREATE POLICY "car_photos_admin_delete"
ON storage.objects FOR DELETE
TO authenticated
USING (bucket_id = 'car-photos' AND public.is_admin());

-- payment-receipts: Strictly private (public = false).
-- Uploads happen via Signed Upload URLs issued by server API (/api/bookings/receipt-upload).
-- Reads happen via short-lived Signed Download URLs issued by server API (/api/admin/receipt-url) or Supabase admin.
CREATE POLICY "receipts_admin_read"
ON storage.objects FOR SELECT
TO authenticated
USING (bucket_id = 'payment-receipts' AND public.is_admin());

COMMIT;
