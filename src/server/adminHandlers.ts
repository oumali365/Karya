import crypto from 'node:crypto';
import {
  getClientIp,
  getCorrelationId,
  getHeader,
  getQueryParam,
  parseJsonBody,
  setNoStoreHeaders,
  type ApiRequest,
  type ApiResponse,
} from './http.ts';
import {
  ADMIN_COOKIE_NAME,
  ADMIN_SESSION_TTL_MS,
  appendSetCookie,
  buildCookieAttributes,
  checkRateLimit,
  createSignedToken,
  parseCookies,
  resetRateLimit,
  safeSecretCompare,
  sanitizeDatabaseErrorMessage,
  verifyCsrfProtection,
  verifySignedToken,
} from './security.ts';
import { getSupabaseServiceClient } from './supabaseAdmin.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// In-memory revocation cache for fast immediate rejection within active worker instances
// (persisted across serverless instances via public.admin_sessions when forward migration 0012 is applied).
const revokedAdminTokenHashes = new Map<string, number>();

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value.trim());
}

function hashAdminToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

function parseAdminTokenExpiry(token: string): number | null {
  const parts = token.split('.');
  if (parts.length !== 4) return null;
  const expiresAt = Number(parts[1]);
  return Number.isFinite(expiresAt) ? expiresAt : null;
}

function pruneRevokedAdminTokens(now = Date.now()): void {
  if (revokedAdminTokenHashes.size === 0) return;
  for (const [hash, expiresAt] of revokedAdminTokenHashes.entries()) {
    if (expiresAt <= now) {
      revokedAdminTokenHashes.delete(hash);
    }
  }
}

function isMissingAdminSessionsSchemaError(
  error: { code?: string; message?: string } | null | undefined,
): boolean {
  if (!error) return false;
  const code = (error.code || '').toUpperCase();
  const msg = (error.message || '').toLowerCase();
  return (
    code === '42P01' ||
    code === '42883' ||
    code === 'PGRST202' ||
    code === 'PGRST205' ||
    (msg.includes('admin_sessions') &&
      (msg.includes('does not exist') || msg.includes('could not find'))) ||
    (msg.includes('register_admin_session') &&
      (msg.includes('does not exist') || msg.includes('could not find'))) ||
    (msg.includes('revoke_admin_session') &&
      (msg.includes('does not exist') || msg.includes('could not find')))
  );
}

async function registerIssuedAdminToken(
  token: string,
  supabase: ReturnType<typeof getSupabaseServiceClient>,
): Promise<void> {
  if (!supabase || typeof supabase.rpc !== 'function') return;
  const tokenHash = hashAdminToken(token);
  const expiresAtMs = parseAdminTokenExpiry(token) ?? Date.now() + ADMIN_SESSION_TTL_MS;
  try {
    const rpcRes = (await supabase.rpc('register_admin_session', {
      p_token_hash: tokenHash,
      p_expires_at: new Date(expiresAtMs).toISOString(),
      p_auth_mode: 'pin',
    })) as { error?: { code?: string; message?: string } | null } | undefined;

    if (rpcRes?.error && !isMissingAdminSessionsSchemaError(rpcRes.error)) {
      console.warn(
        '[AdminSession RegisterWarning]',
        sanitizeDatabaseErrorMessage(rpcRes.error.message, 'register_admin_session_failed'),
      );
    }
  } catch (err) {
    console.warn(
      '[AdminSession RegisterWarning]',
      sanitizeDatabaseErrorMessage(
        err instanceof Error ? err.message : undefined,
        'register_admin_session_exception',
      ),
    );
  }
}

async function revokeAdminToken(
  token: string,
  supabase: ReturnType<typeof getSupabaseServiceClient>,
): Promise<void> {
  pruneRevokedAdminTokens();
  const tokenHash = hashAdminToken(token);
  const expiresAtMs = parseAdminTokenExpiry(token) ?? Date.now() + ADMIN_SESSION_TTL_MS;
  revokedAdminTokenHashes.set(tokenHash, expiresAtMs);

  if (!supabase || typeof supabase.rpc !== 'function') return;
  try {
    const rpcRes = (await supabase.rpc('revoke_admin_session', {
      p_token_hash: tokenHash,
      p_expires_at: new Date(expiresAtMs).toISOString(),
    })) as { error?: { code?: string; message?: string } | null } | undefined;

    if (rpcRes?.error && !isMissingAdminSessionsSchemaError(rpcRes.error)) {
      console.warn(
        '[AdminSession RevokeWarning]',
        sanitizeDatabaseErrorMessage(rpcRes.error.message, 'revoke_admin_session_failed'),
      );
    }
  } catch (err) {
    console.warn(
      '[AdminSession RevokeWarning]',
      sanitizeDatabaseErrorMessage(
        err instanceof Error ? err.message : undefined,
        'revoke_admin_session_exception',
      ),
    );
  }
}

