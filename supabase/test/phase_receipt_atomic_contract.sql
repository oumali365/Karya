-- Contract checks for the atomic receipt-submission security boundary.
DO $$
DECLARE
    v_proc RECORD;
    v_table_rls BOOLEAN;
    v_legacy RECORD;
BEGIN
    SELECT p.oid, p.prosecdef, p.proconfig, p.proacl, p.proowner
      INTO v_proc
      FROM pg_catalog.pg_proc AS p
      JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
     WHERE p.oid = pg_catalog.to_regprocedure(
         'public.submit_payment_receipt_atomic(uuid, text, text, uuid, text, text, text, text, text, text)'
     );

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Atomic receipt RPC signature is missing';
    END IF;
    IF NOT v_proc.prosecdef THEN
        RAISE EXCEPTION 'Atomic receipt RPC must be SECURITY DEFINER';
    END IF;
    IF NOT ('search_path=pg_catalog, public' = ANY(v_proc.proconfig)) THEN
        RAISE EXCEPTION 'Atomic receipt RPC search_path is not pinned safely: %', v_proc.proconfig;
    END IF;
    IF NOT ('lock_timeout=2s' = ANY(v_proc.proconfig))
       OR NOT ('statement_timeout=8s' = ANY(v_proc.proconfig)) THEN
        RAISE EXCEPTION 'Atomic receipt RPC timeout settings are missing: %', v_proc.proconfig;
    END IF;

    IF pg_catalog.has_function_privilege('anon', v_proc.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_proc.oid, 'EXECUTE')
       OR EXISTS (SELECT 1 FROM pg_catalog.aclexplode(coalesce(v_proc.proacl, pg_catalog.acldefault('f', v_proc.proowner))) AS acl WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE') THEN
        RAISE EXCEPTION 'Atomic receipt RPC must not be executable by PUBLIC/anon/authenticated';
    END IF;
    IF NOT pg_catalog.has_function_privilege('service_role', v_proc.oid, 'EXECUTE') THEN
        RAISE EXCEPTION 'service_role must be able to execute the atomic receipt RPC';
    END IF;

    SELECT c.relrowsecurity
      INTO v_table_rls
      FROM pg_catalog.pg_class AS c
      JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public'
       AND c.relname = 'booking_receipt_submissions';
    IF v_table_rls IS DISTINCT FROM true THEN
        RAISE EXCEPTION 'Receipt submissions table must have RLS enabled';
    END IF;

    IF pg_catalog.has_table_privilege('anon', 'public.booking_receipt_submissions', 'SELECT')
       OR pg_catalog.has_table_privilege('authenticated', 'public.booking_receipt_submissions', 'SELECT')
       OR pg_catalog.has_table_privilege('service_role', 'public.booking_receipt_submissions', 'SELECT') THEN
        RAISE EXCEPTION 'Receipt submissions table must not be directly readable by API roles';
    END IF;

    SELECT p.oid, p.proacl, p.proowner INTO v_legacy
      FROM pg_catalog.pg_proc AS p
      JOIN pg_catalog.pg_namespace AS n ON n.oid = p.pronamespace
     WHERE p.oid = pg_catalog.to_regprocedure(
         'public.submit_payment_receipt(uuid, text, uuid, text, text, text, text, text)'
     );

    IF FOUND AND (
       pg_catalog.has_function_privilege('anon', v_legacy.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('authenticated', v_legacy.oid, 'EXECUTE')
       OR pg_catalog.has_function_privilege('service_role', v_legacy.oid, 'EXECUTE')
       OR EXISTS (SELECT 1 FROM pg_catalog.aclexplode(coalesce(v_legacy.proacl, pg_catalog.acldefault('f', v_legacy.proowner))) AS acl WHERE acl.grantee = 0 AND acl.privilege_type = 'EXECUTE')
    ) THEN
        RAISE EXCEPTION 'Legacy receipt RPC remains executable';
    END IF;
END;
$$;
