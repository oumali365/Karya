// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const {
  mockFrom,
  mockRpc,
  mockChannel,
  mockRemoveChannel,
} = vi.hoisted(() => {
  const chainChannel = {
    on: vi.fn().mockReturnThis(),
    subscribe: vi.fn().mockReturnThis(),
  };
  return {
    mockFrom: vi.fn(),
    mockRpc: vi.fn(),
    mockChannel: vi.fn(() => chainChannel),
    mockRemoveChannel: vi.fn(),
  };
});

vi.mock('../supabase', async () => {
  const actual = await vi.importActual<typeof import('../supabase')>('../supabase');
  return {
    ...actual,
    isSupabaseConfigured: true,
    SUPABASE_URL: 'https://demo-karya.supabase.co',
    supabase: {
      from: mockFrom,
      rpc: mockRpc,
      channel: mockChannel,
      removeChannel: mockRemoveChannel,
    },
  };
});

import { CarOfferCard } from '../../components/CarOfferCard';
import { BankTransferCheckout } from '../../components/BankTransferCheckout';
import { AgencyPortal } from '../../components/AgencyPortal';
import type { CarOffer, PlatformBank } from '../../types/karya';

const AGENCY_ID = '11111111-1111-4111-8111-111111111111';
const CAR_ID = '22222222-2222-4222-8222-222222222222';
const BOOKING_UPLOADED_ID = '33333333-3333-4333-8333-333333333333';
const BOOKING_VERIFIED_ID = '44444444-4444-4444-8444-444444444444';

const BASE_CAR: CarOffer = {
  id: CAR_ID,
  agency_id: AGENCY_ID,
  agency_name: 'وكالة الأطلس',
  agency_rating: 4.9,
  agency_rating_count: 14,
  agency_verified: true,
  agency_trusted_badge: true,
  agency_trust_score: 92,
  brand: 'Dacia',
  model: 'Duster',
  model_year: 2024,
  fuel_type: 'diesel',
  transmission: 'manual',
  seats: 5,
  primary_image_url: '/car.jpg',
  gallery_images: [],
  daily_price: 350,
  deposit_amount: 0,
  city: 'Casablanca',
  status: 'available',
  distance_km: null,
};

const BASE_AGENCY = {
  id: AGENCY_ID,
  name: 'وكالة الأطلس',
  phone: '0661223344',
  city: 'Casablanca',
  latitude: null,
  longitude: null,
  logo_url: null,
  verification_status: 'verified',
  rating_avg: 4.9,
  rating_count: 14,
  terms_accepted_at: '2026-12-01T10:00:00Z',
  trust_score: 92,
  is_trusted_badge: true,
  restriction_level: 'none',
  warning_count: 0,
  additional_terms: null,
};

const MOCK_BANK: PlatformBank = {
  id: 'bank-1',
  code: 'CIH',
  short_name: 'CIH Bank',
  display_name_ar: 'سي إي إتش بانك',
  account_holder_name: 'Karya Platform',
  rib: '230780000000000012345678',
  channel_type: 'bank',
  sort_order: 1,
  is_active: true,
};

