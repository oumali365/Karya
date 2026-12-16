import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AGENCY_DEPOSIT_TIPS,
  AGENCY_DEPOSIT_TIP_PRIMARY,
  AGENCY_DEPOSIT_TIP_SECONDARY,
  BOOKING_TRANSITIONS,
  DEFAULT_PLATFORM_SETTINGS,
  canAgencyViewCustomerPii,
  canCustomerReviewBooking,
  checkLicenseSeniority,
  computeAgencyTrustScore,
  computeCarSearchScore,
  computePriceBenchmark,
  getAvailableDepositTiers,
  getBookingStatusLabelAr,
  getDepositTierInfo,
  mergePlatformSettings,
  sanitizeAgencyBookingPii,
  validateBookingTransition,
  validateDepositAmount,
} from '../bookingPolicy';
import { filterCarOffers, groupCarsByAgency } from '../agencyGrouping';
import { normalizeRateLimitKey } from '../../server/security';
import type { AgencyBookingRecord, CarOffer } from '../../types/karya';

function makeCar(overrides: Partial<CarOffer> = {}): CarOffer {
  return {
    id: 'car-1',
    agency_id: 'ag-1',
    agency_name: 'وكالة الأطلس',
    agency_verified: true,
    agency_trusted_badge: false,
    agency_trust_score: 82,
    agency_boost_priority: 0,
    agency_restriction_level: 'none',
    agency_rating: 4.6,
    agency_rating_count: 12,
    city: 'Casablanca',
    brand: 'Dacia',
    model: 'Logan',
    model_year: 2025,
    transmission: 'manual',
    fuel_type: 'diesel',
    seats: 5,
    daily_price: 250,
    deposit_amount: 0,
    status: 'available',
    primary_image_url: '/car.jpg',
    gallery_images: ['/car.jpg'],
    distance_km: 2.5,
    is_booked: false,
    ...overrides,
  };
}

function makeBooking(overrides: Partial<AgencyBookingRecord> = {}): AgencyBookingRecord {
  return {
    id: 'bk-1',
    booking_code: 'KRY-1001',
    agency_id: 'ag-1',
    agency_car_id: 'car-1',
    customer_name: 'سعيد العلمي',
    customer_cin: 'AB123456',
    customer_phone: '0661001122',
    customer_license_number: '14/99881',
    customer_license_issue_date: '2020-05-01',
    pickup_location: 'مطار محمد الخامس',
    delivery_at: '2026-12-01T10:00:00Z',
    days: 4,
    daily_price: 250,
    total_amount: 1000,
    commission_amount: 100,
    agency_payout_amount: 900,
    deposit_amount: 0,
    status: 'payment_verified',
    created_at: '2026-11-20T09:00:00Z',
    ...overrides,
  };
}

describe('Financial Guarantee (الضمانة المالية) Policy', () => {
  it('provides common suggested presets while allowing custom amounts', () => {
    const tiers = getAvailableDepositTiers(DEFAULT_PLATFORM_SETTINGS);
    expect(tiers.map((t) => t.amount)).toEqual([0, 1000, 2000, 3000]);
    expect(getDepositTierInfo(0).titleAr).toBe('الكراء بدون ضمانة مالية');
    expect(getDepositTierInfo(0).isZeroDeposit).toBe(true);
    expect(getDepositTierInfo(1000).titleAr).toBe('ضمانة مالية منخفضة');
    expect(getDepositTierInfo(1000).isZeroDeposit).toBe(false);
    expect(getDepositTierInfo(2000).titleAr).toBe('ضمانة مالية متوسطة');
    expect(getDepositTierInfo(3000).titleAr).toBe('ضمانة مالية مرتفعة');
  });

  it('rejects negative and >3000 DH amounts while accepting arbitrary values in range', () => {
    expect(validateDepositAmount(-100).valid).toBe(false);
    expect(validateDepositAmount(1500).valid).toBe(true);
    expect(validateDepositAmount(1500.5).valid).toBe(true);
    expect(validateDepositAmount(3500).valid).toBe(false);
    expect(validateDepositAmount(NaN).valid).toBe(false);

    expect(validateDepositAmount(0).valid).toBe(true);
    expect(validateDepositAmount(1000).valid).toBe(true);
    expect(validateDepositAmount(2000).valid).toBe(true);
    expect(validateDepositAmount(3000).valid).toBe(true);
  });

  it('keeps zero-deposit available and respects the configured maximum', () => {
    const strictSettings = mergePlatformSettings({
      allow_zero_deposit: false,
      max_deposit_amount: 2000,
      deposit_options: [0, 1000, 2000, 3000],
    });
    expect(strictSettings.deposit_options).toEqual([0, 1000, 2000]);
    expect(getAvailableDepositTiers(strictSettings).map((t) => t.amount)).toEqual([0, 1000, 2000]);
    expect(validateDepositAmount(0, strictSettings).valid).toBe(true);
    expect(validateDepositAmount(1500, strictSettings).valid).toBe(true);
    expect(validateDepositAmount(3000, strictSettings).valid).toBe(false);
    expect(validateDepositAmount(2000, strictSettings).valid).toBe(true);
  });

  it('keeps guarantee cheques disabled by default policy', () => {
    expect(DEFAULT_PLATFORM_SETTINGS.allow_check_guarantee).toBe(false);
    expect(DEFAULT_PLATFORM_SETTINGS.cheque_policy_note).toContain('شيك الضمان');
  });
});

