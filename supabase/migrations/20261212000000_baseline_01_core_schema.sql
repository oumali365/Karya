-- ============================================================================
-- Karya Baseline 01: Extensions & Core / Reference / Security Schema
-- Consolidated final state from migrations 0001, 0007, 0009, 0011, 0012, 0018.
-- Scope: Extensions and the 12 non-booking tables (columns, defaults, PK,
-- UNIQUE, CHECK, FK, indexes, and table/column comments only).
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

-- 3. PLATFORM BANKS (includes channel_type added in 0007)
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
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    channel_type TEXT NOT NULL DEFAULT 'bank'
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

-- 7. ADMIN SESSIONS (Server-only hashed session tokens & immediate revocation from 0012)
CREATE TABLE IF NOT EXISTS public.admin_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    token_hash TEXT UNIQUE NOT NULL,
    auth_mode TEXT NOT NULL DEFAULT 'pin' CHECK (auth_mode IN ('pin', 'supabase')),
    expires_at TIMESTAMPTZ NOT NULL,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    CONSTRAINT admin_sessions_token_hash_len CHECK (pg_catalog.char_length(token_hash) = 64)
);

CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires
    ON public.admin_sessions (expires_at);

-- 8. RATE LIMIT BUCKETS (Distributed rate limiting from 0011)
CREATE TABLE IF NOT EXISTS public.rate_limit_buckets (
    rate_key TEXT PRIMARY KEY,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    reset_at TIMESTAMPTZ NOT NULL,
    blocked_until TIMESTAMPTZ NOT NULL DEFAULT '-infinity'::TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    CONSTRAINT rate_limit_buckets_attempt_count_check CHECK (attempt_count >= 0),
    CONSTRAINT rate_limit_buckets_key_length_check CHECK (pg_catalog.char_length(rate_key) BETWEEN 1 AND 256)
);

CREATE INDEX IF NOT EXISTS idx_rate_limit_buckets_expiry
    ON public.rate_limit_buckets USING btree (reset_at ASC NULLS LAST, blocked_until ASC NULLS LAST);

-- 9. CENTRAL ECONOMIC CAR CATALOG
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

-- 10. AGENCY CARS (Merged with 0009 catalog enforcement & 0018 deposit default removal)
CREATE TABLE IF NOT EXISTS public.agency_cars (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    agency_id UUID NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
    catalog_id UUID NOT NULL,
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
    deposit_amount NUMERIC(10,2) NOT NULL
        CONSTRAINT agency_cars_deposit_range_check CHECK (deposit_amount >= 0 AND deposit_amount <= 3000),
    city TEXT NOT NULL,
    latitude DOUBLE PRECISION,
    longitude DOUBLE PRECISION,
    status TEXT NOT NULL DEFAULT 'available'
        CHECK (status IN ('available', 'unavailable')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT agency_cars_catalog_id_fkey
        FOREIGN KEY (catalog_id) REFERENCES public.car_catalog(id) ON DELETE RESTRICT,
    CONSTRAINT agency_cars_catalog_id_not_null
        CHECK (catalog_id IS NOT NULL),
    CONSTRAINT agency_cars_seats_range_check
        CHECK (seats >= 2 AND seats <= 9),
    CONSTRAINT agency_cars_model_year_range_check
        CHECK (model_year IS NULL OR (model_year >= 2015 AND model_year <= 2100)),
    CONSTRAINT agency_cars_daily_price_valid_check
        CHECK (daily_price <> 'NaN'::NUMERIC AND daily_price > 0 AND daily_price <= 100000)
);

CREATE INDEX IF NOT EXISTS idx_agency_cars_city_status ON public.agency_cars(city, status);
CREATE INDEX IF NOT EXISTS idx_agency_cars_agency ON public.agency_cars(agency_id);
CREATE INDEX IF NOT EXISTS idx_agency_cars_catalog ON public.agency_cars(catalog_id);

COMMENT ON COLUMN public.agency_cars.deposit_amount IS
'Partner-selected service deposit in MAD; new or changed values must be between 0 and the configured maximum (capped at 3000).';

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

-- 12. AUDIT LOGS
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