async function isAdminTokenRevoked(
  token: string,
  supabase: ReturnType<typeof getSupabaseServiceClient>,
): Promise<boolean> {
  const now = Date.now();
  pruneRevokedAdminTokens(now);
  const tokenHash = hashAdminToken(token);

  if (revokedAdminTokenHashes.has(tokenHash)) {
    return true;
  }

  if (!supabase || typeof supabase.from !== 'function') {
    return false;
  }

  try {
    const tableQuery = supabase.from('admin_sessions') as unknown as
      | {
          select?: (cols: string) => {
            eq?: (
              col: string,
              val: string,
            ) => {
              maybeSingle?: () => Promise<{
                data?: {
                  token_hash?: string;
                  expires_at?: string | null;
                  revoked_at?: string | null;
                } | null;
                error?: { code?: string; message?: string } | null;
              }>;
            };
          };
        }
      | undefined;

    const selectQuery =
      typeof tableQuery?.select === 'function'
        ? tableQuery.select('token_hash, expires_at, revoked_at')
        : null;
    const eqQuery =
      typeof selectQuery?.eq === 'function' ? selectQuery.eq('token_hash', tokenHash) : null;

    if (typeof eqQuery?.maybeSingle !== 'function') {
      return false;
    }

    const { data, error } = await eqQuery.maybeSingle();
    if (error) {
      if (isMissingAdminSessionsSchemaError(error)) {
        return false;
      }
      // Fail closed on unexpected database lookup errors
      return true;
    }

    if (data?.revoked_at) {
      const expiresAtMs =
        (data.expires_at ? new Date(data.expires_at).getTime() : NaN) ||
        parseAdminTokenExpiry(token) ||
        now + ADMIN_SESSION_TTL_MS;
      revokedAdminTokenHashes.set(tokenHash, expiresAtMs);
      return true;
    }

    if (data?.expires_at && new Date(data.expires_at).getTime() <= now) {
      return true;
    }
  } catch {
    return true;
  }

  return false;
}

interface AdminAuthContext {
  authenticated: boolean;
  mode: 'pin' | 'supabase' | null;
  email: string | null;
}

async function resolveAdminContext(req: ApiRequest): Promise<AdminAuthContext> {
  const cookies = parseCookies(getHeader(req, 'cookie'));
  const authHeader = getHeader(req, 'authorization');
  const bearerToken =
    authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;
  const cookieToken = cookies[ADMIN_COOKIE_NAME];

  const supabase = getSupabaseServiceClient();

  // 1. Check HMAC-signed admin cookie or signed bearer token (rejecting revoked sessions)
  const cookieSignedValid = verifySignedToken(cookieToken, 'admin').valid;
  if (cookieSignedValid && cookieToken && !(await isAdminTokenRevoked(cookieToken, supabase))) {
    return { authenticated: true, mode: 'pin', email: null };
  }

  const bearerSignedValid = verifySignedToken(bearerToken, 'admin').valid;
  if (bearerSignedValid && bearerToken && !(await isAdminTokenRevoked(bearerToken, supabase))) {
    return { authenticated: true, mode: 'pin', email: null };
  }

  // 2. Check Supabase JWT Bearer token against platform_admins
  if (bearerToken && !bearerSignedValid && supabase) {
    const { data: userRes, error: userErr } = await supabase.auth.getUser(bearerToken);
    const email = userRes?.user?.email?.trim().toLowerCase();
    const userId = userRes?.user?.id;
    if (!userErr && userId && email && typeof supabase.from === 'function') {
      const { data: adminRow, error: adminErr } = await supabase
        .from('platform_admins')
        .select('user_id, email')
        .eq('user_id', userId)
        .ilike('email', email)
        .maybeSingle();
      if (
        !adminErr &&
        adminRow &&
        adminRow.user_id === userId &&
        typeof adminRow.email === 'string' &&
        adminRow.email.trim().toLowerCase() === email
      ) {
        return { authenticated: true, mode: 'supabase', email };
      }
    }
  }

  return { authenticated: false, mode: null, email: null };
}