describe('Driver License Seniority Rule (2 years / 24 months default)', () => {
  const refDate = new Date(Date.UTC(2026, 10, 22)); // 2026-11-22

  it('rejects licenses issued less than 2 full years ago', () => {
    const oneDayShort = checkLicenseSeniority('2024-11-23', 2, refDate);
    expect(oneDayShort?.valid).toBe(false);
    expect(oneDayShort?.yearsCompleted).toBe(1);
    expect(oneDayShort?.message).toContain('سنتين');

    const oneYearOld = checkLicenseSeniority('2025-06-15', 2, refDate);
    expect(oneYearOld?.valid).toBe(false);
  });

  it('accepts licenses issued exactly 2 years ago or earlier', () => {
    const exactAnniversary = checkLicenseSeniority('2024-11-22', 2, refDate);
    expect(exactAnniversary?.valid).toBe(true);
    expect(exactAnniversary?.yearsCompleted).toBe(2);

    const fiveYearsOld = checkLicenseSeniority('2021-01-10', 2, refDate);
    expect(fiveYearsOld?.valid).toBe(true);
    expect(fiveYearsOld?.yearsCompleted).toBe(5);
  });

  it('handles Feb 29 leap-year dates safely in non-leap target years', () => {
    const nonLeapRef = new Date(Date.UTC(2026, 1, 28)); // 2026-02-28
    const feb29License = checkLicenseSeniority('2024-02-29', 2, nonLeapRef);
    expect(feb29License?.valid).toBe(true);
  });

  it('rejects future dates and invalid calendar dates', () => {
    expect(checkLicenseSeniority('2027-01-01', 2, refDate)?.valid).toBe(false);
    expect(checkLicenseSeniority('2024-02-31', 2, refDate)?.valid).toBe(false);
    expect(checkLicenseSeniority('', 2, refDate)).toBeNull();
  });
});

describe('Booking Lifecycle State Machine & Role Authorization', () => {
  it('defines transitions for all 14 booking statuses with Arabic labels', () => {
    const allStatuses = Object.keys(BOOKING_TRANSITIONS) as Array<keyof typeof BOOKING_TRANSITIONS>;
    expect(allStatuses).toHaveLength(14);
    for (const st of allStatuses) {
      expect(getBookingStatusLabelAr(st).length).toBeGreaterThan(2);
    }
  });

  it('enforces valid lifecycle order and actor roles', () => {
    // Customer uploads receipt
    expect(validateBookingTransition('pending_payment', 'payment_uploaded', 'customer').valid).toBe(true);
    // Customer cannot verify own payment or confirm booking
    expect(validateBookingTransition('payment_uploaded', 'payment_verified', 'customer').valid).toBe(false);
    expect(validateBookingTransition('payment_verified', 'car_delivered', 'customer').valid).toBe(false);

    // Admin verifies payment and can reassign rejected booking back to payment_verified
    expect(validateBookingTransition('payment_uploaded', 'payment_verified', 'admin').valid).toBe(true);
    expect(validateBookingTransition('rejected', 'payment_verified', 'admin').valid).toBe(true);
    expect(validateBookingTransition('rejected', 'payment_verified', 'agency').valid).toBe(false);

    // Agency progresses confirmed -> ready_for_pickup -> car_delivered -> rental_in_progress -> returned
    expect(validateBookingTransition('payment_verified', 'confirmed', 'agency').valid).toBe(true);
    expect(validateBookingTransition('confirmed', 'ready_for_pickup', 'agency').valid).toBe(true);
    expect(validateBookingTransition('ready_for_pickup', 'car_delivered', 'agency').valid).toBe(true);
    expect(validateBookingTransition('car_delivered', 'rental_in_progress', 'agency').valid).toBe(true);
    expect(validateBookingTransition('rental_in_progress', 'returned', 'agency').valid).toBe(true);

    // Agency cannot mark unverified pending_payment as delivered
    expect(validateBookingTransition('pending_payment', 'car_delivered', 'agency').valid).toBe(false);
    // Terminal states cannot reopen to delivered
    expect(validateBookingTransition('cancelled', 'car_delivered', 'admin').valid).toBe(false);
    expect(validateBookingTransition('refunded', 'confirmed', 'admin').valid).toBe(false);
  });

  it('allows customer reviews strictly after return/completion and only once', () => {
    expect(canCustomerReviewBooking('payment_verified', false)).toBe(false);
    expect(canCustomerReviewBooking('car_delivered', false)).toBe(false);
    expect(canCustomerReviewBooking('cancelled', false)).toBe(false);
    expect(canCustomerReviewBooking('returned', false)).toBe(true);
    expect(canCustomerReviewBooking('completed', false)).toBe(true);
    expect(canCustomerReviewBooking('completed', true)).toBe(false);
  });
});

describe('Customer PII Protection & Anti-Circumvention', () => {
  it('masks customer PII before payment verification, for unrelated agencies, and after return/closure', () => {
    const preAlert = makeBooking({ status: 'payment_uploaded' });
    expect(canAgencyViewCustomerPii(preAlert.status, preAlert.agency_id, 'ag-1')).toBe(false);
    const sanitizedPre = sanitizeAgencyBookingPii(preAlert, 'ag-1');
    expect(sanitizedPre.customer_phone).toBe('محجوب لحماية الخصوصية');
    expect(sanitizedPre.customer_cin).toBe('••••••••');
    expect(sanitizedPre.customer_license_number).toBeNull();

    const completed = makeBooking({ status: 'completed' });
    expect(canAgencyViewCustomerPii(completed.status, completed.agency_id, 'ag-1')).toBe(false);
    expect(sanitizeAgencyBookingPii(completed, 'ag-1').customer_phone).toBe('محجوب لحماية الخصوصية');

    const returned = makeBooking({ status: 'returned' });
    expect(canAgencyViewCustomerPii(returned.status, returned.agency_id, 'ag-1')).toBe(false);

    const otherAgency = makeBooking({ status: 'payment_verified', agency_id: 'ag-2' });
    expect(canAgencyViewCustomerPii(otherAgency.status, otherAgency.agency_id, 'ag-1')).toBe(false);
    expect(sanitizeAgencyBookingPii(otherAgency, 'ag-1').customer_phone).toBe('محجوب لحماية الخصوصية');
  });

  it('reveals customer PII strictly to the assigned agency during active pickup/rental phases', () => {
    const activeStatuses = [
      'payment_verified',
      'confirmed',
      'ready_for_pickup',
      'car_delivered',
      'rental_in_progress',
    ] as const;

    for (const status of activeStatuses) {
      const booking = makeBooking({ status, agency_id: 'ag-1' });
      expect(canAgencyViewCustomerPii(status, 'ag-1', 'ag-1')).toBe(true);
      expect(sanitizeAgencyBookingPii(booking, 'ag-1').customer_phone).toBe('0661001122');
    }
  });
});

