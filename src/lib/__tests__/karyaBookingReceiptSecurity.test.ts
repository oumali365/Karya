import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiRequest, ApiResponse } from '../../server/http';

const mockRpc = vi.fn();
const mockFrom = vi.fn();
const mockCreateSignedUploadUrl = vi.fn();

const mockSupabaseClient = {
  rpc: mockRpc,
  from: mockFrom,
  storage: {
    from: vi.fn(() => ({
      createSignedUploadUrl: mockCreateSignedUploadUrl,
    })),
  },
};

const mockGetSupabaseServiceClient = vi.fn<() => typeof mockSupabaseClient | null>(
  () => mockSupabaseClient,
);

vi.mock('../../server/supabaseAdmin', () => ({
  getSupabaseServiceClient: () => mockGetSupabaseServiceClient(),
  getServerSupabaseConfig: () => ({
    url: 'https://test.supabase.co',
    serviceRoleKey: 'test-service-role-key-012345678901234567890123456789',
  }),
}));

import {
  handleCancelDraft,
  handleReceiptSubmit,
  handleReceiptUploadUrl,
} from '../../server/bookingHandlers';
import { withApiErrorGuard } from '../../server/http';
import {
  buildCookieAttributes,
  getSessionSecret,
  verifyCsrfProtection,
} from '../../server/security';

const VALID_BOOKING_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_BOOKING_ID = '22222222-2222-4222-8222-222222222222';
const VALID_BANK_ID = '33333333-3333-4333-8333-333333333333';
const VALID_BOOKING_CODE = 'KRY-AB1234';
const VALID_RECEIPT_PATH = `receipts/${VALID_BOOKING_CODE}/44444444-4444-4444-8444-444444444444.jpg`;

const VALID_TOKEN_A = '0123456789abcdef0123456789abcdef0123456789abcdef';
const VALID_TOKEN_B = 'fedcba9876543210fedcba9876543210fedcba9876543210';

function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

interface MockResponseRecorder {
  statusCode: number;
  body: Record<string, unknown> | null;
  headers: Record<string, string | string[]>;
  res: ApiResponse;
}

function createMockRes(): MockResponseRecorder {
  const recorder: MockResponseRecorder = {
    statusCode: 200,
    body: null,
    headers: {},
    res: {
      status(code: number) {
        recorder.statusCode = code;
        return recorder.res;
      },
      json(body: unknown) {
        recorder.body = body as Record<string, unknown>;
        return recorder.res;
      },
      setHeader(name: string, value: string | string[]) {
        recorder.headers[name.toLowerCase()] = value;
        return recorder.res;
      },
    },
  };
  return recorder;
}

function mockBookingSelect(
  row: Record<string, unknown> | null,
  error: { message: string } | null = null,
) {
  const maybeSingle = vi.fn().mockResolvedValue({ data: row, error });
  const eq = vi.fn(() => ({ maybeSingle }));
  const select = vi.fn(() => ({ eq }));
  mockFrom.mockImplementation(() => ({ select }));
  return { select, eq, maybeSingle };
}

function makeUploadBody(overrides: Record<string, unknown> = {}) {
  return {
    bookingId: VALID_BOOKING_ID,
    bookingCode: VALID_BOOKING_CODE,
    contentType: 'image/jpeg',
    fileSize: 1024 * 120,
    ...overrides,
  };
}

function makeSubmitBody(overrides: Record<string, unknown> = {}) {
  return {
    bookingId: VALID_BOOKING_ID,
    bookingCode: VALID_BOOKING_CODE,
    platformBankId: VALID_BANK_ID,
    receiptUrl: VALID_RECEIPT_PATH,
    idempotencyKey: 'idem-receipt-12345678',
    transferReference: 'VIR-2026-9988',
    senderAccountName: 'سعيد العلمي',
    transferChannelType: 'bank',
    ...overrides,
  };
}

