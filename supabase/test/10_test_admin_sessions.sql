-- ============================================================================
-- Karya SQL Test Suite: 10_test_admin_sessions.sql
-- Migration 0012: persistent admin-session registration, revocation and cleanup.
-- Runs inside a transaction and leaves no data behind.
-- ============================================================================
BEGIN;

DO $$
DECLARE
    v_raw_one TEXT := 'karya-admin-session-raw-token-one';
    v_raw_two TEXT := 'karya-admin-session-raw-token-two';
    v_hash_one TEXT := encode(extensions.digest('karya-admin-session-raw-token-one', 'sha256'), 'hex');
    v_hash_two TEXT := encode(extensions.digest('karya-admin-session-raw-token-two', 'sha256'), 'hex');
    v_old_hash TEXT := repeat('c', 64);
    v_recent_hash TEXT := repeat('d', 64);
    v_live_hash TEXT := repeat('e', 64);
    v_fn REGPROCEDURE;
    v_search_path TEXT;
    v_count INTEGER;
    v_deleted INTEGER;
BEGIN
    -- T1: table and RPC permissions are restricted to service_role.
    ASSERT NOT has_table_privilege('public', 'public.admin_sessions', 'SELECT'),
        'PUBLIC must not read admin_sessions';
    ASSERT NOT has_table_privilege('anon', 'public.admin_sessions', 'SELECT'),
        'anon must not read admin_sessions';
    ASSERT NOT has_table_privilege('authenticated', 'public.admin_sessions', 'SELECT'),
        'authenticated must not read admin_sessions';
    ASSERT has_table_privilege('service_role', 'public.admin_sessions', 'SELECT'),
        'service_role must read admin_sessions';
    ASSERT has_table_privilege('service_role', 'public.admin_sessions', 'INSERT'),
        'service_role must insert admin_sessions';

    FOREACH v_fn IN ARRAY ARRAY[
        'public.register_admin_session(text,timestamptz,text)'::REGPROCEDURE,
        'public.revoke_admin_session(text,timestamptz)'::REGPROCEDURE,
        'public.cleanup_expired_admin_sessions(integer)'::REGPROCEDURE
    ] LOOP
        ASSERT NOT has_function_privilege('public', v_fn, 'EXECUTE'),
            format('PUBLIC must not execute %s', v_fn);
        ASSERT NOT has_function_privilege('anon', v_fn, 'EXECUTE'),
            format('anon must not execute %s', v_fn);
        ASSERT NOT has_function_privilege('authenticated', v_fn, 'EXECUTE'),
            format('authenticated must not execute %s', v_fn);
        ASSERT has_function_privilege('service_role', v_fn, 'EXECUTE'),
            format('service_role must execute %s', v_fn);

        SELECT cfg INTO v_search_path
        FROM pg_proc p
        CROSS JOIN LATERAL unnest(COALESCE(p.proconfig, ARRAY[]::TEXT[])) cfg
        WHERE p.oid = v_fn AND cfg LIKE 'search_path=%';

        ASSERT v_search_path = 'search_path=pg_catalog, public',
            format('%s must use the hardened search_path', v_fn);
    END LOOP;

    -- T2: register only a SHA-256 hash; never persist the raw token.
    EXECUTE 'SET LOCAL ROLE service_role';
    ASSERT public.register_admin_session(v_hash_one, NOW() + INTERVAL '8 hours', 'pin'),
        'registration of a valid PIN session must succeed';
    ASSERT public.register_admin_session(v_hash_two, NOW() + INTERVAL '8 hours', 'supabase'),
        'registration of a valid Supabase session must succeed';

    SELECT COUNT(*) INTO v_count
    FROM public.admin_sessions
    WHERE token_hash = v_hash_one
      AND token_hash <> v_raw_one
      AND auth_mode = 'pin'
      AND revoked_at IS NULL;
    ASSERT v_count = 1, 'only the token hash must be stored for the PIN session';

    SELECT COUNT(*) INTO v_count
    FROM public.admin_sessions
    WHERE token_hash = v_hash_two
      AND auth_mode = 'supabase'
      AND revoked_at IS NULL;
    ASSERT v_count = 1, 'Supabase session metadata must be preserved';

    -- T3: revoking one hash must not revoke a different session.
    ASSERT public.revoke_admin_session(v_hash_one, NOW() + INTERVAL '8 hours'),
        'revocation RPC must acknowledge a valid hash';

    SELECT COUNT(*) INTO v_count
    FROM public.admin_sessions
    WHERE token_hash = v_hash_one AND revoked_at IS NOT NULL;
    ASSERT v_count = 1, 'the targeted session must be revoked';

    SELECT COUNT(*) INTO v_count
    FROM public.admin_sessions
    WHERE token_hash = v_hash_two AND revoked_at IS NULL;
    ASSERT v_count = 1, 'revoking one session must not affect another session';

    -- T4: cleanup removes sessions expired for more than one day only.
    INSERT INTO public.admin_sessions (token_hash, auth_mode, expires_at)
    VALUES
        (v_old_hash, 'pin', NOW() - INTERVAL '2 days'),
        (v_recent_hash, 'pin', NOW() - INTERVAL '1 hour'),
        (v_live_hash, 'pin', NOW() + INTERVAL '1 hour');

    v_deleted := public.cleanup_expired_admin_sessions(500);
    ASSERT v_deleted = 1, 'cleanup must delete only the session expired for more than one day';

    SELECT COUNT(*) INTO v_count FROM public.admin_sessions WHERE token_hash = v_old_hash;
    ASSERT v_count = 0, 'old expired session must be removed';

    SELECT COUNT(*) INTO v_count FROM public.admin_sessions WHERE token_hash = v_recent_hash;
    ASSERT v_count = 1, 'recently expired session must be retained by the one-day grace period';

    SELECT COUNT(*) INTO v_count FROM public.admin_sessions WHERE token_hash = v_live_hash;
    ASSERT v_count = 1, 'active session must not be removed';

    EXECUTE 'RESET ROLE';
END $$;

ROLLBACK;