describe('Smart Price Benchmarking & Search Ranking', () => {
  it('returns insufficient_data when fewer than min_sample comparable offers exist', () => {
    const res = computePriceBenchmark(
      { id: 'c1', brand: 'Dacia', model: 'Logan', city: 'Casablanca', daily_price: 400 },
      [makeCar({ id: 'c2', daily_price: 220 }), makeCar({ id: 'c3', daily_price: 240 })],
      DEFAULT_PLATFORM_SETTINGS,
    );
    expect(res.tier).toBe('insufficient_data');
    expect(res.agencyWarning).toBeNull();
  });

  it('flags unusually high daily prices and highlights competitive prices when sample >= 3', () => {
    const pool = [
      makeCar({ id: 'c2', daily_price: 200 }),
      makeCar({ id: 'c3', daily_price: 220 }),
      makeCar({ id: 'c4', daily_price: 230 }),
    ];

    const high = computePriceBenchmark(
      { id: 'c1', brand: 'Dacia', model: 'Logan', city: 'Casablanca', daily_price: 350 },
      pool,
      DEFAULT_PLATFORM_SETTINGS,
    );
    expect(high.tier).toBe('high');
    expect(high.medianPrice).toBe(220);
    expect(high.agencyWarning).toBeTruthy();

    const competitive = computePriceBenchmark(
      { id: 'c1', brand: 'Dacia', model: 'Logan', city: 'Casablanca', daily_price: 190 },
      pool,
      DEFAULT_PLATFORM_SETTINGS,
    );
    expect(competitive.tier).toBe('competitive');
    expect(competitive.customerLabel).toBe('سعر تنافسي');
  });

  it('filters by quick max price, zero-deposit option, and excludes suspended agencies', () => {
    const pool = [
      makeCar({ id: 'c1', daily_price: 200, deposit_amount: 0 }),
      makeCar({ id: 'c2', daily_price: 250, deposit_amount: 1000 }),
      makeCar({ id: 'c3', daily_price: 350, deposit_amount: 0 }),
      makeCar({ id: 'c4', daily_price: 180, deposit_amount: 0, agency_restriction_level: 'suspended' }),
    ];

    const under250 = filterCarOffers(pool, { maxDailyPrice: 250 });
    expect(under250.map((c) => c.id)).toEqual(['c1', 'c2']);

    const zeroOnly = filterCarOffers(pool, { zeroDepositOnly: true });
    expect(zeroOnly.map((c) => c.id)).toEqual(['c1', 'c3']);
  });

  it('computes trust score with rewards & penalties and prioritizes compliant agencies in grouping', () => {
    const strongScore = computeAgencyTrustScore({
      isVerified: true,
      ratingAvg: 4.9,
      ratingCount: 15,
      completedBookingsCount: 8,
      cancelledByAgencyCount: 0,
      strikeCount: 0,
      warningCount: 0,
      restrictionLevel: 'none',
      zeroDepositCarsCount: 2,
    });
    const penalizedScore = computeAgencyTrustScore({
      isVerified: true,
      ratingAvg: 3.1,
      ratingCount: 5,
      completedBookingsCount: 1,
      cancelledByAgencyCount: 2,
      strikeCount: 1,
      warningCount: 2,
      restrictionLevel: 'restricted',
    });
    expect(strongScore).toBeGreaterThan(90);
    expect(penalizedScore).toBeLessThan(35);

    const trustedCar = makeCar({
      id: 'c-good',
      agency_id: 'ag-good',
      agency_name: 'وكالة الثقة',
      agency_trusted_badge: true,
      agency_trust_score: strongScore,
      daily_price: 250,
    });
    const restrictedCar = makeCar({
      id: 'c-bad',
      agency_id: 'ag-bad',
      agency_name: 'وكالة مقيدة',
      agency_restriction_level: 'restricted',
      agency_trust_score: penalizedScore,
      daily_price: 240,
    });

    expect(computeCarSearchScore(trustedCar, 245)).toBeGreaterThan(
      computeCarSearchScore(restrictedCar, 245),
    );

    const groups = groupCarsByAgency([restrictedCar, trustedCar]);
    expect(groups[0].agencyId).toBe('ag-good');
  });
});