describe('Phase 1 / Step 3 / Atomic Receipt Submission Security', () => {
  const origAllowedOrigins = process.env.ALLOWED_ORIGINS;
  const origSiteUrl = process.env.SITE_URL;
  const origViteSiteUrl = process.env.VITE_SITE_URL;
  const origNodeEnv = process.env.NODE_ENV;
  const origVercel = process.env.VERCEL;
  const origVitest = process.env.VITEST;
  const origRateLimitSecret = process.env.RATE_LIMIT_SECRET;

  const restoreEnv = () => {
    if (origAllowedOrigins !== undefined) process.env.ALLOWED_ORIGINS = origAllowedOrigins;
    else delete process.env.ALLOWED_ORIGINS;
    if (origSiteUrl !== undefined) process.env.SITE_URL = origSiteUrl;
    else delete process.env.SITE_URL;
    if (origViteSiteUrl !== undefined) process.env.VITE_SITE_URL = origViteSiteUrl;
    else delete process.env.VITE_SITE_URL;
    if (origNodeEnv !== undefined) process.env.NODE_ENV = origNodeEnv;
    else delete process.env.NODE_ENV;
    if (origVercel !== undefined) process.env.VERCEL = origVercel;
    else delete process.env.VERCEL;
    if (origVitest !== undefined) process.env.VITEST = origVitest;
    else delete process.env.VITEST;
    if (origRateLimitSecret !== undefined) process.env.RATE_LIMIT_SECRET = origRateLimitSecret;
    else delete process.env.RATE_LIMIT_SECRET;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.ALLOWED_ORIGINS = 'https://karya.ma';
    process.env.RATE_LIMIT_SECRET = 'test-booking-receipt-rate-limit-secret-min-32-chars';
    delete process.env.SITE_URL;
    delete process.env.VITE_SITE_URL;
    process.env.NODE_ENV = 'test';
    process.env.VITEST = 'true';
    delete process.env.VERCEL;
    mockGetSupabaseServiceClient.mockReturnValue(mockSupabaseClient);
    mockCreateSignedUploadUrl.mockResolvedValue({
      data: {
        token: 'signed-upload-token-123',
        signedUrl: 'https://test.supabase.co/storage/v1/upload/sign/payment-receipts/object',
      },
      error: null,
    });
  });

  afterEach(() => {
    restoreEnv();
    vi.restoreAllMocks();
  });

  it('1. rejects missing Authorization header with 401 and hits zero DB queries/RPCs', async () => {
    for (const handler of [handleReceiptUploadUrl, handleReceiptSubmit]) {
      const rec = createMockRes();
      await handler(
        {
          method: 'POST',
          headers: { origin: 'https://karya.ma', 'sec-fetch-site': 'same-origin' },
          socket: { remoteAddress: '127.0.0.1' },
          body: handler === handleReceiptUploadUrl ? makeUploadBody() : makeSubmitBody(),
        },
        rec.res,
      );

      expect(rec.statusCode).toBe(401);
      expect(rec.body?.ok).toBe(false);
    }

    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('2. rejects malformed token formats and query/body-only tokens before accessing DB', async () => {
    const malformedTokens = [
      'short-token',
      VALID_TOKEN_A.toUpperCase(), // uppercase hex rejected
      `${VALID_TOKEN_A}aa`, // 50 chars rejected
      VALID_TOKEN_A.slice(0, 46), // 46 chars rejected
      '0123456789abcdef0123456789abcdef0123456789abcdzz', // non-hex rejected
    ];

    for (const badToken of malformedTokens) {
      const rec = createMockRes();
      await handleReceiptUploadUrl(
        {
          method: 'POST',
          headers: {
            origin: 'https://karya.ma',
            authorization: `Bearer ${badToken}`,
          },
          socket: { remoteAddress: '127.0.0.2' },
          body: makeUploadBody(),
        },
        rec.res,
      );
      expect(rec.statusCode).toBe(401);
    }

    // Token passed via query or body without Authorization must also be rejected before DB
    const queryBodyRec = createMockRes();
    await handleReceiptSubmit(
      {
        method: 'POST',
        headers: { origin: 'https://karya.ma' },
        query: { customer_access_token: VALID_TOKEN_A, token: VALID_TOKEN_A },
        socket: { remoteAddress: '127.0.0.3' },
        body: { ...makeSubmitBody(), customer_access_token: VALID_TOKEN_A },
      },
      queryBodyRec.res,
    );
    expect(queryBodyRec.statusCode).toBe(401);
    expect(mockFrom).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('3. rejects a valid token belonging to another booking with generic 403 indistinguishable from missing booking', async () => {
    mockBookingSelect({
      id: VALID_BOOKING_ID,
      booking_code: VALID_BOOKING_CODE,
      status: 'pending_payment',
      expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      customer_access_token_hash: sha256Hex(VALID_TOKEN_A),
    });

    const wrongTokenRec = createMockRes();
    await handleReceiptUploadUrl(
      {
        method: 'POST',
        headers: {
          origin: 'https://karya.ma',
          authorization: `Bearer ${VALID_TOKEN_B}`,
        },
        socket: { remoteAddress: '127.0.0.4' },
        body: makeUploadBody(),
      },
      wrongTokenRec.res,
    );

    mockBookingSelect(null);
    const missingBookingRec = createMockRes();
    await handleReceiptUploadUrl(
      {
        method: 'POST',
        headers: {
          origin: 'https://karya.ma',
          authorization: `Bearer ${VALID_TOKEN_B}`,
        },
        socket: { remoteAddress: '127.0.0.5' },
        body: makeUploadBody({ bookingId: OTHER_BOOKING_ID }),
      },
      missingBookingRec.res,
    );

    expect(wrongTokenRec.statusCode).toBe(403);
    expect(missingBookingRec.statusCode).toBe(403);
    expect(wrongTokenRec.body?.error).toBe(missingBookingRec.body?.error);
    expect(mockCreateSignedUploadUrl).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('4. allows valid token for matching pending_payment unexpired booking with server UUID path & upsert:false', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    mockBookingSelect({
      id: VALID_BOOKING_ID,
      booking_code: VALID_BOOKING_CODE,
      status: 'pending_payment',
      expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      customer_access_token_hash: sha256Hex(VALID_TOKEN_A),
    });

    const uploadRec = createMockRes();
    await handleReceiptUploadUrl(
      {
        method: 'POST',
        headers: {
          origin: 'https://karya.ma',
          'sec-fetch-site': 'same-origin',
          authorization: `Bearer ${VALID_TOKEN_A}`,
        },
        socket: { remoteAddress: '127.0.0.6' },
        body: makeUploadBody(),
      },
      uploadRec.res,
    );

    expect(uploadRec.statusCode).toBe(200);
    expect(uploadRec.body?.ok).toBe(true);
    expect(String(uploadRec.body?.path)).toMatch(
      new RegExp(`^receipts/${VALID_BOOKING_CODE}/[0-9a-f-]{36}\\.jpg$`, 'i'),
    );
    expect(mockCreateSignedUploadUrl).toHaveBeenCalledWith(
      expect.stringMatching(new RegExp(`^receipts/${VALID_BOOKING_CODE}/`, 'i')),
      { upsert: false },
    );

    const allLogs = [
      ...logSpy.mock.calls.flat(),
      ...warnSpy.mock.calls.flat(),
      ...errSpy.mock.calls.flat(),
    ].join(' ');
    expect(allLogs).not.toContain(VALID_TOKEN_A);
    expect(allLogs).not.toContain(sha256Hex(VALID_TOKEN_A));
  });

  it('5. rejects expired pending_payment bookings with 409 on both upload and submit', async () => {
    mockBookingSelect({
      id: VALID_BOOKING_ID,
      booking_code: VALID_BOOKING_CODE,
      status: 'pending_payment',
      expires_at: new Date(Date.now() - 10_000).toISOString(),
      customer_access_token_hash: sha256Hex(VALID_TOKEN_A),
    });

    const uploadRec = createMockRes();
    await handleReceiptUploadUrl(
      {
        method: 'POST',
        headers: { origin: 'https://karya.ma', authorization: `Bearer ${VALID_TOKEN_A}` },
        socket: { remoteAddress: '127.0.0.7' },
        body: makeUploadBody(),
      },
      uploadRec.res,
    );
    expect(uploadRec.statusCode).toBe(409);

    const submitRec = createMockRes();
    await handleReceiptSubmit(
      {
        method: 'POST',
        headers: { origin: 'https://karya.ma', authorization: `Bearer ${VALID_TOKEN_A}` },
        socket: { remoteAddress: '127.0.0.8' },
        body: makeSubmitBody(),
      },
      submitRec.res,
    );
    expect(submitRec.statusCode).toBe(409);
    expect(mockCreateSignedUploadUrl).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('6. rejects payment_uploaded and rejected bookings with 409; allows only after DB returns to pending_payment', async () => {
    for (const status of ['payment_uploaded', 'rejected', 'cancelled']) {
      mockBookingSelect({
        id: VALID_BOOKING_ID,
        booking_code: VALID_BOOKING_CODE,
        status,
        expires_at: null,
        customer_access_token_hash: sha256Hex(VALID_TOKEN_A),
      });

      const uploadRec = createMockRes();
      await handleReceiptUploadUrl(
        {
          method: 'POST',
          headers: { origin: 'https://karya.ma', authorization: `Bearer ${VALID_TOKEN_A}` },
          socket: { remoteAddress: '127.0.0.9' },
          body: makeUploadBody(),
        },
        uploadRec.res,
      );
      expect(uploadRec.statusCode).toBe(409);

      const submitRec = createMockRes();
      await handleReceiptSubmit(
        {
          method: 'POST',
          headers: { origin: 'https://karya.ma', authorization: `Bearer ${VALID_TOKEN_A}` },
          socket: { remoteAddress: '127.0.0.10' },
          body: makeSubmitBody(),
        },
        submitRec.res,
      );
      expect(submitRec.statusCode).toBe(409);
    }

    expect(mockCreateSignedUploadUrl).not.toHaveBeenCalled();
    expect(mockRpc).not.toHaveBeenCalled();
  });

  it('7. removes direct browser supabase.rpc("submit_payment_receipt") call from BookingModal and client code', () => {
    const rootDir = process.cwd();
    const bookingModalSrc = fs.readFileSync(
      path.join(rootDir, 'src/components/BookingModal.tsx'),
      'utf8',
    );
    expect(bookingModalSrc).not.toMatch(/supabase\.rpc\(\s*['"]submit_payment_receipt['"]/);
    expect(bookingModalSrc).toContain('/api/bookings/receipt-upload');
    expect(bookingModalSrc).toContain('/api/bookings/receipt-submit');
    expect(bookingModalSrc).toContain('Authorization: `Bearer ${accessToken}`');
  });

  it('8. receipt-submit executes the atomic RPC with server-derived ownership and idempotency hashes', async () => {
    mockBookingSelect({
      id: VALID_BOOKING_ID,
      booking_code: VALID_BOOKING_CODE,
      status: 'pending_payment',
      expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      customer_access_token_hash: sha256Hex(VALID_TOKEN_A),
    });
    mockRpc.mockResolvedValueOnce({ data: { ok: true, bookingId: VALID_BOOKING_ID, bookingCode: VALID_BOOKING_CODE, status: 'payment_uploaded', receiptUrl: VALID_RECEIPT_PATH }, error: null });

    const submitRec = createMockRes();
    await handleReceiptSubmit(
      {
        method: 'POST',
        headers: {
          origin: 'https://karya.ma',
          'sec-fetch-site': 'same-origin',
          authorization: `Bearer ${VALID_TOKEN_A}`,
        },
        socket: { remoteAddress: '127.0.0.11' },
        body: makeSubmitBody(),
      },
      submitRec.res,
    );

    expect(submitRec.statusCode).toBe(200);
    expect(submitRec.body?.ok).toBe(true);
    expect(mockRpc).toHaveBeenCalledTimes(1);
    const [rpcName, rpcArgs] = mockRpc.mock.calls[0];
    expect(rpcName).toBe('submit_payment_receipt_atomic');
    expect(rpcArgs).toMatchObject({
      p_booking_id: VALID_BOOKING_ID,
      p_booking_code: VALID_BOOKING_CODE,
      p_platform_bank_id: VALID_BANK_ID,
      p_receipt_url: VALID_RECEIPT_PATH,
      p_transfer_reference: 'VIR-2026-9988',
      p_sender_account_name: 'سعيد العلمي',
      p_transfer_channel_type: 'bank',
      p_customer_access_token_hash: sha256Hex(VALID_TOKEN_A),
    });
    // Raw access token and raw client idempotency key are never forwarded.
    expect(JSON.stringify(rpcArgs)).not.toContain(VALID_TOKEN_A);
    expect(rpcArgs.p_customer_access_token_hash).toBe(sha256Hex(VALID_TOKEN_A));
    expect(rpcArgs.p_idempotency_key).not.toBe('idem-receipt-12345678');
    expect(rpcArgs.p_idempotency_key).toMatch(/^[0-9a-f]{64}$/);
    expect(rpcArgs.p_request_hash).toMatch(/^[0-9a-f]{64}$/);

    // Reject arbitrary client-chosen receipt path outside receipts/{bookingCode}/{uuid}.{ext}
    const badPathRec = createMockRes();
    await handleReceiptSubmit(
      {
        method: 'POST',
        headers: { origin: 'https://karya.ma', authorization: `Bearer ${VALID_TOKEN_A}` },
        socket: { remoteAddress: '127.0.0.12' },
        body: makeSubmitBody({ receiptUrl: 'receipts/KRY-OTHER/file.jpg' }),
      },
      badPathRec.res,
    );
    expect(badPathRec.statusCode).toBe(400);
  });

  it('9. rejects untrusted origins, spoofed Host/x-forwarded-host, bad Sec-Fetch-Site, and X-Requested-With alone without breaking verifyCsrfProtection', async () => {
    const untrustedRequests: Array<Record<string, string>> = [
      { origin: 'https://evil.com', host: 'karya.ma' },
      { origin: 'https://karya-preview.vercel.app', 'x-forwarded-host': 'karya-preview.vercel.app' },
      { origin: 'null' },
      { 'x-requested-with': 'XMLHttpRequest' }, // no Origin/Referer -> rejected
      { origin: 'https://karya.ma', 'sec-fetch-site': 'cross-site' },
      { origin: 'https://karya.ma', 'sec-fetch-site': 'same-site' },
      { referer: 'https://evil.com/phish' },
    ];

    for (const headers of untrustedRequests) {
      const rec = createMockRes();
      await handleReceiptUploadUrl(
        {
          method: 'POST',
          headers: { ...headers, authorization: `Bearer ${VALID_TOKEN_A}` },
          socket: { remoteAddress: '127.0.0.13' },
          body: makeUploadBody(),
        },
        rec.res,
      );
      expect(rec.statusCode).toBe(403);
    }

    // Existing verifyCsrfProtection for admin/agency routes remains intact
    expect(
      verifyCsrfProtection({
        method: 'POST',
        headers: { 'x-requested-with': 'XMLHttpRequest' },
      }),
    ).toBe(true);
  });

  it('10. enforces strict same-origin fallback when Origins env is absent, ignores wildcards, and supports explicit hosted/run.app origins', async () => {
    delete process.env.ALLOWED_ORIGINS;
    delete process.env.SITE_URL;
    delete process.env.VITE_SITE_URL;
    delete process.env.APP_URL;

    // Missing Origin env AND missing same-origin/AJAX proof must fail closed with 403
    const missingProofRec = createMockRes();
    await handleReceiptUploadUrl(
      {
        method: 'POST',
        headers: {
          origin: 'http://localhost:3000',
          host: 'localhost:3000',
          authorization: `Bearer ${VALID_TOKEN_A}`,
        },
        socket: { remoteAddress: '127.0.0.14' },
        body: makeUploadBody(),
      },
      missingProofRec.res,
    );
    expect(missingProofRec.statusCode).toBe(403);

    process.env.NODE_ENV = 'production';
    delete process.env.VITEST;

    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === 'check_rate_limit') {
        return { data: { allowed: true, retry_after_sec: 0 }, error: null };
      }
      if (fnName === 'submit_payment_receipt_atomic') {
        return {
          data: {
            ok: true,
            bookingId: VALID_BOOKING_ID,
            bookingCode: VALID_BOOKING_CODE,
            status: 'payment_uploaded',
            receiptUrl: VALID_RECEIPT_PATH,
          },
          error: null,
        };
      }
      return { data: null, error: null };
    });

    mockBookingSelect({
      id: VALID_BOOKING_ID,
      booking_code: VALID_BOOKING_CODE,
      status: 'pending_payment',
      expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      customer_access_token_hash: sha256Hex(VALID_TOKEN_A),
    });

    // Legitimate same-origin Cloud Run / production request succeeds even when ALLOWED_ORIGINS is unset
    const sameOriginRunAppRec = createMockRes();
    await handleReceiptSubmit(
      {
        method: 'POST',
        headers: {
          origin: 'https://karya-app.europe-west2.run.app',
          host: 'karya-app.europe-west2.run.app',
          'x-forwarded-host': 'karya-app.europe-west2.run.app',
          'sec-fetch-site': 'same-origin',
          'x-requested-with': 'XMLHttpRequest',
          authorization: `Bearer ${VALID_TOKEN_A}`,
        },
        socket: { remoteAddress: '127.0.0.14' },
        body: makeSubmitBody(),
      },
      sameOriginRunAppRec.res,
    );
    expect(sameOriginRunAppRec.statusCode).toBe(200);

    // Wildcard '*' in ALLOWED_ORIGINS must never trust cross-origin evil.com
    process.env.ALLOWED_ORIGINS = '*,https://karya-git-feature.vercel.app';
    const crossOriginWithWildcardRec = createMockRes();
    await handleReceiptUploadUrl(
      {
        method: 'POST',
        headers: {
          origin: 'https://evil.com',
          host: 'karya-git-feature.vercel.app',
          'sec-fetch-site': 'same-origin',
          authorization: `Bearer ${VALID_TOKEN_A}`,
        },
        socket: { remoteAddress: '127.0.0.15' },
        body: makeUploadBody(),
      },
      crossOriginWithWildcardRec.res,
    );
    expect(crossOriginWithWildcardRec.statusCode).toBe(403);

    // Explicit hosted preview origin in ALLOWED_ORIGINS works when Origin == Host
    const explicitPreviewRec = createMockRes();
    await handleReceiptUploadUrl(
      {
        method: 'POST',
        headers: {
          origin: 'https://karya-git-feature.vercel.app',
          host: 'karya-git-feature.vercel.app',
          'sec-fetch-site': 'same-origin',
          authorization: `Bearer ${VALID_TOKEN_A}`,
        },
        socket: { remoteAddress: '127.0.0.15' },
        body: makeUploadBody(),
      },
      explicitPreviewRec.res,
    );
    expect(explicitPreviewRec.statusCode).toBe(200);
  });

  it('11. returns an uncertain result on network failure without retrying; the same idempotency key can recover on the next request', async () => {
    mockBookingSelect({
      id: VALID_BOOKING_ID,
      booking_code: VALID_BOOKING_CODE,
      status: 'pending_payment',
      expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      customer_access_token_hash: sha256Hex(VALID_TOKEN_A),
    });

    mockRpc
      .mockRejectedValueOnce(new Error('ECONNRESET'))
      .mockResolvedValueOnce({
        data: {
          ok: true,
          bookingId: VALID_BOOKING_ID,
          bookingCode: VALID_BOOKING_CODE,
          status: 'payment_uploaded',
          receiptUrl: VALID_RECEIPT_PATH,
        },
        error: null,
      });

    const firstRec = createMockRes();
    await handleReceiptSubmit(
      {
        method: 'POST',
        headers: { origin: 'https://karya.ma', authorization: `Bearer ${VALID_TOKEN_A}` },
        socket: { remoteAddress: '127.0.0.16' },
        body: makeSubmitBody(),
      },
      firstRec.res,
    );

    expect(firstRec.statusCode).toBe(503);
    expect(firstRec.body?.ok).toBe(false);
    expect(firstRec.body?.uncertainOutcome).toBe(true);
    expect(mockRpc).toHaveBeenCalledTimes(1);

    const retryRec = createMockRes();
    await handleReceiptSubmit(
      {
        method: 'POST',
        headers: { origin: 'https://karya.ma', authorization: `Bearer ${VALID_TOKEN_A}` },
        socket: { remoteAddress: '127.0.0.17' },
        body: makeSubmitBody(),
      },
      retryRec.res,
    );

    expect(retryRec.statusCode).toBe(200);
    expect(retryRec.body?.ok).toBe(true);
    expect(mockRpc).toHaveBeenCalledTimes(2); // One RPC per HTTP request; no hidden automatic retry.
    expect(mockRpc.mock.calls[0][1].p_idempotency_key).toBe(mockRpc.mock.calls[1][1].p_idempotency_key);
    expect(mockRpc.mock.calls[0][1].p_request_hash).toBe(mockRpc.mock.calls[1][1].p_request_hash);
  });

  it('12. uses PostgreSQL as the sole serialization boundary, not a process-local lease or uncancelled Promise.race', () => {
    const rootDir = process.cwd();
    const handlerSrc = fs.readFileSync(
      path.join(rootDir, 'src/server/bookingHandlers.ts'),
      'utf8',
    );

    expect(handlerSrc).toContain("supabase.rpc('submit_payment_receipt_atomic'");
    expect(handlerSrc).not.toContain('activeReceiptSubmitLeases');
    expect(handlerSrc).not.toContain('acquireLocalSubmitLease');
    expect(handlerSrc).not.toMatch(/Promise\.race\s*\(/);
  });

  it('13. handleCancelDraft enforces Bearer ownership, cancels pending_payment via RPC, and rejects non-pending states', async () => {
    const unauthRec = createMockRes();
    await handleCancelDraft(
      {
        method: 'POST',
        headers: { origin: 'https://karya.ma', 'sec-fetch-site': 'same-origin' },
        socket: { remoteAddress: '127.0.0.18' },
        body: { bookingId: VALID_BOOKING_ID, bookingCode: VALID_BOOKING_CODE },
      },
      unauthRec.res,
    );
    expect(unauthRec.statusCode).toBe(401);
    expect(mockFrom).not.toHaveBeenCalled();

    mockBookingSelect({
      id: VALID_BOOKING_ID,
      booking_code: VALID_BOOKING_CODE,
      status: 'pending_payment',
      customer_access_token_hash: sha256Hex(VALID_TOKEN_A),
    });

    const wrongTokenRec = createMockRes();
    await handleCancelDraft(
      {
        method: 'POST',
        headers: {
          origin: 'https://karya.ma',
          'sec-fetch-site': 'same-origin',
          authorization: `Bearer ${VALID_TOKEN_B}`,
        },
        socket: { remoteAddress: '127.0.0.19' },
        body: { bookingId: VALID_BOOKING_ID, bookingCode: VALID_BOOKING_CODE },
      },
      wrongTokenRec.res,
    );
    expect(wrongTokenRec.statusCode).toBe(403);
    expect(mockRpc).not.toHaveBeenCalled();

    mockBookingSelect({
      id: VALID_BOOKING_ID,
      booking_code: VALID_BOOKING_CODE,
      status: 'payment_uploaded',
      customer_access_token_hash: sha256Hex(VALID_TOKEN_A),
    });

    const uploadedRec = createMockRes();
    await handleCancelDraft(
      {
        method: 'POST',
        headers: {
          origin: 'https://karya.ma',
          'sec-fetch-site': 'same-origin',
          authorization: `Bearer ${VALID_TOKEN_A}`,
        },
        socket: { remoteAddress: '127.0.0.20' },
        body: { bookingId: VALID_BOOKING_ID, bookingCode: VALID_BOOKING_CODE },
      },
      uploadedRec.res,
    );
    expect(uploadedRec.statusCode).toBe(409);
    expect(uploadedRec.body?.cancelled).toBe(false);

    mockBookingSelect({
      id: VALID_BOOKING_ID,
      booking_code: VALID_BOOKING_CODE,
      status: 'pending_payment',
      customer_access_token_hash: sha256Hex(VALID_TOKEN_A),
    });
    mockRpc.mockResolvedValueOnce({ data: true, error: null });

    const okRec = createMockRes();
    await handleCancelDraft(
      {
        method: 'POST',
        headers: {
          origin: 'https://karya.ma',
          'sec-fetch-site': 'same-origin',
          authorization: `Bearer ${VALID_TOKEN_A}`,
        },
        socket: { remoteAddress: '127.0.0.21' },
        body: { bookingId: VALID_BOOKING_ID, bookingCode: VALID_BOOKING_CODE },
      },
      okRec.res,
    );
    expect(okRec.statusCode).toBe(200);
    expect(okRec.body?.ok).toBe(true);
    expect(okRec.body?.cancelled).toBe(true);
    expect(mockRpc).toHaveBeenCalledWith('cancel_pending_booking', {
      p_booking_id: VALID_BOOKING_ID,
      p_booking_code: VALID_BOOKING_CODE,
    });
  });

  it('14. verifyCsrfProtection rejects cross-origin/cross-site headers even when X-Requested-With is set, buildCookieAttributes respects local HTTP, and withApiErrorGuard handles missing secrets safely', async () => {
    expect(
      verifyCsrfProtection({
        method: 'POST',
        headers: {
          origin: 'https://evil.com',
          host: 'karya.ma',
          'x-requested-with': 'XMLHttpRequest',
        },
      }),
    ).toBe(false);

    expect(
      verifyCsrfProtection({
        method: 'POST',
        headers: {
          'sec-fetch-site': 'cross-site',
          'x-requested-with': 'XMLHttpRequest',
        },
      }),
    ).toBe(false);

    process.env.NODE_ENV = 'production';
    const localProdCookie = buildCookieAttributes(
      {
        method: 'POST',
        headers: { host: 'localhost:3000', origin: 'http://localhost:3000' },
      },
      3600,
    );
    expect(localProdCookie).toContain('SameSite=Lax');
    expect(localProdCookie).not.toContain('Secure');

    const prevAdminSecret = process.env.ADMIN_SESSION_SECRET;
    delete process.env.ADMIN_SESSION_SECRET;
    try {
      const guarded = withApiErrorGuard(() => {
        getSessionSecret();
      });
      const rec = createMockRes();
      await guarded({ method: 'GET', headers: {} }, rec.res);
      expect(rec.statusCode).toBe(503);
      expect(rec.body?.ok).toBe(false);
      expect(rec.body?.notConfigured).toBe(true);
      expect(String(rec.body?.error)).not.toContain('[SECURITY ERROR]');
    } finally {
      if (prevAdminSecret !== undefined) process.env.ADMIN_SESSION_SECRET = prevAdminSecret;
      else delete process.env.ADMIN_SESSION_SECRET;
    }
  });
});

