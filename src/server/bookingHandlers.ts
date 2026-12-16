import crypto from 'node:crypto';
import {
  getClientIp,
  getCorrelationId,
  isSecurityConfigError,
  parseJsonBody,
  setNoStoreHeaders,
  type ApiRequest,
  type ApiResponse,
} from './http.ts';
import {
  checkRateLimit,
  extractBearerToken,
  hashCustomerAccessToken,
  isValidCustomerAccessTokenFormat,
  normalizePhoneForRateLimit,
  sanitizeDatabaseErrorMessage,
  timingSafeHexEqual,
  verifyCsrfProtection,
  verifyStrictBookingCsrf,
} from './security.ts';
import { getSupabaseServiceClient } from './supabaseAdmin.ts';
import { resolveAgencyLogoDisplayUrl } from '../lib/agencyLogo.ts';
import { isBookingVoucherEligible } from '../lib/bookingVoucher.ts';
import { createBookingVoucherQrToken } from './voucherSigning.ts';

function getBookingVoucherSupabaseBaseUrl(): string | null {
  const raw = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  return raw || null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BOOKING_CODE_RE = /^KRY-[A-Z0-9]{4,12}$/;
const IDEMPOTENCY_KEY_RE = /^[a-zA-Z0-9:_-]{8,128}$/;

const ALLOWED_RECEIPT_MIME_EXT: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'application/pdf': 'pdf',
};

const ALLOWED_TRANSFER_CHANNELS = new Set([
  'bank',
  'payment_agency',
  'virement_instantane',
]);

const MAX_RECEIPT_SIZE_BYTES = 5 * 1024 * 1024; // 5 MB
function isValidReceiptPathForBooking(receiptUrl: string, bookingCode: string): boolean {
  if (!receiptUrl || receiptUrl.includes('..') || receiptUrl.includes('\\')) {
    return false;
  }
  const expectedPrefix = `receipts/${bookingCode}/`;
  if (!receiptUrl.startsWith(expectedPrefix)) {
    return false;
  }
  const fileName = receiptUrl.slice(expectedPrefix.length);
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|pdf)$/i.test(
    fileName,
  );
}

function isTransientOrAmbiguousRpcError(message: string | undefined): boolean {
  if (!message) return false;
  const lower = message.toLowerCase();
  return (
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('etimedout') ||
    lower.includes('econnreset') ||
    lower.includes('econnrefused') ||
    lower.includes('fetch failed') ||
    lower.includes('network') ||
    lower.includes('aborted') ||
    lower.includes('502') ||
    lower.includes('503') ||
    lower.includes('504') ||
    lower.includes('unavailable')
  );
}

interface VerifiedBookingRecord {
  id: string;
  booking_code: string;
  status: string;
  expires_at: string | null;
}

type OwnershipCheckResult =
  | { ok: true; booking: VerifiedBookingRecord }
  | { ok: false; status: 403 | 409 | 500; error: string };

async function verifyBookingOwnershipAndPendingState(
  supabase: NonNullable<ReturnType<typeof getSupabaseServiceClient>>,
  bookingId: string,
  bookingCode: string,
  accessToken: string,
): Promise<OwnershipCheckResult> {
  const { data: booking, error: fetchErr } = await supabase
    .from('bookings')
    .select('id, booking_code, status, expires_at, customer_access_token_hash')
    .eq('id', bookingId)
    .maybeSingle();

  if (fetchErr) {
    return {
      ok: false,
      status: 500,
      error: 'تعذر التحقق من بيانات الحجز حالياً.',
    };
  }

  const providedHashHex = hashCustomerAccessToken(accessToken);
  const dbCode =
    typeof booking?.booking_code === 'string' ? booking.booking_code.trim().toUpperCase() : '';
  const storedHashHex =
    typeof booking?.customer_access_token_hash === 'string'
      ? booking.customer_access_token_hash.trim().toLowerCase()
      : '';

  if (
    !booking ||
    dbCode !== bookingCode ||
    !storedHashHex ||
    !timingSafeHexEqual(providedHashHex, storedHashHex)
  ) {
    return {
      ok: false,
      status: 403,
      error: 'تعذر التحقق من ملكية الحجز أو أن الحجز غير متاح.',
    };
  }

  if (booking.status !== 'pending_payment') {
    return {
      ok: false,
      status: 409,
      error: 'لا يمكن رفع أو تسجيل وصل الدفع لهذا الحجز في حالته الحالية.',
    };
  }

  if (booking.expires_at !== null && booking.expires_at !== undefined) {
    const expiresAtMs = Date.parse(String(booking.expires_at));
    if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
      return {
        ok: false,
        status: 409,
        error: 'انتهت مهلة إرفاق وصل الدفع لهذا الحجز.',
      };
    }
  }

  return {
    ok: true,
    booking: {
      id: String(booking.id),
      booking_code: dbCode,
      status: String(booking.status),
      expires_at: booking.expires_at ? String(booking.expires_at) : null,
    },
  };
}

