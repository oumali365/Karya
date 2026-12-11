-- ============================================================================
-- Karya Migration 0011 (SEC-001 RECONCILED): Distributed Rate Limiting (Atomic RPC)
-- 1. Safely creates or reconciles public.rate_limit_buckets without dropping rows,
--    reconciling updated_at default, CHECK constraints, expiry index, RLS, and grants.
-- 2. Implements atomic row-locked check_rate_limit() with exponential cooldown
--    up to 30 minutes (1,800,000 ms), SET search_path = pg_catalog, public,
--    explicit pg_catalog qualification for built-in functions, and automatic
--    window expiration + bounded opportunistic cleanup.
-- 3. Implements reset_rate_limit() and cleanup_expired_rate_limits().
-- 4. Restricts table and all RPCs strictly to service_role (zero-trust 0010).
-- ============================================================================
BEGIN;

-- Revoke CREATE on schema public from PUBLIC, anon, authenticated to prevent
-- insecure schema object creation under search_path resolution.
REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated;

-- 1. RATE LIMIT BUCKETS TABLE (Server/service_role only, safe for pre-existing tables)
CREATE TABLE IF NOT EXISTS public.rate_limit_buckets (
    rate_key TEXT PRIMARY KEY,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    reset_at TIMESTAMPTZ NOT NULL,
    blocked_until TIMESTAMPTZ NOT NULL DEFAULT '-infinity'::TIMESTAMPTZ,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.clock_timestamp(),
    CONSTRAINT rate_limit_buckets_attempt_count_check CHECK (attempt_count >= 0),
    CONSTRAINT rate_limit_buckets_key_length_check CHECK (pg_catalog.char_length(rate_key) BETWEEN 1 AND 256)
);

-- Reconcile updated_at default if table pre-existed with a different default
ALTER TABLE public.rate_limit_buckets
    ALTER COLUMN updated_at SET DEFAULT pg_catalog.clock_timestamp();

-- Reconcile expected CHECK constraints via catalog inspection (never by name alone)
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

    -- A.1: Reconcile attempt_count >= 0 (rate_limit_buckets_attempt_count_check)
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
        -- Preflight row check: fail safely with remediation guidance without altering/deleting rows
        SELECT COUNT(*) INTO v_bad_rows
        FROM public.rate_limit_buckets
        WHERE attempt_count IS NULL OR attempt_count < 0;

        IF v_bad_rows > 0 THEN
            RAISE EXCEPTION
                'Cannot reconcile rate_limit_buckets_attempt_count_check: % existing row(s) violate (attempt_count >= 0). Preflight remediation required before applying migration 0011: inspect and fix or archive invalid rows manually; migration rolled back with all rows preserved.',
                v_bad_rows;
        END IF;

        -- Check for an equivalent CHECK constraint that is NOT VALID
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
            -- Explicitly replace canonical-name CHECK constraint if misdefined; never drop unrelated constraints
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

    -- Whenever an equivalent valid CHECK exists (including under another name), ensure the canonical
    -- name is not occupied by a non-CHECK constraint and remove only a misdefined CHECK at that name
    SELECT con.conname, con.contype, pg_catalog.pg_get_constraintdef(con.oid)
    INTO v_canonical_conname, v_canonical_contype, v_canonical_condef
    FROM pg_catalog.pg_constraint con
    WHERE con.conrelid = v_table_oid
      AND con.conname = 'rate_limit_buckets_attempt_count_check'
      AND NOT COALESCE(
          (
              con.contype = 'c'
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
                  )
          ),
          FALSE
      );

    IF v_canonical_conname IS NOT NULL THEN
        IF v_canonical_contype IS DISTINCT FROM 'c' THEN
            RAISE EXCEPTION
                'Canonical constraint name rate_limit_buckets_attempt_count_check exists with non-CHECK type (%): %',
                v_canonical_contype, v_canonical_condef;
        END IF;

        ALTER TABLE public.rate_limit_buckets
            DROP CONSTRAINT rate_limit_buckets_attempt_count_check;
    END IF;

    -- A.2: Reconcile char_length(rate_key) BETWEEN 1 AND 256 (rate_limit_buckets_key_length_check)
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
        -- Preflight row check: fail safely with remediation guidance without altering/deleting rows
        SELECT COUNT(*) INTO v_bad_rows
        FROM public.rate_limit_buckets
        WHERE rate_key IS NULL
           OR pg_catalog.char_length(rate_key) < 1
           OR pg_catalog.char_length(rate_key) > 256;

        IF v_bad_rows > 0 THEN
            RAISE EXCEPTION
                'Cannot reconcile rate_limit_buckets_key_length_check: % existing row(s) violate (pg_catalog.char_length(rate_key) BETWEEN 1 AND 256). Preflight remediation required before applying migration 0011: inspect and fix or archive invalid rows manually; migration rolled back with all rows preserved.',
                v_bad_rows;
        END IF;

        -- Check for an equivalent CHECK constraint that is NOT VALID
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
            -- Explicitly replace canonical-name CHECK constraint if misdefined; never drop unrelated constraints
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

    -- Whenever an equivalent valid CHECK exists (including under another name), ensure the canonical
    -- name is not occupied by a non-CHECK constraint and remove only a misdefined CHECK at that name
    SELECT con.conname, con.contype, pg_catalog.pg_get_constraintdef(con.oid)
    INTO v_canonical_conname, v_canonical_contype, v_canonical_condef
    FROM pg_catalog.pg_constraint con
    WHERE con.conrelid = v_table_oid
      AND con.conname = 'rate_limit_buckets_key_length_check'
      AND NOT COALESCE(
          (
              con.contype = 'c'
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
                  )
          ),
          FALSE
      );

    IF v_canonical_conname IS NOT NULL THEN
        IF v_canonical_contype IS DISTINCT FROM 'c' THEN
            RAISE EXCEPTION
                'Canonical constraint name rate_limit_buckets_key_length_check exists with non-CHECK type (%): %',
                v_canonical_contype, v_canonical_condef;
        END IF;

        ALTER TABLE public.rate_limit_buckets
            DROP CONSTRAINT rate_limit_buckets_key_length_check;
    END IF;