describe('Batch 1 — Behavioral & Anti-Distraction UX Improvements', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    vi.stubGlobal('fetch', fetchMock);

    mockRpc.mockResolvedValue({ data: null, error: null });
    mockFrom.mockImplementation(() => ({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
        }),
        order: vi.fn().mockResolvedValue({ data: [], error: null }),
      }),
    }));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('1. Promotes agency_trusted_badge as a clear reliability badge on CarOfferCard', () => {
    const { rerender } = render(
      <CarOfferCard car={BASE_CAR} searchDays={3} onSelect={vi.fn()} />,
    );

    expect(screen.getByText('التزام وتأكيد موثوق')).toBeDefined();
    expect(screen.getByLabelText('وكالة موثوقة')).toBeDefined();

    rerender(
      <CarOfferCard
        car={{ ...BASE_CAR, agency_trusted_badge: false }}
        searchDays={3}
        onSelect={vi.fn()}
      />,
    );

    expect(screen.queryByText('التزام وتأكيد موثوق')).toBeNull();
  });

  it('2. Displays clear pre-transfer replacement & refund reassurance in BankTransferCheckout', () => {
    render(
      <BankTransferCheckout
        dailyPrice={350}
        days={3}
        totalAmount={1050}
        commissionAmount={105}
        agencyPayoutAmount={945}
        depositAmount={0}
        banks={[MOCK_BANK]}
        selectedBank={MOCK_BANK}
        onSelectBank={vi.fn()}
        receiptFile={null}
        receiptPreviewUrl={null}
        fileError={null}
        onReceiptSelected={vi.fn()}
        onFileError={vi.fn()}
        transferReference=""
        onTransferReferenceChange={vi.fn()}
        senderAccountName=""
        onSenderAccountNameChange={vi.fn()}
        transferChannelType="bank"
        onTransferChannelTypeChange={vi.fn()}
      />,
    );

    expect(
      screen.getByText(/تتحقق الإدارة والوكالة من جاهزية السيارة.*استرداد العربون كاملاً/i),
    ).toBeDefined();
    expect(
      screen.getByText('استرجاع مبلغ تأكيد الحجز متاح إذا تعذّر تسليم السيارة'),
    ).toBeDefined();
  });

  it('3. Shows 48h fleet freshness reminder, elapsed pending precheck timer, impact guard modal with one-click car disable, and streamlined verified action', async () => {
    const recordedActions: Array<{ action: string; payload: Record<string, unknown> }> = [];
    const tenMinutesAgo = new Date(Date.now() - 10 * 60_000).toISOString();

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/agency/session') {
        return new Response(
          JSON.stringify({ authenticated: true, agency: BASE_AGENCY }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/agency/data') {
        return new Response(
          JSON.stringify({
            ok: true,
            agency: BASE_AGENCY,
            cars: [BASE_CAR],
            bookings: [
              {
                id: BOOKING_UPLOADED_ID,
                booking_code: 'KRY-WAIT01',
                agency_car_id: CAR_ID,
                agency_id: AGENCY_ID,
                car_brand: 'Dacia',
                car_model: 'Duster',
                days: 3,
                daily_price: 350,
                deposit_amount: 0,
                total_amount: 1050,
                commission_amount: 105,
                agency_payout_amount: 945,
                delivery_at: '2026-12-20T10:00:00Z',
                created_at: tenMinutesAgo,
                status: 'payment_uploaded',
                agency_ack_status: 'pending',
                customer_name: 'محجوب',
                customer_cin: 'محجوب',
                customer_phone: 'محجوب',
              },
              {
                id: BOOKING_VERIFIED_ID,
                booking_code: 'KRY-VER02',
                agency_car_id: CAR_ID,
                agency_id: AGENCY_ID,
                car_brand: 'Dacia',
                car_model: 'Duster',
                days: 4,
                daily_price: 350,
                deposit_amount: 0,
                total_amount: 1400,
                commission_amount: 140,
                agency_payout_amount: 1260,
                delivery_at: '2026-12-22T10:00:00Z',
                created_at: tenMinutesAgo,
                status: 'payment_verified',
                agency_ack_status: 'available',
                customer_name: 'كريم العلمي',
                customer_cin: 'AB123456',
                customer_phone: '0661998877',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/agency/action') {
        const parsed = JSON.parse(String(init?.body || '{}'));
        recordedActions.push(parsed);
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: false }), { status: 404 });
    });

    render(<AgencyPortal onGoToCustomer={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText(/تذكير دوري: تأكد من تعطيل أي سيارة مؤجرة خارجياً/)).toBeDefined();
    });

    // Dismissing the 48h reminder stores snooze timestamp locally
    fireEvent.click(screen.getByRole('button', { name: 'أسطولي محدّث اليوم' }));
    expect(screen.queryByText(/تذكير دوري: تأكد من تعطيل أي سيارة مؤجرة خارجياً/)).toBeNull();
    expect(window.localStorage.getItem(`karya_agency_fleet_check_${AGENCY_ID}`)).toBeTruthy();

    // Pending precheck card shows elapsed timer and streamlined 2 primary buttons
    expect(screen.getByText(/بانتظار تأكيد التوفر المسبق · منذ 10 دقيقة/)).toBeDefined();
    expect(screen.getByRole('button', { name: 'السيارة متاحة' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'غير متاحة / اعتذار' })).toBeDefined();

    // payment_verified card streamlines action to تأكيد الحجز (not جاهزة للاستلام simultaneously)
    expect(screen.getByRole('button', { name: 'تأكيد الحجز' })).toBeDefined();
    expect(screen.queryByRole('button', { name: 'جاهزة للاستلام' })).toBeNull();

    // Clicking "غير متاحة / اعتذار" opens the trust_score guard modal instead of immediate rejection
    fireEvent.click(screen.getByRole('button', { name: 'غير متاحة / اعتذار' }));
    expect(screen.getByText(/تأكيد عدم توفر السيارة \(KRY-WAIT01\)/)).toBeDefined();
    expect(screen.getByText(/تنبيه الأثر على مؤشر الثقة/)).toBeDefined();

    const disableCheckbox = screen.getByRole('checkbox', {
      name: /تعطيل إعلان هذه السيارة مؤقتاً/,
    }) as HTMLInputElement;
    expect(disableCheckbox.checked).toBe(true);

    // Confirming unavailability sends respond_precheck + update_car(unavailable)
    fireEvent.click(
      screen.getByRole('button', {
        name: /إبلاغ بعدم التوفر \(السماح بتحويل الطلب لوكالة بديلة\)/,
      }),
    );

    await waitFor(() => {
      expect(recordedActions).toEqual([
        {
          action: 'respond_precheck',
          payload: {
            bookingId: BOOKING_UPLOADED_ID,
            ackStatus: 'unavailable',
            note: 'الوكالة أبلغت عن عدم توفر السيارة',
          },
        },
        {
          action: 'update_car',
          payload: {
            carId: CAR_ID,
            status: 'unavailable',
          },
        },
      ]);
    });
  });
});