export async function handleReceiptUploadUrl(req: ApiRequest, res: ApiResponse) {
  const correlationId = getCorrelationId(req, res);
  setNoStoreHeaders(res);
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed', correlationId });
  }

  const clientIp = getClientIp(req);
  const rl = await checkRateLimit(`receipt-upload:${clientIp}`, 20, 10 * 60 * 1000);
  if (rl.unavailable) {
    return res.status(503).json({
      ok: false,
      error: 'الخدمة غير متاحة مؤقتاً. يرجى المحاولة لاحقاً.',
      correlationId,
    });
  }
  if (!rl.allowed) {
    return res.status(429).json({
      ok: false,
      error: `محاولات كثيرة متتالية. يرجى الانتظار ${rl.retryAfterSec} ثانية.`,
      correlationId,
    });
  }

  if (!verifyStrictBookingCsrf(req)) {
    return res.status(403).json({
      ok: false,
      error: 'طلب غير موثق المصدر.',
      correlationId,
    });
  }

  const accessToken = extractBearerToken(req);
  if (!isValidCustomerAccessTokenFormat(accessToken)) {
    return res.status(401).json({
      ok: false,
      error: 'تعذر التحقق من صلاحية الوصول إلى الحجز.',
      correlationId,
    });
  }

  const body = parseJsonBody<{
    bookingId?: unknown;
    bookingCode?: unknown;
    contentType?: unknown;
    fileSize?: unknown;
  }>(req);

  const bookingId = typeof body.bookingId === 'string' ? body.bookingId.trim() : '';
  const bookingCode =
    typeof body.bookingCode === 'string' ? body.bookingCode.trim().toUpperCase() : '';
  const contentType =
    typeof body.contentType === 'string' ? body.contentType.trim().toLowerCase() : '';
  const fileSize = Number(body.fileSize || 0);

  if (!UUID_RE.test(bookingId) || !BOOKING_CODE_RE.test(bookingCode)) {
    return res.status(400).json({
      ok: false,
      error: 'بيانات الحجز غير صالحة لرفع الوصل.',
      correlationId,
    });
  }

  const ext = ALLOWED_RECEIPT_MIME_EXT[contentType];
  if (!ext) {
    return res.status(400).json({
      ok: false,
      error: 'نوع الملف غير مدعوم. يُسمح فقط بـ JPG أو PNG أو PDF.',
      correlationId,
    });
  }

  if (!Number.isFinite(fileSize) || fileSize <= 0 || fileSize > MAX_RECEIPT_SIZE_BYTES) {
    return res.status(400).json({
      ok: false,
      error: 'حجم ملف الوصل غير صالح (الحد الأقصى 5 ميجابايت).',
      correlationId,
    });
  }

  const supabase = getSupabaseServiceClient();
  if (!supabase) {
    return res.status(503).json({
      ok: false,
      notConfigured: true,
      error: 'متغيرات الخادم SUPABASE_URL و SUPABASE_SERVICE_ROLE_KEY غير مضبوطة بعد.',
      correlationId,
    });
  }

  const ownership = await verifyBookingOwnershipAndPendingState(
    supabase,
    bookingId,
    bookingCode,
    accessToken,
  );
  if (!ownership.ok) {
    return res.status(ownership.status).json({
      ok: false,
      error: ownership.error,
      correlationId,
    });
  }

  const rawPreviousPath =
    typeof (body as { previousPath?: unknown }).previousPath === 'string'
      ? (body as { previousPath: string }).previousPath.trim()
      : '';
  if (rawPreviousPath && isValidReceiptPathForBooking(rawPreviousPath, bookingCode)) {
    await removeSpecificUncommittedReceipt(supabase, rawPreviousPath);
  }

  const objectPath = `receipts/${bookingCode}/${crypto.randomUUID()}.${ext}`;
  const { data: signed, error: signErr } = await supabase.storage
    .from('payment-receipts')
    .createSignedUploadUrl(objectPath, { upsert: false });

  if (signErr || !signed?.token || !signed?.signedUrl) {
    return res.status(500).json({
      ok: false,
      error: 'تعذر تجهيز رابط الرفع الآمن، يرجى المحاولة مرة أخرى.',
      correlationId,
    });
  }

  return res.json({
    ok: true,
    path: objectPath,
    token: signed.token,
    signedUrl: signed.signedUrl,
    correlationId,
  });
}

async function removeSpecificUncommittedReceipt(
  supabase: NonNullable<ReturnType<typeof getSupabaseServiceClient>>,
  objectPath: string,
): Promise<void> {
  try {
    const bucket = supabase.storage?.from?.('payment-receipts') as
      | { remove?: (paths: string[]) => Promise<unknown> }
      | undefined;
    if (typeof bucket?.remove === 'function') {
      await bucket.remove([objectPath]);
    }
  } catch {
    // Non-blocking storage cleanup
  }
}

async function cleanupUncommittedReceiptsForDraft(
  supabase: NonNullable<ReturnType<typeof getSupabaseServiceClient>>,
  bookingCode: string,
): Promise<void> {
  try {
    const bucket = supabase.storage?.from?.('payment-receipts') as
      | {
          list?: (
            path?: string,
            options?: { limit?: number },
          ) => Promise<{ data?: Array<{ name?: string }> | null }>;
          remove?: (paths: string[]) => Promise<unknown>;
        }
      | undefined;
    if (typeof bucket?.list !== 'function' || typeof bucket?.remove !== 'function') {
      return;
    }
    const prefix = `receipts/${bookingCode}`;
    const listed = await bucket.list(prefix, { limit: 25 });
    const names = Array.isArray(listed?.data)
      ? listed.data
          .map((item) => (typeof item?.name === 'string' ? item.name.trim() : ''))
          .filter((name) => name.length > 0 && !name.includes('..') && !name.includes('/'))
      : [];
    if (names.length > 0) {
      await bucket.remove(names.map((name) => `${prefix}/${name}`));
    }
  } catch {
    // Non-blocking storage cleanup
  }
}

