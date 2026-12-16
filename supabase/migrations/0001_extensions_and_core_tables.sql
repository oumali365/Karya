-- ============================================================================
-- Karya Core Migration 0001: Extensions, Core Tables, Constraints & Indexes
-- Squashed authoritative schema covering all 18 platform, financial, session,
-- voucher, receipt-idempotency, and distributed rate-limiting tables.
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

-- 3. PLATFORM BANKS & PAYMENT CHANNELS
CREATE TABLE IF NOT EXISTS public.platform_banks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code TEXT UNIQUE NOT NULL,
    short_name TEXT NOT NULL,
    display_name_ar TEXT NOT NULL,
    account_holder_name TEXT NOT NULL,
    rib TEXT NOT NULL,
    logo_url TEXT,
    channel_type TEXT NOT NULL DEFAULT 'bank',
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
    logo_url TEXT,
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
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT agencies_logo_url_format_chk CHECK (
        logo_url IS NULL
        OR logo_url ~ '^logos/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|webp|jpg)$'
    )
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

-- 8. AGENCY CARS (Mandatory catalog_id ON DELETE RESTRICT; explicit partner deposit without default)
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
    daily_price NUMERIC(10,2) NOT NULL,
    deposit_amount NUMERIC(10,2) NOT NULL,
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
        CHECK (daily_price <> 'NaN'::NUMERIC AND daily_price > 0 AND daily_price <= 100000),
    CONSTRAINT agency_cars_deposit_range_check
        CHECK (deposit_amount >= 0 AND deposit_amount <= 3000)
);

COMMENT ON COLUMN public.agency_cars.deposit_amount IS
'Partner-selected service deposit in MAD; new or changed values must be between 0 and the configured maximum (capped at 3000).';

CREATE INDEX IF NOT EXISTS idx_agency_cars_catalog ON public.agency_cars(catalog_id);
CREATE INDEX IF NOT EXISTS idx_agency_cars_city_status ON public.agency_cars(city, status);
CREATE INDEX IF NOT EXISTS idx_agency_cars_agency ON public.agency_cars(agency_id);

-- 9. BOOKINGS (Stored return_at, GiST exclusion, settlement equation, transfer & voucher columns)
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
    transfer_reference TEXT,
    sender_account_name TEXT,
    transfer_channel_type TEXT NOT NULL DEFAULT 'bank',
    payment_rejection_reason TEXT,
    settled_at TIMESTAMPTZ,
    retained_commission_amount NUMERIC(10,2),
    refunded_amount NUMERIC(10,2),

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
    voucher_verified_count INTEGER NOT NULL DEFAULT 0
        CONSTRAINT bookings_voucher_verified_count_chk CHECK (voucher_verified_count >= 0),
    voucher_last_verified_at TIMESTAMPTZ NULL,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

    CONSTRAINT bookings_return_after_delivery_check CHECK (return_at > delivery_at),
    CONSTRAINT bookings_settlement_equation_check
        CHECK (settled_at IS NULL OR (COALESCE(retained_commission_amount, 0) + COALESCE(refunded_amount, 0) = commission_amount)),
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
CREATE UNIQUE INDEX IF NOT EXISTS uniq_booking_bank_transfer_ref
    ON public.bookings (platform_bank_id, UPPER(TRIM(transfer_reference)))
    WHERE transfer_reference IS NOT NULL
      AND TRIM(transfer_reference) <> ''
      AND status NOT IN ('cancelled', 'rejected');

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

-- 16. DISTRIBUTED RATE LIMIT BUCKETS (Server/service_role only, reconciled safely)
CREATE TABLE IF NOT EXISTS public.rate_limit_buckets (
    rate_key TEXT PRIMARY KEY,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    reset_at TIMESTAMPTZ NOT NULL,
    blocked_until TIMESTAMPTZ NOT NULL DEFAULT '-infinity'::TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    CONSTRAINT rate_limit_buckets_attempt_count_check CHECK (attempt_count >= 0),
    CONSTRAINT rate_limit_buckets_key_length_check CHECK (pg_catalog.char_length(rate_key) BETWEEN 1 AND 256)
);

ALTER TABLE public.rate_limit_buckets
    ALTER COLUMN updated_at SET DEFAULT pg_catalog.clock_timestamp();

