import crypto from 'node:crypto';
import { getVoucherSigningSecret, timingSafeHexEqual } from './security.ts';
import { VOUCHER_TOKEN_PREFIX, parseBookingVoucherQrToken } from '../lib/bookingVoucher.ts';

function computeBookingVoucherHmac(
  bookingId: string,
  bookingCode: string,
  agencyId: string,
): string {
  const canonical = `karya-voucher-v1:${bookingId.trim().toLowerCase()}:${bookingCode.trim().toUpperCase()}:${agencyId.trim().toLowerCase()}`;
  return crypto
    .createHmac('sha256', getVoucherSigningSecret())
    .update(canonical, 'utf8')
    .digest('hex');
}

export function createBookingVoucherQrToken(
  bookingId: string,
  bookingCode: string,
  agencyId: string,
): string {
  const cleanId = bookingId.trim().toLowerCase();
  const cleanCode = bookingCode.trim().toUpperCase();
  const sig = computeBookingVoucherHmac(cleanId, cleanCode, agencyId);
  return `${VOUCHER_TOKEN_PREFIX}.${cleanId}.${cleanCode}.${sig}`;
}

export function verifyBookingVoucherQrToken(
  rawToken: string,
  expectedAgencyId: string,
): { valid: true; bookingId: string; bookingCode: string } | { valid: false } {
  const parsed = parseBookingVoucherQrToken(rawToken);
  if (!parsed) {
    return { valid: false };
  }

  const expectedSig = computeBookingVoucherHmac(
    parsed.bookingId,
    parsed.bookingCode,
    expectedAgencyId,
  );

  if (!timingSafeHexEqual(parsed.signatureHex, expectedSig)) {
    return { valid: false };
  }

  return {
    valid: true,
    bookingId: parsed.bookingId,
    bookingCode: parsed.bookingCode,
  };
}