export async function handleReceiptSubmit(
  req: ApiRequest,
  res: ApiResponse,
) {
  const correlationId = getCorrelationId(req, res);
  setNoStoreHeaders(res);
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed', correlationId });
  }

  const clientIp = getClientIp(req);
  const rl = await checkRateLimit(`receipt-submit:${clientIp}`, 20, 10 * 60 * 1000);
  if (rl.unavailable) {
    return res.status(503).json({
      ok: false,
      error: 'الخدمة غير متاحة مؤقتاً. يرجى المحاولة لاحقاً.',
      correlationId,
    });
  }
  if (!rl.allowed) {
    return res.status(429).json({
      ok: false,
      error: `محاولات كثيرة متتالية. يرجى الانتظار ${rl.retryAfterSec} ثانية.`,
      correlationId,
    });
  }

  if (!verifyStrictBookingCsrf(req)) {
    return res.status(403).json({
      ok: false,
      error: 'طلب غير موثق المصدر.',
      correlationId,
    });
  }

  const accessToken = extractBearerToken(req);
  if (!isValidCustomerAccessTokenFormat(accessToken)) {
    return res.status(401).json({
      ok: false,
      error: 'تعذر التحقق من صلاحية الوصول إلى الحجز.',
      correlationId,
    });
  }

  const body = parseJsonBody<{
    bookingId?: unknown;
    bookingCode?: unknown;
    platformBankId?: unknown;
    receiptUrl?: unknown;
    idempotencyKey?: unknown;
    transferReference?: unknown;
    senderAccountName?: unknown;
    transferChannelType?: unknown;
  }>(req);

  const bookingId = typeof body.bookingId === 'string' ? body.bookingId.trim() : '';
  const bookingCode =
    typeof body.bookingCode === 'string' ? body.bookingCode.trim().toUpperCase() : '';
  const platformBankId =
    typeof body.platformBankId === 'string' ? body.platformBankId.trim() : '';
  const receiptUrl = typeof body.receiptUrl === 'string' ? body.receiptUrl.trim() : '';
  const transferReference =
    typeof body.transferReference === 'string' ? body.transferReference.trim() : '';
  const senderAccountName =
    typeof body.senderAccountName === 'string' ? body.senderAccountName.trim() : '';
  const transferChannelType =
    body.transferChannelType === undefined || body.transferChannelType === null
      ? 'bank'
      : typeof body.transferChannelType === 'string'
        ? body.transferChannelType.trim()
        : '';
  const rawIdempotencyKey =
    typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';

  if (
    !UUID_RE.test(bookingId) ||
    !BOOKING_CODE_RE.test(bookingCode) ||
    !UUID_RE.test(platformBankId) ||
    !isValidReceiptPathForBooking(receiptUrl, bookingCode) ||
    !transferReference ||
    transferReference.length > 120 ||
    !senderAccountName ||
    senderAccountName.length > 120 ||
    !ALLOWED_TRANSFER_CHANNELS.has(transferChannelType) ||
    !IDEMPOTENCY_KEY_RE.test(rawIdempotencyKey)
  ) {
    return res.status(400).json({
      ok: false,
      error: 'بيانات إرسال وصل الدفع غير صالحة أو غير مكتملة.',
      correlationId,
    });
  }

  const supabase = getSupabaseServiceClient();
  if (!supabase) {
    return res.status(503).json({
      ok: false,
      notConfigured: true,
      error: 'متغيرات الخادم SUPABASE_URL و SUPABASE_SERVICE_ROLE_KEY غير مضبوطة بعد.',
      correlationId,
    });
  }

  const ownership = await verifyBookingOwnershipAndPendingState(
    supabase,
    bookingId,
    bookingCode,
    accessToken,
  );
  if (!ownership.ok) {
    return res.status(ownership.status).json({
      ok: false,
      error: ownership.error,
      correlationId,
    });
  }

  // The database RPC is the sole serialization boundary. It locks the booking row,
  // verifies ownership and expiry with the database clock, and commits the idempotency
  // record plus booking transition in one PostgreSQL transaction. There is deliberately
  // no process-local lease and no Promise.race timeout that could leave a stale RPC running.
  const idempotencyKeyHash = crypto
    .createHash('sha256')
    .update(rawIdempotencyKey, 'utf8')
    .digest('hex');

  // Keep the payload hash stable across retries that had to obtain a fresh signed-upload
  // path. The first successful submission's receipt path remains authoritative; a retry
  // with the same key cannot replace it or mutate a completed submission.
  const requestHash = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        bookingId,
        bookingCode,
        platformBankId,
        transferReference,
        senderAccountName,
        transferChannelType,
      }),
      'utf8',
    )
    .digest('hex');

  try {
    const { data, error } = await supabase.rpc('submit_payment_receipt_atomic', {
      p_booking_id: bookingId,
      p_booking_code: bookingCode,
      p_customer_access_token_hash: hashCustomerAccessToken(accessToken),
      p_platform_bank_id: platformBankId,
      p_receipt_url: receiptUrl,
      p_idempotency_key: idempotencyKeyHash,
      p_request_hash: requestHash,
      p_transfer_reference: transferReference,
      p_sender_account_name: senderAccountName,
      p_transfer_channel_type: transferChannelType,
    });

    if (error) {
      const rawMsg = error.message || '';
      const transient = isTransientOrAmbiguousRpcError(rawMsg);
      const sqlState = typeof error.code === 'string' ? error.code : '';
      const isConflict =
        ['23505', '23514', '55P03'].includes(sqlState) ||
        rawMsg.includes('مستخدم بالفعل') ||
        rawMsg.includes('idempotency') ||
        rawMsg.includes('لا يمكن تعديل وصل الدفع') ||
        rawMsg.includes('غير موجود') ||
        rawMsg.includes('انتهت مهلة');

      const knownRollback = ['23505', '23514', '42501', '55P03', '40P01', '57014'].includes(sqlState);
      const isOwnershipFailure = sqlState === '42501';
      return res.status(transient ? 503 : isOwnershipFailure ? 403 : isConflict ? 409 : ['40P01', '57014'].includes(sqlState) ? 503 : 400).json({
        ok: false,
        uncertainOutcome: transient && !knownRollback,
        error: transient
          ? 'تعذر تأكيد نتيجة تسجيل وصل الدفع. أعد المحاولة بنفس الطلب ومفتاح الإرسال نفسه.'
          : sanitizeDatabaseErrorMessage(rawMsg, 'تعذر تسجيل وصل الدفع حالياً.'),
        correlationId,
      });
    }

    if (!data || typeof data !== 'object' || Array.isArray(data) || (data as { ok?: unknown }).ok !== true) {
      return res.status(503).json({
        ok: false,
        uncertainOutcome: true,
        error: 'تعذر تأكيد نتيجة تسجيل وصل الدفع. أعد المحاولة بنفس الطلب ومفتاح الإرسال نفسه.',
        correlationId,
      });
    }

    return res.json({ ...(data as Record<string, unknown>), correlationId });
  } catch (err) {
    const message = err instanceof Error ? err.message : undefined;
    const transient = isTransientOrAmbiguousRpcError(message);
    return res.status(transient ? 503 : 500).json({
      ok: false,
      uncertainOutcome: transient,
      error: transient
        ? 'تعذر تأكيد نتيجة تسجيل وصل الدفع. أعد المحاولة بنفس الطلب ومفتاح الإرسال نفسه.'
        : 'تعذر تسجيل وصل الدفع حالياً.',
      correlationId,
    });
  }
}