DO $$
DECLARE
    v_table_oid OID;
    v_attempt_attnum SMALLINT;
    v_key_attnum SMALLINT;
    v_valid_count INTEGER;
    v_unvalidated_name TEXT;
    v_canonical_conname TEXT;
    v_canonical_contype CHAR(1);
    v_canonical_condef TEXT;
    v_bad_rows BIGINT;
BEGIN
    SELECT c.oid
    INTO v_table_oid
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'rate_limit_buckets'
      AND c.relkind IN ('r', 'p');

    IF v_table_oid IS NULL THEN
        RAISE EXCEPTION 'Expected table public.rate_limit_buckets does not exist';
    END IF;

    SELECT attnum INTO v_attempt_attnum
    FROM pg_catalog.pg_attribute
    WHERE attrelid = v_table_oid AND attname = 'attempt_count' AND NOT attisdropped;

    SELECT attnum INTO v_key_attnum
    FROM pg_catalog.pg_attribute
    WHERE attrelid = v_table_oid AND attname = 'rate_key' AND NOT attisdropped;

    IF v_attempt_attnum IS NULL OR v_key_attnum IS NULL THEN
        RAISE EXCEPTION 'public.rate_limit_buckets is missing required columns attempt_count or rate_key';
    END IF;

    SELECT COUNT(*)
    INTO v_valid_count
    FROM pg_catalog.pg_constraint con
    WHERE con.conrelid = v_table_oid
      AND con.contype = 'c'
      AND con.convalidated IS TRUE
      AND con.conkey = ARRAY[v_attempt_attnum]::SMALLINT[]
      AND pg_catalog.replace(
              pg_catalog.lower(
                  pg_catalog.regexp_replace(
                      pg_catalog.btrim(pg_catalog.pg_get_constraintdef(con.oid)),
                      '\s+', ' ', 'g'
                  )
              ),
              'pg_catalog.', ''
          ) IN (
              'check ((attempt_count >= 0))',
              'check (attempt_count >= 0)',
              'check ((0 <= attempt_count))',
              'check (0 <= attempt_count)'
          );

    IF v_valid_count = 0 THEN
        SELECT COUNT(*) INTO v_bad_rows
        FROM public.rate_limit_buckets
        WHERE attempt_count IS NULL OR attempt_count < 0;

        IF v_bad_rows > 0 THEN
            RAISE EXCEPTION
                'Cannot reconcile rate_limit_buckets_attempt_count_check: % existing row(s) violate (attempt_count >= 0). Preflight remediation required before applying migration: inspect and fix or archive invalid rows manually; migration rolled back with all rows preserved.',
                v_bad_rows;
        END IF;

        SELECT con.conname
        INTO v_unvalidated_name
        FROM pg_catalog.pg_constraint con
        WHERE con.conrelid = v_table_oid
          AND con.contype = 'c'
          AND con.convalidated IS FALSE
          AND con.conkey = ARRAY[v_attempt_attnum]::SMALLINT[]
          AND pg_catalog.replace(
                  pg_catalog.lower(
                      pg_catalog.regexp_replace(
                          pg_catalog.btrim(pg_catalog.pg_get_constraintdef(con.oid)),
                          '\s+', ' ', 'g'
                      )
                  ),
                  'pg_catalog.', ''
              ) IN (
                  'check ((attempt_count >= 0))',
                  'check (attempt_count >= 0)',
                  'check ((0 <= attempt_count))',
                  'check (0 <= attempt_count)'
              )
        ORDER BY (con.conname = 'rate_limit_buckets_attempt_count_check') DESC, con.conname
        LIMIT 1;

        IF v_unvalidated_name IS NOT NULL THEN
            EXECUTE pg_catalog.format(
                'ALTER TABLE public.rate_limit_buckets VALIDATE CONSTRAINT %I',
                v_unvalidated_name
            );
        ELSE
            SELECT con.conname, con.contype, pg_catalog.pg_get_constraintdef(con.oid)
            INTO v_canonical_conname, v_canonical_contype, v_canonical_condef
            FROM pg_catalog.pg_constraint con
            WHERE con.conrelid = v_table_oid
              AND con.conname = 'rate_limit_buckets_attempt_count_check';

            IF v_canonical_conname IS NOT NULL THEN
                IF v_canonical_contype IS DISTINCT FROM 'c' THEN
                    RAISE EXCEPTION
                        'Canonical constraint name rate_limit_buckets_attempt_count_check exists with non-CHECK type (%): %',
                        v_canonical_contype, v_canonical_condef;
                END IF;

                ALTER TABLE public.rate_limit_buckets
                    DROP CONSTRAINT rate_limit_buckets_attempt_count_check;
            END IF;

            ALTER TABLE public.rate_limit_buckets
                ADD CONSTRAINT rate_limit_buckets_attempt_count_check CHECK (attempt_count >= 0);
        END IF;
    END IF;

    SELECT COUNT(*)
    INTO v_valid_count
    FROM pg_catalog.pg_constraint con
    WHERE con.conrelid = v_table_oid
      AND con.contype = 'c'
      AND con.convalidated IS TRUE
      AND con.conkey = ARRAY[v_key_attnum]::SMALLINT[]
      AND pg_catalog.replace(
              pg_catalog.lower(
                  pg_catalog.regexp_replace(
                      pg_catalog.btrim(pg_catalog.pg_get_constraintdef(con.oid)),
                      '\s+', ' ', 'g'
                  )
              ),
              'pg_catalog.', ''
          ) IN (
              'check (((char_length(rate_key) >= 1) and (char_length(rate_key) <= 256)))',
              'check ((char_length(rate_key) >= 1) and (char_length(rate_key) <= 256))',
              'check (char_length(rate_key) >= 1 and char_length(rate_key) <= 256)',
              'check (((char_length(rate_key) <= 256) and (char_length(rate_key) >= 1)))',
              'check ((char_length(rate_key) <= 256) and (char_length(rate_key) >= 1))',
              'check (((1 <= char_length(rate_key)) and (char_length(rate_key) <= 256)))',
              'check ((1 <= char_length(rate_key)) and (char_length(rate_key) <= 256))',
              'check ((char_length(rate_key) between 1 and 256))',
              'check (char_length(rate_key) between 1 and 256)'
          );

    IF v_valid_count = 0 THEN
        SELECT COUNT(*) INTO v_bad_rows
        FROM public.rate_limit_buckets
        WHERE rate_key IS NULL
           OR pg_catalog.char_length(rate_key) < 1
           OR pg_catalog.char_length(rate_key) > 256;

        IF v_bad_rows > 0 THEN
            RAISE EXCEPTION
                'Cannot reconcile rate_limit_buckets_key_length_check: % existing row(s) violate (pg_catalog.char_length(rate_key) BETWEEN 1 AND 256). Preflight remediation required before applying migration: inspect and fix or archive invalid rows manually; migration rolled back with all rows preserved.',
                v_bad_rows;
        END IF;

        SELECT con.conname
        INTO v_unvalidated_name
        FROM pg_catalog.pg_constraint con
        WHERE con.conrelid = v_table_oid
          AND con.contype = 'c'
          AND con.convalidated IS FALSE
          AND con.conkey = ARRAY[v_key_attnum]::SMALLINT[]
          AND pg_catalog.replace(
                  pg_catalog.lower(
                      pg_catalog.regexp_replace(
                          pg_catalog.btrim(pg_catalog.pg_get_constraintdef(con.oid)),
                          '\s+', ' ', 'g'
                      )
                  ),
                  'pg_catalog.', ''
              ) IN (
                  'check (((char_length(rate_key) >= 1) and (char_length(rate_key) <= 256)))',
                  'check ((char_length(rate_key) >= 1) and (char_length(rate_key) <= 256))',
                  'check (char_length(rate_key) >= 1 and char_length(rate_key) <= 256)',
                  'check (((char_length(rate_key) <= 256) and (char_length(rate_key) >= 1)))',
                  'check ((char_length(rate_key) <= 256) and (char_length(rate_key) >= 1))',
                  'check (((1 <= char_length(rate_key)) and (char_length(rate_key) <= 256)))',
                  'check ((1 <= char_length(rate_key)) and (char_length(rate_key) <= 256))',
                  'check ((char_length(rate_key) between 1 and 256))',
                  'check (char_length(rate_key) between 1 and 256)'
              )
        ORDER BY (con.conname = 'rate_limit_buckets_key_length_check') DESC, con.conname
        LIMIT 1;

        IF v_unvalidated_name IS NOT NULL THEN
            EXECUTE pg_catalog.format(
                'ALTER TABLE public.rate_limit_buckets VALIDATE CONSTRAINT %I',
                v_unvalidated_name
            );
        ELSE
            SELECT con.conname, con.contype, pg_catalog.pg_get_constraintdef(con.oid)
            INTO v_canonical_conname, v_canonical_contype, v_canonical_condef
            FROM pg_catalog.pg_constraint con
            WHERE con.conrelid = v_table_oid
              AND con.conname = 'rate_limit_buckets_key_length_check';

            IF v_canonical_conname IS NOT NULL THEN
                IF v_canonical_contype IS DISTINCT FROM 'c' THEN
                    RAISE EXCEPTION
                        'Canonical constraint name rate_limit_buckets_key_length_check exists with non-CHECK type (%): %',
                        v_canonical_contype, v_canonical_condef;
                END IF;

                ALTER TABLE public.rate_limit_buckets
                    DROP CONSTRAINT rate_limit_buckets_key_length_check;
            END IF;

            ALTER TABLE public.rate_limit_buckets
                ADD CONSTRAINT rate_limit_buckets_key_length_check CHECK (pg_catalog.char_length(rate_key) BETWEEN 1 AND 256);
        END IF;
    END IF;
