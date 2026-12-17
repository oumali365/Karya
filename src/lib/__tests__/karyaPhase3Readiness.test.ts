// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KNOWN_ECONOMIC_BRANDS, getModelFallbackImage, resolveCatalogImage } from '../../data/starterData';
import type { ApiRequest, ApiResponse } from '../../server/http';

const ROOT_DIR = process.cwd();

const mockRpc = vi.fn();
const mockLimit = vi.fn();
const mockFrom = vi.fn();
let mockServiceClientEnabled = true;

vi.mock('../../server/supabaseAdmin', () => ({
  getSupabaseServiceClient: () =>
    mockServiceClientEnabled
      ? {
          rpc: mockRpc,
          from: mockFrom,
        }
      : null,
}));

const mockRemoveChannel = vi.fn(async (..._args: unknown[]) => 'ok');
const mockSubscribe = vi.fn();
const mockOn = vi.fn();
const mockChannel = vi.fn();

vi.mock('../supabase', async () => {
  const actual = await vi.importActual<typeof import('../supabase')>('../supabase');
  return {
    ...actual,
    isSupabaseConfigured: true,
    supabase: {
      channel: (...args: unknown[]) => mockChannel(...args),
      removeChannel: (...args: unknown[]) => mockRemoveChannel(...args),
    },
  };
});

import { handleHealthCheck } from '../../server/healthHandler';
import {
  shouldEnableInternalMaintenanceScheduler,
  startInternalMaintenanceScheduler,
} from '../../server/cronHandlers';
import {
  KARYA_BOOKING_REALTIME_CHANNEL,
  subscribeToBookingRealtimeEvents,
} from '../useKaryaRealtimeSync';

function createMockRes() {
  let statusCode = 200;
  let body: Record<string, any> | null = null;
  const headers: Record<string, string> = {};
  const res: ApiResponse = {
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: unknown) {
      body = payload as Record<string, any>;
      return res;
    },
    setHeader(name: string, value: string | string[]) {
      headers[name.toLowerCase()] = Array.isArray(value) ? value.join(', ') : value;
      return res;
    },
  };
  return {
    res,
    get statusCode() {
      return statusCode;
    },
    get body() {
      return body;
    },
    headers,
  };
}