export async function handleBookingVoucher(
  req: ApiRequest,
  res: ApiResponse,
) {
  const correlationId = getCorrelationId(req, res);
  setNoStoreHeaders(res);
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed', correlationId });
  }

  const clientIp = getClientIp(req);
  const rl = await checkRateLimit(`booking-voucher:${clientIp}`, 30, 10 * 60 * 1000);
  if (rl.unavailable) {
    return res.status(503).json({
      ok: false,
      error: 'الخدمة غير متاحة مؤقتاً. يرجى المحاولة لاحقاً.',
      correlationId,
    });
  }
  if (!rl.allowed) {
    return res.status(429).json({
      ok: false,
      error: `محاولات كثيرة متتالية. يرجى الانتظار ${rl.retryAfterSec} ثانية.`,
      correlationId,
    });
  }

  if (!verifyCsrfProtection(req)) {
    return res.status(403).json({
      ok: false,
      error: 'طلب غير موثق المصدر.',
      correlationId,
    });
  }

  const body = parseJsonBody<{
    bookingCode?: unknown;
    customerPhone?: unknown;
  }>(req);

  const bookingCode =
    typeof body.bookingCode === 'string' ? body.bookingCode.trim().toUpperCase() : '';
  const customerPhone =
    typeof body.customerPhone === 'string' ? body.customerPhone.trim() : '';
  const phoneDigits = customerPhone.replace(/[^0-9]/g, '');

  if (!BOOKING_CODE_RE.test(bookingCode)) {
    return res.status(400).json({
      ok: false,
      error: 'رمز الحجز غير صالح.',
      correlationId,
    });
  }

  const bearerToken = extractBearerToken(req);
  const hasValidBearer = isValidCustomerAccessTokenFormat(bearerToken);
  const hasValidPhone = phoneDigits.length >= 8 && phoneDigits.length <= 15;

  if (!hasValidBearer && !hasValidPhone) {
    return res.status(401).json({
      ok: false,
      error: 'يرجى التحقق برمز التتبع أو رقم الهاتف المرتبط بالحجز.',
      correlationId,
    });
  }

  const supabase = getSupabaseServiceClient();
  if (!supabase) {
    return res.status(503).json({
      ok: false,
      notConfigured: true,
      error: 'متغيرات الخادم SUPABASE_URL و SUPABASE_SERVICE_ROLE_KEY غير مضبوطة بعد.',
      correlationId,
    });
  }

  try {
    const { data, error } = await supabase.rpc('get_booking_voucher_for_customer_v1', {
      p_booking_code: bookingCode,
      p_customer_phone: hasValidPhone ? customerPhone : null,
      p_customer_access_token_hash: hasValidBearer ? hashCustomerAccessToken(bearerToken) : null,
    });

    if (error) {
      const msg = error.message || '';
      const isStatusRejected = msg.includes('بعد تأكيد العربون');
      const isOwnershipOrNotFound =
        msg.includes('ملكية') || msg.includes('العثور');
      return res.status(isStatusRejected ? 409 : isOwnershipOrNotFound ? 403 : 400).json({
        ok: false,
        error: sanitizeDatabaseErrorMessage(msg, 'تعذر تحميل بطاقة الحجز الموثّقة.'),
        correlationId,
      });
    }

    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return res.status(404).json({
        ok: false,
        error: 'تعذر العثور على بطاقة الحجز المطلوبة.',
        correlationId,
      });
    }

    const row = data as Record<string, any>;
    const dbBookingId = typeof row.booking_id === 'string' ? row.booking_id.trim() : '';
    const dbBookingCode =
      typeof row.booking_code === 'string' ? row.booking_code.trim().toUpperCase() : '';
    const dbAgencyId = typeof row.agency_id === 'string' ? row.agency_id.trim() : '';

    if (
      !UUID_RE.test(dbBookingId) ||
      !BOOKING_CODE_RE.test(dbBookingCode) ||
      !UUID_RE.test(dbAgencyId) ||
      !isBookingVoucherEligible(row.status)
    ) {
      return res.status(409).json({
        ok: false,
        error: 'بطاقة الحجز غير مؤهلة للإصدار في حالتها الحالية.',
        correlationId,
      });
    }

    const qrToken = createBookingVoucherQrToken(dbBookingId, dbBookingCode, dbAgencyId);
    const agencyLogoUrl = resolveAgencyLogoDisplayUrl(
      row.agency_logo_url,
      getBookingVoucherSupabaseBaseUrl(),
    );

    return res.json({
      ok: true,
      voucher: {
        booking_id: dbBookingId,
        booking_code: dbBookingCode,
        status: row.status,
        agency_id: dbAgencyId,
        agency_name: String(row.agency_name || 'وكالة معتمدة'),
        agency_logo_url: agencyLogoUrl,
        agency_verified: Boolean(row.agency_verified),
        agency_trusted_badge: Boolean(row.agency_trusted_badge),
        agency_city: String(row.agency_city || 'Casablanca'),
        car_label: String(row.car_label || 'سيارة مكراة'),
        car_model_year:
          row.car_model_year === null || row.car_model_year === undefined
            ? null
            : Number(row.car_model_year),
        car_fuel_type: row.car_fuel_type ?? null,
        car_transmission: row.car_transmission ?? null,
        days: Number(row.days),
        daily_price: Number(row.daily_price),
        total_amount: Number(row.total_amount),
        commission_amount: Number(row.commission_amount),
        agency_payout_amount: Number(row.agency_payout_amount),
        deposit_amount: Number(row.deposit_amount ?? 0),
        min_license_years_required: Number(row.min_license_years_required ?? 2),
        delivery_at: String(row.delivery_at),
        return_at: row.return_at ?? null,
        pickup_location: row.pickup_location ?? null,
        rental_terms_snapshot: row.rental_terms_snapshot ?? null,
        payment_verified_at: String(row.payment_verified_at || row.delivery_at),
        voucher_verified_count: Number(row.voucher_verified_count ?? 0),
        voucher_last_verified_at: row.voucher_last_verified_at ?? null,
        delivery_checklist: row.delivery_checklist ?? null,
        return_checklist: row.return_checklist ?? null,
        qr_token: qrToken,
      },
      correlationId,
    });
  } catch (err) {
    if (isSecurityConfigError(err)) {
      throw err;
    }
    return res.status(500).json({
      ok: false,
      error: 'تعذر إصدار بطاقة الحجز الموثّقة حالياً.',
      correlationId,
    });
  }
}