END $$;

DO $$
DECLARE
    v_table_oid OID;
    v_reset_attnum SMALLINT;
    v_blocked_attnum SMALLINT;
    v_equiv_idx_oid OID;
    v_equiv_idx_name TEXT;
    v_named_oid OID;
    v_named_relkind CHAR(1);
    v_named_indrelid OID;
    v_named_indisunique BOOLEAN;
    v_named_indisvalid BOOLEAN;
    v_named_indisready BOOLEAN;
    v_named_indislive BOOLEAN;
    v_named_has_constraints BOOLEAN := FALSE;
    v_named_has_deps BOOLEAN := FALSE;
    v_preserve_reason TEXT;
    v_v2_oid OID;
BEGIN
    SELECT c.oid
    INTO v_table_oid
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname = 'rate_limit_buckets'
      AND c.relkind IN ('r', 'p');

    IF v_table_oid IS NULL THEN
        RAISE EXCEPTION 'Expected table public.rate_limit_buckets does not exist';
    END IF;

    SELECT attnum INTO v_reset_attnum
    FROM pg_catalog.pg_attribute
    WHERE attrelid = v_table_oid AND attname = 'reset_at' AND NOT attisdropped;

    SELECT attnum INTO v_blocked_attnum
    FROM pg_catalog.pg_attribute
    WHERE attrelid = v_table_oid AND attname = 'blocked_until' AND NOT attisdropped;

    IF v_reset_attnum IS NULL OR v_blocked_attnum IS NULL THEN
        RAISE EXCEPTION 'public.rate_limit_buckets is missing required index columns reset_at or blocked_until';
    END IF;

    SELECT i.indexrelid, ic.relname
    INTO v_equiv_idx_oid, v_equiv_idx_name
    FROM pg_catalog.pg_index i
    JOIN pg_catalog.pg_class ic ON ic.oid = i.indexrelid
    JOIN pg_catalog.pg_am am ON am.oid = ic.relam
    WHERE i.indrelid = v_table_oid
      AND am.amname = 'btree'
      AND i.indisvalid IS TRUE
      AND i.indisready IS TRUE
      AND i.indislive IS TRUE
      AND i.indisunique IS FALSE
      AND i.indpred IS NULL
      AND i.indexprs IS NULL
      AND i.indnatts = 2
      AND i.indnkeyatts = 2
      AND i.indkey = (v_reset_attnum::TEXT || ' ' || v_blocked_attnum::TEXT)::pg_catalog.int2vector
      AND i.indoption = '0 0'::pg_catalog.int2vector
    ORDER BY (ic.relname = 'idx_rate_limit_buckets_expiry') DESC, ic.relname
    LIMIT 1;

    SELECT ic.oid, ic.relkind, i.indrelid, i.indisunique, i.indisvalid, i.indisready, i.indislive
    INTO v_named_oid, v_named_relkind, v_named_indrelid, v_named_indisunique, v_named_indisvalid, v_named_indisready, v_named_indislive
    FROM pg_catalog.pg_class ic
    JOIN pg_catalog.pg_namespace n ON n.oid = ic.relnamespace
    LEFT JOIN pg_catalog.pg_index i ON i.indexrelid = ic.oid
    WHERE n.nspname = 'public'
      AND ic.relname = 'idx_rate_limit_buckets_expiry';

    IF v_equiv_idx_oid IS NOT NULL AND (v_named_oid IS NULL OR v_named_oid = v_equiv_idx_oid) THEN
        RETURN;
    END IF;

    IF v_named_oid IS NULL THEN
        CREATE INDEX idx_rate_limit_buckets_expiry
            ON public.rate_limit_buckets USING btree (reset_at ASC NULLS LAST, blocked_until ASC NULLS LAST);
        RETURN;
    END IF;

    IF v_named_relkind IN ('i', 'I') AND v_named_indrelid = v_table_oid THEN
        SELECT EXISTS (
            SELECT 1
            FROM pg_catalog.pg_constraint con
            WHERE con.conindid = v_named_oid
        ) INTO v_named_has_constraints;

        SELECT EXISTS (
            SELECT 1
            FROM pg_catalog.pg_depend dep
            WHERE dep.refclassid = 'pg_catalog.pg_class'::pg_catalog.regclass
              AND dep.refobjid = v_named_oid
              AND dep.deptype <> 'p'
        ) INTO v_named_has_deps;

        IF NOT COALESCE(v_named_indisunique, FALSE) AND NOT v_named_has_constraints AND NOT v_named_has_deps THEN
            DROP INDEX public.idx_rate_limit_buckets_expiry;

            IF v_equiv_idx_oid IS NOT NULL THEN
                RETURN;
            END IF;

            CREATE INDEX idx_rate_limit_buckets_expiry
                ON public.rate_limit_buckets USING btree (reset_at ASC NULLS LAST, blocked_until ASC NULLS LAST);
            RETURN;
        END IF;
    END IF;

    IF v_named_relkind NOT IN ('i', 'I') THEN
        v_preserve_reason := pg_catalog.format('non-index relation (relkind=%s)', v_named_relkind);
    ELSIF v_named_indrelid IS DISTINCT FROM v_table_oid THEN
        v_preserve_reason := pg_catalog.format('belongs to another relation (indrelid=%s)', COALESCE(v_named_indrelid::TEXT, 'NULL'));
    ELSIF COALESCE(v_named_indisunique, FALSE) THEN
        v_preserve_reason := 'unique index (indisunique=true)';
    ELSIF v_named_has_constraints AND v_named_has_deps THEN
        v_preserve_reason := 'constraint-owned and has pg_depend dependents';
    ELSIF v_named_has_constraints THEN
        v_preserve_reason := 'constraint-owned';
    ELSE
        v_preserve_reason := 'has pg_depend dependents';
    END IF;

    IF v_equiv_idx_oid IS NOT NULL THEN
        RETURN;
    END IF;

    SELECT ic.oid
    INTO v_v2_oid
    FROM pg_catalog.pg_class ic
    JOIN pg_catalog.pg_namespace n ON n.oid = ic.relnamespace
    WHERE n.nspname = 'public'
      AND ic.relname = 'idx_rate_limit_buckets_expiry_v2';

    IF v_v2_oid IS NOT NULL THEN
        RAISE EXCEPTION
            'Cannot reconcile expiry index: public.idx_rate_limit_buckets_expiry is invalid or non-equivalent and cannot be dropped safely (%), and replacement name public.idx_rate_limit_buckets_expiry_v2 already exists',
            v_preserve_reason;
    END IF;

    CREATE INDEX idx_rate_limit_buckets_expiry_v2
        ON public.rate_limit_buckets USING btree (reset_at ASC NULLS LAST, blocked_until ASC NULLS LAST);
END $$;

-- 17. ADMIN SESSIONS (Server-only session tracking & immediate revocation)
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

-- 18. ATOMIC PAYMENT RECEIPT SUBMISSIONS (Ownership-bound idempotency ledger)
CREATE TABLE IF NOT EXISTS public.booking_receipt_submissions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    idempotency_key TEXT NOT NULL UNIQUE,
    booking_id UUID NOT NULL REFERENCES public.bookings(id) ON DELETE RESTRICT,
    request_hash TEXT NOT NULL CHECK (request_hash ~ '^[0-9a-f]{64}$'),
    status TEXT NOT NULL DEFAULT 'processing'
        CHECK (status IN ('processing', 'succeeded')),
    response_json JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    completed_at TIMESTAMPTZ,
    CONSTRAINT booking_receipt_submissions_completion_check
        CHECK (
            (status = 'processing' AND response_json IS NULL AND completed_at IS NULL)
            OR
            (status = 'succeeded' AND response_json IS NOT NULL AND completed_at IS NOT NULL)
        )
);

CREATE INDEX IF NOT EXISTS idx_booking_receipt_submissions_booking
    ON public.booking_receipt_submissions (booking_id, created_at DESC);

COMMIT;