export async function handleAdminSession(req: ApiRequest, res: ApiResponse) {
  getCorrelationId(req, res);
  setNoStoreHeaders(res);
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const ctx = await resolveAdminContext(req);
  return res.json(ctx);
}

export async function handleAdminVerifyPin(req: ApiRequest, res: ApiResponse) {
  const correlationId = getCorrelationId(req, res);
  setNoStoreHeaders(res);
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  if (!verifyCsrfProtection(req)) {
    return res.status(403).json({ ok: false, error: 'طلب غير موثق المصدر.' });
  }

  const clientIp = getClientIp(req);
  const rl = await checkRateLimit(`admin-pin:${clientIp}`, 6, 15 * 60 * 1000);
  if (rl.unavailable) {
    return res.status(503).json({
      ok: false,
      correlationId,
      error: 'الخدمة غير متاحة مؤقتاً. يرجى المحاولة لاحقاً.',
    });
  }
  if (!rl.allowed) {
    return res.status(429).json({
      ok: false,
      error: `تم تجاوز عدد محاولات الدخول المسموح بها. يرجى الانتظار ${rl.retryAfterSec} ثانية.`,
    });
  }

  const body = parseJsonBody<{ pin?: unknown }>(req);
  const submittedPin = typeof body.pin === 'string' ? body.pin.trim() : '';
  if (!submittedPin) {
    return res.status(400).json({ ok: false, error: 'يرجى إدخال الرمز السري للإدارة.' });
  }

  const configuredPin = (process.env.ADMIN_PIN || '').trim();
  let verified = false;

  if (configuredPin) {
    verified = safeSecretCompare(submittedPin, configuredPin);
    if (!verified) {
      return res.status(401).json({
        ok: false,
        error: 'الرمز السري غير صحيح. يرجى التحقق والمحاولة مرة أخرى.',
      });
    }
  } else {
    const supabase = getSupabaseServiceClient();
    if (!supabase) {
      return res.status(503).json({
        ok: false,
        notConfigured: true,
        correlationId,
        error:
          'لم يتم تفعيل الرمز السري للإدارة بعد (عبر متغير الخادم ADMIN_PIN أو تهيئة service_role للتحقق عبر verify_admin_pin).',
      });
    }

    const { data, error } = await supabase.rpc('verify_admin_pin', { p_pin: submittedPin });
    if (error) {
      return res.status(500).json({
        ok: false,
        correlationId,
        error: sanitizeDatabaseErrorMessage(
          error.message,
          'تعذر التحقق من الرمز السري للإدارة حالياً.',
        ),
      });
    }

    if (data === true) {
      verified = true;
    } else {
      return res.status(401).json({
        ok: false,
        error: 'الرمز السري غير صحيح. يرجى التحقق والمحاولة مرة أخرى.',
      });
    }
  }

  await resetRateLimit(`admin-pin:${clientIp}`);
  const token = createSignedToken('admin', ADMIN_SESSION_TTL_MS);
  await registerIssuedAdminToken(token, getSupabaseServiceClient());
  appendSetCookie(
    res,
    `${ADMIN_COOKIE_NAME}=${encodeURIComponent(token)}; ${buildCookieAttributes(req, Math.floor(ADMIN_SESSION_TTL_MS / 1000))}`,
  );
  return res.json({ ok: true, token });
}

export async function handleAdminLogout(req: ApiRequest, res: ApiResponse) {
  getCorrelationId(req, res);
  setNoStoreHeaders(res);
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  if (!verifyCsrfProtection(req)) {
    return res.status(403).json({ ok: false, error: 'طلب غير موثق المصدر.' });
  }

  const cookies = parseCookies(getHeader(req, 'cookie'));
  const authHeader = getHeader(req, 'authorization');
  const bearerToken =
    authHeader && authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : undefined;

  const candidateTokens = [cookies[ADMIN_COOKIE_NAME], bearerToken].filter(
    (t): t is string => Boolean(t && t.trim()),
  );

  const supabase = getSupabaseServiceClient();
  for (const token of new Set(candidateTokens)) {
    if (verifySignedToken(token, 'admin').valid) {
      await revokeAdminToken(token, supabase);
    }
  }

  appendSetCookie(res, `${ADMIN_COOKIE_NAME}=; ${buildCookieAttributes(req, 0)}`);
  return res.json({ ok: true });
}