describe('Phase 3 — New Supabase Readiness, Clean Seed, Internal Cron & Realtime Tuning', () => {
  const prevEnv = {
    VERCEL: process.env.VERCEL,
    DISABLE_INTERNAL_CRON: process.env.DISABLE_INTERNAL_CRON,
    ADMIN_PIN: process.env.ADMIN_PIN,
    ADMIN_SESSION_SECRET: process.env.ADMIN_SESSION_SECRET,
    RATE_LIMIT_SECRET: process.env.RATE_LIMIT_SECRET,
    VOUCHER_SIGNING_SECRET: process.env.VOUCHER_SIGNING_SECRET,
    CRON_SECRET: process.env.CRON_SECRET,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockServiceClientEnabled = true;

    const channelInstance = {
      on: (...args: unknown[]) => {
        mockOn(...args);
        return channelInstance;
      },
      subscribe: (cb?: (status: string) => void) => {
        mockSubscribe(cb);
        return channelInstance;
      },
    };
    mockChannel.mockReturnValue(channelInstance);
  });

  afterEach(() => {
    vi.useRealTimers();
    process.env.VERCEL = prevEnv.VERCEL;
    process.env.DISABLE_INTERNAL_CRON = prevEnv.DISABLE_INTERNAL_CRON;
    process.env.ADMIN_PIN = prevEnv.ADMIN_PIN;
    process.env.ADMIN_SESSION_SECRET = prevEnv.ADMIN_SESSION_SECRET;
    process.env.RATE_LIMIT_SECRET = prevEnv.RATE_LIMIT_SECRET;
    process.env.VOUCHER_SIGNING_SECRET = prevEnv.VOUCHER_SIGNING_SECRET;
    process.env.CRON_SECRET = prevEnv.CRON_SECRET;
  });

  it('1. Keeps supabase/seed.sql strictly free of dummy platform_banks and isolates dev banks in seed.dev.sql', () => {
    const seedSql = fs.readFileSync(path.join(ROOT_DIR, 'supabase/seed.sql'), 'utf8');
    const devSeedSql = fs.readFileSync(path.join(ROOT_DIR, 'supabase/seed.dev.sql'), 'utf8');

    expect(seedSql).toContain('BEGIN;');
    expect(seedSql).toContain('COMMIT;');
    expect(seedSql).toContain('INSERT INTO public.cities');
    expect(seedSql).toContain('INSERT INTO public.platform_settings');
    expect(seedSql).toContain('INSERT INTO public.car_catalog');

    // Zero fake bank accounts or admin credentials in production reference seed
    expect(seedSql).not.toMatch(/INSERT INTO\s+public\.platform_banks/i);
    expect(seedSql).not.toMatch(/INSERT INTO\s+public\.platform_admins/i);
    expect(seedSql).not.toContain('0000000000001234');

    // Dev-only bank fixtures live separately in seed.dev.sql with explicit warning
    expect(devSeedSql).toContain('NEVER run this file against a Production Supabase database');
    expect(devSeedSql).toMatch(/INSERT INTO\s+public\.platform_banks/i);
  });

  it('2. Resolves every seeded car_catalog model and known economic brand to a valid bundled asset', () => {
    const seededModels: Array<[string, string]> = [
      ['Dacia', 'Sandero Stepway'],
      ['Dacia', 'Logan'],
      ['Dacia', 'Duster'],
      ['Renault', 'Clio 5'],
      ['Renault', 'Megane 4'],
      ['Peugeot', '208'],
      ['Peugeot', '301'],
      ['Ford', 'Fiesta'],
      ['Ford', 'Focus'],
      ['Hyundai', 'i10'],
      ['Hyundai', 'i20'],
      ['Citroën', 'C3'],
      ['Fiat', '500'],
      ['Volkswagen', 'Polo'],
      ['Volkswagen', 'Golf 8'],
    ];

    for (const [brand, model] of seededModels) {
      const resolved = resolveCatalogImage(brand, model, null);
      const fallback = getModelFallbackImage(brand, model);
      expect(resolved).toBeTruthy();
      expect(resolved).toBe(fallback);
      // Stale raw dev paths are sanitized back to fallback
      expect(resolveCatalogImage(brand, model, '/src/assets/images/stale.jpg')).toBe(fallback);
    }

    for (const brand of KNOWN_ECONOMIC_BRANDS) {
      expect(getModelFallbackImage(brand, 'Standard')).toBeTruthy();
    }
  });

  it('3. /api/health readiness reports strict booleans without leaking secrets, emails, or counts', async () => {
    process.env.ADMIN_PIN = '987654-secret-pin';
    process.env.ADMIN_SESSION_SECRET = 'A'.repeat(40);
    process.env.RATE_LIMIT_SECRET = 'B'.repeat(40);
    process.env.VOUCHER_SIGNING_SECRET = 'C'.repeat(40);
    process.env.CRON_SECRET = 'D'.repeat(24);

    const reqDefault: ApiRequest = { method: 'GET', headers: {}, query: {} };
    const outDefault = createMockRes();
    await handleHealthCheck(reqDefault, outDefault.res);

    expect(outDefault.statusCode).toBe(200);
    expect(outDefault.body?.status).toBe('ok');
    expect(outDefault.body?.service).toBe('karya-morocco-spa');
    expect(outDefault.body?.readiness).toMatchObject({
      adminSessionSecretConfigured: true,
      rateLimitSecretConfigured: true,
      adminPinConfigured: true,
      cronSecretConfigured: true,
      voucherSigningSecretConfigured: true,
      voucherSigningSecretIsolated: true,
      databaseCheckRequested: false,
    });

    const serializedDefault = JSON.stringify(outDefault.body);
    expect(serializedDefault).not.toContain('987654-secret-pin');
    expect(serializedDefault).not.toContain('A'.repeat(16));
    expect(serializedDefault).not.toContain('B'.repeat(16));
    expect(serializedDefault).not.toContain('C'.repeat(16));
    expect(serializedDefault).not.toContain('D'.repeat(16));

    // ?check=db performs boolean-only readiness probe
    mockFrom.mockImplementation((table: string) => {
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        limit: async () => {
          if (table === 'cities') return { data: [{ id: 1 }], error: null };
          if (table === 'platform_settings') return { data: [{ id: 1 }], error: null };
          if (table === 'platform_admins') return { data: [{ user_id: 'uid-hidden' }], error: null };
          if (table === 'platform_banks') return { data: [], error: null };
          return { data: [], error: null };
        },
      };
      return chain;
    });

    const reqDb: ApiRequest = { method: 'GET', headers: {}, query: { check: 'db' } };
    const outDb = createMockRes();
    await handleHealthCheck(reqDb, outDb.res);

    expect(outDb.statusCode).toBe(200);
    expect(outDb.body?.readiness).toMatchObject({
      databaseCheckRequested: true,
      databaseReachable: true,
      platformSettingsPresent: true,
      hasPlatformAdmin: true,
      hasActivePlatformBanks: false,
    });
    expect(JSON.stringify(outDb.body)).not.toContain('uid-hidden');
  });

  it('4. Disables internal cron on Vercel/test env and runs non-overlapping ticks when force-enabled', async () => {
    expect(shouldEnableInternalMaintenanceScheduler()).toBe(false);
    process.env.VERCEL = '1';
    expect(shouldEnableInternalMaintenanceScheduler()).toBe(false);
    delete process.env.VERCEL;
    process.env.DISABLE_INTERNAL_CRON = 'true';
    expect(shouldEnableInternalMaintenanceScheduler()).toBe(false);

    vi.useFakeTimers();
    let pendingResolve!: (val: { data: number; error: null }) => void;
    mockRpc.mockImplementation((fnName: string) => {
      if (fnName === 'expire_stale_pending_bookings') {
        return new Promise((resolve) => {
          pendingResolve = resolve;
        });
      }
      return Promise.resolve({ data: 2, error: null });
    });

    const scheduler = startInternalMaintenanceScheduler({
      intervalMs: 60_000,
      forceEnable: true,
    });
    expect(scheduler.enabled).toBe(true);

    // First interval fires and starts async work
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mockRpc).toHaveBeenCalledTimes(1);

    // Second interval while first is still in flight must NOT overlap
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mockRpc).toHaveBeenCalledTimes(1);

    pendingResolve({ data: 3, error: null });
    await vi.advanceTimersByTimeAsync(0);
    expect(mockRpc).toHaveBeenCalledWith('auto_complete_returned_bookings', { p_limit: 100 });

    scheduler.stop();
  });

  it('5. Tunes Realtime broadcast hub with ref-counting and explicit broadcast options', () => {
    const unsub1 = subscribeToBookingRealtimeEvents(() => {});
    const unsub2 = subscribeToBookingRealtimeEvents(() => {});

    expect(mockChannel).toHaveBeenCalledTimes(1);
    expect(mockChannel).toHaveBeenCalledWith(KARYA_BOOKING_REALTIME_CHANNEL, {
      config: {
        broadcast: {
          self: false,
          ack: false,
        },
      },
    });

    // Unmounting first sibling keeps shared channel alive
    unsub1();
    expect(mockRemoveChannel).not.toHaveBeenCalled();

    // Unmounting last sibling tears down channel cleanly
    unsub2();
    expect(mockRemoveChannel).toHaveBeenCalledTimes(1);
  });

  it('6. Locks Phase 4 migration remediation contracts in docs and supabase/README.md', () => {
    const migrationDoc = fs.readFileSync(
      path.join(ROOT_DIR, 'docs/karya-technical-references/04_DATABASE_AND_MIGRATIONS.md'),
      'utf8',
    );
    const supabaseReadme = fs.readFileSync(path.join(ROOT_DIR, 'supabase/README.md'), 'utf8');

    for (const content of [migrationDoc, supabaseReadme]) {
      expect(content).toContain('0020');
      expect(content).toContain('0021');
      expect(content).toContain('0024');
      expect(content).toContain('a.is_verified');
      expect(content).toContain("v_clean_hash = '' AND LENGTH(v_clean_phone) < 8");
      expect(content).toContain('create_booking');
      expect(content).toContain('service_role');
      expect(content).toContain('seed.dev.sql');
    }
  });
});