describe('Phase 2 Copy Polish & Phase 3 Supabase Migration/RLS Invariants', () => {
  it('provides concise bulleted commercial tips without guaranteed-profit claims', () => {
    expect(AGENCY_DEPOSIT_TIP_PRIMARY.length).toBeGreaterThan(10);
    expect(AGENCY_DEPOSIT_TIPS.length).toBeGreaterThanOrEqual(3);
    expect(AGENCY_DEPOSIT_TIP_SECONDARY).toContain('اختياري');
    const combined = [AGENCY_DEPOSIT_TIP_PRIMARY, ...AGENCY_DEPOSIT_TIPS, AGENCY_DEPOSIT_TIP_SECONDARY].join(' ');
    expect(combined).not.toMatch(/مضمون|نضمن لك|أرباح مؤكدة/);
  });

  it('caps max_deposit_amount at 3000 DH even if higher value is supplied', () => {
    const capped = mergePlatformSettings({ max_deposit_amount: 5000 });
    expect(capped.max_deposit_amount).toBe(3000);
    expect(validateDepositAmount(4000, capped).valid).toBe(false);
  });

  it('maintains sequential clean-DB migrations 0001..0008 + seed.sql with RLS, atomic locking, and 2-year rule', () => {
    const rootDir = process.cwd();
    const migrationFiles = [
      '0001_extensions_and_core_tables.sql',
      '0002_triggers_and_lifecycle_engine.sql',
      '0003_rls_and_storage_hardening.sql',
      '0004_public_and_customer_rpcs.sql',
      '0005_agency_auth_and_fleet_rpcs.sql',
      '0006_admin_and_settlement_rpcs.sql',
      '0007_rate_limiting_realtime_and_cron.sql',
      '0008_permissions_and_security_lockdown.sql',
    ];

    const sqlByFile = Object.fromEntries(
      migrationFiles.map((name) => [
        name,
        fs.readFileSync(path.join(rootDir, 'supabase/migrations', name), 'utf8'),
      ]),
    );
    const seedSql = fs.readFileSync(path.join(rootDir, 'supabase/seed.sql'), 'utf8');
    const allMigrationsSql = migrationFiles.map((f) => sqlByFile[f]).join('\n');

    for (const name of migrationFiles) {
      expect(sqlByFile[name]).toContain('BEGIN;');
      expect(sqlByFile[name]).toContain('COMMIT;');
    }
    expect(seedSql).toContain('BEGIN;');
    expect(seedSql).toContain('COMMIT;');

    // No 3-year license rule remaining in SQL
    expect(allMigrationsSql).not.toMatch(/3\s*سنوات|36\s*شهراً|min_license_years\s+INTEGER\s+NOT\s+NULL\s+DEFAULT\s+3/);
    expect(sqlByFile['0001_extensions_and_core_tables.sql']).toContain('min_license_years INTEGER NOT NULL DEFAULT 2');

    // Double-booking prevention: btree_gist exclusion constraint + FOR UPDATE row lock
    expect(sqlByFile['0001_extensions_and_core_tables.sql']).toContain('CREATE EXTENSION IF NOT EXISTS "btree_gist"');
    expect(sqlByFile['0001_extensions_and_core_tables.sql']).toContain('EXCLUDE USING gist');
    expect(sqlByFile['0004_public_and_customer_rpcs.sql']).toContain('FOR UPDATE OF c');
    expect(sqlByFile['0004_public_and_customer_rpcs.sql']).toContain('p_customer_phone TEXT');

    // RLS enabled on all core and security tables
    for (const table of [
      'platform_settings',
      'agencies',
      'agency_sessions',
      'agency_cars',
      'bookings',
      'booking_status_history',
      'idempotency_keys',
      'payouts',
      'agency_reviews',
      'booking_complaints',
      'audit_logs',
      'rate_limit_buckets',
      'admin_sessions',
      'booking_receipt_submissions',
    ]) {
      expect(sqlByFile['0003_rls_and_storage_hardening.sql']).toContain(
        `ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;`,
      );
    }

    // Column & storage hardening + unified lifecycle transition engine
    const m0008 = sqlByFile['0008_permissions_and_security_lockdown.sql'];
    const agenciesAnonGrant = m0008.match(/GRANT SELECT \([^)]*\) ON public\.agencies TO anon;/i)?.[0] ?? '';
    const agenciesAuthGrant = m0008.match(/GRANT SELECT \([^)]*\) ON public\.agencies TO authenticated;/i)?.[0] ?? '';
    const adminsAuthGrant = m0008.match(/GRANT SELECT \([^)]*\) ON public\.platform_admins TO authenticated;/i)?.[0] ?? '';
    expect(agenciesAnonGrant).toBeTruthy();
    expect(agenciesAuthGrant).toBeTruthy();
    expect(adminsAuthGrant).toBeTruthy();
    for (const hiddenCol of ['pin_hash', 'bank_name', 'bank_account_holder', 'bank_rib']) {
      expect(agenciesAnonGrant).not.toContain(hiddenCol);
      expect(agenciesAuthGrant).not.toContain(hiddenCol);
    }
    for (const privateAgencyCol of ['phone', 'whatsapp_phone', 'commercial_register']) {
      expect(agenciesAnonGrant).not.toContain(privateAgencyCol);
    }
    expect(adminsAuthGrant).not.toContain('pin_hash');

    expect(sqlByFile['0003_rls_and_storage_hardening.sql']).toContain(
      "('payment-receipts', 'payment-receipts', false",
    );
    expect(sqlByFile['0002_triggers_and_lifecycle_engine.sql']).toContain(
      'NEW.deposit_policy_snapshot IS DISTINCT FROM OLD.deposit_policy_snapshot',
    );
    expect(sqlByFile['0002_triggers_and_lifecycle_engine.sql']).toContain(
      "PERFORM set_config('karya.allow_internal_booking_mutation', 'on', true);",
    );
    expect(sqlByFile['0002_triggers_and_lifecycle_engine.sql']).toContain(
      'CREATE OR REPLACE FUNCTION public.transition_booking_status(',
    );
    expect(sqlByFile['0002_triggers_and_lifecycle_engine.sql']).toContain(
      "auth.role(), '') = 'service_role'",
    );
  });

  it('prevents legacy fallback URLs, browser PIN storage, and direct client admin/agency RPCs', () => {
    const rootDir = process.cwd();
    const walkTsFiles = (dir: string): string[] => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      const files: string[] = [];
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
          files.push(...walkTsFiles(full));
        } else if (/\.(ts|tsx)$/.test(entry.name)) {
          files.push(full);
        }
      }
      return files;
    };

    const clientFiles = walkTsFiles(path.join(rootDir, 'src')).filter(
      (f) => !f.includes(`${path.sep}server${path.sep}`),
    );
    const allSrcAndApiFiles = [
      ...walkTsFiles(path.join(rootDir, 'src')),
      ...walkTsFiles(path.join(rootDir, 'api')),
      path.join(rootDir, 'server.ts'),
    ];

    for (const file of allSrcAndApiFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toContain('fvadhrdyxykromonpnoo');
    }

    for (const file of clientFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toContain('karya_agency_phone_session_v1');
      expect(content).not.toContain('karya_admin_pin_session_v1');
      expect(content).not.toContain('getAdminSessionPin');
      expect(content).not.toMatch(/supabase\.rpc\(\s*['"](admin_|agency_)/);
    }

    const serverFiles = [
      path.join(rootDir, 'server.ts'),
      ...walkTsFiles(path.join(rootDir, 'src/server')),
      ...walkTsFiles(path.join(rootDir, 'api')),
    ];
    for (const file of serverFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toMatch(/from\s+['"][^'"]+\.js['"]/);
    }

    const bookingHandlersSrc = fs.readFileSync(
      path.join(rootDir, 'src/server/bookingHandlers.ts'),
      'utf8',
    );
    expect(bookingHandlersSrc).toContain('p_customer_phone:');
    expect(bookingHandlersSrc).not.toContain('p_reporter_phone');

    const bookingModalSrc = fs.readFileSync(
      path.join(rootDir, 'src/components/BookingModal.tsx'),
      'utf8',
    );
    const myBookingsSrc = fs.readFileSync(
      path.join(rootDir, 'src/components/MyBookingsView.tsx'),
      'utf8',
    );
    for (const src of [bookingModalSrc, myBookingsSrc]) {
      expect(src).not.toMatch(
        /supabase\.rpc\(\s*['"](create_booking|cancel_pending_booking|submit_payment_receipt|request_full_refund|submit_booking_review|submit_booking_complaint|get_customer_bookings_by_token|get_customer_booking_by_phone)['"]/,
      );
    }

    const m0002 = fs.readFileSync(
      path.join(rootDir, 'supabase/migrations/0002_triggers_and_lifecycle_engine.sql'),
      'utf8',
    );
    expect(m0002).toContain('settle_booking_internal');
    expect(m0002).toContain('transition_booking_status');

    const m0006 = fs.readFileSync(
      path.join(rootDir, 'supabase/migrations/0006_admin_and_settlement_rpcs.sql'),
      'utf8',
    );
    expect(m0006).toContain('admin_resolve_dispute');

    const m0008Lockdown = fs.readFileSync(
      path.join(rootDir, 'supabase/migrations/0008_permissions_and_security_lockdown.sql'),
      'utf8',
    );
    expect(m0008Lockdown).toContain('transition_booking_status');
    expect(m0008Lockdown).toContain('TO service_role');

    const sqlTest1 = fs.readFileSync(
      path.join(rootDir, 'supabase/test/01_test_booking_lifecycle.sql'),
      'utf8',
    );
    expect(sqlTest1).toContain('ASSERT');

    const sqlTest2 = fs.readFileSync(
      path.join(rootDir, 'supabase/test/02_test_financial_hardening.sql'),
      'utf8',
    );
    expect(sqlTest2).toContain('bookings_settlement_equation_check');
  });

  it('validates the complete 5-part SQL verification test suite (01 to 05)', () => {
    const rootDir = process.cwd();
    const testFiles = [
      '01_test_booking_lifecycle.sql',
      '02_test_financial_hardening.sql',
      '03_test_security_and_rls.sql',
      '04_test_double_booking_and_exclusions.sql',
      '05_test_platform_invariants_and_rpcs.sql',
    ];

    for (const fileName of testFiles) {
      const filePath = path.join(rootDir, 'supabase/test', fileName);
      expect(fs.existsSync(filePath)).toBe(true);

      const content = fs.readFileSync(filePath, 'utf8');
      expect(content.length).toBeGreaterThan(500);
      expect(content).toMatch(/^\s*BEGIN;/m);
      expect(content).toMatch(/ROLLBACK;\s*$/m);
      expect(content).toContain('ASSERT');
    }

    // 01: Booking Lifecycle State Machine
    const sql1 = fs.readFileSync(path.join(rootDir, 'supabase/test/01_test_booking_lifecycle.sql'), 'utf8');
    expect(sql1).toContain('transition_booking_status');
    expect(sql1).toContain('trg_guard_booking_update');
    expect(sql1).toContain('booking_status_history');

    // 02: Financial Hardening & Settlements
    const sql2 = fs.readFileSync(path.join(rootDir, 'supabase/test/02_test_financial_hardening.sql'), 'utf8');
    expect(sql2).toContain('bookings_settlement_equation_check');
    expect(sql2).toContain('uniq_booking_bank_transfer_ref');
    expect(sql2).toContain('settle_booking_internal');
    expect(sql2).toContain('admin_reject_payment');
    expect(sql2).toContain('admin_resolve_dispute');

    // 03: Security & RLS Verification
    const sql3 = fs.readFileSync(path.join(rootDir, 'supabase/test/03_test_security_and_rls.sql'), 'utf8');
    expect(sql3).toContain('relrowsecurity');
    expect(sql3).toContain('payment-receipts');
    expect(sql3).toContain('car-photos');
    expect(sql3).toContain('has_column_privilege');
    expect(sql3).toContain('customer_refund_rib');
    expect(sql3).toContain('customer_access_token_hash');
    expect(sql3).toContain('recipient_rib');

    // 04: Double-Booking & GiST Exclusions
    const sql4 = fs.readFileSync(path.join(rootDir, 'supabase/test/04_test_double_booking_and_exclusions.sql'), 'utf8');
    expect(sql4).toContain('btree_gist');
    expect(sql4).toContain('bookings_no_overlapping_active_dates');
    expect(sql4).toContain('trg_bookings_compute_return_at');
    expect(sql4).toContain('exclusion_violation');

    // 05: Platform Invariants & Public RPC Grants + Catalog Enforcement
    const sql5 = fs.readFileSync(path.join(rootDir, 'supabase/test/05_test_platform_invariants_and_rpcs.sql'), 'utf8');
    expect(sql5).toContain('platform_settings');
    expect(sql5).toContain('trg_enforce_car_deposit_policy');
    expect(sql5).toContain('trg_car_catalog_max_limit');
    expect(sql5).toContain('bookings_days_check');
    expect(sql5).toContain('get_nearby_cars');
    expect(sql5).toContain('create_booking');
    expect(sql5).toContain('agency_add_catalog_car');
    expect(sql5).toContain('enforce_agency_car_catalog_integrity');

    // Catalog Source Enforcement & Agency Car DB Integrity (squashed across 0001/0002/0005/0006)
    const m0001 = fs.readFileSync(
      path.join(rootDir, 'supabase/migrations/0001_extensions_and_core_tables.sql'),
      'utf8',
    );
    const m0002Catalog = fs.readFileSync(
      path.join(rootDir, 'supabase/migrations/0002_triggers_and_lifecycle_engine.sql'),
      'utf8',
    );
    const m0005Catalog = fs.readFileSync(
      path.join(rootDir, 'supabase/migrations/0005_agency_auth_and_fleet_rpcs.sql'),
      'utf8',
    );
    const m0006Catalog = fs.readFileSync(
      path.join(rootDir, 'supabase/migrations/0006_admin_and_settlement_rpcs.sql'),
      'utf8',
    );
    expect(m0001).toContain('ON DELETE RESTRICT');
    expect(m0001).toContain('agency_cars_catalog_id_not_null');
    expect(m0002Catalog).toContain('trg_enforce_agency_car_catalog_integrity');
    expect(m0006Catalog).toContain('admin_delete_catalog_car');
    expect(m0005Catalog).toContain('p_catalog_id IS NULL');
    expect(m0005Catalog).toContain("'NaN'::NUMERIC");
  });

  it('enforces Track A (0008 permissions lockdown, MyBookingsView explicit columns, and 06 SQL audit suite)', () => {
    const rootDir = process.cwd();

    const m0008Path = path.join(
      rootDir,
      'supabase/migrations/0008_permissions_and_security_lockdown.sql',
    );
    expect(fs.existsSync(m0008Path)).toBe(true);
    const m0008 = fs.readFileSync(m0008Path, 'utf8');
    expect(m0008).toContain('BEGIN;');
    expect(m0008).toContain('COMMIT;');
    expect(m0008).toContain('REVOKE ALL (%I) ON TABLE');
    expect(m0008).toContain('FROM PUBLIC, anon, authenticated;');
    expect(m0008).toContain('TO service_role;');
    expect(m0008).toContain('ALTER DEFAULT PRIVILEGES IN SCHEMA public');
    expect(m0008).toContain('REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;');
    expect(m0008).toContain('GRANT EXECUTE ON FUNCTION public.is_admin() TO anon, authenticated, service_role;');
    expect(m0008).toContain('GRANT EXECUTE ON FUNCTION public.get_agency_verification_status(UUID) TO authenticated, service_role;');
    expect(m0008).toContain('REVOKE ALL ON FUNCTION public.admin_get_dashboard_data(TEXT) FROM PUBLIC, anon, authenticated;');
    expect(m0008).toContain('REVOKE ALL ON FUNCTION public.log_audit_event(TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT) FROM PUBLIC, anon, authenticated;');
    expect(m0008).toContain('REVOKE ALL ON FUNCTION public.verify_agency_credentials(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;');
    expect(m0008).toContain('REVOKE ALL ON FUNCTION public.get_operational_metrics() FROM PUBLIC, anon, authenticated;');

    // Verify zero direct Supabase table DML (.insert/.update/.delete/.upsert) anywhere in src/ or api/
    const walkAllTs = (dir: string): string[] => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      const files: string[] = [];
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (entry.name === '__tests__' || entry.name === 'node_modules') continue;
          files.push(...walkAllTs(full));
        } else if (/\.(ts|tsx)$/.test(entry.name)) {
          files.push(full);
        }
      }
      return files;
    };
    const codeFiles = [...walkAllTs(path.join(rootDir, 'src')), ...walkAllTs(path.join(rootDir, 'api'))];
    for (const file of codeFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toMatch(/\.from\(\s*['"][a-z_]+['"]\s*\)[\s\S]{0,160}\.(insert|update|delete|upsert)\(/);
    }

    // MyBookingsView must not use wildcard '*' when selecting from bookings,
    // must exclude sensitive restricted columns, and must handle load errors safely without mock fallbacks
    const myBookings = fs.readFileSync(
      path.join(rootDir, 'src/components/MyBookingsView.tsx'),
      'utf8',
    );
    expect(myBookings).not.toMatch(/\.from\(\s*['"]bookings['"]\s*\)\s*\.select\(\s*['"]\*,/);
    expect(myBookings).toContain('booking_code');
    expect(myBookings).toContain('customer_phone');
    expect(myBookings).toContain('selected_bank_code');
    expect(myBookings).toContain('agencies(name)');
    expect(myBookings).toContain('agency_cars(brand, model, primary_image_url, city)');
    expect(myBookings).not.toMatch(/['"](customer_refund_rib|customer_access_token_hash|receipt_url)['"]/);
    expect(myBookings).toContain('accountBookingsError');
    expect(myBookings).toContain('sanitizeCustomerRpcError');

    // No wildcard .select('*') anywhere in client or server Supabase table queries
    for (const file of codeFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toMatch(/\.from\(\s*['"][a-z_]+['"]\s*\)\s*\.select\(\s*['"]\*['"]\s*\)/);
    }

    // Server layer must never use anonKey or VITE_SUPABASE_ANON_KEY to execute locked-down RPCs
    const supabaseAdminSrc = fs.readFileSync(
      path.join(rootDir, 'src/server/supabaseAdmin.ts'),
      'utf8',
    );
    expect(supabaseAdminSrc).not.toContain('ANON_KEY');
    expect(supabaseAdminSrc).not.toContain('anonKey');

    const adminHandlersSrc = fs.readFileSync(
      path.join(rootDir, 'src/server/adminHandlers.ts'),
      'utf8',
    );
    expect(adminHandlersSrc).not.toContain('anonKey');
    expect(adminHandlersSrc).not.toContain('/rest/v1/rpc/');
    expect(adminHandlersSrc).toContain('sanitizeDatabaseErrorMessage');

    const agencyHandlersSrc = fs.readFileSync(
      path.join(rootDir, 'src/server/agencyHandlers.ts'),
      'utf8',
    );
    expect(agencyHandlersSrc).toContain('sanitizeDatabaseErrorMessage');

    // Client code must never read or expose service_role via import.meta.env / process.env / VITE_ vars
    const browserFiles = walkAllTs(path.join(rootDir, 'src')).filter(
      (f) => !f.includes(`${path.sep}server${path.sep}`),
    );
    for (const file of browserFiles) {
      const content = fs.readFileSync(file, 'utf8');
      expect(content).not.toMatch(
        /import\.meta\.env\.[A-Z0-9_]*SERVICE_ROLE|process\.env\.SUPABASE_SERVICE_ROLE_KEY|VITE_[A-Z0-9_]*SERVICE_ROLE/,
      );
    }

    // 06: Track A SQL Permissions & RLS Audit Suite (T1..T6)
    const sql6Path = path.join(rootDir, 'supabase/test/06_test_permissions_and_rls_audit.sql');
    expect(fs.existsSync(sql6Path)).toBe(true);
    const sql6 = fs.readFileSync(sql6Path, 'utf8');
    expect(sql6).toMatch(/^\s*BEGIN;/m);
    expect(sql6).toMatch(/ROLLBACK;\s*$/m);
    expect(sql6).toContain('ASSERT');
    expect(sql6).toContain('information_schema.column_privileges');
    expect(sql6).toContain('prorettype <> \'pg_catalog.trigger\'::regtype');
    expect(sql6).toContain('public.is_admin()');
    expect(sql6).toContain('public.get_agency_verification_status(uuid)');
    expect(sql6).toContain('proconfig');
    expect(sql6).toContain('pg_temp');
    expect(sql6).toContain('SET LOCAL ROLE authenticated');
    expect(sql6).toContain('SET LOCAL ROLE anon');
    expect(sql6).toContain('insufficient_privilege');
    expect(sql6).toContain('b.refund_allowed_by_admin');
    expect(sql6).toContain('PERFORM receipt_url FROM public.bookings');
    expect(sql6).toContain("INTO v_booking_id, v_booking_code");
    expect(sql6).toContain("'receipts/' || v_booking_code || '/44444444-4444-4444-8444-444444444444.jpg'");
    expect(sql6).toContain('public.submit_payment_receipt_atomic');
    expect(sql6).toContain('v_customer_token_hash');
  });

  it('validates distributed rate limiting search_path hardening, schema CREATE revocation, and rate limit key matching across 0001/0003/0007/0008', () => {
    const rootDir = process.cwd();
    const m0001 = fs.readFileSync(path.join(rootDir, 'supabase/migrations/0001_extensions_and_core_tables.sql'), 'utf8');
    const m0003 = fs.readFileSync(path.join(rootDir, 'supabase/migrations/0003_rls_and_storage_hardening.sql'), 'utf8');
    const m0007 = fs.readFileSync(path.join(rootDir, 'supabase/migrations/0007_rate_limiting_realtime_and_cron.sql'), 'utf8');
    const m0008 = fs.readFileSync(path.join(rootDir, 'supabase/migrations/0008_permissions_and_security_lockdown.sql'), 'utf8');

    const rateLimitRpcSection = m0007.slice(0, m0007.indexOf('-- 2. NON-PII REALTIME BROADCAST SIGNALING'));
    // All three SECURITY DEFINER rate-limiting functions must use canonical SET search_path = pg_catalog, public with zero pg_temp
    const searchPathMatches = rateLimitRpcSection.match(/^\s*SET search_path = pg_catalog, public\s*$/gm) ?? [];
    expect(searchPathMatches).toHaveLength(3);
    expect(m0007).not.toMatch(/pg_temp/i);
    expect(m0007).not.toMatch(/SET search_path = public\b/i);

    // Non-destructive table reconciliation (no DROP TABLE; reconciles updated_at default, constraints, index, RLS)
    expect(m0001).not.toMatch(/\bDROP\s+TABLE\b/i);
    expect(m0001).toContain('CREATE TABLE IF NOT EXISTS public.rate_limit_buckets');
    expect(m0001).toContain('ALTER COLUMN updated_at SET DEFAULT pg_catalog.clock_timestamp()');
    expect(m0001).toContain('pg_catalog.pg_constraint');
    expect(m0001).toContain('pg_catalog.pg_index');
    expect(m0003).toContain('ALTER TABLE public.rate_limit_buckets ENABLE ROW LEVEL SECURITY;');

    // CHECK constraint reconciliation must inspect expression & convalidated (never name-only or loose regex)
    expect(m0001).not.toMatch(/con\.conname\s*=\s*'rate_limit_buckets_attempt_count_check'\s*OR/i);
    expect(m0001).not.toMatch(/con\.conname\s*=\s*'rate_limit_buckets_key_length_check'\s*OR/i);
    expect(m0001).not.toMatch(/~\*\s*'char_length\(\\s\*rate_key\\s\*\)'/);
    expect(m0001).not.toMatch(/~\*\s*'attempt_count\\s\*>=\\s\*0'/);
    expect(m0001).toContain('con.convalidated IS TRUE');
    expect(m0001).toContain('con.convalidated IS FALSE');
    expect(m0001).toContain('VALIDATE CONSTRAINT');
    expect(m0001).toContain('Preflight remediation required');

    // Expiry index reconciliation must verify full B-tree metadata & dependencies (never name-only or silent IF NOT EXISTS)
    expect(m0001).not.toMatch(/ic\.relname\s*=\s*'idx_rate_limit_buckets_expiry'\s*OR/i);
    expect(m0001).not.toMatch(/CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+idx_rate_limit_buckets_expiry/i);
    expect(m0001).toContain('pg_catalog.pg_am');
    expect(m0001).toContain("am.amname = 'btree'");
    expect(m0001).toContain('i.indisvalid IS TRUE');
    expect(m0001).toContain('i.indisready IS TRUE');
    expect(m0001).toContain('i.indislive IS TRUE');
    expect(m0001).toContain('i.indisunique IS FALSE');
    expect(m0001).toContain('i.indpred IS NULL');
    expect(m0001).toContain('i.indexprs IS NULL');
    expect(m0001).toContain('i.indnatts = 2');
    expect(m0001).toContain('i.indnkeyatts = 2');
    expect(m0001).toContain("i.indoption = '0 0'::pg_catalog.int2vector");
    expect(m0001).toContain('USING btree (reset_at ASC NULLS LAST, blocked_until ASC NULLS LAST)');
    expect(m0001).toContain('pg_catalog.pg_depend');
    expect(m0001).toContain('con.conindid = v_named_oid');
    expect(m0001).toContain('idx_rate_limit_buckets_expiry_v2');

    // REVOKE CREATE on schema public and least-privilege table/function grants in 0008
    expect(m0008).toContain('REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated;');
    expect(m0008).toMatch(/REVOKE ALL ON TABLE[\s\S]*public\.rate_limit_buckets[\s\S]*FROM PUBLIC, anon, authenticated;/);
    expect(m0008).toMatch(/GRANT ALL ON TABLE[\s\S]*public\.rate_limit_buckets[\s\S]*TO service_role;/);
    expect(m0008).toContain('REVOKE ALL ON FUNCTION public.check_rate_limit(TEXT, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;');
    expect(m0008).toContain('GRANT EXECUTE ON FUNCTION public.check_rate_limit(TEXT, INTEGER, INTEGER) TO service_role;');
    expect(m0008).toContain('REVOKE ALL ON FUNCTION public.reset_rate_limit(TEXT) FROM PUBLIC, anon, authenticated;');
    expect(m0008).toContain('GRANT EXECUTE ON FUNCTION public.reset_rate_limit(TEXT) TO service_role;');
    expect(m0008).toContain('REVOKE ALL ON FUNCTION public.cleanup_expired_rate_limits(INTEGER) FROM PUBLIC, anon, authenticated;');
    expect(m0008).toContain('GRANT EXECUTE ON FUNCTION public.cleanup_expired_rate_limits(INTEGER) TO service_role;');

    // Fully qualified objects & valid pg_catalog built-in calls (never prefix SQL grammar keywords)
    expect(rateLimitRpcSection).toContain('public.rate_limit_buckets');
    expect(rateLimitRpcSection).toContain('v_bucket public.rate_limit_buckets%ROWTYPE;');
    expect(rateLimitRpcSection).toContain('pg_catalog.clock_timestamp()');
    expect(rateLimitRpcSection).not.toMatch(/pg_catalog\.(coalesce|nullif|greatest|least|extract)\s*\(/i);

    // Test normalizeRateLimitKey consistency between check and reset
    const rawKey1 = 'agency-auth:127.0.0.1';
    const rawKey2 = 'admin-pin:192.168.1.50';
    const rawKeyPhone = 'phone:+212661001122';

    const normalizedCheck1 = normalizeRateLimitKey(rawKey1);
    const normalizedReset1 = normalizeRateLimitKey(rawKey1);
    expect(normalizedCheck1).toBe(normalizedReset1);
    expect(normalizedCheck1.length).toBeGreaterThan(10);

    const normalizedCheck2 = normalizeRateLimitKey(rawKey2);
    const normalizedReset2 = normalizeRateLimitKey(rawKey2);
    expect(normalizedCheck2).toBe(normalizedReset2);

    const normalizedPhone = normalizeRateLimitKey(rawKeyPhone);
    expect(normalizedPhone).toBeTruthy();
  });
});
