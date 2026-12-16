import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT_DIR = process.cwd();
const MIGRATIONS_DIR = path.join(ROOT_DIR, 'supabase/migrations');
const TESTS_DIR = path.join(ROOT_DIR, 'supabase/test');

describe('Phase 4 Step 1 — Squashed SQL Migrations 0001–0008 Audit & Lockdown Verification', () => {
  it('1. Keeps sequential 0001–0008 squashed core migrations with zero gaps, zero pg_temp, and balanced transactions', () => {
    const files = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    expect(files).toHaveLength(8);
    for (let i = 1; i <= 8; i++) {
      const prefix = String(i).padStart(4, '0') + '_';
      expect(files[i - 1]?.startsWith(prefix)).toBe(true);
    }

    for (const file of files) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      // Never include pg_temp inside SET search_path statements
      expect(sql).not.toMatch(/SET\s+search_path\s*=[^\n;]*pg_temp/i);
      expect(sql).toMatch(/^\s*BEGIN;/m);
      expect(sql).toMatch(/COMMIT;\s*$/m);
    }
  });

  it('2. Preserves hardened submit_payment_receipt_atomic and voucher agency_verified / ownership pre-check contracts in 0004 & 0008', () => {
    const m0004 = fs.readFileSync(
      path.join(MIGRATIONS_DIR, '0004_public_and_customer_rpcs.sql'),
      'utf8',
    );
    const m0008 = fs.readFileSync(
      path.join(MIGRATIONS_DIR, '0008_permissions_and_security_lockdown.sql'),
      'utf8',
    );

    expect(m0004).toContain('CREATE OR REPLACE FUNCTION public.submit_payment_receipt_atomic(');
    expect(m0004).toContain('SET search_path = pg_catalog, public');
    expect(m0008).toContain(
      'REVOKE ALL ON FUNCTION public.submit_payment_receipt_atomic(UUID, TEXT, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;',
    );
    expect(m0008).toContain(
      'GRANT EXECUTE ON FUNCTION public.submit_payment_receipt_atomic(UUID, TEXT, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;',
    );
    expect(m0004).not.toMatch(/TO\s+anon\b/i);

    expect(m0004).not.toContain('a.is_verified AS agency_verified');
    expect(m0004).toContain("(a.verification_status = 'verified') AS agency_verified");
    expect(m0004).toContain("IF v_clean_hash = '' AND LENGTH(v_clean_phone) < 8 THEN");
    expect(m0004).toContain('STABLE');
  });

  it('3. Omits legacy submit_payment_receipt overloads across all migrations and locks customer/voucher RPCs to service_role in 0008', () => {
    const files = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    for (const file of files) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      expect(sql).not.toMatch(/CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.submit_payment_receipt\s*\(/i);
    }

    const m0008 = fs.readFileSync(
      path.join(MIGRATIONS_DIR, '0008_permissions_and_security_lockdown.sql'),
      'utf8',
    );

    const lockedCustomerRpcs = [
      'public.create_booking',
      'public.cancel_pending_booking',
      'public.get_customer_booking_by_phone',
      'public.get_customer_bookings_by_token',
      'public.request_full_refund',
      'public.submit_booking_review',
      'public.submit_booking_complaint',
      'public.get_booking_voucher_for_customer_v1',
    ];
    for (const fn of lockedCustomerRpcs) {
      expect(m0008).toContain(`REVOKE ALL ON FUNCTION ${fn}`);
      expect(m0008).toContain(`GRANT EXECUTE ON FUNCTION ${fn}`);
    }
    expect(m0008).toContain('TO service_role;');
    expect(m0008).toContain(
      'GRANT EXECUTE ON FUNCTION public.get_platform_settings() TO anon, authenticated, service_role;',
    );
    expect(m0008).toContain(
      'GRANT EXECUTE ON FUNCTION public.get_nearby_cars(TEXT, DOUBLE PRECISION, DOUBLE PRECISION, DOUBLE PRECISION, TIMESTAMPTZ, INTEGER) TO anon, authenticated, service_role;',
    );
  });

  it('4. Keeps sequential 01–06 squashed SQL test suites + concurrency runner aligned with 0001–0008 contracts', () => {
    const testEntries = fs.readdirSync(TESTS_DIR).sort();
    const sqlFiles = testEntries.filter((f) => f.endsWith('.sql'));
    expect(sqlFiles).toHaveLength(6);
    expect(testEntries).toContain('run_receipt_concurrency.sh');

    for (let i = 1; i <= 6; i++) {
      const prefix = String(i).padStart(2, '0') + '_test_';
      const file = sqlFiles[i - 1];
      expect(file?.startsWith(prefix)).toBe(true);
      const sql = fs.readFileSync(path.join(TESTS_DIR, file!), 'utf8');
      expect(sql).toMatch(/^\s*BEGIN;/m);
      expect(sql).toMatch(/ROLLBACK;\s*$/m);
      expect(sql).toContain('ASSERT');
    }

    const sql04 = fs.readFileSync(
      path.join(TESTS_DIR, '04_test_platform_catalog_and_invariants.sql'),
      'utf8',
    );
    expect(sql04).toContain("to_regprocedure('public.submit_payment_receipt(uuid,text,uuid,text,text)') IS NULL");
    expect(sql04).toContain("NOT has_function_privilege('anon', 'public.create_booking(");
    expect(sql04).toContain("has_function_privilege('service_role', 'public.create_booking(");

    const sql03 = fs.readFileSync(
      path.join(TESTS_DIR, '03_test_security_rls_and_permissions.sql'),
      'utf8',
    );
    expect(sql03).toContain('T6.0 Expected insufficient_privilege for anon create_booking');
    expect(sql03).toContain("EXECUTE 'SET LOCAL ROLE service_role';");

    const sql02 = fs.readFileSync(
      path.join(TESTS_DIR, '02_test_financial_and_deposit_hardening.sql'),
      'utf8',
    );
    expect(sql02).toContain("to_regprocedure('public.submit_payment_receipt(uuid,text,uuid,text,text,text,text,text)') IS NULL");
    expect(sql02).toContain('public.submit_payment_receipt_atomic(');

    const sql06 = fs.readFileSync(
      path.join(TESTS_DIR, '06_test_voucher_and_handover_protocol.sql'),
      'utf8',
    );
    expect(sql06).not.toContain('start_date');
    expect(sql06).not.toContain('end_date');
    expect(sql06).not.toContain('rental_amount');
    expect(sql06).toContain('catalog_id');
    expect(sql06).toContain('primary_image_url');
    expect(sql06).toContain('customer_cin');
    expect(sql06).toContain('agency_verified');
  });
});
