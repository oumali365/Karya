import crypto from 'node:crypto';
import {
  getClientIp,
  getCorrelationId,
  parseJsonBody,
  type ApiRequest,
  type ApiResponse,
} from './http.ts';
import {
  checkRateLimit,
  extractBearerToken,
  hashCustomerAccessToken,
  isValidCustomerAccessTokenFormat,
  sanitizeDatabaseErrorMessage,
  timingSafeHexEqual,
  verifyStrictBookingCsrf,
} from './security.ts';
import { getSupabaseServiceClient } from './supabaseAdmin.ts';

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

export async function handleReceiptSubmit(
  req: ApiRequest,
  res: ApiResponse,
) {
  const correlationId = getCorrelationId(req, res);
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
