-- ============================================================================
-- Karya Migration 0001: Extensions, Core Tables, Indexes & Exclusion Constraint
-- Clean-slate schema for new Supabase project.
-- ============================================================================
BEGIN;

CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "btree_gist";

-- 1. CITIES
CREATE TABLE IF NOT EXISTS public.cities (
    id SERIAL PRIMARY KEY,
    slug TEXT UNIQUE NOT NULL,
    name_ar TEXT NOT NULL,
    name_fr TEXT NOT NULL,
    latitude DOUBLE PRECISION NOT NULL,
    longitude DOUBLE PRECISION NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT true
);

-- 2. PLATFORM ADMINS
CREATE TABLE IF NOT EXISTS public.platform_admins (
    user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email TEXT UNIQUE NOT NULL,
    full_name TEXT NOT NULL,
    pin_hash TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. PLATFORM BANKS
CREATE TABLE IF NOT EXISTS public.platform_banks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT UNIQUE NOT NULL,
    short_name TEXT NOT NULL,
    display_name_ar TEXT NOT NULL,
    account_holder_name TEXT NOT NULL,
    rib TEXT NOT NULL,
    logo_url TEXT,
    is_active BOOLEAN NOT NULL DEFAULT true,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 4. PLATFORM SETTINGS (Karya Invariants Enforced in DB)
CREATE TABLE IF NOT EXISTS public.platform_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    deposit_options JSONB NOT NULL DEFAULT '[0, 1000, 2000, 3000]'::JSONB,
    max_deposit_amount NUMERIC(10,2) NOT NULL DEFAULT 3000 CHECK (max_deposit_amount >= 0 AND max_deposit_amount <= 3000),
    allow_zero_deposit BOOLEAN NOT NULL DEFAULT true,
    allow_check_guarantee BOOLEAN NOT NULL DEFAULT false,
    cheque_policy_note TEXT NOT NULL DEFAULT 'لا تعتمد منصة Karya شيك الضمان كسياسة أساسية للكراء؛ وتُحدَّد الضمانة المالية المعلنة (إن وُجدت) ضمن السقف المعتمد ومباشرة عند الاستلام وفق العقد القانوني.',
    min_license_years INTEGER NOT NULL DEFAULT 2 CHECK (min_license_years >= 1 AND min_license_years <= 10),
    quick_price_filters JSONB NOT NULL DEFAULT '[200, 250, 300]'::JSONB,
    price_alert_threshold_pct NUMERIC(5,2) NOT NULL DEFAULT 25 CHECK (price_alert_threshold_pct >= 5),
    price_alert_min_sample INTEGER NOT NULL DEFAULT 3 CHECK (price_alert_min_sample >= 2),
    default_commission_rate NUMERIC(5,4) NOT NULL DEFAULT 0.1000 CHECK (default_commission_rate >= 0 AND default_commission_rate <= 0.5000),
    ranking_weights JSONB NOT NULL DEFAULT '{"trust_weight": 0.35, "rating_weight": 0.25, "price_weight": 0.25, "availability_weight": 0.15, "trusted_badge_bonus": 10}'::JSONB,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 5. AGENCIES
CREATE TABLE IF NOT EXISTS public.agencies (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id UUID UNIQUE REFERENCES auth.users(id) ON DELETE SET NULL,
    name TEXT NOT NULL,
    phone TEXT NOT NULL,
    whatsapp_phone TEXT,
    city TEXT NOT NULL,
    address TEXT,
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    pin_hash TEXT,
    terms_accepted_at TIMESTAMPTZ,
    bank_name TEXT DEFAULT '',
    bank_account_holder TEXT DEFAULT '',
    bank_rib TEXT DEFAULT '',
    commercial_register TEXT,
    verification_status TEXT NOT NULL DEFAULT 'pending'
        CHECK (verification_status IN ('pending', 'verified', 'suspended')),
    rating_avg NUMERIC(3,2) NOT NULL DEFAULT 5.00,
    rating_count INTEGER NOT NULL DEFAULT 0,
    strike_count INTEGER NOT NULL DEFAULT 0,
    last_strike_at TIMESTAMPTZ,
    trust_score NUMERIC(5,2) NOT NULL DEFAULT 70.00,
    is_trusted_badge BOOLEAN NOT NULL DEFAULT false,
    commission_override NUMERIC(5,4),
    boost_priority INTEGER NOT NULL DEFAULT 0,
    warning_count INTEGER NOT NULL DEFAULT 0,
    restriction_level TEXT NOT NULL DEFAULT 'none'
        CHECK (restriction_level IN ('none', 'restricted', 'suspended')),
    completed_bookings_count INTEGER NOT NULL DEFAULT 0,
    cancelled_by_agency_count INTEGER NOT NULL DEFAULT 0,
    additional_terms TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agencies_city ON public.agencies(city);
CREATE INDEX IF NOT EXISTS idx_agencies_verification ON public.agencies(verification_status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_agencies_phone_normalized
    ON public.agencies (REGEXP_REPLACE(phone, '[^0-9]', '', 'g'));

-- 6. AGENCY SESSIONS (Server-verified hashed session tokens for HttpOnly cookies)
CREATE TABLE IF NOT EXISTS public.agency_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    agency_id UUID NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
    token_hash TEXT UNIQUE NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    last_used_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agency_sessions_agency ON public.agency_sessions(agency_id);
CREATE INDEX IF NOT EXISTS idx_agency_sessions_expires ON public.agency_sessions(expires_at);

-- 7. CENTRAL ECONOMIC CAR CATALOG
CREATE TABLE IF NOT EXISTS public.car_catalog (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    brand TEXT NOT NULL,
    model TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Économique',
    seats INTEGER NOT NULL DEFAULT 5,
    default_fuel TEXT NOT NULL DEFAULT 'diesel'
        CHECK (default_fuel IN ('diesel', 'essence', 'hybrid', 'electric')),
    default_transmission TEXT NOT NULL DEFAULT 'manual'
        CHECK (default_transmission IN ('manual', 'automatic')),
    image_url TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_car_catalog_brand_model
    ON public.car_catalog (LOWER(TRIM(brand)), LOWER(TRIM(model)));

-- 8. AGENCY CARS
CREATE TABLE IF NOT EXISTS public.agency_cars (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    agency_id UUID NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
    catalog_id UUID REFERENCES public.car_catalog(id) ON DELETE SET NULL,
    brand TEXT NOT NULL,
    model TEXT NOT NULL,
    model_year INTEGER,
    color TEXT,
    fuel_type TEXT NOT NULL DEFAULT 'diesel'
        CHECK (fuel_type IN ('diesel', 'essence', 'hybrid', 'electric')),
    transmission TEXT NOT NULL DEFAULT 'manual'
        CHECK (transmission IN ('manual', 'automatic')),
    seats INTEGER NOT NULL DEFAULT 5,
    primary_image_url TEXT NOT NULL,
    gallery_images TEXT[] NOT NULL DEFAULT '{}',
    daily_price NUMERIC(10,2) NOT NULL CHECK (daily_price > 0),
    deposit_amount NUMERIC(10,2) NOT NULL DEFAULT 0
        CONSTRAINT agency_cars_deposit_range_check CHECK (deposit_amount >= 0 AND deposit_amount <= 3000),
    city TEXT NOT NULL,
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    status TEXT NOT NULL DEFAULT 'available'
        CHECK (status IN ('available', 'unavailable')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agency_cars_city_status ON public.agency_cars(city, status);
CREATE INDEX IF NOT EXISTS idx_agency_cars_agency ON public.agency_cars(agency_id);

-- 9. BOOKINGS (With stored return_at + GiST Exclusion Constraint against double-booking)
CREATE TABLE IF NOT EXISTS public.bookings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_code TEXT UNIQUE NOT NULL,
    agency_car_id UUID REFERENCES public.agency_cars(id) ON DELETE SET NULL,
    agency_id UUID REFERENCES public.agencies(id) ON DELETE SET NULL,

    customer_user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    customer_name TEXT NOT NULL,
    customer_cin TEXT NOT NULL,
    customer_phone TEXT NOT NULL,
    customer_email TEXT,
    customer_refund_rib TEXT,
    customer_license_number TEXT,
    customer_license_issue_date DATE,
    pickup_location TEXT,

    days INTEGER NOT NULL CONSTRAINT bookings_days_check CHECK (days >= 3 AND days <= 90),
    daily_price NUMERIC(10,2) NOT NULL,
    deposit_amount NUMERIC(10,2) NOT NULL DEFAULT 0
        CONSTRAINT bookings_deposit_range_check CHECK (deposit_amount >= 0 AND deposit_amount <= 3000),
    deposit_policy_snapshot JSONB,
    min_license_years_required INTEGER NOT NULL DEFAULT 2,
    rental_terms_snapshot TEXT,
    delivery_at TIMESTAMPTZ NOT NULL,
    return_at TIMESTAMPTZ NOT NULL,
    delivery_notes TEXT,

    total_amount NUMERIC(10,2) NOT NULL,
    commission_rate NUMERIC(5,4) NOT NULL DEFAULT 0.1000,
    commission_amount NUMERIC(10,2) NOT NULL,
    agency_payout_amount NUMERIC(10,2) NOT NULL,

    platform_bank_id UUID REFERENCES public.platform_banks(id),
    selected_bank_code TEXT,
    receipt_url TEXT,
    receipt_uploaded_at TIMESTAMPTZ,

    status TEXT NOT NULL DEFAULT 'pending_payment'
        CONSTRAINT bookings_status_check CHECK (status IN (
            'pending_payment',
            'payment_uploaded',
            'payment_verified',
            'confirmed',
            'ready_for_pickup',
            'car_delivered',
            'rental_in_progress',
            'returned',
            'completed',
            'refund_requested',
            'refunded',
            'cancelled',
            'rejected',
            'disputed'
        )),

    agency_ack_status TEXT NOT NULL DEFAULT 'pending'
        CONSTRAINT bookings_agency_ack_status_check CHECK (agency_ack_status IN ('pending', 'available', 'unavailable')),
    agency_ack_at TIMESTAMPTZ,
    agency_ack_note TEXT,
    reassigned_from_agency_id UUID REFERENCES public.agencies(id) ON DELETE SET NULL,
    reassigned_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ,
    dispute_flag TEXT,
    refund_allowed_by_admin BOOLEAN NOT NULL DEFAULT false,

    customer_confirmed_pickup BOOLEAN NOT NULL DEFAULT false,
    agency_confirmed_handover BOOLEAN NOT NULL DEFAULT false,
    payment_verified_at TIMESTAMPTZ,
    agency_confirmed_at TIMESTAMPTZ,
    ready_for_pickup_at TIMESTAMPTZ,
    delivered_at TIMESTAMPTZ,
    rental_started_at TIMESTAMPTZ,
    returned_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    rejected_reason TEXT,
    delivery_checklist JSONB,
    return_checklist JSONB,
    customer_access_token_hash TEXT,
    refund_reason TEXT,
    refunded_at TIMESTAMPTZ,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT bookings_return_after_delivery_check CHECK (return_at > delivery_at),
    CONSTRAINT bookings_no_overlapping_active_dates
        EXCLUDE USING gist (
            agency_car_id WITH =,
            tstzrange(delivery_at, return_at, '[)') WITH &&
        )
        WHERE (
            agency_car_id IS NOT NULL
            AND status IN (
                'pending_payment',
                'payment_uploaded',
                'payment_verified',
                'confirmed',
                'ready_for_pickup',
                'car_delivered',
                'rental_in_progress',
                'refund_requested'
            )
        )
);

CREATE INDEX IF NOT EXISTS idx_bookings_agency_status ON public.bookings(agency_id, status);
CREATE INDEX IF NOT EXISTS idx_bookings_car_window ON public.bookings(agency_car_id, delivery_at, return_at);
CREATE INDEX IF NOT EXISTS idx_bookings_code ON public.bookings(booking_code);
CREATE INDEX IF NOT EXISTS idx_bookings_status_expires ON public.bookings(status, expires_at);
CREATE INDEX IF NOT EXISTS idx_bookings_customer_phone ON public.bookings(customer_phone);
CREATE INDEX IF NOT EXISTS idx_bookings_customer_user ON public.bookings(customer_user_id);
CREATE INDEX IF NOT EXISTS idx_bookings_access_token_hash ON public.bookings(customer_access_token_hash);

-- 10. BOOKING STATUS HISTORY (Immutable lifecycle transition ledger)
CREATE TABLE IF NOT EXISTS public.booking_status_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id UUID NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
    from_status TEXT,
    to_status TEXT NOT NULL,
    actor_role TEXT NOT NULL CHECK (actor_role IN ('customer', 'agency', 'admin', 'system')),
    actor_id TEXT,
    reason TEXT,
    correlation_id TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_booking_status_history_booking ON public.booking_status_history(booking_id, created_at DESC);

-- 11. IDEMPOTENCY KEYS (Prevents duplicate booking/payment/refund executions on retries)
CREATE TABLE IF NOT EXISTS public.idempotency_keys (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    scope TEXT NOT NULL,
    idempotency_key TEXT NOT NULL,
    request_hash TEXT,
    response_json JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '24 hours'),
    UNIQUE (scope, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_idempotency_expires ON public.idempotency_keys(expires_at);

-- 12. PAYOUTS & REFUNDS
CREATE TABLE IF NOT EXISTS public.payouts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id UUID NOT NULL REFERENCES public.bookings(id) ON DELETE RESTRICT,
    transfer_type TEXT NOT NULL CHECK (transfer_type IN ('agency_payout', 'customer_refund')),
    agency_id UUID REFERENCES public.agencies(id) ON DELETE SET NULL,
    amount NUMERIC(10,2) NOT NULL CHECK (amount > 0),
    recipient_name TEXT NOT NULL,
    recipient_bank TEXT NOT NULL,
    recipient_rib TEXT NOT NULL,
    bank_transfer_reference TEXT,
    status TEXT NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'processing', 'sent', 'failed')),
    notes TEXT,
    sent_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_payouts_booking ON public.payouts(booking_id);
CREATE INDEX IF NOT EXISTS idx_payouts_status ON public.payouts(status);

-- 13. AGENCY REVIEWS
CREATE TABLE IF NOT EXISTS public.agency_reviews (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id UUID UNIQUE NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
    agency_id UUID NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
    rating INTEGER NOT NULL CHECK (rating >= 1 AND rating <= 5),
    comment TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agency_reviews_agency ON public.agency_reviews(agency_id);

-- 14. BOOKING COMPLAINTS
CREATE TABLE IF NOT EXISTS public.booking_complaints (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id UUID NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
    booking_code TEXT NOT NULL,
    agency_id UUID REFERENCES public.agencies(id) ON DELETE SET NULL,
    reporter_role TEXT NOT NULL CHECK (reporter_role IN ('customer', 'agency')),
    complaint_type TEXT NOT NULL CHECK (
        complaint_type IN ('off_platform_solicitation', 'deposit_mismatch', 'car_condition', 'hidden_fees', 'other')
    ),
    description TEXT NOT NULL,
    evidence_note TEXT,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'under_review', 'resolved', 'dismissed')),
    enforcement_action TEXT DEFAULT 'none' CHECK (enforcement_action IN ('none', 'warning', 'restriction', 'suspension', 'dismissed')),
    admin_note TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_booking_complaints_status ON public.booking_complaints(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_booking_complaints_agency ON public.booking_complaints(agency_id);

-- 15. AUDIT LOGS
CREATE TABLE IF NOT EXISTS public.audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_role TEXT NOT NULL CHECK (actor_role IN ('customer', 'agency', 'admin', 'system')),
    actor_id TEXT,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT,
    correlation_id TEXT,
    details JSONB DEFAULT '{}'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON public.audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_correlation ON public.audit_logs(correlation_id);

COMMIT;