export async function handleAdminDashboard(req: ApiRequest, res: ApiResponse) {
  const correlationId = getCorrelationId(req, res);
  setNoStoreHeaders(res);
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const ctx = await resolveAdminContext(req);
  if (!ctx.authenticated) {
    return res.status(401).json({ error: 'جلسة الإدارة غير صالحة أو منتهية.' });
  }

  const supabase = getSupabaseServiceClient();
  if (!supabase) {
    return res.status(503).json({
      notConfigured: true,
      error: 'متغيرات الخادم SUPABASE_URL و SUPABASE_SERVICE_ROLE_KEY غير مضبوطة بعد.',
    });
  }

  const configuredPin = (process.env.ADMIN_PIN || '').trim();
  const banksPromise =
    typeof supabase.from === 'function'
      ? supabase
          .from('platform_banks')
          .select(
            'id, code, short_name, display_name_ar, account_holder_name, rib, logo_url, channel_type, sort_order, is_active, created_at',
          )
          .order('sort_order', { ascending: true })
          .order('created_at', { ascending: true })
      : Promise.resolve({ data: [], error: null });

  const [{ data, error }, metricsRes, banksRes] = await Promise.all([
    supabase.rpc('admin_get_dashboard_data', {
      p_admin_pin: configuredPin || null,
    }),
    supabase.rpc('get_operational_metrics'),
    banksPromise,
  ]);

  if (error) {
    return res.status(400).json({
      error: sanitizeDatabaseErrorMessage(error.message, 'تعذر تحميل بيانات لوحة الإدارة.'),
      correlationId,
    });
  }

  const parseBoundedInt = (
    raw: string | undefined,
    fallback: number,
    min: number,
    max: number,
  ): number => {
    if (!raw) return fallback;
    const parsed = Number.parseInt(raw, 10);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
  };

  const bookingsLimit = parseBoundedInt(getQueryParam(req, 'bookingsLimit'), 200, 1, 500);
  const bookingsOffset = parseBoundedInt(getQueryParam(req, 'bookingsOffset'), 0, 0, 100_000);
  const payoutsLimit = parseBoundedInt(getQueryParam(req, 'payoutsLimit'), 200, 1, 500);
  const payoutsOffset = parseBoundedInt(getQueryParam(req, 'payoutsOffset'), 0, 0, 100_000);

  const payload = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const allBookings = Array.isArray(payload.bookings) ? payload.bookings : [];
  const allPayouts = Array.isArray(payload.payouts) ? payload.payouts : [];
  const pagedBookings = allBookings.slice(bookingsOffset, bookingsOffset + bookingsLimit);
  const pagedPayouts = allPayouts.slice(payoutsOffset, payoutsOffset + payoutsLimit);

  return res.json({
    ...payload,
    bookings: pagedBookings,
    payouts: pagedPayouts,
    pagination: {
      bookingsTotal: allBookings.length,
      bookingsOffset,
      bookingsLimit,
      bookingsHasMore: bookingsOffset + pagedBookings.length < allBookings.length,
      payoutsTotal: allPayouts.length,
      payoutsOffset,
      payoutsLimit,
      payoutsHasMore: payoutsOffset + pagedPayouts.length < allPayouts.length,
    },
    platform_banks: !banksRes.error && Array.isArray(banksRes.data) ? banksRes.data : [],
    operational_metrics: !metricsRes.error ? metricsRes.data : null,
    correlationId,
  });
}