END $$;

-- Reconcile expiry B-tree index strictly via catalog metadata (never by name alone)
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

    -- Accept an existing index only when access method, ordered keys, ASC NULLS LAST,
    -- validity, readiness, liveness, non-uniqueness, predicate, expressions, and attribute counts match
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

    -- Always inspect public.idx_rate_limit_buckets_expiry so an equivalent index under another name
    -- never silently conceals an invalid or non-equivalent object at the canonical name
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

    -- Only drop/replace public.idx_rate_limit_buckets_expiry if it is a non-unique index on rate_limit_buckets
    -- with zero owning constraints and zero pg_depend dependents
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
                RAISE NOTICE
                    'Dropped invalid or non-equivalent index public.idx_rate_limit_buckets_expiry; retaining equivalent valid index public.% (oid=%).',
                    v_equiv_idx_name, v_equiv_idx_oid;
                RETURN;
            END IF;

            CREATE INDEX idx_rate_limit_buckets_expiry
                ON public.rate_limit_buckets USING btree (reset_at ASC NULLS LAST, blocked_until ASC NULLS LAST);
            RETURN;
        END IF;
    END IF;

    -- Cannot prove public.idx_rate_limit_buckets_expiry is safe to drop; preserve it and capture exact reason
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
        RAISE NOTICE
            'Preserving invalid or non-equivalent public.idx_rate_limit_buckets_expiry (reason: %; valid=%, ready=%, live=%); equivalent valid index public.% (oid=%) remains active.',
            v_preserve_reason,
            COALESCE(v_named_indisvalid::TEXT, 'N/A'),
            COALESCE(v_named_indisready::TEXT, 'N/A'),
            COALESCE(v_named_indislive::TEXT, 'N/A'),
            v_equiv_idx_name,
            v_equiv_idx_oid;
        RETURN;
    END IF;

    -- Safe replacement strategy when same-named object cannot be dropped safely and no equivalent index exists yet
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

    RAISE NOTICE
        'Preserved invalid or non-equivalent public.idx_rate_limit_buckets_expiry (%); created safe replacement index public.idx_rate_limit_buckets_expiry_v2.',
        v_preserve_reason;
END $$;

ALTER TABLE public.rate_limit_buckets ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.rate_limit_buckets FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.rate_limit_buckets TO service_role;

