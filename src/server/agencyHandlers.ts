import crypto from 'node:crypto';
import {
  getClientIp,
  getCorrelationId,
  getHeader,
  parseJsonBody,
  setNoStoreHeaders,
  type ApiRequest,
  type ApiResponse,
} from './http.ts';
import {
  AGENCY_COOKIE_NAME,
  AGENCY_SESSION_TTL_MS,
  appendSetCookie,
  buildCookieAttributes,
  checkRateLimit,
  createSignedToken,
  parseCookies,
  resetRateLimit,
  sanitizeDatabaseErrorMessage,
  verifyCsrfProtection,
  verifySignedToken,
} from './security.ts';
import { getSupabaseServiceClient } from './supabaseAdmin.ts';
import {
  AGENCY_LOGO_BUCKET,
  AGENCY_LOGO_MAX_BYTES,
  getAgencyLogoExtensionForMime,
  isValidAgencyLogoStoragePath,
  resolveAgencyLogoDisplayUrl,
} from '../lib/agencyLogo.ts';
import { normalizeVoucherLookupInput } from '../lib/bookingVoucher.ts';
import { verifyBookingVoucherQrToken } from './voucherSigning.ts';

const VOUCHER_ACTIVE_PII_STATUSES = new Set([
  'payment_verified',
  'confirmed',
  'ready_for_pickup',
  'car_delivered',
  'rental_in_progress',
]);

function getAgencyLogoSupabaseBaseUrl(): string | null {
  const raw = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  return raw || null;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_FUEL_TYPES = new Set(['diesel', 'essence', 'hybrid', 'electric']);
const ALLOWED_TRANSMISSIONS = new Set(['manual', 'automatic']);
const ALLOWED_CAR_STATUSES = new Set(['available', 'unavailable']);

interface AgencyCookiePayload {
  agencyId: string;
  sessionToken: string;
}

function encodeAgencyCookie(payload: AgencyCookiePayload): string {
  const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = createSignedToken(b64, AGENCY_SESSION_TTL_MS);
  return sig;
}

function decodeAgencyCookie(cookieValue: string | undefined): AgencyCookiePayload | null {
  if (!cookieValue) return null;
  const firstDot = cookieValue.indexOf('.');
  if (firstDot <= 0) return null;
  const b64 = cookieValue.slice(0, firstDot);
  const { valid } = verifySignedToken(cookieValue, b64);
  if (!valid) return null;

  try {
    const parsed = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8')) as AgencyCookiePayload;
    if (
      typeof parsed?.agencyId === 'string' &&
      parsed.agencyId.trim().length > 0 &&
      typeof parsed?.sessionToken === 'string' &&
      parsed.sessionToken.trim().length > 0
    ) {
      return {
        agencyId: parsed.agencyId.trim(),
        sessionToken: parsed.sessionToken.trim(),
      };
    }
    return null;
  } catch {
    return null;
  }
}

function extractBearerToken(req: ApiRequest): string | undefined {
  const authHeader = getHeader(req, 'authorization');
  if (!authHeader) return undefined;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();
  return token ? token : undefined;
}

async function resolveAgencySession(req: ApiRequest): Promise<AgencyCookiePayload | null> {
  const cookies = parseCookies(getHeader(req, 'cookie'));
  const bearer = extractBearerToken(req);

  return decodeAgencyCookie(cookies[AGENCY_COOKIE_NAME]) || decodeAgencyCookie(bearer);
}

type AgencyRpcFailureKind =
  | 'invalid_session'
  | 'suspended'
  | 'transient'
  | 'server_error';

interface NormalizedRpcError {
  code: string;
  status: number | null;
  message: string;
  name: string;
}

const TRANSIENT_HTTP_STATUSES = new Set([408, 429, 502, 503, 504, 520, 521, 522, 523, 524]);

const TRANSIENT_ERROR_CODES = new Set([
  '08000',
  '08001',
  '08003',
  '08004',
  '08006',
  '08007',
  '08P01',
  '40001',
  '40P01',
  '53000',
  '53100',
  '53200',
  '53300',
  '53400',
  '55P03',
  '57014',
  '57P01',
  '57P02',
  '57P03',
  '57P04',
  'PGRST000',
  'PGRST001',
  'PGRST002',
  'PGRST003',
  'ECONNREFUSED',
  'ECONNRESET',
  'ETIMEDOUT',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EPIPE',
  'ESOCKETTIMEDOUT',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
  'ABORT_ERR',
  'ERR_NETWORK',
]);

function normalizeRpcError(err: unknown): NormalizedRpcError {
  if (!err || typeof err !== 'object') {
    return {
      code: '',
      status: null,
      message: typeof err === 'string' ? err : '',
      name: '',
    };
  }
  const obj = err as Record<string, any>;
  const cause = obj.cause && typeof obj.cause === 'object' ? (obj.cause as Record<string, any>) : null;

  const rawCode =
    typeof obj.code === 'string' && obj.code.trim()
      ? obj.code
      : typeof cause?.code === 'string'
        ? cause.code
        : '';

  const rawStatus =
    typeof obj.status === 'number'
      ? obj.status
      : typeof obj.statusCode === 'number'
        ? obj.statusCode
        : typeof cause?.status === 'number'
          ? cause.status
          : null;

  const msgParts = [
    typeof obj.message === 'string' ? obj.message : '',
    typeof obj.details === 'string' ? obj.details : '',
    typeof cause?.message === 'string' ? cause.message : '',
  ].filter(Boolean);

  return {
    code: rawCode.trim().toUpperCase(),
    status: rawStatus !== null && Number.isFinite(rawStatus) ? rawStatus : null,
    message: msgParts.join(' '),
    name: typeof obj.name === 'string' ? obj.name : '',
  };
}

function isTransientMessage(lowerMsg: string): boolean {
  if (!lowerMsg) return false;
  return (
    lowerMsg.includes('econnrefused') ||
    lowerMsg.includes('econnreset') ||
    lowerMsg.includes('etimedout') ||
    lowerMsg.includes('enotfound') ||
    lowerMsg.includes('eai_again') ||
    lowerMsg.includes('ehostunreach') ||
    lowerMsg.includes('enetunreach') ||
    lowerMsg.includes('fetch failed') ||
    lowerMsg.includes('network') ||
    lowerMsg.includes('timeout') ||
    lowerMsg.includes('timed out') ||
    lowerMsg.includes('socket hang up') ||
    lowerMsg.includes('connection') ||
    lowerMsg.includes('unavailable') ||
    lowerMsg.includes('service_unavailable') ||
    lowerMsg.includes('bad gateway') ||
    lowerMsg.includes('gateway timeout') ||
    lowerMsg.includes('schema cache') ||
    lowerMsg.includes('too many clients')
  );
}

function classifyAgencyRpcError(err: unknown): AgencyRpcFailureKind {
  const { code, status, message, name } = normalizeRpcError(err);
  const lowerMsg = message.toLowerCase();

  // 1. Reliable transient infrastructure codes & HTTP statuses first
  if (
    TRANSIENT_ERROR_CODES.has(code) ||
    code.startsWith('08') ||
    code.startsWith('53') ||
    (status !== null && TRANSIENT_HTTP_STATUSES.has(status)) ||
    name === 'AbortError' ||
    name === 'TimeoutError'
  ) {
    return 'transient';
  }

  // 2. Explicit 5xx status (other than transient ones above) is a server error
  if (status !== null && status >= 500) {
    return 'server_error';
  }

  // 3. Non-P0001 SQL / PostgREST error codes (e.g. 42501, 42883, PGRST202) are server/schema failures,
  //    never transient connection errors unless caught above, and never invalid_session.
  if (code && code !== 'P0001') {
    return 'server_error';
  }

  // 4. Connection/network message fallback when no non-domain SQL code was provided
  if (isTransientMessage(lowerMsg)) {
    return 'transient';
  }

  // 5. Explicit domain failures from agency verification RPCs (code is '' or 'P0001')
  if (message.includes('موقوف') || lowerMsg.includes('suspended')) {
    return 'suspended';
  }

  if (
    message.includes('انتهت صلاحية جلسة') ||
    message.includes('تم إلغاؤها') ||
    message.includes('تعذر التحقق من جلسة') ||
    message.includes('تعذر التحقق من صلاحية الوكالة') ||
    message.includes('الوكالة غير موجودة') ||
    message.includes('عدم تطابق هوية الوكالة') ||
    lowerMsg.includes('session expired') ||
    lowerMsg.includes('session revoked')
  ) {
    return 'invalid_session';
  }

  // 6. Unknown error: fail safely as server_error without clearing cookie or marking session invalid
  return 'server_error';
}

interface SafeRpcOutcome<T = any> {
  data: T | null;
  error: unknown | null;
  failureKind: AgencyRpcFailureKind | null;
}

async function executeAgencyRpc<T = any>(
  call: () => PromiseLike<{ data: T; error: any }>,
): Promise<SafeRpcOutcome<T>> {
  try {
    const res = await call();
    if (res?.error) {
      return {
        data: null,
        error: res.error,
        failureKind: classifyAgencyRpcError(res.error),
      };
    }
    return {
      data: res?.data ?? null,
      error: null,
      failureKind: null,
    };
  } catch (thrown) {
    return {
      data: null,
      error: thrown,
      failureKind: classifyAgencyRpcError(thrown),
    };
  }
}

const SUSPENDED_AGENCY_ERROR =
  'حساب الوكالة موقوف حالياً ولا يمكن استخدام هذه الجلسة أو تنفيذ عمليات الوكالة.';

function isAgencySuspendedRow(row: Record<string, any> | null | undefined): boolean {
  if (!row) return false;
  return row.verification_status === 'suspended' || row.restriction_level === 'suspended';
}

function isSuspensionOrSessionError(message: string | undefined): boolean {
  if (!message) return false;
  return (
    message.includes('موقوف') ||
    message.toLowerCase().includes('suspended') ||
    message.includes('انتهت صلاحية جلسة') ||
    message.includes('تعذر التحقق من جلسة') ||
    message.includes('عدم تطابق هوية الوكالة')
  );
}

function mapAgencyProfile(row: Record<string, any>) {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    city: row.city,
    latitude: row.latitude,
    longitude: row.longitude,
    verification_status: row.verification_status,
    rating_avg: Number(row.rating_avg ?? 5),
    rating_count: Number(row.rating_count ?? 0),
    terms_accepted_at: row.terms_accepted_at,
    trust_score: Number(row.trust_score ?? 70),
    is_trusted_badge: Boolean(row.is_trusted_badge),
    restriction_level: row.restriction_level || 'none',
    strike_count: Number(row.strike_count ?? 0),
    warning_count: Number(row.warning_count ?? 0),
    commission_override:
      row.commission_override === null || row.commission_override === undefined
        ? null
        : Number(row.commission_override),
    completed_bookings_count: Number(row.completed_bookings_count ?? 0),
    cancelled_by_agency_count: Number(row.cancelled_by_agency_count ?? 0),
    boost_priority: Number(row.boost_priority ?? 0),
    additional_terms: row.additional_terms ?? null,
    logo_url: resolveAgencyLogoDisplayUrl(row.logo_url, getAgencyLogoSupabaseBaseUrl()),
  };
}


function isPlainRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
function textFieldError(p: Record<string, any>, key: string, max: number, required = false): string | null {
  const value = p[key];
  if (value === undefined || value === null) return required ? 'يرجى استكمال الحقول المطلوبة.' : null;
  if (typeof value !== 'string') return 'نوع أحد الحقول النصية غير صالح.';
  if (value.trim().length > max || (required && !value.trim())) return 'أحد الحقول النصية فارغ أو يتجاوز الطول المسموح.';
  return null;
}
function pinFieldError(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length >= 4 && value.trim().length <= 128 ? null : 'الرمز السري يجب أن يتكون من 4 إلى 128 حرفاً.';
}
function checklistError(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (!isPlainRecord(value)) return 'بيانات محضر التسليم أو الإرجاع غير صالحة.';
  if (!Array.isArray(value.checkedIds) || value.checkedIds.length > 100 || !value.checkedIds.every((x: unknown) => typeof x === 'string' && x.length <= 100)) return 'قائمة عناصر الفحص غير صالحة.';
  if (typeof value.odometerKm !== 'string' || value.odometerKm.length > 20 || (value.odometerKm.trim() !== '' && !/^\d{1,8}(?:\.\d{1,2})?$/.test(value.odometerKm.trim()))) return 'قراءة عداد السيارة غير صالحة.';
  if (!['1/4', '1/2', '3/4', '4/4', ''].includes(value.fuelLevel)) return 'مستوى الوقود غير صالح.';
  if (typeof value.notes !== 'string' || value.notes.length > 1000) return 'ملاحظات المحضر غير صالحة.';
  if (value.recordedBy !== 'agency') return 'مصدر تسجيل المحضر غير صالح.';
  if (typeof value.recordedAt !== 'string' || !Number.isFinite(Date.parse(value.recordedAt))) return 'تاريخ تسجيل المحضر غير صالح.';
  return null;
}
function validateAgencyActionPayload(action: string, p: Record<string, any>): string | null {
  const bookingActions = new Set(['respond_precheck','confirm_booking','reject_booking','ready_for_pickup','report_customer_issue','confirm_car_delivery','mark_rental_in_progress','confirm_car_return']);
  if (bookingActions.has(action) && (typeof p.bookingId !== 'string' || !UUID_REGEX.test(p.bookingId.trim()))) return 'معرف الحجز غير صالح.';
  switch (action) {
    case 'update_profile': {
      for (const [key,max] of [['name',120],['city',80],['phone',24]] as const) { const err=textFieldError(p,key,max,true); if(err)return err; }
      const phone=p.phone.trim(), digits=phone.replace(/\D/g,'');
      if (!/^\+?[0-9\s().-]+$/.test(phone) || digits.length<8 || digits.length>15) return 'رقم الهاتف غير صالح.';
      const lat=p.lat,lng=p.lng;
      if (!((lat===undefined&&lng===undefined)||(lat===null&&lng===null))) {
        if(typeof lat!=='number'||typeof lng!=='number'||!Number.isFinite(lat)||!Number.isFinite(lng)||lat < -90||lat>90||lng < -180||lng>180) return 'إحداثيات الموقع غير صالحة. يجب إدخال خط العرض والطول معاً.';
      }
      return textFieldError(p,'additionalTerms',2000);
    }
    case 'change_pin': {
      const a=pinFieldError(p.currentPin),b=pinFieldError(p.newPin); if(a)return a;if(b)return b;
      return p.currentPin.trim()===p.newPin.trim()?'يجب أن يكون الرمز السري الجديد مختلفاً عن الحالي.':null;
    }
    case 'delete_account': return pinFieldError(p.pin);
    case 'respond_precheck': if(!['available','unavailable'].includes(p.ackStatus))return 'حالة الاستجابة غير صالحة.'; return textFieldError(p,'note',500);
    case 'confirm_booking': return textFieldError(p,'note',500);
    case 'reject_booking': return textFieldError(p,'reason',500);
    case 'report_customer_issue': if(!['invalid_license','customer_no_show'].includes(p.issueType))return 'نوع التبليغ غير صالح.'; return textFieldError(p,'note',500);
    case 'confirm_car_delivery':
    case 'confirm_car_return': {
      const err=checklistError(p.checklist); if(err)return err;
      if(action==='confirm_car_return'&&p.completeImmediately!==undefined&&typeof p.completeImmediately!=='boolean')return 'قيمة إتمام الإرجاع غير صالحة.';
      return null;
    }
    case 'request_logo_upload': {
      if (!getAgencyLogoExtensionForMime(p.contentType)) {
        return 'نوع ملف الشعار غير مدعوم. يُسمح فقط بصيغ PNG أو WebP أو JPG.';
      }
      const fileSize =
        typeof p.fileSize === 'number' || typeof p.fileSize === 'string'
          ? Number(p.fileSize)
          : Number.NaN;
      if (!Number.isFinite(fileSize) || fileSize <= 0 || fileSize > AGENCY_LOGO_MAX_BYTES) {
        return 'حجم ملف الشعار غير صالح (الحد الأقصى 2 ميجابايت).';
      }
      return null;
    }
    case 'set_logo': {
      if (p.logoPath === undefined || p.logoPath === null) {
        return null;
      }
      if (typeof p.logoPath !== 'string') {
        return 'مسار الشعار غير صالح.';
      }
      const trimmed = p.logoPath.trim();
      if (!trimmed) {
        return null;
      }
      if (!isValidAgencyLogoStoragePath(trimmed)) {
        return 'مسار الشعار غير صالح.';
      }
      return null;
    }
    case 'verify_voucher': {
      const rawLookup = p.lookupInput ?? p.qrToken ?? p.bookingCode;
      if (!normalizeVoucherLookupInput(rawLookup)) {
        return 'يرجى إدخال رمز الحجز (KRY-...) أو مسح رمز التحقق QR بشكل صحيح.';
      }
      return null;
    }
    case 'ready_for_pickup': case 'mark_rental_in_progress': case 'add_car': case 'update_car': case 'delete_car': return null;
    default: return 'عملية الوكالة غير معروفة.';
  }
}