export async function handleCancelDraft(
  req: ApiRequest,
  res: ApiResponse,
) {
  const correlationId = getCorrelationId(req, res);
  setNoStoreHeaders(res);
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed', correlationId });
  }

  const clientIp = getClientIp(req);
  const rl = await checkRateLimit(`cancel-draft:${clientIp}`, 25, 10 * 60 * 1000);
  if (rl.unavailable) {
    return res.status(503).json({
      ok: false,
      error: 'الخدمة غير متاحة مؤقتاً. يرجى المحاولة لاحقاً.',
      correlationId,
    });
  }
  if (!rl.allowed) {
    return res.status(429).json({
      ok: false,
      error: `محاولات كثيرة متتالية. يرجى الانتظار ${rl.retryAfterSec} ثانية.`,
      correlationId,
    });
  }

  if (!verifyStrictBookingCsrf(req)) {
    return res.status(403).json({
      ok: false,
      error: 'طلب غير موثق المصدر.',
      correlationId,
    });
  }

  const accessToken = extractBearerToken(req);
  if (!isValidCustomerAccessTokenFormat(accessToken)) {
    return res.status(401).json({
      ok: false,
      error: 'تعذر التحقق من صلاحية الوصول إلى مسودة الحجز.',
      correlationId,
    });
  }

  const body = parseJsonBody<{
    bookingId?: unknown;
    bookingCode?: unknown;
  }>(req);

  const bookingId = typeof body.bookingId === 'string' ? body.bookingId.trim() : '';
  const bookingCode =
    typeof body.bookingCode === 'string' ? body.bookingCode.trim().toUpperCase() : '';

  if (!UUID_RE.test(bookingId) || !BOOKING_CODE_RE.test(bookingCode)) {
    return res.status(400).json({
      ok: false,
      error: 'بيانات مسودة الحجز غير صالحة.',
      correlationId,
    });
  }

  const supabase = getSupabaseServiceClient();
  if (!supabase) {
    return res.status(503).json({
      ok: false,
      notConfigured: true,
      error: 'متغيرات الخادم SUPABASE_URL و SUPABASE_SERVICE_ROLE_KEY غير مضبوطة بعد.',
      correlationId,
    });
  }

  try {
    const { data: booking, error: fetchErr } = await supabase
      .from('bookings')
      .select('id, booking_code, status, receipt_url, customer_access_token_hash')
      .eq('id', bookingId)
      .maybeSingle();

    if (fetchErr) {
      return res.status(500).json({
        ok: false,
        error: 'تعذر التحقق من بيانات مسودة الحجز حالياً.',
        correlationId,
      });
    }

    const providedHashHex = hashCustomerAccessToken(accessToken);
    const dbCode =
      typeof booking?.booking_code === 'string' ? booking.booking_code.trim().toUpperCase() : '';
    const storedHashHex =
      typeof booking?.customer_access_token_hash === 'string'
        ? booking.customer_access_token_hash.trim().toLowerCase()
        : '';

    if (
      !booking ||
      dbCode !== bookingCode ||
      !storedHashHex ||
      !timingSafeHexEqual(providedHashHex, storedHashHex)
    ) {
      return res.status(403).json({
        ok: false,
        error: 'تعذر التحقق من ملكية الحجز أو أن الحجز غير متاح.',
        correlationId,
      });
    }

    const hasCommittedReceipt =
      typeof booking.receipt_url === 'string' && booking.receipt_url.trim().length > 0;

    if (booking.status === 'cancelled') {
      if (!hasCommittedReceipt) {
        await cleanupUncommittedReceiptsForDraft(supabase, dbCode);
      }
      return res.json({
        ok: true,
        cancelled: true,
        alreadyCancelled: true,
        bookingId,
        bookingCode: dbCode,
        correlationId,
      });
    }

    if (booking.status !== 'pending_payment') {
      return res.status(409).json({
        ok: false,
        cancelled: false,
        error: 'لا يمكن إلغاء هذه المسودة لأن حالة الحجز قد تغيرت.',
        correlationId,
      });
    }

    const { data: cancelled, error: cancelErr } = await supabase.rpc('cancel_pending_booking', {
      p_booking_id: bookingId,
      p_booking_code: dbCode,
    });

    if (cancelErr) {
      return res.status(500).json({
        ok: false,
        cancelled: false,
        error: sanitizeDatabaseErrorMessage(cancelErr.message, 'تعذر إلغاء مسودة الحجز حالياً.'),
        correlationId,
      });
    }

    if (cancelled === true) {
      if (!hasCommittedReceipt) {
        await cleanupUncommittedReceiptsForDraft(supabase, dbCode);
      }
      return res.json({
        ok: true,
        cancelled: true,
        bookingId,
        bookingCode: dbCode,
        correlationId,
      });
    }

    // Re-check status via service role in case an expiry/concurrent cancel just succeeded
    const { data: recheck } = await supabase
      .from('bookings')
      .select('status')
      .eq('id', bookingId)
      .maybeSingle();

    if (recheck?.status === 'cancelled') {
      if (!hasCommittedReceipt) {
        await cleanupUncommittedReceiptsForDraft(supabase, dbCode);
      }
      return res.json({
        ok: true,
        cancelled: true,
        alreadyCancelled: true,
        bookingId,
        bookingCode: dbCode,
        correlationId,
      });
    }

    return res.status(409).json({
      ok: false,
      cancelled: false,
      error: 'تعذر تأكيد إلغاء مسودة الحجز في حالتها الحالية.',
      correlationId,
    });
  } catch {
    return res.status(500).json({
      ok: false,
      cancelled: false,
      error: 'تعذر إلغاء مسودة الحجز حالياً.',
      correlationId,
    });
  }
}

interface VerifiedCustomerActionBooking {
  id: string;
  booking_code: string;
  status: string;
  customer_phone: string;
}

type CustomerActionAuthResult =
  | { ok: true; booking: VerifiedCustomerActionBooking }
  | { ok: false; status: 401 | 403 | 500; error: string };

async function verifyCustomerActionOwnership(
  supabase: NonNullable<ReturnType<typeof getSupabaseServiceClient>>,
  bookingId: string,
  bookingCode: string,
  bearerToken: string | null,
  rawCustomerPhone: string,
): Promise<CustomerActionAuthResult> {
  const hasValidToken = isValidCustomerAccessTokenFormat(bearerToken);
  const normalizedInputPhone = normalizePhoneForRateLimit(rawCustomerPhone);
  const hasValidPhone = normalizedInputPhone.length >= 8 && normalizedInputPhone.length <= 15;

  if (!hasValidToken && !hasValidPhone) {
    return {
      ok: false,
      status: 401,
      error: 'يرجى تأكيد رقم الهاتف المرتبط بالحجز أو رمز التتبع للمتابعة.',
    };
  }

  const { data: booking, error: fetchErr } = await supabase
    .from('bookings')
    .select('id, booking_code, status, customer_phone, customer_access_token_hash')
    .eq('id', bookingId)
    .maybeSingle();

  if (fetchErr) {
    return {
      ok: false,
      status: 500,
      error: 'تعذر التحقق من بيانات الحجز حالياً.',
    };
  }

  const dbCode =
    typeof booking?.booking_code === 'string' ? booking.booking_code.trim().toUpperCase() : '';
  const dbPhone = typeof booking?.customer_phone === 'string' ? booking.customer_phone.trim() : '';
  const storedHashHex =
    typeof booking?.customer_access_token_hash === 'string'
      ? booking.customer_access_token_hash.trim().toLowerCase()
      : '';

  if (!booking || dbCode !== bookingCode) {
    return {
      ok: false,
      status: 403,
      error: 'تعذر التحقق من ملكية الحجز أو رقم الهاتف المرتبط به.',
    };
  }

  const tokenMatches = Boolean(
    hasValidToken &&
      bearerToken &&
      storedHashHex &&
      timingSafeHexEqual(hashCustomerAccessToken(bearerToken), storedHashHex),
  );

  const normalizedDbPhone = normalizePhoneForRateLimit(dbPhone);
  const phoneMatches = Boolean(
    hasValidPhone &&
      normalizedDbPhone.length >= 8 &&
      normalizedInputPhone === normalizedDbPhone,
  );

  if (!tokenMatches && !phoneMatches) {
    return {
      ok: false,
      status: 403,
      error: 'تعذر التحقق من ملكية الحجز أو رقم الهاتف المرتبط به.',
    };
  }

  return {
    ok: true,
    booking: {
      id: String(booking.id),
      booking_code: dbCode,
      status: String(booking.status),
      customer_phone: dbPhone,
    },
  };
}

