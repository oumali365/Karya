// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type {
  AgencyBookingRecord,
  AgencyProfile,
  PayoutRecord,
  PlatformBank,
  PlatformSettings,
} from '../../types/karya';

vi.mock('../supabase', async () => {
  const actual = await vi.importActual<typeof import('../supabase')>('../supabase');
  return {
    ...actual,
    isSupabaseConfigured: false,
    supabase: {
      auth: {
        getSession: vi.fn().mockResolvedValue({ data: { session: null } }),
      },
      channel: vi.fn(),
      removeChannel: vi.fn(),
    },
  };
});

import { AdminConsole } from '../../components/AdminConsole';
import { DEFAULT_PLATFORM_SETTINGS } from '../bookingPolicy';

const IDS = {
  bookingUpload: '11111111-1111-4111-8111-111111111111',
  bookingDispute: '11111111-1111-4111-8111-222222222222',
  bookingFlagOnly: '11111111-1111-4111-8111-333333333333',
  payoutPending: '22222222-2222-4222-8222-111111111111',
  payoutProcessing: '22222222-2222-4222-8222-222222222222',
  payoutFailed: '22222222-2222-4222-8222-333333333333',
  payoutSent: '22222222-2222-4222-8222-444444444444',
  bankCih: '33333333-3333-4333-8333-111111111111',
  bankAtw: '33333333-3333-4333-8333-222222222222',
  agencyOne: '44444444-4444-4444-8444-111111111111',
  agencyTwo: '44444444-4444-4444-8444-222222222222',
};

interface FixtureState {
  authorized: boolean;
  bookings: AgencyBookingRecord[];
  payouts: PayoutRecord[];
  platform_banks: PlatformBank[];
  agencies: AgencyProfile[];
  platform_settings: PlatformSettings;
  actionLog: Array<{ action: string; payload: Record<string, unknown> }>;
  nextActionError: { status: number; error: string } | null;
}

