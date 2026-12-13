// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { ApiRequest, ApiResponse } from '../../server/http';
import {
  HANDOVER_INSPECTION_ITEMS,
  calculateHandoverMileage,
  compareHandoverFuel,
  formatFuelLevelAr,
  getChecklistItemsStatus,
  isHandoverChecklistEmpty,
} from '../handoverProtocol';
import { BookingVoucherModal } from '../../components/BookingVoucherModal';
import type { BookingVoucherData, HandoverChecklistSnapshot } from '../../types/karya';
import { handleBookingVoucher } from '../../server/bookingHandlers';
import { handleAgencyAction } from '../../server/agencyHandlers';
import {
  AGENCY_COOKIE_NAME,
  AGENCY_SESSION_TTL_MS,
  createSignedToken,
} from '../../server/security';

const AGENCY_ID = '11111111-1111-4111-8111-111111111111';
const BOOKING_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const BOOKING_CODE = 'KRY-VCH202';

const mockRpc = vi.fn();
const mockSupabase: any = {
  rpc: mockRpc,
};

vi.mock('../../server/supabaseAdmin', () => ({
  getSupabaseServiceClient: () => mockSupabase,
}));

vi.mock('../supabase', async () => {
  const actual = await vi.importActual<typeof import('../supabase')>('../supabase');
  return {
    ...actual,
    isSupabaseConfigured: false,
    SUPABASE_URL: 'https://demo-karya.supabase.co',
  };
});

function signedAgencyCookie(agencyId = AGENCY_ID) {
  const payload = Buffer.from(
    JSON.stringify({ agencyId, sessionToken: 'handover-agency-session' }),
    'utf8',
  ).toString('base64url');
  return createSignedToken(payload, AGENCY_SESSION_TTL_MS);
}

function responseRecorder() {
  const record: {
    statusCode: number;
    payload: any;
    headers: Record<string, string>;
  } = {
    statusCode: 200,
    payload: null,
    headers: {},
  };

  const res: Partial<ApiResponse> = {
    status(code: number) {
      record.statusCode = code;
      return this as ApiResponse;
    },
    json(body: any) {
      record.payload = body;
      return this as ApiResponse;
    },
    setHeader(name: string, value: string) {
      record.headers[name] = value;
      return this as ApiResponse;
    },
  };

  return { record, res: res as ApiResponse };
}

