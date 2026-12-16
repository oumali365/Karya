import { getCorrelationId, getQueryParam, setNoStoreHeaders, type ApiRequest, type ApiResponse } from './http.ts';
import { getSupabaseServiceClient } from './supabaseAdmin.ts';

export interface PlatformReadinessReport {
  supabaseClientConfigured: boolean;
  supabaseServerConfigured: boolean;
  adminSessionSecretConfigured: boolean;
  rateLimitSecretConfigured: boolean;
  adminPinConfigured: boolean;
  cronSecretConfigured: boolean;
  voucherSigningSecretConfigured: boolean;
  voucherSigningSecretIsolated: boolean;
  internalCronEnabled: boolean;
  databaseCheckRequested: boolean;
  databaseReachable?: boolean;
  platformSettingsPresent?: boolean;
  hasPlatformAdmin?: boolean;
  hasActivePlatformBanks?: boolean;
}

function isUsableUrl(raw?: string): boolean {
  const val = raw?.trim();
  return Boolean(
    val &&
      /^https?:\/\//i.test(val) &&
      !val.includes('your-project') &&
      !val.includes('example.com') &&
      !val.includes('unconfigured'),
  );
}

function isUsableKey(raw?: string): boolean {
  const val = raw?.trim();
  return Boolean(
    val &&
      val.length > 30 &&
      !val.includes('your-supabase') &&
      !val.includes('placeholder'),
  );
}

function isStrongSecret(raw?: string): boolean {
  return Boolean(raw && raw.trim().length >= 32);
}

/**
 * Builds a strictly non-sensitive configuration readiness snapshot.
 * Never returns secret values, admin emails, user IDs, row counts, or raw DB errors.
 */
export function getEnvReadinessSummary(): Omit<
  PlatformReadinessReport,
  'databaseCheckRequested' | 'databaseReachable' | 'platformSettingsPresent' | 'hasPlatformAdmin' | 'hasActivePlatformBanks'
> {
  const viteUrl = process.env.VITE_SUPABASE_URL;
  const viteAnon = process.env.VITE_SUPABASE_ANON_KEY;
  const srvUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const srvRole = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const adminSessionSecret = process.env.ADMIN_SESSION_SECRET?.trim() || '';
  const rateLimitSecret = process.env.RATE_LIMIT_SECRET?.trim() || '';
  const voucherSecret = process.env.VOUCHER_SIGNING_SECRET?.trim() || '';
  const cronSecret = process.env.CRON_SECRET?.trim() || '';
  const adminPin = process.env.ADMIN_PIN?.trim() || '';

  return {
    supabaseClientConfigured: isUsableUrl(viteUrl) && isUsableKey(viteAnon),
    supabaseServerConfigured: isUsableUrl(srvUrl) && isUsableKey(srvRole),
    adminSessionSecretConfigured: isStrongSecret(adminSessionSecret),
    rateLimitSecretConfigured:
      isStrongSecret(rateLimitSecret) && rateLimitSecret !== adminSessionSecret,
    adminPinConfigured: adminPin.length >= 4,
    cronSecretConfigured: cronSecret.length >= 16,
    voucherSigningSecretConfigured: isStrongSecret(voucherSecret),
    voucherSigningSecretIsolated:
      isStrongSecret(voucherSecret) && voucherSecret !== adminSessionSecret,
    internalCronEnabled:
      process.env.VERCEL !== '1' &&
      process.env.DISABLE_INTERNAL_CRON !== 'true' &&
      process.env.NODE_ENV !== 'test',
  };
}

export async function handleHealthCheck(req: ApiRequest, res: ApiResponse) {
  getCorrelationId(req, res);
  setNoStoreHeaders(res);
  if (req.method && req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const checkMode = (getQueryParam(req, 'check') || '').trim().toLowerCase();
  const databaseCheckRequested = checkMode === 'db' || checkMode === 'deep';
  const envSummary = getEnvReadinessSummary();

  const readiness: PlatformReadinessReport = {
    ...envSummary,
    databaseCheckRequested,
  };

  if (databaseCheckRequested) {
    const supabase = getSupabaseServiceClient();
    if (!supabase || typeof supabase.from !== 'function') {
      readiness.databaseReachable = false;
      readiness.platformSettingsPresent = false;
      readiness.hasPlatformAdmin = false;
      readiness.hasActivePlatformBanks = false;
    } else {
      try {
        const [citiesRes, settingsRes, adminsRes, banksRes] = await Promise.all([
          supabase.from('cities').select('id').limit(1),
          supabase.from('platform_settings').select('id').eq('id', 1).limit(1),
          supabase.from('platform_admins').select('user_id').limit(1),
          supabase.from('platform_banks').select('id').eq('is_active', true).limit(1),
        ]);

        readiness.databaseReachable = !citiesRes.error;
        readiness.platformSettingsPresent =
          !settingsRes.error && Array.isArray(settingsRes.data) && settingsRes.data.length > 0;
        readiness.hasPlatformAdmin =
          !adminsRes.error && Array.isArray(adminsRes.data) && adminsRes.data.length > 0;
        readiness.hasActivePlatformBanks =
          !banksRes.error && Array.isArray(banksRes.data) && banksRes.data.length > 0;
      } catch {
        readiness.databaseReachable = false;
        readiness.platformSettingsPresent = false;
        readiness.hasPlatformAdmin = false;
        readiness.hasActivePlatformBanks = false;
      }
    }
  }

  return res.json({
    status: 'ok',
    service: 'karya-morocco-spa',
    timestamp: new Date().toISOString(),
    readiness,
  });
}