-- 2. ATOMIC RATE LIMIT CHECK & INCREMENT RPC
-- Uses INSERT ... ON CONFLICT DO NOTHING + SELECT ... FOR UPDATE loop so
-- concurrent requests on a cold or expired key serialize safely at row level.
CREATE OR REPLACE FUNCTION public.check_rate_limit(
    p_key TEXT,
    p_max_attempts INTEGER DEFAULT 8,
    p_window_ms INTEGER DEFAULT 900000
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_clean_key TEXT := NULLIF(pg_catalog.lower(pg_catalog.btrim(COALESCE(p_key, ''))), '');
    v_max_attempts INTEGER := GREATEST(1, LEAST(1000, COALESCE(p_max_attempts, 8)));
    v_window_ms INTEGER := GREATEST(1000, LEAST(86400000, COALESCE(p_window_ms, 900000)));
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
    v_window INTERVAL := pg_catalog.make_interval(secs => (v_window_ms::DOUBLE PRECISION / 1000.0));
    v_bucket public.rate_limit_buckets%ROWTYPE;
    v_next_count INTEGER;
    v_excess INTEGER;
    v_cooldown_ms INTEGER;
    v_blocked_until TIMESTAMPTZ;
    v_retry_after_sec INTEGER;
BEGIN
    IF v_clean_key IS NULL OR pg_catalog.char_length(v_clean_key) > 256 THEN
        RAISE EXCEPTION 'Invalid rate limit key';
    END IF;

    -- Bounded opportunistic cleanup (~5% of calls) without lock contention
    IF pg_catalog.random() < 0.05 THEN
        DELETE FROM public.rate_limit_buckets
        WHERE rate_key IN (
            SELECT b.rate_key
            FROM public.rate_limit_buckets b
            WHERE b.reset_at < v_now - INTERVAL '1 hour'
              AND b.blocked_until < v_now
            LIMIT 25
            FOR UPDATE SKIP LOCKED
        );
    END IF;

    LOOP
        INSERT INTO public.rate_limit_buckets (
            rate_key, attempt_count, reset_at, blocked_until, updated_at
        )
        VALUES (
            v_clean_key, 0, v_now + v_window, '-infinity'::TIMESTAMPTZ, v_now
        )
        ON CONFLICT (rate_key) DO NOTHING;

        SELECT * INTO v_bucket
        FROM public.rate_limit_buckets
        WHERE rate_key = v_clean_key
        FOR UPDATE;

        EXIT WHEN FOUND;
    END LOOP;

    -- 1. Enforce active cooldown block before window reset
    IF v_bucket.blocked_until > v_now THEN
        v_retry_after_sec := GREATEST(
            1,
            pg_catalog.ceil(pg_catalog.date_part('epoch', v_bucket.blocked_until - v_now))::INTEGER
        );
        RETURN pg_catalog.jsonb_build_object(
            'allowed', false,
            'retry_after_sec', v_retry_after_sec,
            'remaining', 0
        );
    END IF;

    -- 2. Start fresh window if previous window expired
    IF v_bucket.reset_at <= v_now THEN
        UPDATE public.rate_limit_buckets
        SET
            attempt_count = 1,
            reset_at = v_now + v_window,
            blocked_until = '-infinity'::TIMESTAMPTZ,
            updated_at = v_now
        WHERE rate_key = v_clean_key;

        RETURN pg_catalog.jsonb_build_object(
            'allowed', true,
            'retry_after_sec', 0,
            'remaining', GREATEST(0, v_max_attempts - 1)
        );
    END IF;

    -- 3. Increment within active window
    v_next_count := v_bucket.attempt_count + 1;

    IF v_next_count > v_max_attempts THEN
        v_excess := v_next_count - v_max_attempts;
        v_cooldown_ms := LEAST(
            1800000,
            (30000 * pg_catalog.power(2, LEAST(6, v_excess - 1)))::INTEGER
        );
        v_blocked_until := v_now + pg_catalog.make_interval(secs => (v_cooldown_ms::DOUBLE PRECISION / 1000.0));

        UPDATE public.rate_limit_buckets
        SET
            attempt_count = v_next_count,
            blocked_until = v_blocked_until,
            updated_at = v_now
        WHERE rate_key = v_clean_key;

        RETURN pg_catalog.jsonb_build_object(
            'allowed', false,
            'retry_after_sec', GREATEST(1, pg_catalog.ceil(v_cooldown_ms::DOUBLE PRECISION / 1000.0)::INTEGER),
            'remaining', 0
        );
    END IF;

    UPDATE public.rate_limit_buckets
    SET
        attempt_count = v_next_count,
        updated_at = v_now
    WHERE rate_key = v_clean_key;

    RETURN pg_catalog.jsonb_build_object(
        'allowed', true,
        'retry_after_sec', 0,
        'remaining', GREATEST(0, v_max_attempts - v_next_count)
    );
END;
$$;

-- 3. RATE LIMIT RESET RPC (Cleared upon valid authentication)
CREATE OR REPLACE FUNCTION public.reset_rate_limit(p_key TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_clean_key TEXT := NULLIF(pg_catalog.lower(pg_catalog.btrim(COALESCE(p_key, ''))), '');
BEGIN
    IF v_clean_key IS NULL OR pg_catalog.char_length(v_clean_key) > 256 THEN
        RETURN false;
    END IF;

    DELETE FROM public.rate_limit_buckets
    WHERE rate_key = v_clean_key;

    RETURN FOUND;
END;
$$;

-- 4. EXPLICIT CLEANUP RPC (Optional manual/scheduled maintenance)
CREATE OR REPLACE FUNCTION public.cleanup_expired_rate_limits(p_limit INTEGER DEFAULT 500)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
    v_deleted INTEGER := 0;
    v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
BEGIN
    WITH doomed AS (
        SELECT rate_key
        FROM public.rate_limit_buckets
        WHERE reset_at < v_now - INTERVAL '1 hour'
          AND blocked_until < v_now
        ORDER BY reset_at ASC
        LIMIT GREATEST(1, LEAST(5000, COALESCE(p_limit, 500)))
        FOR UPDATE SKIP LOCKED
    )
    DELETE FROM public.rate_limit_buckets b
    USING doomed d
    WHERE b.rate_key = d.rate_key;

    GET DIAGNOSTICS v_deleted = ROW_COUNT;
    RETURN v_deleted;
END;
$$;

-- 5. ZERO-TRUST PERMISSIONS (Strictly service_role only)
REVOKE ALL ON FUNCTION public.check_rate_limit(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_rate_limit(TEXT, INTEGER, INTEGER) TO service_role;

REVOKE ALL ON FUNCTION public.reset_rate_limit(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reset_rate_limit(TEXT) TO service_role;

REVOKE ALL ON FUNCTION public.cleanup_expired_rate_limits(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleanup_expired_rate_limits(INTEGER) TO service_role;

COMMIT;