export async function handleCreateBooking(
  req: ApiRequest,
  res: ApiResponse,
) {
  const correlationId = getCorrelationId(req, res);
  setNoStoreHeaders(res);
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed', correlationId });
  }

  if (!verifyStrictBookingCsrf(req)) {
    return res.status(403).json({
      ok: false,
      error: 'طلب غير موثق المصدر.',
      correlationId,
    });
  }

  const body = parseJsonBody<{
    agencyCarId?: unknown;
    customerName?: unknown;
    customerCin?: unknown;
    customerPhone?: unknown;
    days?: unknown;
    deliveryAt?: unknown;
    platformBankId?: unknown;
    deliveryNotes?: unknown;
    customerLicenseNumber?: unknown;
    customerLicenseIssueDate?: unknown;
    pickupLocation?: unknown;
    idempotencyKey?: unknown;
  }>(req);

  const agencyCarId = typeof body.agencyCarId === 'string' ? body.agencyCarId.trim() : '';
  const customerName = typeof body.customerName === 'string' ? body.customerName.trim() : '';
  const customerCin =
    typeof body.customerCin === 'string' ? body.customerCin.trim().toUpperCase() : '';
  const customerPhone = typeof body.customerPhone === 'string' ? body.customerPhone.trim() : '';
  const normalizedPhone = normalizePhoneForRateLimit(customerPhone);
  const days = Number(body.days);
  const deliveryAt = typeof body.deliveryAt === 'string' ? body.deliveryAt.trim() : '';
  const platformBankId =
    typeof body.platformBankId === 'string' ? body.platformBankId.trim() : '';
  const deliveryNotes = typeof body.deliveryNotes === 'string' ? body.deliveryNotes.trim() : '';
  const customerLicenseNumber =
    typeof body.customerLicenseNumber === 'string'
      ? body.customerLicenseNumber.trim().toUpperCase()
      : '';
  const customerLicenseIssueDate =
    typeof body.customerLicenseIssueDate === 'string'
      ? body.customerLicenseIssueDate.trim()
      : '';
  const pickupLocation =
    typeof body.pickupLocation === 'string' ? body.pickupLocation.trim() : '';
  const idempotencyKey =
    typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';

  const clientIp = getClientIp(req);
  const rl = await checkRateLimit(`create-booking:${clientIp}`, 20, 10 * 60 * 1000);
  if (rl.unavailable) {
    return res.status(503).json({
      ok: false,
      error: 'الخدمة غير متاحة مؤقتاً. يرجى المحاولة لاحقاً.',
      correlationId,
    });
  }
  if (!rl.allowed) {
    return res.status(429).json({
      ok: false,
      error: `محاولات كثيرة متتالية. يرجى الانتظار ${rl.retryAfterSec} ثانية.`,
      correlationId,
    });
  }

  if (normalizedPhone.length >= 8) {
    const phoneRl = await checkRateLimit(
      `create-booking-phone:phone:${normalizedPhone}`,
      12,
      10 * 60 * 1000,
    );
    if (phoneRl.unavailable) {
      return res.status(503).json({
        ok: false,
        error: 'الخدمة غير متاحة مؤقتاً. يرجى المحاولة لاحقاً.',
        correlationId,
      });
    }
    if (!phoneRl.allowed) {
      return res.status(429).json({
        ok: false,
        error: `محاولات حجز متكررة لهذا الرقم. يرجى الانتظار ${phoneRl.retryAfterSec} ثانية.`,
        correlationId,
      });
    }
  }

  const parsedDeliveryMs = Date.parse(deliveryAt);
  const MIN_DELIVERY_SKEW_MS = 10 * 60 * 1000;
  if (
    !UUID_RE.test(agencyCarId) ||
    !UUID_RE.test(platformBankId) ||
    customerName.length < 2 ||
    customerName.length > 120 ||
    customerCin.length < 3 ||
    customerCin.length > 40 ||
    normalizedPhone.length < 8 ||
    normalizedPhone.length > 15 ||
    !Number.isInteger(days) ||
    days < 3 ||
    days > 90 ||
    !Number.isFinite(parsedDeliveryMs) ||
    customerLicenseNumber.length < 3 ||
    customerLicenseNumber.length > 40 ||
    !/^\d{4}-\d{2}-\d{2}$/.test(customerLicenseIssueDate) ||
    pickupLocation.length < 2 ||
    pickupLocation.length > 200 ||
    deliveryNotes.length > 500 ||
    !IDEMPOTENCY_KEY_RE.test(idempotencyKey)
  ) {
    return res.status(400).json({
      ok: false,
      error: 'بيانات طلب الحجز غير صالحة أو غير مكتملة.',
      correlationId,
    });
  }

  if (parsedDeliveryMs < Date.now() - MIN_DELIVERY_SKEW_MS) {
    return res.status(400).json({
      ok: false,
      error: 'تاريخ ووقت استلام السيارة يجب أن يكون في الحاضر أو المستقبل.',
      correlationId,
    });
  }

  const supabase = getSupabaseServiceClient();
  if (!supabase) {
    return res.status(503).json({
      ok: false,
      notConfigured: true,
      error: 'متغيرات الخادم SUPABASE_URL و SUPABASE_SERVICE_ROLE_KEY غير مضبوطة بعد.',
      correlationId,
    });
  }

  try {
    const { data, error } = await supabase.rpc('create_booking', {
      p_agency_car_id: agencyCarId,
      p_customer_name: customerName,
      p_customer_cin: customerCin,
      p_customer_phone: customerPhone,
      p_days: days,
      p_delivery_at: new Date(parsedDeliveryMs).toISOString(),
      p_platform_bank_id: platformBankId,
      p_delivery_notes: deliveryNotes,
      p_customer_license_number: customerLicenseNumber,
      p_customer_license_issue_date: customerLicenseIssueDate,
      p_pickup_location: pickupLocation,
      p_idempotency_key: idempotencyKey,
    });

    if (error) {
      const msg = error.message || '';
      if (msg.includes('CAR_NOT_AVAILABLE')) {
        return res.status(409).json({
          ok: false,
          error:
            'عذراً، تم حجز هذه السيارة للتو في نفس التوقيت. يرجى اختيار سيارة أخرى أو تغيير موعد الاستلام.',
          correlationId,
        });
      }
      return res.status(400).json({
        ok: false,
        error: sanitizeDatabaseErrorMessage(msg, 'تعذر إنشاء مسودة الحجز حالياً.'),
        correlationId,
      });
    }

    const rows = Array.isArray(data) ? data : data ? [data] : [];
    const row = rows[0];
    if (!row || !row.booking_id) {
      return res.status(500).json({
        ok: false,
        error: 'تعذر إنشاء مسودة الحجز، يرجى المحاولة مرة أخرى.',
        correlationId,
      });
    }

    return res.json({
      ok: true,
      booking: row,
      correlationId,
    });
  } catch {
    return res.status(500).json({
      ok: false,
      error: 'تعذر إنشاء مسودة الحجز حالياً.',
      correlationId,
    });
  }
}