function failAgencyActionRpc(
  req: ApiRequest,
  res: ApiResponse,
  error: { message?: string } | null | undefined,
  fallback: string,
  correlationId: string,
) {
  const failureKind = classifyAgencyRpcError(error);
  if (failureKind === 'suspended' || failureKind === 'invalid_session') {
    appendSetCookie(res, AGENCY_COOKIE_NAME + '=; ' + buildCookieAttributes(req, 0));
  }
  const isDomainRejection = normalizeRpcError(error).code === 'P0001';
  const status = failureKind === 'suspended' ? 403 : failureKind === 'invalid_session' ? 401 : failureKind === 'transient' ? 503 : isDomainRejection ? 400 : 500;
  const message = failureKind === 'suspended' ? SUSPENDED_AGENCY_ERROR : failureKind === 'invalid_session' ? 'انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجدداً.' : isDomainRejection ? sanitizeDatabaseErrorMessage(error?.message, fallback) : fallback;
  return res.status(status).json({ error: message, correlationId });
}

export async function handleAgencySession(req: ApiRequest, res: ApiResponse) {
  const correlationId = getCorrelationId(req, res);
  setNoStoreHeaders(res);
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed', correlationId });
  }

  const sess = await resolveAgencySession(req);
  if (!sess) {
    return res.json({ authenticated: false, agency: null });
  }

  const supabase = getSupabaseServiceClient();
  if (!supabase) {
    return res.status(503).json({
      ok: false,
      transient: true,
      notConfigured: true,
      error: 'تعذر التحقق من الجلسة مؤقتاً بسبب عدم توفر خدمة قاعدة البيانات.',
      correlationId,
    });
  }

  const verifyOut = await executeAgencyRpc(() =>
    supabase.rpc('verify_agency_session_token', {
      p_session_token: sess.sessionToken,
    }),
  );

  if (verifyOut.failureKind) {
    if (verifyOut.failureKind === 'invalid_session') {
      appendSetCookie(res, `${AGENCY_COOKIE_NAME}=; ${buildCookieAttributes(req, 0)}`);
      return res.json({ authenticated: false, agency: null, correlationId });
    }
    if (verifyOut.failureKind === 'suspended') {
      appendSetCookie(res, `${AGENCY_COOKIE_NAME}=; ${buildCookieAttributes(req, 0)}`);
      return res.status(403).json({
        authenticated: false,
        agency: null,
        suspended: true,
        error: SUSPENDED_AGENCY_ERROR,
        correlationId,
      });
    }
    if (verifyOut.failureKind === 'transient') {
      return res.status(503).json({
        ok: false,
        transient: true,
        error: 'تعذر الاتصال بخدمة التحقق من الجلسة مؤقتاً. يرجى المحاولة مرة أخرى.',
        correlationId,
      });
    }
    return res.status(500).json({
      ok: false,
      transient: true,
      error: 'حدث خطأ مؤقت في الخادم أثناء التحقق من الجلسة.',
      correlationId,
    });
  }

  const row = Array.isArray(verifyOut.data) ? verifyOut.data[0] : verifyOut.data;
  if (!row || !row.id) {
    appendSetCookie(res, `${AGENCY_COOKIE_NAME}=; ${buildCookieAttributes(req, 0)}`);
    return res.json({ authenticated: false, agency: null, correlationId });
  }

  if (isAgencySuspendedRow(row)) {
    appendSetCookie(res, `${AGENCY_COOKIE_NAME}=; ${buildCookieAttributes(req, 0)}`);
    return res.status(403).json({
      authenticated: false,
      agency: null,
      suspended: true,
      error: SUSPENDED_AGENCY_ERROR,
      correlationId,
    });
  }

  return res.json({
    authenticated: true,
    agency: mapAgencyProfile(row),
    correlationId,
  });
}

