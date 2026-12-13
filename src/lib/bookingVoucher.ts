import type { BookingStatus } from '../types/karya';

export const VOUCHER_TOKEN_PREFIX = 'KRYV1';

export const VOUCHER_ELIGIBLE_STATUSES = new Set<BookingStatus>([
  'payment_verified',
  'confirmed',
  'ready_for_pickup',
  'car_delivered',
  'rental_in_progress',
  'returned',
  'completed',
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BOOKING_CODE_RE = /^KRY-[A-Z0-9]{4,12}$/;
const HMAC_HEX_RE = /^[0-9a-f]{64}$/;

export function isBookingVoucherEligible(status: BookingStatus | string | null | undefined): boolean {
  if (!status || typeof status !== 'string') return false;
  return VOUCHER_ELIGIBLE_STATUSES.has(status.trim() as BookingStatus);
}

export interface ParsedVoucherQrToken {
  bookingId: string;
  bookingCode: string;
  signatureHex: string;
}

export function parseBookingVoucherQrToken(rawInput: unknown): ParsedVoucherQrToken | null {
  if (typeof rawInput !== 'string') return null;
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.length > 256) return null;

  const parts = trimmed.split('.');
  if (parts.length !== 4) return null;

  const [prefix, rawId, rawCode, rawSig] = parts;
  if (prefix !== VOUCHER_TOKEN_PREFIX) return null;

  const bookingId = rawId.trim().toLowerCase();
  const bookingCode = rawCode.trim().toUpperCase();
  const signatureHex = rawSig.trim().toLowerCase();

  if (!UUID_RE.test(bookingId) || !BOOKING_CODE_RE.test(bookingCode) || !HMAC_HEX_RE.test(signatureHex)) {
    return null;
  }

  return { bookingId, bookingCode, signatureHex };
}

export type NormalizedVoucherLookup =
  | {
      kind: 'qr_token';
      bookingId: string;
      bookingCode: string;
      signatureHex: string;
      rawToken: string;
    }
  | {
      kind: 'booking_code';
      bookingCode: string;
    };

export function normalizeVoucherLookupInput(rawInput: unknown): NormalizedVoucherLookup | null {
  if (typeof rawInput !== 'string') return null;
  const trimmed = rawInput.trim();
  if (!trimmed || trimmed.length > 256) return null;

  if (trimmed.startsWith(`${VOUCHER_TOKEN_PREFIX}.`)) {
    const parsed = parseBookingVoucherQrToken(trimmed);
    if (!parsed) return null;
    return {
      kind: 'qr_token',
      bookingId: parsed.bookingId,
      bookingCode: parsed.bookingCode,
      signatureHex: parsed.signatureHex,
      rawToken: `${VOUCHER_TOKEN_PREFIX}.${parsed.bookingId}.${parsed.bookingCode}.${parsed.signatureHex}`,
    };
  }

  const upperCode = trimmed.toUpperCase();
  if (BOOKING_CODE_RE.test(upperCode)) {
    return {
      kind: 'booking_code',
      bookingCode: upperCode,
    };
  }

  return null;
}