function createInitialState(): FixtureState {
  return {
    authorized: true,
    bookings: [
      {
        id: IDS.bookingUpload,
        booking_code: 'KRY-VERIFY-101',
        agency_id: IDS.agencyOne,
        agency_car_id: 'car-1',
        agency_name: 'وكالة النخيل',
        agency_phone: '0661112233',
        car_brand: 'Dacia',
        car_model: 'Logan',
        car_city: 'Casablanca',
        customer_name: 'أمين بنعلي',
        customer_cin: 'AB112233',
        customer_phone: '0662000001',
        pickup_location: 'وسط المدينة',
        delivery_at: '2026-12-10T10:00:00Z',
        days: 4,
        daily_price: 250,
        total_amount: 1000,
        commission_amount: 100,
        agency_payout_amount: 900,
        deposit_amount: 0,
        selected_bank_code: 'CIH',
        receipt_url: 'receipts/kry-101.jpg',
        transfer_reference: 'REF-BANK-101',
        sender_account_name: 'أمين بنعلي',
        transfer_channel_type: 'bank',
        status: 'payment_uploaded',
        created_at: '2026-12-01T10:00:00Z',
      },
      {
        id: IDS.bookingDispute,
        booking_code: 'KRY-DISP-202',
        agency_id: IDS.agencyOne,
        agency_car_id: 'car-1',
        agency_name: 'وكالة النخيل',
        car_brand: 'Renault',
        car_model: 'Clio',
        car_city: 'Casablanca',
        customer_name: 'ليلى العلوي',
        customer_cin: 'CD445566',
        customer_phone: '0662000002',
        pickup_location: 'المطار',
        delivery_at: '2026-12-12T10:00:00Z',
        days: 5,
        daily_price: 300,
        total_amount: 1500,
        commission_amount: 150,
        agency_payout_amount: 1350,
        deposit_amount: 1000,
        selected_bank_code: 'ATW',
        status: 'disputed',
        created_at: '2026-12-01T11:00:00Z',
      },
      {
        id: IDS.bookingFlagOnly,
        booking_code: 'KRY-FLAG-303',
        agency_id: IDS.agencyOne,
        agency_car_id: 'car-1',
        agency_name: 'وكالة النخيل',
        car_brand: 'Peugeot',
        car_model: '208',
        car_city: 'Casablanca',
        customer_name: 'كريم الإدريسي',
        customer_cin: 'EF778899',
        customer_phone: '0662000003',
        pickup_location: 'المحطة',
        delivery_at: '2026-12-15T10:00:00Z',
        days: 2,
        daily_price: 250,
        total_amount: 500,
        commission_amount: 50,
        agency_payout_amount: 450,
        deposit_amount: 0,
        status: 'confirmed',
        dispute_flag: 'invalid_license',
        created_at: '2026-12-01T12:00:00Z',
      },
    ],
    payouts: [
      {
        id: IDS.payoutPending,
        booking_id: IDS.bookingDispute,
        transfer_type: 'customer_refund',
        agency_id: IDS.agencyOne,
        amount: 150,
        status: 'pending',
        recipient_name: 'ليلى العلوي',
        recipient_bank: 'CIH Bank',
        recipient_rib: '230780000000000000999900',
        bank_transfer_reference: null,
        notes: 'استرجاع مبلغ تأكيد الحجز',
        sent_at: null,
        created_at: '2026-12-01T13:00:00Z',
      },
      {
        id: IDS.payoutProcessing,
        booking_id: '00000000-0000-0000-0000-000000000000',
        transfer_type: 'customer_refund',
        agency_id: IDS.agencyOne,
        amount: 80,
        status: 'processing',
        recipient_name: 'طارق المنصوري',
        recipient_bank: 'Attijariwafa',
        recipient_rib: '007780000000000000888800',
        bank_transfer_reference: null,
        notes: null,
        sent_at: null,
        created_at: '2026-12-01T13:10:00Z',
      },
      {
        id: IDS.payoutFailed,
        booking_id: '00000000-0000-0000-0000-000000000000',
        transfer_type: 'customer_refund',
        agency_id: IDS.agencyOne,
        amount: 90,
        status: 'failed',
        recipient_name: 'سهام الزوين',
        recipient_bank: 'BMCE',
        recipient_rib: '011780000000000000777700',
        bank_transfer_reference: null,
        notes: null,
        sent_at: null,
        created_at: '2026-12-01T13:20:00Z',
      },
      {
        id: IDS.payoutSent,
        booking_id: '00000000-0000-0000-0000-000000000000',
        transfer_type: 'customer_refund',
        agency_id: IDS.agencyOne,
        amount: 120,
        status: 'sent',
        recipient_name: 'هشام التازي',
        recipient_bank: 'CIH Bank',
        recipient_rib: '230780000000000000666600',
        bank_transfer_reference: 'VIR-OLD-771',
        notes: null,
        sent_at: '2026-12-01T14:00:00Z',
        created_at: '2026-12-01T13:30:00Z',
      },
    ],
    platform_banks: [
      {
        id: IDS.bankCih,
        code: 'CIH',
        short_name: 'CIH Bank',
        display_name_ar: 'بنك CIH',
        account_holder_name: 'Karya SARL',
        rib: '230780000000000000123400',
        channel_type: 'bank',
        sort_order: 1,
        is_active: true,
      },
      {
        id: IDS.bankAtw,
        code: 'CASHPLUS',
        short_name: 'Cash Plus',
        display_name_ar: 'كاش بلوس',
        account_holder_name: 'Karya SARL',
        rib: '0661112233',
        channel_type: 'payment_agency',
        sort_order: 2,
        is_active: false,
      },
    ],
    agencies: [
      {
        id: IDS.agencyOne,
        name: 'وكالة النخيل',
        city: 'Casablanca',
        phone: '0661112233',
        whatsapp_phone: '0661112233',
        verification_status: 'verified',
        rating_avg: 4.8,
        rating_count: 20,
        commission_override: null,
        is_trusted_badge: false,
        trust_score: 88,
        created_at: '2026-11-01T10:00:00Z',
      },
      {
        id: IDS.agencyTwo,
        name: 'وكالة مراكش',
        city: 'Marrakech',
        phone: '0662223344',
        verification_status: 'verified',
        rating_avg: 4.9,
        rating_count: 35,
        commission_override: 0.08,
        is_trusted_badge: true,
        trust_score: 94,
        created_at: '2026-11-02T10:00:00Z',
      },
    ],
    platform_settings: {
      ...DEFAULT_PLATFORM_SETTINGS,
      default_commission_rate: 0.1,
    },
    actionLog: [],
    nextActionError: null,
  };
}