export async function handleAgencyAuth(req: ApiRequest, res: ApiResponse) {
  const correlationId = getCorrelationId(req, res);
  setNoStoreHeaders(res);
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed' });
  }

  if (!verifyCsrfProtection(req)) {
    return res.status(403).json({ ok: false, error: 'طلب غير موثق المصدر.' });
  }

  const clientIp = getClientIp(req);
  const rl = await checkRateLimit(`agency-auth:${clientIp}`, 10, 15 * 60 * 1000);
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
      error: `تم تجاوز عدد المحاولات المسموح بها. يرجى الانتظار ${rl.retryAfterSec} ثانية.`,
    });
  }

  const supabase = getSupabaseServiceClient();
  if (!supabase) {
    return res.status(503).json({
      ok: false,
      notConfigured: true,
      error: 'متغيرات الخادم SUPABASE_URL و SUPABASE_SERVICE_ROLE_KEY غير مضبوطة بعد.',
    });
  }

  const body = parseJsonBody<{
    mode?: 'login' | 'register';
    phone?: string;
    pin?: string;
    name?: string;
    city?: string;
    lat?: number | null;
    lng?: number | null;
    termsAccepted?: boolean;
  }>(req);

  const mode = body.mode === 'register' ? 'register' : 'login';
  const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
  const pin = typeof body.pin === 'string' ? body.pin.trim() : '';

  if (!phone || !pin) {
    return res.status(400).json({ ok: false, error: 'يرجى إدخال رقم الهاتف والرمز السري.' });
  }

  const rpcResult =
    mode === 'login'
      ? await supabase.rpc('login_agency_by_phone', { p_phone: phone, p_pin: pin })
      : await supabase.rpc('register_agency_by_phone', {
          p_name: (body.name || '').trim(),
          p_phone: phone,
          p_city: (body.city || 'Casablanca').trim(),
          p_pin: pin,
          p_lat: body.lat ?? null,
          p_lng: body.lng ?? null,
          p_terms_accepted: Boolean(body.termsAccepted),
        });

  if (rpcResult.error) {
    const suspended = isSuspensionOrSessionError(rpcResult.error.message);
    return res.status(suspended ? 403 : 401).json({
      ok: false,
      error: sanitizeDatabaseErrorMessage(
        rpcResult.error.message,
        'تعذر التحقق من بيانات الوكالة.',
      ),
      correlationId,
    });
  }

  const rows = Array.isArray(rpcResult.data) ? rpcResult.data : [rpcResult.data];
  const row = rows[0] as Record<string, any> | undefined;
  if (!row || !row.id || !row.session_token) {
    return res.status(401).json({ ok: false, error: 'رقم الهاتف أو الرمز السري غير صحيح.' });
  }

  if (isAgencySuspendedRow(row)) {
    appendSetCookie(res, `${AGENCY_COOKIE_NAME}=; ${buildCookieAttributes(req, 0)}`);
    return res.status(403).json({
      ok: false,
      error: 'حساب الوكالة موقوف حالياً ولا يمكن تسجيل الدخول. يرجى التواصل مع إدارة المنصة.',
      correlationId,
    });
  }

  await resetRateLimit(`agency-auth:${clientIp}`);
  const cookieToken = encodeAgencyCookie({
    agencyId: String(row.id),
    sessionToken: String(row.session_token),
  });

  appendSetCookie(
    res,
    `${AGENCY_COOKIE_NAME}=${encodeURIComponent(cookieToken)}; ${buildCookieAttributes(req, Math.floor(AGENCY_SESSION_TTL_MS / 1000))}`,
  );

  const { session_token: _omit, ...agencyProfile } = row;
  let rawLogoUrl = agencyProfile.logo_url;
  if (rawLogoUrl === undefined && mode === 'login' && typeof (supabase as any).from === 'function') {
    try {
      const { data: logoRow } = await (supabase as any)
        .from('agencies')
        .select('logo_url')
        .eq('id', row.id)
        .maybeSingle();
      rawLogoUrl = logoRow?.logo_url ?? null;
    } catch {
      rawLogoUrl = null;
    }
  }

  return res.json({
    ok: true,
    agency: {
      ...agencyProfile,
      ...mapAgencyProfile({
        ...agencyProfile,
        logo_url: rawLogoUrl,
      }),
    },
    sessionToken: cookieToken,
    correlationId,
  });
}

export async function handleAgencyLogout(req: ApiRequest, res: ApiResponse) {
  const correlationId = getCorrelationId(req, res);
  setNoStoreHeaders(res);
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed', correlationId });
  }

  if (!verifyCsrfProtection(req)) {
    return res.status(403).json({ ok: false, error: 'طلب غير موثق المصدر.', correlationId });
  }

  const cookies = parseCookies(getHeader(req, 'cookie'));
  const cookiePayload = decodeAgencyCookie(cookies[AGENCY_COOKIE_NAME]);
  const bearerPayload = decodeAgencyCookie(extractBearerToken(req));

  const uniqueSessionTokens = new Set<string>();
  if (cookiePayload?.sessionToken) {
    uniqueSessionTokens.add(cookiePayload.sessionToken);
  }
  if (bearerPayload?.sessionToken) {
    uniqueSessionTokens.add(bearerPayload.sessionToken);
  }

  const clearAgencyCookie = () => {
    appendSetCookie(res, `${AGENCY_COOKIE_NAME}=; ${buildCookieAttributes(req, 0)}`);
  };

  if (uniqueSessionTokens.size === 0) {
    clearAgencyCookie();
    return res.json({ ok: true, correlationId });
  }

  const supabase = getSupabaseServiceClient();
  if (!supabase) {
    clearAgencyCookie();
    return res.status(503).json({
      ok: false,
      notConfigured: true,
      error: 'تعذر تأكيد إبطال الجلسة على الخادم مؤقتاً.',
      correlationId,
    });
  }

  let hasFailure = false;
  let hasUnavailableFailure = false;

  for (const sessionToken of uniqueSessionTokens) {
    const revokeOut = await executeAgencyRpc(() =>
      supabase.rpc('revoke_agency_session', {
        p_session_token: sessionToken,
      }),
    );
    if (revokeOut.failureKind) {
      hasFailure = true;
      if (revokeOut.failureKind === 'transient') {
        hasUnavailableFailure = true;
      }
    }
  }

  clearAgencyCookie();

  if (hasFailure) {
    return res.status(hasUnavailableFailure ? 503 : 500).json({
      ok: false,
      error: 'تعذر تأكيد إبطال الجلسة على الخادم حالياً.',
      correlationId,
    });
  }

  return res.json({ ok: true, correlationId });
}