export async function handleAdminAction(req: ApiRequest, res: ApiResponse) {
  const correlationId = getCorrelationId(req, res);
  setNoStoreHeaders(res);
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (!verifyCsrfProtection(req)) {
    return res.status(403).json({ error: 'طلب غير موثق المصدر.' });
  }

  const ctx = await resolveAdminContext(req);
  if (!ctx.authenticated) {
    return res.status(401).json({ error: 'غير مصرح لك بهذه العملية.' });
  }

  const supabase = getSupabaseServiceClient();
  if (!supabase) {
    return res.status(503).json({
      notConfigured: true,
      error: 'متغيرات الخادم SUPABASE_URL و SUPABASE_SERVICE_ROLE_KEY غير مضبوطة بعد.',
    });
  }

  const body = parseJsonBody<{ action?: string; payload?: Record<string, any> }>(req);
  const action = body.action;
  const p = body.payload || {};
  const adminPin = (process.env.ADMIN_PIN || '').trim() || null;

  try {
    switch (action) {
      case 'verify_payment': {
        if (!isUuid(p.bookingId)) {
          return res.status(400).json({ error: 'معرف الحجز غير صالح.', correlationId });
        }
        const { data, error } = await supabase.rpc('admin_verify_payment', {
          p_booking_id: p.bookingId.trim(),
          p_admin_pin: adminPin,
          p_idempotency_key:
            typeof p.idempotencyKey === 'string' && p.idempotencyKey.trim()
              ? p.idempotencyKey.trim()
              : null,
        });
        if (error) return res.status(400).json({ error: sanitizeDatabaseErrorMessage(error.message, 'تعذر تنفيذ عملية الإدارة.'), correlationId });
        return res.json({ ok: true, data, correlationId });
      }

      case 'reject_payment': {
        if (!isUuid(p.bookingId)) {
          return res.status(400).json({ error: 'معرف الحجز غير صالح.', correlationId });
        }
        const reason = typeof p.reason === 'string' ? p.reason.trim() : '';
        if (!reason) {
          return res.status(400).json({ error: 'سبب رفض وصل الدفع إلزامي.', correlationId });
        }
        const { data, error } = await supabase.rpc('admin_reject_payment', {
          p_booking_id: p.bookingId.trim(),
          p_reason: reason,
          p_admin_pin: adminPin,
        });
        if (error) return res.status(400).json({ error: sanitizeDatabaseErrorMessage(error.message, 'تعذر تنفيذ عملية الإدارة.'), correlationId });
        return res.json({ ok: true, data, correlationId });
      }

      case 'resolve_dispute': {
        if (!isUuid(p.bookingId)) {
          return res.status(400).json({ error: 'معرف الحجز غير صالح.', correlationId });
        }
        const resolution = typeof p.resolution === 'string' ? p.resolution.trim().toLowerCase() : '';
        if (!['resolved_agency', 'resolved_customer', 'resolved_split'].includes(resolution)) {
          return res.status(400).json({ error: 'نوع حسم النزاع غير صالح.', correlationId });
        }
        const rawRefund = p.refundAmount ?? 0;
        const refundAmount = typeof rawRefund === 'number' ? rawRefund : Number(rawRefund);
        if (!Number.isFinite(refundAmount) || refundAmount < 0) {
          return res.status(400).json({ error: 'مبلغ الاسترداد غير صالح.', correlationId });
        }
        if (resolution === 'resolved_split' && refundAmount <= 0) {
          return res.status(400).json({
            error: 'يجب تحديد مبلغ استرداد أكبر من 0 عند تقسيم العربون.',
            correlationId,
          });
        }
        const { data, error } = await supabase.rpc('admin_resolve_dispute', {
          p_booking_id: p.bookingId.trim(),
          p_resolution: resolution,
          p_refund_amount:
            resolution === 'resolved_agency' ? 0 : Math.round(refundAmount * 100) / 100,
          p_reason: typeof p.reason === 'string' && p.reason.trim() ? p.reason.trim() : null,
          p_admin_pin: adminPin,
        });
        if (error) return res.status(400).json({ error: sanitizeDatabaseErrorMessage(error.message, 'تعذر تنفيذ عملية الإدارة.'), correlationId });
        return res.json({ ok: true, data, correlationId });
      }

      case 'allow_refund': {
        if (!isUuid(p.bookingId)) {
          return res.status(400).json({ error: 'معرف الحجز غير صالح.', correlationId });
        }
        const { data, error } = await supabase.rpc('admin_allow_refund', {
          p_booking_id: p.bookingId.trim(),
          p_admin_pin: adminPin,
        });
        if (error) return res.status(400).json({ error: sanitizeDatabaseErrorMessage(error.message, 'تعذر تنفيذ عملية الإدارة.'), correlationId });
        return res.json({ ok: true, data, correlationId });
      }

      case 'mark_payout_sent': {
        if (!isUuid(p.payoutId)) {
          return res.status(400).json({ error: 'معرف عملية الاسترجاع غير صالح.', correlationId });
        }
        const bankTransferReference =
          typeof p.bankTransferReference === 'string' ? p.bankTransferReference.trim() : '';
        if (!bankTransferReference) {
          return res.status(400).json({
            error: 'مرجع التحويل البنكي الخارجي إلزامي لتوثيق الإرسال اليدوي.',
            correlationId,
          });
        }
        const { data, error } = await supabase.rpc('admin_mark_payout_sent', {
          p_payout_id: p.payoutId.trim(),
          p_admin_pin: adminPin,
          p_idempotency_key:
            typeof p.idempotencyKey === 'string' && p.idempotencyKey.trim()
              ? p.idempotencyKey.trim()
              : null,
          p_bank_transfer_reference: bankTransferReference,
        });
        if (error) return res.status(400).json({ error: sanitizeDatabaseErrorMessage(error.message, 'تعذر تنفيذ عملية الإدارة.'), correlationId });
        return res.json({ ok: true, data, correlationId });
      }

      case 'upsert_platform_bank': {
        if (p.id !== undefined && p.id !== null && p.id !== '' && !isUuid(p.id)) {
          return res.status(400).json({ error: 'معرف البنك غير صالح.', correlationId });
        }
        const code = typeof p.code === 'string' ? p.code.trim().toUpperCase() : '';
        const shortName = typeof p.shortName === 'string' ? p.shortName.trim() : '';
        const displayNameAr = typeof p.displayNameAr === 'string' ? p.displayNameAr.trim() : '';
        const accountHolderName =
          typeof p.accountHolderName === 'string' ? p.accountHolderName.trim() : '';
        const rib = typeof p.rib === 'string' ? p.rib.trim() : '';
        if (!code || !shortName || !displayNameAr || !accountHolderName || !rib) {
          return res.status(400).json({
            error: 'جميع حقول البنك أو قناة الأداء الأساسية إلزامية.',
            correlationId,
          });
        }
        const sortOrder =
          p.sortOrder === undefined || p.sortOrder === null || p.sortOrder === ''
            ? 0
            : Number(p.sortOrder);
        if (!Number.isInteger(sortOrder) || sortOrder < 0) {
          return res.status(400).json({
            error: 'ترتيب العرض يجب أن يكون عدداً صحيحاً غير سالب.',
            correlationId,
          });
        }
        const { data, error } = await supabase.rpc('admin_upsert_platform_bank', {
          p_id: p.id ? String(p.id).trim() : null,
          p_code: code,
          p_short_name: shortName,
          p_display_name_ar: displayNameAr,
          p_account_holder_name: accountHolderName,
          p_rib: rib,
          p_logo_url: typeof p.logoUrl === 'string' && p.logoUrl.trim() ? p.logoUrl.trim() : null,
          p_channel_type:
            typeof p.channelType === 'string' && p.channelType.trim()
              ? p.channelType.trim()
              : 'bank',
          p_sort_order: sortOrder,
          p_is_active: p.isActive ?? true,
          p_admin_pin: adminPin,
        });
        if (error) return res.status(400).json({ error: sanitizeDatabaseErrorMessage(error.message, 'تعذر تنفيذ عملية الإدارة.'), correlationId });
        return res.json({ ok: true, data, correlationId });
      }

      case 'toggle_platform_bank': {
        if (!isUuid(p.bankId)) {
          return res.status(400).json({ error: 'معرف البنك غير صالح.', correlationId });
        }
        if (typeof p.isActive !== 'boolean') {
          return res.status(400).json({ error: 'حالة تفعيل البنك غير صالحة.', correlationId });
        }
        const { data, error } = await supabase.rpc('admin_toggle_platform_bank', {
          p_bank_id: p.bankId.trim(),
          p_is_active: p.isActive,
          p_admin_pin: adminPin,
        });
        if (error) return res.status(400).json({ error: sanitizeDatabaseErrorMessage(error.message, 'تعذر تنفيذ عملية الإدارة.'), correlationId });
        return res.json({ ok: true, data, correlationId });
      }

      case 'verify_agency': {
        const { data, error } = await supabase.rpc('admin_verify_agency', {
          p_agency_id: p.agencyId,
          p_status: p.status,
          p_admin_pin: adminPin,
        });
        if (error) return res.status(400).json({ error: sanitizeDatabaseErrorMessage(error.message, 'تعذر تنفيذ عملية الإدارة.'), correlationId });
        return res.json({ ok: true, data, correlationId });
      }

      case 'reset_agency_pin': {
        const { data, error } = await supabase.rpc('admin_reset_agency_pin', {
          p_agency_id: p.agencyId,
          p_new_pin: p.newPin,
          p_admin_pin: adminPin,
        });
        if (error) return res.status(400).json({ error: sanitizeDatabaseErrorMessage(error.message, 'تعذر تنفيذ عملية الإدارة.'), correlationId });
        return res.json({ ok: true, data, correlationId });
      }

      case 'reassign_booking': {
        const { data, error } = await supabase.rpc('admin_reassign_booking', {
          p_booking_id: p.bookingId,
          p_target_car_id: p.targetCarId,
          p_admin_pin: adminPin,
        });
        if (error) return res.status(400).json({ error: sanitizeDatabaseErrorMessage(error.message, 'تعذر تنفيذ عملية الإدارة.'), correlationId });
        return res.json({ ok: true, data, correlationId });
      }

      case 'manage_agency_perks': {
        if (!isUuid(p.agencyId)) {
          return res.status(400).json({ error: 'معرف الوكالة غير صالح.', correlationId });
        }
        let commissionOverride: number | null = null;
        if (p.commission_override !== null && p.commission_override !== undefined) {
          const parsed = Number(p.commission_override);
          if (!Number.isFinite(parsed) || parsed < 0 || parsed > 0.5) {
            return res.status(400).json({
              error:
                'نسبة العمولة المخصصة يجب أن تكون بين 0.01 (1%) و 0.50 (50%)، أو 0 لاستعادة النسبة العامة.',
              correlationId,
            });
          }
          commissionOverride = parsed === 0 ? 0 : Math.round(parsed * 10000) / 10000;
        }
        const { data, error } = await supabase.rpc('admin_manage_agency_perks', {
          p_agency_id: p.agencyId.trim(),
          p_admin_pin: adminPin,
          p_is_trusted_badge: p.is_trusted_badge ?? null,
          p_boost_priority: p.boost_priority ?? null,
          p_commission_override: commissionOverride,
          p_restriction_level: p.restriction_level ?? null,
          p_reset_warnings: Boolean(p.reset_warnings),
        });
        if (error) return res.status(400).json({ error: sanitizeDatabaseErrorMessage(error.message, 'تعذر تنفيذ عملية الإدارة.'), correlationId });
        return res.json({ ok: true, data, correlationId });
      }

      case 'handle_complaint': {
        const { data, error } = await supabase.rpc('admin_handle_complaint', {
          p_complaint_id: p.complaintId,
          p_enforcement_action: p.enforcementAction,
          p_admin_note: p.adminNote || null,
          p_admin_pin: adminPin,
        });
        if (error) return res.status(400).json({ error: sanitizeDatabaseErrorMessage(error.message, 'تعذر تنفيذ عملية الإدارة.'), correlationId });
        return res.json({ ok: true, data, correlationId });
      }

      case 'update_platform_settings': {
        const { data, error } = await supabase.rpc('admin_update_platform_settings', {
          p_settings: p.settings,
          p_admin_pin: adminPin,
        });
        if (error) return res.status(400).json({ error: sanitizeDatabaseErrorMessage(error.message, 'تعذر تنفيذ عملية الإدارة.'), correlationId });
        return res.json({ ok: true, data, correlationId });
      }

      case 'upsert_catalog_car': {
        let finalImageUrl: string | null =
          typeof p.imageUrl === 'string' && p.imageUrl.trim() ? p.imageUrl.trim() : null;

        if (typeof p.imageBase64 === 'string' && p.imageBase64.length > 0) {
          const mime =
            typeof p.imageMime === 'string' &&
            ['image/jpeg', 'image/png', 'image/webp'].includes(p.imageMime)
              ? p.imageMime
              : 'image/jpeg';
          const ext = mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg';
          const buffer = Buffer.from(p.imageBase64, 'base64');
          if (buffer.byteLength > 5 * 1024 * 1024) {
            return res.status(400).json({ error: 'حجم الصورة يتجاوز الحد المسموح به (5 ميجابايت).' });
          }
          const slugBrand = String(p.brand || 'car')
            .toLowerCase()
            .replace(/[^a-z0-9_-]/g, '');
          const objectPath = `catalog/${slugBrand || 'car'}-${crypto.randomUUID()}.${ext}`;
          const { error: uploadErr } = await supabase.storage
            .from('car-photos')
            .upload(objectPath, buffer, { contentType: mime, upsert: false });
          if (uploadErr) {
            return res.status(400).json({
              error: sanitizeDatabaseErrorMessage(uploadErr.message, 'تعذر رفع صورة السيارة.'),
              correlationId,
            });
          }
          const { data: pubData } = supabase.storage.from('car-photos').getPublicUrl(objectPath);
          finalImageUrl = pubData.publicUrl;
        }

        const { data, error } = await supabase.rpc('admin_upsert_catalog_car', {
          p_brand: p.brand,
          p_model: p.model,
          p_category: p.category || 'Économique',
          p_seats: Number(p.seats || 5),
          p_default_fuel: p.defaultFuel || 'diesel',
          p_default_transmission: p.defaultTransmission || 'manual',
          p_image_url: finalImageUrl,
          p_admin_pin: adminPin,
        });
        if (error) return res.status(400).json({ error: sanitizeDatabaseErrorMessage(error.message, 'تعذر تنفيذ عملية الإدارة.'), correlationId });
        return res.json({ ok: true, data, correlationId });
      }

      case 'delete_catalog_car': {
        const { data, error } = await supabase.rpc('admin_delete_catalog_car', {
          p_catalog_id: p.catalogId,
          p_admin_pin: adminPin,
        });
        if (error) return res.status(400).json({ error: sanitizeDatabaseErrorMessage(error.message, 'تعذر تنفيذ عملية الإدارة.'), correlationId });
        return res.json({ ok: true, data, correlationId });
      }

      default:
        return res.status(400).json({ error: 'عملية الإدارة غير معروفة.', correlationId });
    }
  } catch (err) {
    return res.status(500).json({
      error: sanitizeDatabaseErrorMessage(
        err instanceof Error ? err.message : undefined,
        'حدث خطأ غير متوقع في الخادم.',
      ),
      correlationId,
    });
  }
}