function setupFetchMock(state: FixtureState) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input.toString();

    if (url.startsWith('/api/admin/session')) {
      return new Response(
        JSON.stringify(
          state.authorized
            ? { authenticated: true, mode: 'pin', email: null }
            : { authenticated: false, mode: null, email: null },
        ),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (url.startsWith('/api/admin/dashboard')) {
      if (!state.authorized) {
        return new Response(JSON.stringify({ error: 'جلسة الإدارة غير صالحة أو منتهية.' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          bookings: state.bookings,
          payouts: state.payouts,
          platform_banks: state.platform_banks,
          agencies: state.agencies,
          catalog: [],
          available_cars: [],
          platform_settings: state.platform_settings,
          complaints: [],
          audit_logs: [],
          operational_metrics: null,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (url.startsWith('/api/admin/receipt-url')) {
      return new Response(
        JSON.stringify({
          ok: true,
          signedUrl: 'https://example.invalid/receipt.jpg',
          expiresInSeconds: 90,
          isPdf: false,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }

    if (url.startsWith('/api/admin/action')) {
      const parsed = JSON.parse(String(init?.body || '{}')) as {
        action: string;
        payload: Record<string, unknown>;
      };
      state.actionLog.push(parsed);

      if (state.nextActionError) {
        const err = state.nextActionError;
        state.nextActionError = null;
        return new Response(JSON.stringify({ error: err.error }), {
          status: err.status,
          headers: { 'Content-Type': 'application/json' },
        });
      }

      if (parsed.action === 'verify_payment') {
        state.bookings = state.bookings.map((b) =>
          b.id === parsed.payload.bookingId ? { ...b, status: 'payment_verified' } : b,
        );
      } else if (parsed.action === 'reject_payment') {
        state.bookings = state.bookings.map((b) =>
          b.id === parsed.payload.bookingId
            ? {
                ...b,
                status: 'pending_payment',
                payment_rejection_reason: String(parsed.payload.reason),
              }
            : b,
        );
      } else if (parsed.action === 'resolve_dispute') {
        const resType = String(parsed.payload.resolution);
        const refundAmt = Number(parsed.payload.refundAmount || 0);
        state.bookings = state.bookings.map((b) => {
          if (b.id !== parsed.payload.bookingId) return b;
          if (resType === 'resolved_agency') {
            return {
              ...b,
              status: 'completed',
              settled_at: '2026-12-02T12:00:00Z',
              retained_commission_amount: b.commission_amount,
              refunded_amount: 0,
            };
          }
          return {
            ...b,
            status: 'refund_requested',
            refund_allowed_by_admin: true,
            refund_reason: String(parsed.payload.reason || ''),
          };
        });
        if (resType !== 'resolved_agency' && refundAmt > 0) {
          state.payouts.unshift({
            id: '22222222-2222-4222-8222-999999999999',
            booking_id: String(parsed.payload.bookingId),
            transfer_type: 'customer_refund',
            agency_id: IDS.agencyOne,
            amount: refundAmt,
            status: 'pending',
            recipient_name: 'ليلى العلوي',
            recipient_bank: 'ATW',
            recipient_rib: '230780000000000000999900',
            bank_transfer_reference: null,
            notes: null,
            sent_at: null,
            created_at: '2026-12-02T12:00:00Z',
          });
        }
      } else if (parsed.action === 'upsert_platform_bank') {
        const id = (parsed.payload.id as string | null) || '33333333-3333-4333-8333-999999999999';
        const nextBank: PlatformBank = {
          id,
          code: String(parsed.payload.code),
          short_name: String(parsed.payload.shortName),
          display_name_ar: String(parsed.payload.displayNameAr),
          account_holder_name: String(parsed.payload.accountHolderName),
          rib: String(parsed.payload.rib),
          logo_url: (parsed.payload.logoUrl as string | null) || null,
          channel_type: String(parsed.payload.channelType || 'bank'),
          sort_order: Number(parsed.payload.sortOrder || 0),
          is_active: Boolean(parsed.payload.isActive ?? true),
        };
        const exists = state.platform_banks.some((b) => b.id === id);
        state.platform_banks = exists
          ? state.platform_banks.map((b) => (b.id === id ? nextBank : b))
          : [...state.platform_banks, nextBank];
      } else if (parsed.action === 'toggle_platform_bank') {
        state.platform_banks = state.platform_banks.map((b) =>
          b.id === parsed.payload.bankId ? { ...b, is_active: Boolean(parsed.payload.isActive) } : b,
        );
      } else if (parsed.action === 'manage_agency_perks') {
        const overrideVal = parsed.payload.commission_override;
        state.agencies = state.agencies.map((ag) => {
          if (ag.id !== parsed.payload.agencyId) return ag;
          let nextOverride = ag.commission_override ?? null;
          if (overrideVal !== null && overrideVal !== undefined) {
            nextOverride = Number(overrideVal) <= 0 ? null : Number(overrideVal);
          }
          return {
            ...ag,
            is_trusted_badge:
              parsed.payload.is_trusted_badge !== null && parsed.payload.is_trusted_badge !== undefined
                ? Boolean(parsed.payload.is_trusted_badge)
                : ag.is_trusted_badge,
            commission_override: nextOverride,
          };
        });
      } else if (parsed.action === 'mark_payout_sent') {
        state.payouts = state.payouts.map((p) =>
          p.id === parsed.payload.payoutId
            ? {
                ...p,
                status: 'sent',
                bank_transfer_reference: String(parsed.payload.bankTransferReference),
                sent_at: '2026-12-02T15:00:00Z',
              }
            : p,
        );
      }

      return new Response(JSON.stringify({ ok: true, data: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
  });
}

describe('AdminConsole Financial Administration UI End-to-End', () => {
  let state: FixtureState;
  let fetchMock: ReturnType<typeof setupFetchMock>;

  beforeEach(() => {
    state = createInitialState();
    fetchMock = setupFetchMock(state);
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('calls onUnauthorized when admin session is not authorized', async () => {
    state.authorized = false;
    const onUnauthorized = vi.fn();

    render(<AdminConsole onUnauthorized={onUnauthorized} />);

    await waitFor(() => {
      expect(onUnauthorized).toHaveBeenCalledTimes(1);
    });
  });

  it('A. Payment Verification displays receipt metadata, requires confirmation, dispatches verify_payment, and refreshes UI', async () => {
    render(<AdminConsole onUnauthorized={vi.fn()} />);

    await screen.findByText('KRY-VERIFY-101');
    expect(screen.getByText('REF-BANK-101')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'تأكيد الاستلام' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('KRY-VERIFY-101')).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: /اعتماد وتأكيد الاستلام/ }));

    await waitFor(() => {
      expect(state.actionLog).toHaveLength(1);
      expect(state.actionLog[0]).toEqual({
        action: 'verify_payment',
        payload: {
          bookingId: IDS.bookingUpload,
          idempotencyKey: `admin-verify:${IDS.bookingUpload}`,
        },
      });
    });

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('KRY-VERIFY-101');
    });
  });

  it('B. Payment Rejection enforces required reason, dispatches reject_payment, refreshes to pending_payment + reason, and surfaces API errors', async () => {
    render(<AdminConsole onUnauthorized={vi.fn()} />);
    await screen.findByText('KRY-VERIFY-101');

    fireEvent.click(screen.getByRole('button', { name: 'رفض الوصل' }));
    const dialog = await screen.findByRole('dialog');
    const form = dialog.querySelector('form')!;

    // Blank reason is rejected client-side without hitting /api/admin/action
    fireEvent.submit(form);
    expect(within(dialog).getByRole('alert').textContent).toContain('يرجى كتابة سبب واضح');
    expect(state.actionLog).toHaveLength(0);

    // Server error is surfaced cleanly in role="alert"
    state.nextActionError = { status: 400, error: 'تعذر رفض الوصل تجريبياً' };
    const textarea = within(dialog).getByLabelText(/سبب رفض الوصل/);
    fireEvent.change(textarea, { target: { value: 'المبلغ المحول ناقص عن قيمة العربون' } });
    fireEvent.submit(form);

    await waitFor(() => {
      expect(within(dialog).getByRole('alert').textContent).toContain('تعذر رفض الوصل تجريبياً');
    });

    // Valid submission succeeds and refreshes booking card
    fireEvent.submit(form);
    await waitFor(() => {
      expect(state.actionLog.at(-1)).toEqual({
        action: 'reject_payment',
        payload: {
          bookingId: IDS.bookingUpload,
          reason: 'المبلغ المحول ناقص عن قيمة العربون',
        },
      });
    });

    await waitFor(() => {
      expect(screen.getByText(/سبب رفض الوصل:/)).toBeTruthy();
      expect(screen.getByText('المبلغ المحول ناقص عن قيمة العربون')).toBeTruthy();
    });
  });

  it('C. Dispute Resolution shows only SQL-supported resolution modes on disputed bookings, validates split amounts, and refreshes financial state', async () => {
    render(<AdminConsole onUnauthorized={vi.fn()} />);
    await screen.findByText('KRY-DISP-202');

    // Only KRY-DISP-202 (status === 'disputed') renders "حسم النزاع المالي"; KRY-FLAG-303 shows advisory note
    const disputeButtons = screen.getAllByRole('button', { name: 'حسم النزاع المالي' });
    expect(disputeButtons).toHaveLength(1);
    expect(screen.getByText(/يقبل حسم النزاع المالي/)).toBeTruthy();

    fireEvent.click(disputeButtons[0]);
    const dialog = await screen.findByRole('dialog');

    // Verify all 3 SQL-supported options exist and nothing else
    const radios = within(dialog).getAllByRole('radio');
    expect(radios).toHaveLength(3);
    expect(radios.map((r: HTMLElement) => (r as HTMLInputElement).value)).toEqual([
      'resolved_agency',
      'resolved_customer',
      'resolved_split',
    ]);

    // Select resolved_split and enter invalid split amount (>= commission 150)
    fireEvent.click(radios[2]);
    const amountInput = within(dialog).getByLabelText(/مبلغ الاسترداد للعميل/);
    fireEvent.change(amountInput, { target: { value: '150' } });
    fireEvent.change(within(dialog).getByLabelText(/ملاحظات وقرار الإدارة/), {
      target: { value: 'اتفاق تقسيم العربون بالتساوي' },
    });
    fireEvent.click(within(dialog).getByRole('checkbox'));
    fireEvent.submit(dialog.querySelector('form')!);

    expect(within(dialog).getByRole('alert').textContent).toContain('أقل من كامل العربون');
    expect(state.actionLog).toHaveLength(0);

    // Fix split amount to 60 DH and submit
    fireEvent.change(amountInput, { target: { value: '60' } });
    fireEvent.submit(dialog.querySelector('form')!);

    await waitFor(() => {
      expect(state.actionLog[0]).toEqual({
        action: 'resolve_dispute',
        payload: {
          bookingId: IDS.bookingDispute,
          resolution: 'resolved_split',
          refundAmount: 60,
          reason: 'اتفاق تقسيم العربون بالتساوي',
        },
      });
    });

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain('KRY-DISP-202');
    });
  });

  it('D. Platform Bank Management lists active & inactive banks, validates required fields, upserts, and toggles active status', async () => {
    render(<AdminConsole onUnauthorized={vi.fn()} />);
    await screen.findByText('KRY-VERIFY-101');

    fireEvent.click(screen.getByRole('button', { name: /الحسابات البنكية \(2\)/ }));

    expect(await screen.findByText('بنك CIH')).toBeTruthy();
    expect(screen.getByText('كاش بلوس')).toBeTruthy();

    // Open Add Bank modal and verify validation rejects invalid code
    fireEvent.click(screen.getByRole('button', { name: /إضافة بنك أو قناة أداء/ }));
    const addDialog = await screen.findByRole('dialog');
    fireEvent.change(within(addDialog).getByLabelText(/الرمز الفريد/), { target: { value: '!' } });
    fireEvent.change(within(addDialog).getByLabelText(/الاسم المختصر/), { target: { value: 'Barid Bank' } });
    fireEvent.change(within(addDialog).getByLabelText(/الاسم الظاهر للعميل/), { target: { value: 'البريد بنك' } });
    fireEvent.change(within(addDialog).getByLabelText(/اسم صاحب الحساب/), { target: { value: 'Karya SARL' } });
    fireEvent.change(within(addDialog).getByLabelText(/رقم الحساب البنكي/), { target: { value: '3508100000123456' } });
    fireEvent.submit(addDialog.querySelector('form')!);

    expect(within(addDialog).getByRole('alert').textContent).toContain('رمز القناة البنكية');
    expect(state.actionLog).toHaveLength(0);

    // Fix code and submit valid bank
    fireEvent.change(within(addDialog).getByLabelText(/الرمز الفريد/), { target: { value: 'BARID' } });
    fireEvent.submit(addDialog.querySelector('form')!);

    await waitFor(() => {
      expect(state.actionLog[0]).toEqual({
        action: 'upsert_platform_bank',
        payload: {
          id: null,
          code: 'BARID',
          shortName: 'Barid Bank',
          displayNameAr: 'البريد بنك',
          accountHolderName: 'Karya SARL',
          rib: '3508100000123456',
          logoUrl: null,
          channelType: 'bank',
          sortOrder: 3,
          isActive: true,
        },
      });
    });

    expect(await screen.findByText('البريد بنك')).toBeTruthy();

    // Toggle inactive status on CIH bank via confirmation modal
    const disableButtons = screen.getAllByRole('button', { name: 'تعطيل' });
    fireEvent.click(disableButtons[0]);
    const toggleDialog = await screen.findByRole('dialog');
    fireEvent.click(within(toggleDialog).getByRole('button', { name: 'تأكيد التعطيل' }));

    await waitFor(() => {
      expect(state.actionLog[1]).toEqual({
        action: 'toggle_platform_bank',
        payload: {
          bankId: IDS.bankCih,
          isActive: false,
        },
      });
    });
  });

  it('E. Agency Commission Override distinguishes global vs override rate, validates range, saves, and resets to global default', async () => {
    render(<AdminConsole onUnauthorized={vi.fn()} />);
    await screen.findByText('KRY-VERIFY-101');

    fireEvent.click(screen.getByRole('button', { name: /الوكالات \(2\)/ }));

    expect(await screen.findByText(/نسبة العمولة العامة للمنصة:/)).toBeTruthy();
    expect(screen.getByText(/العمولة المطبقة: 10% \(النسبة العامة للمنصة\)/)).toBeTruthy();
    expect(screen.getByText(/عمولة مخصصة: 8% \(بدلاً من العامة 10%\)/)).toBeTruthy();

    // Open override editor for Agency 1 (currently on global 10%)
    const overrideButtons = screen.getAllByRole('button', { name: 'تخصيص العمولة' });
    fireEvent.click(overrideButtons[0]);

    const rateInput = screen.getByLabelText(/نسبة العمولة المخصصة/);
    // Reject > 50%
    fireEvent.change(rateInput, { target: { value: '60' } });
    fireEvent.click(screen.getByRole('button', { name: 'حفظ العمولة المخصصة' }));
    expect(screen.getByRole('alert').textContent).toContain('لا تتجاوز 50%');
    expect(state.actionLog).toHaveLength(0);

    // Valid 7.5% -> 2-step confirmation -> manage_agency_perks
    fireEvent.change(rateInput, { target: { value: '7.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'حفظ العمولة المخصصة' }));
    fireEvent.click(screen.getByRole('button', { name: /تأكيد تطبيق/ }));

    await waitFor(() => {
      expect(state.actionLog[0]).toEqual({
        action: 'manage_agency_perks',
        payload: {
          agencyId: IDS.agencyOne,
          is_trusted_badge: null,
          boost_priority: null,
          commission_override: 0.075,
          restriction_level: null,
          reset_warnings: false,
        },
      });
    });

    // Re-open editor on Agency 1 and reset back to global default (sends 0)
    fireEvent.click(screen.getAllByRole('button', { name: 'تخصيص العمولة' })[0]);
    fireEvent.click(screen.getByRole('button', { name: 'إلغاء التخصيص والعودة للنسبة العامة' }));
    fireEvent.click(screen.getByRole('button', { name: 'تأكيد استعادة النسبة العامة' }));

    await waitFor(() => {
      expect(state.actionLog[1]).toEqual({
        action: 'manage_agency_perks',
        payload: {
          agencyId: IDS.agencyOne,
          is_trusted_badge: null,
          boost_priority: null,
          commission_override: 0,
          restriction_level: null,
          reset_warnings: false,
        },
      });
    });

    await waitFor(() => {
      expect(screen.getByText(/العمولة المطبقة: 10% \(النسبة العامة للمنصة\)/)).toBeTruthy();
    });
  });

  it('F. Payout Management renders accurate non-pending statuses, exposes mark-sent only on pending payouts, requires external ref + manual ack, and refreshes', async () => {
    render(<AdminConsole onUnauthorized={vi.fn()} />);
    await screen.findByText('KRY-VERIFY-101');

    fireEvent.click(screen.getByRole('button', { name: /الاسترجاع \(1\)/ }));

    // Manual disclaimer banner + distinct processing/failed/sent badges
    expect(await screen.findByText(/تُنفّذ يدوياً عبر البنك/)).toBeTruthy();
    expect(screen.getByText('قيد المعالجة')).toBeTruthy();
    expect(screen.getByText('تعذر التحويل')).toBeTruthy();
    expect(screen.getByText('تم التحويل يدوياً')).toBeTruthy();

    // Only the 1 pending payout has the action button
    const markSentButtons = screen.getAllByRole('button', { name: 'تسجيل التحويل اليدوي' });
    expect(markSentButtons).toHaveLength(1);

    fireEvent.click(markSentButtons[0]);
    const dialog = await screen.findByRole('dialog');
    const form = dialog.querySelector('form')!;

    // Reject empty reference
    fireEvent.submit(form);
    expect(within(dialog).getByRole('alert').textContent).toContain('مرجع التحويل البنكي');
    expect(state.actionLog).toHaveLength(0);

    // Fill external reference without checking manual acknowledgement
    const refInput = within(dialog).getByLabelText(/مرجع التحويل البنكي الفعلي/);
    fireEvent.change(refInput, { target: { value: 'VIR-CIH-2026-9001' } });
    fireEvent.submit(form);
    expect(within(dialog).getByRole('alert').textContent).toContain('الإقرار بأن التحويل نُفذ يدوياً');
    expect(state.actionLog).toHaveLength(0);

    // Check acknowledgement and submit
    fireEvent.click(within(dialog).getByRole('checkbox'));
    fireEvent.submit(form);

    await waitFor(() => {
      expect(state.actionLog[0]).toEqual({
        action: 'mark_payout_sent',
        payload: {
          payoutId: IDS.payoutPending,
          idempotencyKey: `admin-payout:${IDS.payoutPending}`,
          bankTransferReference: 'VIR-CIH-2026-9001',
        },
      });
    });

    await waitFor(() => {
      expect(screen.getByText('VIR-CIH-2026-9001')).toBeTruthy();
      expect(screen.getByRole('status').textContent).toContain('VIR-CIH-2026-9001');
    });
  });
});