export async function handleAgencyData(req: ApiRequest, res: ApiResponse) {
  const correlationId = getCorrelationId(req, res);
  setNoStoreHeaders(res);
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed', correlationId });
  }

  const sess = await resolveAgencySession(req);
  if (!sess) {
    return res.status(401).json({ error: 'جلسة الوكالة منتهية أو غير صالحة.', correlationId });
  }

  const supabase = getSupabaseServiceClient();
  if (!supabase) {
    return res.status(503).json({
      transient: true,
      notConfigured: true,
      error: 'تعذر الاتصال بخدمة قاعدة البيانات مؤقتاً. يرجى المحاولة مرة أخرى.',
      correlationId,
    });
  }

  const [verifyOut, carsOut, bookingsOut] = await Promise.all([
    executeAgencyRpc(() =>
      supabase.rpc('verify_agency_session_token', { p_session_token: sess.sessionToken }),
    ),
    executeAgencyRpc(() =>
      supabase.rpc('agency_get_cars', {
        p_agency_id: sess.agencyId,
        p_pin: null,
        p_session_token: sess.sessionToken,
      }),
    ),
    executeAgencyRpc(() =>
      supabase.rpc('agency_get_bookings', {
        p_agency_id: sess.agencyId,
        p_pin: null,
        p_session_token: sess.sessionToken,
      }),
    ),
  ]);

  if (verifyOut.failureKind) {
    if (verifyOut.failureKind === 'suspended') {
      appendSetCookie(res, `${AGENCY_COOKIE_NAME}=; ${buildCookieAttributes(req, 0)}`);
      return res.status(403).json({
        suspended: true,
        error: SUSPENDED_AGENCY_ERROR,
        correlationId,
      });
    }
    if (verifyOut.failureKind === 'invalid_session') {
      appendSetCookie(res, `${AGENCY_COOKIE_NAME}=; ${buildCookieAttributes(req, 0)}`);
      return res.status(401).json({
        error: 'انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجدداً.',
        correlationId,
      });
    }
    if (verifyOut.failureKind === 'transient') {
      return res.status(503).json({
        transient: true,
        error: 'تعذر الاتصال بخدمة التحقق من الجلسة مؤقتاً. يرجى المحاولة مرة أخرى.',
        correlationId,
      });
    }
    return res.status(500).json({
      transient: true,
      error: 'حدث خطأ مؤقت في الخادم أثناء التحقق من الجلسة.',
      correlationId,
    });
  }

  const agencyRow = Array.isArray(verifyOut.data) ? verifyOut.data[0] : verifyOut.data;
  if (!agencyRow || !agencyRow.id) {
    appendSetCookie(res, `${AGENCY_COOKIE_NAME}=; ${buildCookieAttributes(req, 0)}`);
    return res.status(401).json({
      error: 'انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجدداً.',
      correlationId,
    });
  }

  if (isAgencySuspendedRow(agencyRow)) {
    appendSetCookie(res, `${AGENCY_COOKIE_NAME}=; ${buildCookieAttributes(req, 0)}`);
    return res.status(403).json({
      suspended: true,
      error: SUSPENDED_AGENCY_ERROR,
      correlationId,
    });
  }

  const dataFailureKinds = [carsOut.failureKind, bookingsOut.failureKind].filter(
    (k): k is AgencyRpcFailureKind => k !== null,
  );

  if (dataFailureKinds.length > 0) {
    if (dataFailureKinds.includes('suspended')) {
      appendSetCookie(res, `${AGENCY_COOKIE_NAME}=; ${buildCookieAttributes(req, 0)}`);
      return res.status(403).json({
        suspended: true,
        error: SUSPENDED_AGENCY_ERROR,
        correlationId,
      });
    }
    if (dataFailureKinds.includes('invalid_session')) {
      appendSetCookie(res, `${AGENCY_COOKIE_NAME}=; ${buildCookieAttributes(req, 0)}`);
      return res.status(401).json({
        error: 'انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجدداً.',
        correlationId,
      });
    }
    if (dataFailureKinds.includes('transient')) {
      return res.status(503).json({
        transient: true,
        error: 'تعذر تحميل بيانات الوكالة مؤقتاً بسبب انقطاع الاتصال. يرجى المحاولة مرة أخرى.',
        correlationId,
      });
    }
    return res.status(500).json({
      transient: true,
      error: 'حدث خطأ مؤقت في الخادم أثناء تحميل بيانات الوكالة.',
      correlationId,
    });
  }

  return res.json({
    ok: true,
    agency: mapAgencyProfile(agencyRow),
    cars: carsOut.data || [],
    bookings: bookingsOut.data || [],
    correlationId,
  });
}