export async function handleCustomerBookingLookup(
  req: ApiRequest,
  res: ApiResponse,
) {
  const correlationId = getCorrelationId(req, res);
  setNoStoreHeaders(res);
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed', correlationId });
  }

  const clientIp = getClientIp(req);
  const rl = await checkRateLimit(`booking-lookup:${clientIp}`, 35, 10 * 60 * 1000);
  if (rl.unavailable) {
    return res.status(503).json({
      ok: false,
      error: 'الخدمة غير متاحة مؤقتاً. يرجى المحاولة لاحقاً.',
      correlationId,
    });
  }
  if (!rl.allowed) {
    return res.status(429).json({
      ok: false,
      error: `محاولات بحث كثيرة متتالية. يرجى الانتظار ${rl.retryAfterSec} ثانية.`,
      correlationId,
    });
  }

  if (!verifyCsrfProtection(req)) {
    return res.status(403).json({
      ok: false,
      error: 'طلب غير موثق المصدر.',
      correlationId,
    });
  }

  const body = parseJsonBody<{
    mode?: unknown;
    bookingCode?: unknown;
    customerPhone?: unknown;
  }>(req);

  const bearerToken = extractBearerToken(req);
  const mode = body.mode === 'token' ? 'token' : body.mode === 'phone' ? 'phone' : bearerToken ? 'token' : 'phone';

  const supabase = getSupabaseServiceClient();
  if (!supabase) {
    return res.status(503).json({
      ok: false,
      notConfigured: true,
      error: 'متغيرات الخادم SUPABASE_URL و SUPABASE_SERVICE_ROLE_KEY غير مضبوطة بعد.',
      correlationId,
    });
  }

  try {
    if (mode === 'token') {
      if (!bearerToken || bearerToken.length < 12 || bearerToken.length > 128) {
        return res.status(401).json({
          ok: false,
          error: 'رمز التتبع غير صالح.',
          correlationId,
        });
      }

      const { data, error } = await supabase.rpc('get_customer_bookings_by_token', {
        p_access_token: bearerToken,
      });
      if (error) {
        return res.status(400).json({
          ok: false,
          error: sanitizeDatabaseErrorMessage(error.message, 'تعذر تحميل بيانات الحجز.'),
          correlationId,
        });
      }

      return res.json({
        ok: true,
        bookings: Array.isArray(data) ? data : [],
        correlationId,
      });
    }

    const bookingCode =
      typeof body.bookingCode === 'string' ? body.bookingCode.trim().toUpperCase() : '';
    const customerPhone =
      typeof body.customerPhone === 'string' ? body.customerPhone.trim() : '';
    const phoneDigits = normalizePhoneForRateLimit(customerPhone);

    if (!BOOKING_CODE_RE.test(bookingCode) || phoneDigits.length < 8 || phoneDigits.length > 15) {
      return res.status(400).json({
        ok: false,
        error: 'أدخل رمز حجز ورقم هاتف صحيحين.',
        correlationId,
      });
    }

    const { data, error } = await supabase.rpc('get_customer_booking_by_phone', {
      p_booking_code: bookingCode,
      p_customer_phone: customerPhone,
    });
    if (error) {
      return res.status(400).json({
        ok: false,
        error: sanitizeDatabaseErrorMessage(error.message, 'تعذر البحث عن الحجز حالياً.'),
        correlationId,
      });
    }

    return res.json({
      ok: true,
      bookings: Array.isArray(data) ? data : [],
      correlationId,
    });
  } catch {
    return res.status(500).json({
      ok: false,
      error: 'تعذر البحث عن الحجز حالياً.',
      correlationId,
    });
  }
}

export async function handleCustomerRefundRequest(
  req: ApiRequest,
  res: ApiResponse,
) {
  const correlationId = getCorrelationId(req, res);
  setNoStoreHeaders(res);
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed', correlationId });
  }

  const clientIp = getClientIp(req);
  const rl = await checkRateLimit(`booking-refund:${clientIp}`, 12, 15 * 60 * 1000);
  if (rl.unavailable) {
    return res.status(503).json({
      ok: false,
      error: 'الخدمة غير متاحة مؤقتاً. يرجى المحاولة لاحقاً.',
      correlationId,
    });
  }
  if (!rl.allowed) {
    return res.status(429).json({
      ok: false,
      error: `محاولات كثيرة متتالية. يرجى الانتظار ${rl.retryAfterSec} ثانية.`,
      correlationId,
    });
  }

  if (!verifyCsrfProtection(req)) {
    return res.status(403).json({
      ok: false,
      error: 'طلب غير موثق المصدر.',
      correlationId,
    });
  }

  const body = parseJsonBody<{
    bookingId?: unknown;
    bookingCode?: unknown;
    customerRib?: unknown;
    reason?: unknown;
    customerPhone?: unknown;
  }>(req);

  const bookingId = typeof body.bookingId === 'string' ? body.bookingId.trim() : '';
  const bookingCode =
    typeof body.bookingCode === 'string' ? body.bookingCode.trim().toUpperCase() : '';
  const customerRib = typeof body.customerRib === 'string' ? body.customerRib.trim() : '';
  const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
  const customerPhone = typeof body.customerPhone === 'string' ? body.customerPhone.trim() : '';

  if (
    !UUID_RE.test(bookingId) ||
    !BOOKING_CODE_RE.test(bookingCode) ||
    !customerRib ||
    customerRib.length > 60 ||
    !reason ||
    reason.length > 500
  ) {
    return res.status(400).json({
      ok: false,
      error: 'بيانات طلب الاسترجاع غير صالحة أو غير مكتملة.',
      correlationId,
    });
  }

  const supabase = getSupabaseServiceClient();
  if (!supabase) {
    return res.status(503).json({
      ok: false,
      notConfigured: true,
      error: 'متغيرات الخادم SUPABASE_URL و SUPABASE_SERVICE_ROLE_KEY غير مضبوطة بعد.',
      correlationId,
    });
  }

  try {
    const auth = await verifyCustomerActionOwnership(
      supabase,
      bookingId,
      bookingCode,
      extractBearerToken(req),
      customerPhone,
    );
    if (!auth.ok) {
      return res.status(auth.status).json({
        ok: false,
        error: auth.error,
        correlationId,
      });
    }

    const { error } = await supabase.rpc('request_full_refund', {
      p_booking_id: auth.booking.id,
      p_booking_code: auth.booking.booking_code,
      p_customer_rib: customerRib,
      p_reason: reason,
      p_customer_phone: auth.booking.customer_phone,
    });

    if (error) {
      return res.status(400).json({
        ok: false,
        error: sanitizeDatabaseErrorMessage(error.message, 'تعذر تسجيل طلب الاسترجاع.'),
        correlationId,
      });
    }

    return res.json({
      ok: true,
      bookingId: auth.booking.id,
      bookingCode: auth.booking.booking_code,
      status: 'refund_requested',
      correlationId,
    });
  } catch {
    return res.status(500).json({
      ok: false,
      error: 'تعذر تسجيل طلب الاسترجاع حالياً.',
      correlationId,
    });
  }
}

