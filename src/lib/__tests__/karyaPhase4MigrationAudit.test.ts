import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT_DIR = process.cwd();
const MIGRATIONS_DIR = path.join(ROOT_DIR, 'supabase/migrations');
const TESTS_DIR = path.join(ROOT_DIR, 'supabase/test');

describe('Phase 4 Step 1 — SQL Migrations 0001–0026 Audit & Lockdown Verification', () => {
  it('1. Keeps sequential 0001–0026 migrations with zero gaps, zero pg_temp, and balanced transactions on repaired files', () => {
    const files = fs
      .readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort();

    expect(files).toHaveLength(26);
    for (let i = 1; i <= 26; i++) {
      const prefix = String(i).padStart(4, '0') + '_';
      expect(files[i - 1]?.startsWith(prefix)).toBe(true);
    }

    for (const file of files) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
      // Never include pg_temp inside SET search_path statements
      expect(sql).not.toMatch(/SET\s+search_path\s*=[^\n;]*pg_temp/i);
    }

    for (const txFile of [
      '0020_enforce_payment_transfer_data.sql',
      '0021_atomic_payment_receipt_submission.sql',
      '0022_agency_logo_support.sql',
      '0023_booking_voucher_support.sql',
      '0024_handover_protocol_support.sql',
      '0025_fix_booking_voucher_agency_verified.sql',
      '0026_lockdown_customer_server_rpcs.sql',
    ]) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, txFile), 'utf8');
      expect(sql).toMatch(/^\s*BEGIN;/m);
      expect(sql).toMatch(/COMMIT;\s*$/m);
    }
  });

  it('2. Hardens 0020 and fixes 0024/0025 agency_verified and ownership pre-check contracts', () => {
    const m0020 = fs.readFileSync(
      path.join(MIGRATIONS_DIR, '0020_enforce_payment_transfer_data.sql'),
      'utf8',
    );
    expect(m0020).toContain('SET search_path = pg_catalog, public');
    expect(m0020).toContain('FROM PUBLIC, anon, authenticated;');
    expect(m0020).toContain('TO service_role;');
    expect(m0020).not.toMatch(/TO\s+anon\b/i);

    for (const voucherMigration of [
      '0024_handover_protocol_support.sql',
      '0025_fix_booking_voucher_agency_verified.sql',
    ]) {
      const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, voucherMigration), 'utf8');
      expect(sql).not.toContain('a.is_verified AS agency_verified');
      expect(sql).toContain("(a.verification_status = 'verified') AS agency_verified");
      expect(sql).toContain("IF v_clean_hash = '' AND LENGTH(v_clean_phone) < 8 THEN");
      expect(sql).toContain('STABLE');
    }
  });

  it('3. Migration 0026 drops legacy submit_payment_receipt overloads and locks 7 customer RPCs to service_role only', () => {
    const m0026 = fs.readFileSync(
      path.join(MIGRATIONS_DIR, '0026_lockdown_customer_server_rpcs.sql'),
      'utf8',
    );

    expect(m0026).toContain(
      'DROP FUNCTION IF EXISTS public.submit_payment_receipt(UUID, TEXT, UUID, TEXT, TEXT);',
    );
    expect(m0026).toContain(
      'DROP FUNCTION IF EXISTS public.submit_payment_receipt(UUID, TEXT, UUID, TEXT, TEXT, TEXT, TEXT, TEXT);',
    );

    const lockedCustomerRpcs = [
      'public.create_booking',
      'public.cancel_pending_booking',
      'public.get_customer_booking_by_phone',
      'public.get_customer_bookings_by_token',
      'public.request_full_refund',
      'public.submit_booking_review',
      'public.submit_booking_complaint',
    ];
    for (const fn of lockedCustomerRpcs) {
      expect(m0026).toContain(`REVOKE ALL ON FUNCTION ${fn}`);
      expect(m0026).toContain(`GRANT EXECUTE ON FUNCTION ${fn}`);
    }
    expect(m0026).toContain('TO service_role;');
    expect(m0026).toContain('GRANT EXECUTE ON FUNCTION public.get_platform_settings() TO anon, authenticated, service_role;');
    expect(m0026).toContain('GRANT EXECUTE ON FUNCTION public.get_nearby_cars(');
  });

  it('4. Repairs SQL integration tests 05, 06, 12, and 15 to match schema & 0026 lockdown', () => {
    const sql05 = fs.readFileSync(
      path.join(TESTS_DIR, '05_test_platform_invariants_and_rpcs.sql'),
      'utf8',
    );
    expect(sql05).toContain("to_regprocedure('public.submit_payment_receipt(uuid,text,uuid,text,text)') IS NULL");
    expect(sql05).toContain("NOT has_function_privilege('anon', 'public.create_booking(");
    expect(sql05).toContain("has_function_privilege('service_role', 'public.create_booking(");

    const sql06 = fs.readFileSync(
      path.join(TESTS_DIR, '06_test_permissions_and_rls_audit.sql'),
      'utf8',
    );
    expect(sql06).toContain('T6.0 Expected insufficient_privilege for anon create_booking');
    expect(sql06).toContain("EXECUTE 'SET LOCAL ROLE service_role';");

    const sql12 = fs.readFileSync(
      path.join(TESTS_DIR, '12_test_transfer_data_required.sql'),
      'utf8',
    );
    expect(sql12).toContain("to_regprocedure('public.submit_payment_receipt(uuid,text,uuid,text,text,text,text,text)') IS NULL");
    expect(sql12).toContain('public.submit_payment_receipt_atomic(');

    const sql15 = fs.readFileSync(
      path.join(TESTS_DIR, '15_test_handover_protocol_support.sql'),
      'utf8',
    );
    expect(sql15).not.toContain('start_date');
    expect(sql15).not.toContain('end_date');
    expect(sql15).not.toContain('rental_amount');
    expect(sql15).toContain('catalog_id');
    expect(sql15).toContain('primary_image_url');
    expect(sql15).toContain('customer_cin');
    expect(sql15).toContain('agency_verified');
  });
});