export async function handleAgencyAction(req: ApiRequest, res: ApiResponse) {
  const correlationId = getCorrelationId(req, res);
  setNoStoreHeaders(res);
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (!verifyCsrfProtection(req)) {
    return res.status(403).json({ error: 'طلب غير موثق المصدر.' });
  }

  const sess = await resolveAgencySession(req);
  if (!sess) {
    return res.status(401).json({ error: 'جلسة الوكالة منتهية أو غير صالحة.' });
  }

  const supabase = getSupabaseServiceClient();
  if (!supabase) {
    return res.status(503).json({ error: 'بيئة الخادم غير مربوطة بـ Supabase.' });
  }

  const body = parseJsonBody<unknown>(req);
  if (!isPlainRecord(body) || typeof body.action !== 'string') return res.status(400).json({ error: 'صيغة الطلب غير صالحة.', correlationId });
  if (!isPlainRecord(body.payload)) return res.status(400).json({ error: 'بيانات العملية غير صالحة.', correlationId });
  const action = body.action;
  const p = body.payload;
  const validationError = validateAgencyActionPayload(action, p);
  if (validationError) return res.status(400).json({ error: validationError, correlationId });

  try {
    switch (action) {
      case 'add_car': {
        const catalogId = typeof p.catalogId === 'string' ? p.catalogId.trim() : '';
        if (!UUID_REGEX.test(catalogId)) {
          return res.status(400).json({
            error: 'يجب اختيار موديل صالح من الكتالوج المركزي للمنصة.',
            correlationId,
          });
        }

        const dailyPrice =
          typeof p.dailyPrice === 'number' || typeof p.dailyPrice === 'string' ? Number(p.dailyPrice) : Number.NaN;
        if (!Number.isFinite(dailyPrice) || dailyPrice <= 0 || dailyPrice > 100000) {
          return res.status(400).json({
            error: 'يرجى إدخال سعر يومي صالح أكبر من 0 درهم.',
            correlationId,
          });
        }

        if (p.depositAmount === undefined || p.depositAmount === null || p.depositAmount === '') {
          return res.status(400).json({
            error: 'يرجى تحديد مبلغ الضمانة المالية الذي اخترته لهذه السيارة.',
            correlationId,
          });
        }
        const rawDeposit =
          typeof p.depositAmount === 'number' || typeof p.depositAmount === 'string'
            ? Number(p.depositAmount)
            : Number.NaN;
        if (!Number.isFinite(rawDeposit) || rawDeposit < 0 || rawDeposit > 3000) {
          return res.status(400).json({
            error: 'قيمة الضمانة المالية يجب أن تكون بين 0 و 3000 درهم.',
            correlationId,
          });
        }

        const maxModelYear = new Date().getUTCFullYear() + 2;
        const rawModelYear =
          p.modelYear === undefined || p.modelYear === null
            ? 2025
            : typeof p.modelYear === 'number' || typeof p.modelYear === 'string' ? Number(p.modelYear) : Number.NaN;
        if (
          !Number.isInteger(rawModelYear) ||
          rawModelYear < 2015 ||
          rawModelYear > maxModelYear
        ) {
          return res.status(400).json({
            error: `سنة الصنع يجب أن تكون بين 2015 و ${maxModelYear}.`,
            correlationId,
          });
        }

        const fuelType =
          typeof p.fuelType === 'string' ? p.fuelType.trim().toLowerCase() : '';
        if (!ALLOWED_FUEL_TYPES.has(fuelType)) {
          return res.status(400).json({
            error: 'نوع الوقود المختار غير مدعوم.',
            correlationId,
          });
        }

        const transmission =
          typeof p.transmission === 'string' ? p.transmission.trim().toLowerCase() : '';
        if (!ALLOWED_TRANSMISSIONS.has(transmission)) {
          return res.status(400).json({
            error: 'ناقل الحركة المختار غير مدعوم.',
            correlationId,
          });
        }

        const rawSeats =
          p.seats === undefined || p.seats === null ? null : typeof p.seats === 'number' || typeof p.seats === 'string' ? Number(p.seats) : Number.NaN;
        if (
          rawSeats !== null &&
          (!Number.isInteger(rawSeats) || rawSeats < 2 || rawSeats > 9)
        ) {
          return res.status(400).json({
            error: 'عدد المقاعد يجب أن يكون بين 2 و 9 مقاعد.',
            correlationId,
          });
        }

        const color =
          typeof p.color === 'string' && p.color.trim()
            ? p.color.trim().slice(0, 40)
            : null;

        const { data, error } = await supabase.rpc('agency_add_catalog_car', {
          p_agency_id: sess.agencyId,
          p_pin: null,
          p_catalog_id: catalogId,
          p_brand: null,
          p_model: null,
          p_image_url: null,
          p_fuel_type: fuelType,
          p_transmission: transmission,
          p_daily_price: dailyPrice,
          p_model_year: rawModelYear,
          p_seats: rawSeats,
          p_color: color,
          p_deposit_amount: rawDeposit,
          p_session_token: sess.sessionToken,
        });
        if (error) {
          return failAgencyActionRpc(
            req,
            res,
            error,
            'تعذر إضافة السيارة من الكتالوج المركزي.',
            correlationId,
          );
        }
        return res.json({ ok: true, data, correlationId });
      }

      case 'update_car': {
        const carId = typeof p.carId === 'string' ? p.carId.trim() : '';
        if (!UUID_REGEX.test(carId)) {
          return res.status(400).json({ error: 'معرف السيارة غير صالح.', correlationId });
        }

        const dailyPrice =
          p.dailyPrice === undefined || p.dailyPrice === null
            ? null
            : typeof p.dailyPrice === 'number' || typeof p.dailyPrice === 'string' ? Number(p.dailyPrice) : Number.NaN;
        if (
          dailyPrice !== null &&
          (!Number.isFinite(dailyPrice) || dailyPrice <= 0 || dailyPrice > 100000)
        ) {
          return res.status(400).json({
            error: 'السعر اليومي يجب أن يكون رقماً صالحاً أكبر من 0 درهم.',
            correlationId,
          });
        }

        const depositAmount =
          p.depositAmount === undefined || p.depositAmount === null
            ? null
            : typeof p.depositAmount === 'number' || typeof p.depositAmount === 'string' ? Number(p.depositAmount) : Number.NaN;
        if (
          depositAmount !== null &&
          (!Number.isFinite(depositAmount) || depositAmount < 0 || depositAmount > 3000)
        ) {
          return res.status(400).json({
            error: 'قيمة الضمانة المالية يجب أن تكون بين 0 و 3000 درهم.',
            correlationId,
          });
        }

        const status =
          p.status === undefined || p.status === null
            ? null
            : typeof p.status === 'string' ? p.status.trim().toLowerCase() : '__invalid__';
        if (status !== null && !ALLOWED_CAR_STATUSES.has(status)) {
          return res.status(400).json({ error: 'حالة السيارة غير صالحة.', correlationId });
        }

        const { data, error } = await supabase.rpc('agency_update_car', {
          p_agency_id: sess.agencyId,
          p_pin: null,
          p_car_id: carId,
          p_daily_price: dailyPrice,
          p_status: status,
          p_deposit_amount: depositAmount,
          p_session_token: sess.sessionToken,
        });
        if (error) {
          return failAgencyActionRpc(req, res, error, 'تعذر تحديث بيانات السيارة.', correlationId);
        }
        return res.json({ ok: true, data, correlationId });
      }

      case 'delete_car': {
        const carId = typeof p.carId === 'string' ? p.carId.trim() : '';
        if (!UUID_REGEX.test(carId)) {
          return res.status(400).json({ error: 'معرف السيارة غير صالح.', correlationId });
        }
        const { data, error } = await supabase.rpc('agency_delete_car', {
          p_agency_id: sess.agencyId,
          p_pin: null,
          p_car_id: carId,
          p_session_token: sess.sessionToken,
        });
        if (error) {
          return failAgencyActionRpc(req, res, error, 'تعذر حذف السيارة.', correlationId);
        }
        return res.json({ ok: true, data, correlationId });
      }

      case 'update_profile': {
        const { data, error } = await supabase.rpc('agency_update_profile_v2', {
          p_agency_id: sess.agencyId,
          p_name: p.name,
          p_phone: p.phone,
          p_city: p.city,
          p_lat: p.lat ?? null,
          p_lng: p.lng ?? null,
          p_additional_terms: p.additionalTerms ?? null,
          p_session_token: sess.sessionToken,
        });
        if (error) return failAgencyActionRpc(req, res, error, 'تعذر تنفيذ عملية الوكالة.', correlationId);
        if (!isPlainRecord(data)) {
          return res.status(500).json({ error: 'تعذر تأكيد تحديث ملف الوكالة.', correlationId });
        }
        return res.json({ ok: true, data: mapAgencyProfile(data), correlationId });
      }

      case 'request_logo_upload': {
        const rl = await checkRateLimit(`agency-logo-upload:${sess.agencyId}`, 20, 10 * 60 * 1000);
        if (rl.unavailable) {
          return res.status(503).json({
            error: 'الخدمة غير متاحة مؤقتاً. يرجى المحاولة لاحقاً.',
            correlationId,
          });
        }
        if (!rl.allowed) {
          return res.status(429).json({
            error: `محاولات كثيرة متتالية. يرجى الانتظار ${rl.retryAfterSec} ثانية.`,
            correlationId,
          });
        }

        const verifyOut = await executeAgencyRpc(() =>
          supabase.rpc('verify_agency_session_token', {
            p_session_token: sess.sessionToken,
          }),
        );
        if (verifyOut.failureKind) {
          return failAgencyActionRpc(
            req,
            res,
            verifyOut.error && typeof verifyOut.error === 'object'
              ? (verifyOut.error as { message?: string })
              : null,
            'تعذر التحقق من جلسة الوكالة.',
            correlationId,
          );
        }
        const agencyRow = Array.isArray(verifyOut.data) ? verifyOut.data[0] : verifyOut.data;
        if (!agencyRow || String(agencyRow.id || '').toLowerCase() !== sess.agencyId.toLowerCase()) {
          appendSetCookie(res, `${AGENCY_COOKIE_NAME}=; ${buildCookieAttributes(req, 0)}`);
          return res.status(401).json({
            error: 'انتهت صلاحية الجلسة، يرجى تسجيل الدخول مجدداً.',
            correlationId,
          });
        }
        if (isAgencySuspendedRow(agencyRow)) {
          appendSetCookie(res, `${AGENCY_COOKIE_NAME}=; ${buildCookieAttributes(req, 0)}`);
          return res.status(403).json({ error: SUSPENDED_AGENCY_ERROR, correlationId });
        }

        const ext = getAgencyLogoExtensionForMime(p.contentType);
        if (!ext) {
          return res.status(400).json({
            error: 'نوع ملف الشعار غير مدعوم. يُسمح فقط بصيغ PNG أو WebP أو JPG.',
            correlationId,
          });
        }

        const objectPath = `logos/${sess.agencyId.toLowerCase()}/${crypto.randomUUID()}.${ext}`;
        const storageBucket = (supabase as any).storage?.from?.(AGENCY_LOGO_BUCKET);
        if (!storageBucket || typeof storageBucket.createSignedUploadUrl !== 'function') {
          return res.status(503).json({
            error: 'خدمة تخزين الشعارات غير متاحة حالياً.',
            correlationId,
          });
        }

        const { data: signed, error: signErr } = await storageBucket.createSignedUploadUrl(
          objectPath,
          { upsert: false },
        );
        if (signErr || !signed?.token || !signed?.signedUrl) {
          return res.status(500).json({
            error: 'تعذر تجهيز رابط رفع الشعار الآمن. يرجى المحاولة مرة أخرى.',
            correlationId,
          });
        }

        return res.json({
          ok: true,
          path: objectPath,
          token: signed.token,
          signedUrl: signed.signedUrl,
          publicUrl: resolveAgencyLogoDisplayUrl(objectPath, getAgencyLogoSupabaseBaseUrl()),
          correlationId,
        });
      }

      case 'set_logo': {
        const rawLogoPath = typeof p.logoPath === 'string' ? p.logoPath.trim().toLowerCase() : '';
        const cleanLogoPath = rawLogoPath ? rawLogoPath : null;

        if (cleanLogoPath !== null && !isValidAgencyLogoStoragePath(cleanLogoPath, sess.agencyId)) {
          return res.status(400).json({
            error: 'مسار الشعار لا يطابق هوية الوكالة أو صيغته غير صالحة.',
            correlationId,
          });
        }

        let previousLogoPath: string | null = null;
        if (typeof (supabase as any).from === 'function') {
          try {
            const { data: prevRow } = await (supabase as any)
              .from('agencies')
              .select('logo_url')
              .eq('id', sess.agencyId)
              .maybeSingle();
            if (typeof prevRow?.logo_url === 'string') {
              previousLogoPath = prevRow.logo_url.trim().toLowerCase();
            }
          } catch {
            previousLogoPath = null;
          }
        }

        const { data, error } = await supabase.rpc('agency_set_logo_v1', {
          p_agency_id: sess.agencyId,
          p_logo_path: cleanLogoPath,
          p_session_token: sess.sessionToken,
        });
        if (error) {
          return failAgencyActionRpc(req, res, error, 'تعذر حفظ شعار الوكالة.', correlationId);
        }
        if (!isPlainRecord(data)) {
          return res.status(500).json({ error: 'تعذر تأكيد تحديث شعار الوكالة.', correlationId });
        }

        if (
          previousLogoPath &&
          previousLogoPath !== cleanLogoPath &&
          isValidAgencyLogoStoragePath(previousLogoPath, sess.agencyId)
        ) {
          const storageBucket = (supabase as any).storage?.from?.(AGENCY_LOGO_BUCKET);
          if (storageBucket && typeof storageBucket.remove === 'function') {
            await Promise.resolve(storageBucket.remove([previousLogoPath])).catch(() => undefined);
          }
        }

        return res.json({ ok: true, data: mapAgencyProfile(data), correlationId });
      }

      case 'change_pin': {
        const { data: newSessionToken, error } = await supabase.rpc('agency_change_pin', {
          p_agency_id: sess.agencyId,
          p_current_pin: p.currentPin,
          p_new_pin: p.newPin,
          p_session_token: sess.sessionToken,
        });
        if (error) return failAgencyActionRpc(req, res, error, 'تعذر تنفيذ عملية الوكالة.', correlationId);

        if (typeof newSessionToken === 'string' && newSessionToken) {
          const nextCookie = encodeAgencyCookie({
            agencyId: sess.agencyId,
            sessionToken: newSessionToken,
          });
          appendSetCookie(
            res,
            `${AGENCY_COOKIE_NAME}=${encodeURIComponent(nextCookie)}; ${buildCookieAttributes(req, Math.floor(AGENCY_SESSION_TTL_MS / 1000))}`,
          );
          return res.json({ ok: true, sessionToken: nextCookie, correlationId });
        }
        return res.json({ ok: true, correlationId });
      }

      case 'delete_account': {
        const { error } = await supabase.rpc('agency_delete_account', {
          p_agency_id: sess.agencyId,
          p_pin: p.pin,
          p_session_token: sess.sessionToken,
        });
        if (error) return failAgencyActionRpc(req, res, error, 'تعذر تنفيذ عملية الوكالة.', correlationId);
        appendSetCookie(res, `${AGENCY_COOKIE_NAME}=; ${buildCookieAttributes(req, 0)}`);
        return res.json({ ok: true, correlationId });
      }

      case 'respond_precheck': {
        const { data, error } = await supabase.rpc('agency_respond_precheck', {
          p_agency_id: sess.agencyId,
          p_pin: null,
          p_booking_id: p.bookingId,
          p_ack_status: p.ackStatus,
          p_note: p.note ?? null,
          p_session_token: sess.sessionToken,
        });
        if (error) return failAgencyActionRpc(req, res, error, 'تعذر تنفيذ عملية الوكالة.', correlationId);
        return res.json({ ok: true, data, correlationId });
      }

      case 'confirm_booking': {
        const { data, error } = await supabase.rpc('agency_confirm_booking', {
          p_agency_id: sess.agencyId,
          p_pin: null,
          p_booking_id: p.bookingId,
          p_note: p.note ?? null,
          p_session_token: sess.sessionToken,
        });
        if (error) return failAgencyActionRpc(req, res, error, 'تعذر تنفيذ عملية الوكالة.', correlationId);
        return res.json({ ok: true, data, correlationId });
      }

      case 'reject_booking': {
        const { data, error } = await supabase.rpc('agency_reject_booking', {
          p_agency_id: sess.agencyId,
          p_pin: null,
          p_booking_id: p.bookingId,
          p_reason: p.reason ?? null,
          p_session_token: sess.sessionToken,
        });
        if (error) return failAgencyActionRpc(req, res, error, 'تعذر تنفيذ عملية الوكالة.', correlationId);
        return res.json({ ok: true, data, correlationId });
      }

      case 'ready_for_pickup': {
        const { data, error } = await supabase.rpc('agency_mark_ready_for_pickup', {
          p_agency_id: sess.agencyId,
          p_pin: null,
          p_booking_id: p.bookingId,
          p_session_token: sess.sessionToken,
        });
        if (error) return failAgencyActionRpc(req, res, error, 'تعذر تنفيذ عملية الوكالة.', correlationId);
        return res.json({ ok: true, data, correlationId });
      }

      case 'report_customer_issue': {
        const { data, error } = await supabase.rpc('agency_report_customer_issue', {
          p_agency_id: sess.agencyId,
          p_pin: null,
          p_booking_id: p.bookingId,
          p_issue_type: p.issueType,
          p_note: p.note ?? null,
          p_session_token: sess.sessionToken,
        });
        if (error) return failAgencyActionRpc(req, res, error, 'تعذر تنفيذ عملية الوكالة.', correlationId);
        return res.json({ ok: true, data, correlationId });
      }

      case 'confirm_car_delivery': {
        const { data, error } = await supabase.rpc('agency_confirm_car_delivery', {
          p_agency_id: sess.agencyId,
          p_pin: null,
          p_booking_id: p.bookingId,
          p_checklist: p.checklist ?? null,
          p_session_token: sess.sessionToken,
        });
        if (error) return failAgencyActionRpc(req, res, error, 'تعذر تنفيذ عملية الوكالة.', correlationId);
        return res.json({ ok: true, data, correlationId });
      }

      case 'mark_rental_in_progress': {
        const { data, error } = await supabase.rpc('agency_mark_rental_in_progress', {
          p_agency_id: sess.agencyId,
          p_pin: null,
          p_booking_id: p.bookingId,
          p_session_token: sess.sessionToken,
        });
        if (error) return failAgencyActionRpc(req, res, error, 'تعذر تنفيذ عملية الوكالة.', correlationId);
        return res.json({ ok: true, data, correlationId });
      }

      case 'confirm_car_return': {
        const { data, error } = await supabase.rpc('agency_confirm_car_return', {
          p_agency_id: sess.agencyId,
          p_pin: null,
          p_booking_id: p.bookingId,
          p_return_checklist: p.checklist ?? null,
          p_complete_immediately: p.completeImmediately ?? true,
          p_session_token: sess.sessionToken,
        });
        if (error) return failAgencyActionRpc(req, res, error, 'تعذر تنفيذ عملية الوكالة.', correlationId);
        return res.json({ ok: true, data, correlationId });
      }

      case 'verify_voucher': {
        const rl = await checkRateLimit(`agency-verify-voucher:${sess.agencyId}`, 40, 10 * 60 * 1000);
        if (rl.unavailable) {
          return res.status(503).json({
            error: 'الخدمة غير متاحة مؤقتاً. يرجى المحاولة لاحقاً.',
            correlationId,
          });
        }
        if (!rl.allowed) {
          return res.status(429).json({
            error: `محاولات كثيرة متتالية. يرجى الانتظار ${rl.retryAfterSec} ثانية.`,
            correlationId,
          });
        }

        const parsed = normalizeVoucherLookupInput(p.lookupInput ?? p.qrToken ?? p.bookingCode);
        if (!parsed) {
          return res.status(400).json({
            error: 'يرجى إدخال رمز الحجز (KRY-...) أو مسح رمز التحقق QR بشكل صحيح.',
            correlationId,
          });
        }

        if (parsed.kind === 'qr_token') {
          const verifiedSig = verifyBookingVoucherQrToken(parsed.rawToken, sess.agencyId);
          if (!verifiedSig.valid) {
            return res.status(403).json({
              error: 'رمز التحقق QR غير صالح أو تم تعديله أو لا يخص هذه الوكالة.',
              correlationId,
            });
          }
        }

        const { data, error } = await supabase.rpc('agency_verify_booking_voucher_v1', {
          p_agency_id: sess.agencyId,
          p_session_token: sess.sessionToken,
          p_booking_code: parsed.bookingCode,
          p_booking_id: parsed.kind === 'qr_token' ? parsed.bookingId : null,
        });
        if (error) {
          return failAgencyActionRpc(req, res, error, 'تعذر التحقق من بطاقة الحجز.', correlationId);
        }
        if (!isPlainRecord(data)) {
          return res.status(500).json({
            error: 'تعذر تأكيد نتيجة التحقق من البطاقة.',
            correlationId,
          });
        }

        const statusStr = typeof data.status === 'string' ? data.status : '';
        const exposePii = VOUCHER_ACTIVE_PII_STATUSES.has(statusStr);
        const verification = {
          eligible: Boolean(data.eligible),
          booking_id: String(data.booking_id || ''),
          booking_code: String(data.booking_code || parsed.bookingCode),
          status: statusStr,
          car_label: String(data.car_label || 'سيارة مكراة'),
          car_model_year:
            data.car_model_year === null || data.car_model_year === undefined
              ? null
              : Number(data.car_model_year),
          days: Number(data.days ?? 0),
          daily_price: Number(data.daily_price ?? 0),
          total_amount: Number(data.total_amount ?? 0),
          commission_amount: Number(data.commission_amount ?? 0),
          agency_payout_amount: Number(data.agency_payout_amount ?? 0),
          deposit_amount: Number(data.deposit_amount ?? 0),
          min_license_years_required: Number(data.min_license_years_required ?? 2),
          delivery_at: String(data.delivery_at || ''),
          return_at: data.return_at ?? null,
          pickup_location: data.pickup_location ?? null,
          customer_name: exposePii ? (data.customer_name ?? null) : null,
          customer_phone: exposePii ? (data.customer_phone ?? null) : null,
          pii_masked: !exposePii,
          agency_id: String(data.agency_id || sess.agencyId),
          agency_name: String(data.agency_name || ''),
          agency_logo_url: resolveAgencyLogoDisplayUrl(
            data.agency_logo_url,
            getAgencyLogoSupabaseBaseUrl(),
          ),
          voucher_verified_count: Number(data.voucher_verified_count ?? 1),
          voucher_last_verified_at: String(data.voucher_last_verified_at || new Date().toISOString()),
          delivery_checklist: data.delivery_checklist ?? null,
          return_checklist: data.return_checklist ?? null,
        };

        return res.json({ ok: true, verification, correlationId });
      }

      default:
        return res.status(400).json({ error: 'عملية الوكالة غير معروفة.', correlationId });
    }
  } catch (err) {
    return failAgencyActionRpc(
      req,
      res,
      err && typeof err === 'object' ? (err as { message?: string }) : null,
      'حدث خطأ غير متوقع في الخادم.',
      correlationId,
    );
  }
}
