-- ============================================================================
-- Karya Forward Migration 0012: Admin Session Tracking & Immediate Revocation
-- 1. Adds server-only public.admin_sessions table (hashed tokens only, RLS enabled).
-- 2. Adds service_role-only SECURITY DEFINER helpers (register_admin_session,
--    revoke_admin_session, cleanup_expired_admin_sessions) with canonical
--    SET search_path = pg_catalog, public and zero PUBLIC/anon/authenticated grants.
-- 3. Does NOT touch migrations 0001..0011 and does NOT insert any credentials.
-- ============================================================================
BEGIN;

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

ALTER TABLE public.admin_sessions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.admin_sessions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.admin_sessions TO service_role;

CREATE OR REPLACE FUNCTION public.register_admin_session(
    p_token_hash TEXT,
    p_expires_at TIMESTAMPTZ,
    p_auth_mode TEXT DEFAULT 'pin'
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_clean_hash TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_token_hash, '')));
    v_mode TEXT := CASE WHEN p_auth_mode = 'supabase' THEN 'supabase' ELSE 'pin' END;
BEGIN
    IF pg_catalog.char_length(v_clean_hash) <> 64 OR p_expires_at IS NULL THEN
        RETURN false;
    END IF;

    INSERT INTO public.admin_sessions (token_hash, auth_mode, expires_at)
    VALUES (v_clean_hash, v_mode, p_expires_at)
    ON CONFLICT (token_hash) DO NOTHING;

    IF pg_catalog.random() < 0.05 THEN
        DELETE FROM public.admin_sessions
        WHERE id IN (
            SELECT id
            FROM public.admin_sessions
            WHERE expires_at < pg_catalog.clock_timestamp() - INTERVAL '1 day'
            ORDER BY expires_at ASC
            LIMIT 25
            FOR UPDATE SKIP LOCKED
        );
    END IF;

    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.revoke_admin_session(
    p_token_hash TEXT,
    p_expires_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_clean_hash TEXT := pg_catalog.lower(pg_catalog.btrim(COALESCE(p_token_hash, '')));
    v_effective_expiry TIMESTAMPTZ := COALESCE(
        p_expires_at,
        pg_catalog.clock_timestamp() + INTERVAL '8 hours'
    );
BEGIN
    IF pg_catalog.char_length(v_clean_hash) <> 64 THEN
        RETURN false;
    END IF;

    INSERT INTO public.admin_sessions (token_hash, auth_mode, expires_at, revoked_at)
    VALUES (v_clean_hash, 'pin', v_effective_expiry, pg_catalog.clock_timestamp())
    ON CONFLICT (token_hash) DO UPDATE
    SET revoked_at = COALESCE(public.admin_sessions.revoked_at, pg_catalog.clock_timestamp());

    RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.cleanup_expired_admin_sessions(
    p_limit INTEGER DEFAULT 500
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_limit INTEGER := GREATEST(1, LEAST(5000, COALESCE(p_limit, 500)));
    v_deleted INTEGER := 0;
BEGIN
    WITH expired AS (
        SELECT id
        FROM public.admin_sessions
        WHERE expires_at < pg_catalog.clock_timestamp() - INTERVAL '1 day'
        ORDER BY expires_at ASC
        LIMIT v_limit
        FOR UPDATE SKIP LOCKED
    )
    DELETE FROM public.admin_sessions s
    USING expired e
    WHERE s.id = e.id;

    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    RETURN v_deleted;
END;
$$;

REVOKE ALL ON FUNCTION public.register_admin_session(TEXT, TIMESTAMPTZ, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_admin_session(TEXT, TIMESTAMPTZ, TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.revoke_admin_session(TEXT, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_admin_session(TEXT, TIMESTAMPTZ) TO service_role;

REVOKE ALL ON FUNCTION public.cleanup_expired_admin_sessions(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_admin_sessions(INTEGER) TO service_role;

COMMIT;