describe('Karya Mutual Digital Handover Protocol', () => {
  beforeEach(() => {
    mockRpc.mockReset();
  });

  afterEach(() => {
    cleanup();
  });

  describe('Handover Protocol Unit Helpers', () => {
    it('defines exactly 7 standardized Moroccan inspection checkpoints', () => {
      expect(HANDOVER_INSPECTION_ITEMS).toHaveLength(7);
      const ids = HANDOVER_INSPECTION_ITEMS.map((item) => item.id);
      expect(ids).toContain('exterior_glass');
      expect(ids).toContain('tires_spare');
      expect(ids).toContain('lights_ac');
      expect(ids).toContain('car_papers');
      expect(ids).toContain('safety_kit');
      expect(ids).toContain('contract_docs');
      expect(ids).toContain('fuel_remaining_pay');

      for (const item of HANDOVER_INSPECTION_ITEMS) {
        expect(item.title.length).toBeGreaterThan(3);
        expect(item.hint.length).toBeGreaterThan(10);
      }
    });

    it('calculates mileage correctly between delivery and return', () => {
      const valid = calculateHandoverMileage('45000', '45350');
      expect(valid.isValid).toBe(true);
      expect(valid.distanceKm).toBe(350);
      expect(valid.startKm).toBe(45000);
      expect(valid.endKm).toBe(45350);

      // Warning when return odometer is lower than delivery odometer
      const reversed = calculateHandoverMileage('45000', '44000');
      expect(reversed.isValid).toBe(false);
      expect(reversed.distanceKm).toBeNull();
      expect(reversed.warning).toContain('أقل من قراءة التسليم');

      // Unrecorded / incomplete odometer
      const incomplete = calculateHandoverMileage(null, '45000');
      expect(incomplete.isValid).toBe(false);
      expect(incomplete.warning).toContain('قراءة عداد التسليم غير مسجلة');
    });

    it('compares fuel levels between delivery and return correctly', () => {
      const match = compareHandoverFuel('4/4', '4/4');
      expect(match.status).toBe('match');
      expect(match.labelAr).toContain('مطابق لمستوى التسليم');

      const deficit = compareHandoverFuel('4/4', '2/4' as any);
      expect(deficit.status).toBe('unknown'); // 2/4 is not valid value

      const validDeficit = compareHandoverFuel('4/4', '1/2');
      expect(validDeficit.status).toBe('deficit');
      expect(validDeficit.labelAr).toContain('نقص في الوقود');

      const surplus = compareHandoverFuel('1/4', '3/4');
      expect(surplus.status).toBe('surplus');
      expect(surplus.labelAr).toContain('زيادة في الوقود');
    });

    it('formats fuel level in Arabic properly', () => {
      expect(formatFuelLevelAr('1/4')).toBe('ربع الخزان (1/4)');
      expect(formatFuelLevelAr('1/2')).toBe('نصف الخزان (1/2)');
      expect(formatFuelLevelAr('3/4')).toBe('ثلاثة أرباع الخزان (3/4)');
      expect(formatFuelLevelAr('4/4')).toBe('خزان ممتلئ (4/4)');
      expect(formatFuelLevelAr(null)).toBe('غير محدد');
    });

    it('accurately evaluates checklist item completion percentages', () => {
      const status = getChecklistItemsStatus(['exterior_glass', 'tires_spare']);
      expect(status.checkedCount).toBe(2);
      expect(status.totalCount).toBe(7);
      expect(status.percentage).toBe(29);
      expect(status.isAllChecked).toBe(false);

      const allIds = HANDOVER_INSPECTION_ITEMS.map((i) => i.id);
      const allStatus = getChecklistItemsStatus(allIds);
      expect(allStatus.checkedCount).toBe(7);
      expect(allStatus.isAllChecked).toBe(true);
      expect(allStatus.percentage).toBe(100);
    });

    it('detects whether a handover snapshot is empty', () => {
      expect(isHandoverChecklistEmpty(null)).toBe(true);
      expect(
        isHandoverChecklistEmpty({
          checkedIds: [],
          odometerKm: '',
          fuelLevel: '',
          notes: '',
          recordedBy: 'agency',
          recordedAt: new Date().toISOString(),
        }),
      ).toBe(true);

      expect(
        isHandoverChecklistEmpty({
          checkedIds: ['exterior_glass'],
          odometerKm: '',
          fuelLevel: '',
          notes: '',
          recordedBy: 'agency',
          recordedAt: new Date().toISOString(),
        }),
      ).toBe(false);
    });
  });

  describe('Booking Voucher Handover Protocol UI', () => {
    const deliverySnapshot: HandoverChecklistSnapshot = {
      checkedIds: ['exterior_glass', 'tires_spare', 'lights_ac'],
      odometerKm: '52000',
      fuelLevel: '4/4',
      notes: 'خدش طفيف في الصدام الخلفي الأيمن مثبت بموافقة الطرفين',
      recordedBy: 'agency',
      recordedAt: '2026-06-01T10:00:00.000Z',
    };

    const returnSnapshot: HandoverChecklistSnapshot = {
      checkedIds: ['exterior_glass', 'tires_spare', 'lights_ac'],
      odometerKm: '52420',
      fuelLevel: '4/4',
      notes: 'تم فحص السيارة وإرجاعها بحالة سليمة وبدون حوادث جديدة',
      recordedBy: 'agency',
      recordedAt: '2026-06-04T18:00:00.000Z',
    };

    const baseVoucher: BookingVoucherData = {
      booking_id: BOOKING_ID,
      booking_code: BOOKING_CODE,
      status: 'car_delivered',
      agency_id: AGENCY_ID,
      agency_name: 'أطلس لتأجير السيارات',
      agency_logo_url: null,
      agency_verified: true,
      agency_trusted_badge: true,
      agency_city: 'Casablanca',
      car_label: 'Dacia Duster 2024',
      car_model_year: 2024,
      days: 3,
      daily_price: 350,
      total_amount: 1050,
      commission_amount: 105,
      agency_payout_amount: 945,
      deposit_amount: 2000,
      min_license_years_required: 2,
      delivery_at: '2026-06-01T10:00:00.000Z',
      return_at: '2026-06-04T18:00:00.000Z',
      payment_verified_at: '2026-06-01T09:00:00.000Z',
      voucher_verified_count: 1,
      voucher_last_verified_at: '2026-06-01T10:05:00.000Z',
      qr_token: 'valid-qr-token',
      delivery_checklist: deliverySnapshot,
      return_checklist: returnSnapshot,
    };

    it('renders delivery and return protocol details and mileage summary', () => {
      render(
        <BookingVoucherModal
          voucher={baseVoucher}
          allowZeroDeposit={false}
          onClose={() => {}}
        />,
      );

      // Section title
      expect(screen.getByText('محضر فحص وتسليم السيارة الرقمي المعتمد')).toBeDefined();
      // Odometer values and calculated mileage exist
      expect(screen.getAllByText(/52.*000/).length).toBeGreaterThan(0);
      expect(screen.getAllByText(/52.*420/).length).toBeGreaterThan(0);
      expect(screen.getAllByText(/420.*كم/).length).toBeGreaterThan(0);
      // Fuel matching
      expect(screen.getByText(/مستوى الوقود مطابق لمستوى التسليم/)).toBeDefined();
      // Notes
      expect(screen.getByText(/خدش طفيف في الصدام الخلفي الأيمن/)).toBeDefined();
      expect(screen.getByText(/تم فحص السيارة وإرجاعها بحالة سليمة/)).toBeDefined();
    });
  });

  describe('Server API Protocol Integration', () => {
    it('handleBookingVoucher returns delivery_checklist and return_checklist snapshots', async () => {
      mockRpc.mockResolvedValueOnce({
        data: {
          booking_id: BOOKING_ID,
          booking_code: BOOKING_CODE,
          status: 'confirmed',
          agency_id: AGENCY_ID,
          agency_name: 'وكالة مراكش بريميوم',
          agency_logo_url: null,
          agency_verified: true,
          agency_trusted_badge: false,
          agency_city: 'Marrakech',
          car_label: 'Renault Clio 5',
          car_model_year: 2023,
          days: 2,
          daily_price: 300,
          total_amount: 600,
          commission_amount: 60,
          agency_payout_amount: 540,
          deposit_amount: 1500,
          min_license_years_required: 2,
          delivery_at: '2026-07-01T10:00:00.000Z',
          return_at: '2026-07-03T10:00:00.000Z',
          payment_verified_at: '2026-07-01T09:00:00.000Z',
          voucher_verified_count: 0,
          delivery_checklist: {
            checkedIds: ['exterior_glass'],
            odometerKm: '31000',
            fuelLevel: '4/4',
            notes: 'حالة ممتازة',
            recordedBy: 'agency',
            recordedAt: '2026-07-01T10:00:00.000Z',
          },
          return_checklist: null,
        },
        error: null,
      });

      const { record, res } = responseRecorder();
      const req: Partial<ApiRequest> = {
        method: 'POST',
        headers: {
          'x-requested-with': 'XMLHttpRequest',
          authorization: 'Bearer a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4e5f6',
        },
        socket: { remoteAddress: '198.51.100.12' } as any,
        body: { bookingCode: BOOKING_CODE },
      };

      await handleBookingVoucher(req as ApiRequest, res);

      expect(record.statusCode).toBe(200);
      expect(record.payload.ok).toBe(true);
      expect(record.payload.voucher.delivery_checklist).toBeDefined();
      expect(record.payload.voucher.delivery_checklist.odometerKm).toBe('31000');
      expect(record.payload.voucher.return_checklist).toBeNull();
    });

    it('handleAgencyAction verify_voucher forwards delivery_checklist and return_checklist', async () => {
      mockRpc.mockResolvedValueOnce({
        data: {
          eligible: true,
          booking_id: BOOKING_ID,
          booking_code: BOOKING_CODE,
          status: 'car_delivered',
          car_label: 'Hyundai Tucson 2024',
          car_model_year: 2024,
          days: 4,
          daily_price: 600,
          total_amount: 2400,
          commission_amount: 240,
          agency_payout_amount: 2160,
          deposit_amount: 3000,
          min_license_years_required: 2,
          delivery_at: '2026-08-01T10:00:00.000Z',
          return_at: '2026-08-05T10:00:00.000Z',
          agency_id: AGENCY_ID,
          agency_name: 'أطلس لتأجير السيارات',
          agency_logo_url: null,
          voucher_verified_count: 2,
          voucher_last_verified_at: '2026-08-01T10:05:00.000Z',
          delivery_checklist: {
            checkedIds: ['exterior_glass', 'tires_spare'],
            odometerKm: '12000',
            fuelLevel: '4/4',
            notes: 'تسليم رسمي',
            recordedBy: 'agency',
            recordedAt: '2026-08-01T10:00:00.000Z',
          },
          return_checklist: null,
        },
        error: null,
      });

      const { record, res } = responseRecorder();
      const req: Partial<ApiRequest> = {
        method: 'POST',
        headers: {
          'x-requested-with': 'XMLHttpRequest',
          cookie: `${AGENCY_COOKIE_NAME}=${encodeURIComponent(signedAgencyCookie(AGENCY_ID))}`,
        },
        socket: { remoteAddress: '198.51.100.14' } as any,
        body: {
          action: 'verify_voucher',
          payload: { lookupInput: BOOKING_CODE },
        },
      };

      await handleAgencyAction(req as ApiRequest, res);

      expect(record.statusCode).toBe(200);
      expect(record.payload.ok).toBe(true);
      expect(record.payload.verification.delivery_checklist).toBeDefined();
      expect(record.payload.verification.delivery_checklist.odometerKm).toBe('12000');
      expect(record.payload.verification.return_checklist).toBeNull();
    });
  });
});
