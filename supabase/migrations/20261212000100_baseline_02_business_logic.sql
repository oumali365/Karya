-- ============================================================================
-- Karya Baseline 02: Bookings & Business Operations Schema
-- Consolidated final state from migrations 0001, 0007, 0021.
-- Scope: The 6 booking-dependent & business operations tables (columns, defaults,
-- PK, UNIQUE, CHECK, GiST exclusion, FK, and indexes only).
-- Functions, Triggers, RLS, Policies, and GRANT/REVOKE belong to Baseline 03.
-- ============================================================================
BEGIN;

-- 1. BOOKINGS (Merged 0001 core columns + 0007 transfer, rejection & settlement columns)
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

    -- Rental total (daily_price * days), commission basis excluding deposit_amount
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

    -- 0007 Financial Hardening additions
    transfer_reference TEXT,
    sender_account_name TEXT,
    transfer_channel_type TEXT NOT NULL DEFAULT 'bank',
    payment_rejection_reason TEXT,
    settled_at TIMESTAMPTZ,
    retained_commission_amount NUMERIC(10,2),
    refunded_amount NUMERIC(10,2),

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

-- 2. BOOKING STATUS HISTORY (Immutable lifecycle transition ledger)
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

CREATE INDEX IF NOT EXISTS idx_booking_status_history_booking
    ON public.booking_status_history(booking_id, created_at DESC);

-- 3. PAYOUTS & REFUNDS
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

-- 4. AGENCY REVIEWS
CREATE TABLE IF NOT EXISTS public.agency_reviews (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    booking_id UUID UNIQUE NOT NULL REFERENCES public.bookings(id) ON DELETE CASCADE,
    agency_id UUID NOT NULL REFERENCES public.agencies(id) ON DELETE CASCADE,
    rating INTEGER NOT NULL CHECK (rating >= 1 AND rating <= 5),
    comment TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agency_reviews_agency ON public.agency_reviews(agency_id);

-- 5. BOOKING COMPLAINTS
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

-- 6. BOOKING RECEIPT SUBMISSIONS (Atomic, ownership-bound receipt submission ledger from 0021)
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