export async function handleCustomerSubmitReview(
  req: ApiRequest,
  res: ApiResponse,
) {
  const correlationId = getCorrelationId(req, res);
  setNoStoreHeaders(res);
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed', correlationId });
  }

  const clientIp = getClientIp(req);
  const rl = await checkRateLimit(`booking-review:${clientIp}`, 15, 15 * 60 * 1000);
  if (rl.unavailable) {
    return res.status(503).json({
      ok: false,
      error: 'الخدمة غير متاحة مؤقتاً. يرجى المحاولة لاحقاً.',
      correlationId,
    });
  }
  if (!rl.allowed) {
    return res.status(429).json({
      ok: false,
      error: `محاولات كثيرة متتالية. يرجى الانتظار ${rl.retryAfterSec} ثانية.`,
      correlationId,
    });
  }

  if (!verifyCsrfProtection(req)) {
    return res.status(403).json({
      ok: false,
      error: 'طلب غير موثق المصدر.',
      correlationId,
    });
  }

  const body = parseJsonBody<{
    bookingId?: unknown;
    bookingCode?: unknown;
    customerPhone?: unknown;
    rating?: unknown;
    comment?: unknown;
  }>(req);

  const bookingId = typeof body.bookingId === 'string' ? body.bookingId.trim() : '';
  const bookingCode =
    typeof body.bookingCode === 'string' ? body.bookingCode.trim().toUpperCase() : '';
  const customerPhone = typeof body.customerPhone === 'string' ? body.customerPhone.trim() : '';
  const rating = Number(body.rating);
  const comment = typeof body.comment === 'string' ? body.comment.trim() : '';

  if (
    !UUID_RE.test(bookingId) ||
    !BOOKING_CODE_RE.test(bookingCode) ||
    !Number.isInteger(rating) ||
    rating < 1 ||
    rating > 5 ||
    comment.length > 1000
  ) {
    return res.status(400).json({
      ok: false,
      error: 'بيانات التقييم غير صالحة.',
      correlationId,
    });
  }

  const supabase = getSupabaseServiceClient();
  if (!supabase) {
    return res.status(503).json({
      ok: false,
      notConfigured: true,
      error: 'متغيرات الخادم SUPABASE_URL و SUPABASE_SERVICE_ROLE_KEY غير مضبوطة بعد.',
      correlationId,
    });
  }

  try {
    const auth = await verifyCustomerActionOwnership(
      supabase,
      bookingId,
      bookingCode,
      extractBearerToken(req),
      customerPhone,
    );
    if (!auth.ok) {
      return res.status(auth.status).json({
        ok: false,
        error: auth.error,
        correlationId,
      });
    }

    const { error } = await supabase.rpc('submit_booking_review', {
      p_booking_id: auth.booking.id,
      p_booking_code: auth.booking.booking_code,
      p_customer_phone: auth.booking.customer_phone,
      p_rating: rating,
      p_comment: comment || null,
    });

    if (error) {
      return res.status(400).json({
        ok: false,
        error: sanitizeDatabaseErrorMessage(error.message, 'تعذر إرسال التقييم حالياً.'),
        correlationId,
      });
    }

    return res.json({
      ok: true,
      bookingId: auth.booking.id,
      bookingCode: auth.booking.booking_code,
      correlationId,
    });
  } catch {
    return res.status(500).json({
      ok: false,
      error: 'تعذر إرسال التقييم حالياً.',
      correlationId,
    });
  }
}

export async function handleCustomerSubmitComplaint(
  req: ApiRequest,
  res: ApiResponse,
) {
  const correlationId = getCorrelationId(req, res);
  setNoStoreHeaders(res);
  if (req.method !== 'POST') {
    return res.status(405).json({ ok: false, error: 'Method not allowed', correlationId });
  }

  const clientIp = getClientIp(req);
  const rl = await checkRateLimit(`booking-complaint:${clientIp}`, 12, 15 * 60 * 1000);
  if (rl.unavailable) {
    return res.status(503).json({
      ok: false,
      error: 'الخدمة غير متاحة مؤقتاً. يرجى المحاولة لاحقاً.',
      correlationId,
    });
  }
  if (!rl.allowed) {
    return res.status(429).json({
      ok: false,
      error: `محاولات كثيرة متتالية. يرجى الانتظار ${rl.retryAfterSec} ثانية.`,
      correlationId,
    });
  }

  if (!verifyCsrfProtection(req)) {
    return res.status(403).json({
      ok: false,
      error: 'طلب غير موثق المصدر.',
      correlationId,
    });
  }

  const body = parseJsonBody<{
    bookingId?: unknown;
    bookingCode?: unknown;
    customerPhone?: unknown;
    complaintType?: unknown;
    description?: unknown;
  }>(req);

  const bookingId = typeof body.bookingId === 'string' ? body.bookingId.trim() : '';
  const bookingCode =
    typeof body.bookingCode === 'string' ? body.bookingCode.trim().toUpperCase() : '';
  const customerPhone = typeof body.customerPhone === 'string' ? body.customerPhone.trim() : '';
  const complaintType =
    typeof body.complaintType === 'string' ? body.complaintType.trim() : '';
  const description = typeof body.description === 'string' ? body.description.trim() : '';

  if (
    !UUID_RE.test(bookingId) ||
    !BOOKING_CODE_RE.test(bookingCode) ||
    !complaintType ||
    complaintType.length > 80 ||
    description.length < 10 ||
    description.length > 2000
  ) {
    return res.status(400).json({
      ok: false,
      error: 'بيانات البلاغ غير صالحة أو أن الوصف أقصر من المطلوب.',
      correlationId,
    });
  }

  const supabase = getSupabaseServiceClient();
  if (!supabase) {
    return res.status(503).json({
      ok: false,
      notConfigured: true,
      error: 'متغيرات الخادم SUPABASE_URL و SUPABASE_SERVICE_ROLE_KEY غير مضبوطة بعد.',
      correlationId,
    });
  }

  try {
    const auth = await verifyCustomerActionOwnership(
      supabase,
      bookingId,
      bookingCode,
      extractBearerToken(req),
      customerPhone,
    );
    if (!auth.ok) {
      return res.status(auth.status).json({
        ok: false,
        error: auth.error,
        correlationId,
      });
    }

    const { error } = await supabase.rpc('submit_booking_complaint', {
      p_booking_id: auth.booking.id,
      p_booking_code: auth.booking.booking_code,
      p_customer_phone: auth.booking.customer_phone,
      p_complaint_type: complaintType,
      p_description: description,
    });

    if (error) {
      return res.status(400).json({
        ok: false,
        error: sanitizeDatabaseErrorMessage(error.message, 'تعذر إرسال البلاغ حالياً.'),
        correlationId,
      });
    }

    return res.json({
      ok: true,
      bookingId: auth.booking.id,
      bookingCode: auth.booking.booking_code,
      correlationId,
    });
  } catch {
    return res.status(500).json({
      ok: false,
      error: 'تعذر إرسال البلاغ حالياً.',
      correlationId,
    });
  }
}