export async function handleAdminReceiptUrl(req: ApiRequest, res: ApiResponse) {
  const correlationId = getCorrelationId(req, res);
  setNoStoreHeaders(res);
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const ctx = await resolveAdminContext(req);
  if (!ctx.authenticated) {
    return res.status(401).json({ error: 'غير مصرح لك بمعاينة وصولات الدفع.' });
  }

  const bookingId = getQueryParam(req, 'bookingId')?.trim();
  if (!bookingId || !/^[0-9a-fA-F-]{36}$/.test(bookingId)) {
    return res.status(400).json({ error: 'معرف الحجز غير صالح.' });
  }

  const supabase = getSupabaseServiceClient();
  if (!supabase) {
    return res.status(503).json({ error: 'بيئة الخادم غير مربوطة بـ Supabase.' });
  }

  const { data: booking, error: fetchErr } = await supabase
    .from('bookings')
    .select('id, booking_code, receipt_url')
    .eq('id', bookingId)
    .maybeSingle();

  if (fetchErr || !booking) {
    return res.status(404).json({ error: 'الحجز غير موجود.' });
  }

  const receiptPath = typeof booking.receipt_url === 'string' ? booking.receipt_url.trim() : '';
  if (!receiptPath || receiptPath.includes('..') || !receiptPath.startsWith('receipts/')) {
    return res.status(404).json({ error: 'لا يوجد وصل دفع صالح لهذا الحجز.' });
  }

  const { data: signed, error: signErr } = await supabase.storage
    .from('payment-receipts')
    .createSignedUrl(receiptPath, 90);

  if (signErr || !signed?.signedUrl) {
    return res.status(500).json({ error: 'تعذر إنشاء رابط معاينة مؤقت للوصل.', correlationId });
  }

  return res.json({
    ok: true,
    signedUrl: signed.signedUrl,
    expiresInSeconds: 90,
    isPdf: receiptPath.toLowerCase().endsWith('.pdf'),
  });
}
