// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AdminReassignCarOption, AgencyBookingRecord } from '../../types/karya';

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
  booking: '11111111-1111-4111-8111-111111111111',
  agencyOne: '44444444-4444-4444-8444-111111111111',
  agencyTwo: '44444444-4444-4444-8444-222222222222',
  agencyThree: '44444444-4444-4444-8444-333333333333',
  carHigher: '55555555-5555-4555-8555-111111111111',
  carMatching: '55555555-5555-4555-8555-222222222222',
};

describe('Batch 2 — AdminConsole Reassignment Guardrails', () => {
  const fetchMock = vi.fn();
  const actionLog: Array<{ action: string; payload: Record<string, unknown> }> = [];

  beforeEach(() => {
    vi.clearAllMocks();
    actionLog.length = 0;
    vi.stubGlobal('fetch', fetchMock);

    const bookings: AgencyBookingRecord[] = [
      {
        id: IDS.booking,
        booking_code: 'KRY-REASSIGN-1',
        agency_id: IDS.agencyOne,
        agency_car_id: 'car-orig',
        agency_name: 'وكالة البداية',
        agency_phone: '0661112233',
        car_brand: 'Dacia',
        car_model: 'Logan',
        car_city: 'Casablanca',
        customer_name: 'سعيد العمراني',
        customer_cin: 'AB112233',
        customer_phone: '0662000001',
        pickup_location: 'وسط المدينة',
        delivery_at: '2026-12-20T10:00:00Z',
        days: 4,
        daily_price: 250,
        total_amount: 1000,
        commission_amount: 100,
        agency_payout_amount: 900,
        deposit_amount: 0,
        status: 'payment_verified',
        agency_ack_status: 'unavailable',
        created_at: '2026-12-18T08:00:00Z',
      },
    ];

    const availableCars: AdminReassignCarOption[] = [
      {
        car_id: IDS.carHigher,
        agency_id: IDS.agencyTwo,
        agency_name: 'وكالة الأغلى',
        agency_phone: '0663334455',
        brand: 'VW',
        model: 'Golf',
        city: 'Casablanca',
        daily_price: 350,
        deposit_amount: 2000,
      },
      {
        car_id: IDS.carMatching,
        agency_id: IDS.agencyThree,
        agency_name: 'وكالة المطابقة',
        agency_phone: '0664445566',
        brand: 'Renault',
        model: 'Clio',
        city: 'Casablanca',
        daily_price: 250,
        deposit_amount: 0,
      },
    ];

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/admin/session') {
        return new Response(
          JSON.stringify({ authenticated: true, mode: 'pin', email: null }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('/api/admin/dashboard')) {
        return new Response(
          JSON.stringify({
            bookings,
            payouts: [],
            platform_banks: [],
            agencies: [],
            catalog: [],
            available_cars: availableCars,
            platform_settings: DEFAULT_PLATFORM_SETTINGS,
            complaints: [],
            audit_logs: [],
            metrics: null,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url === '/api/admin/action') {
        const body = JSON.parse(String(init?.body || '{}'));
        actionLog.push(body);
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404 });
    });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('prioritizes compatible matches, warns on price/deposit deltas, and requires phone-confirmation checkbox before submitting reassign_booking', async () => {
    render(<AdminConsole onUnauthorized={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('KRY-REASSIGN-1')).toBeDefined();
    });

    fireEvent.click(screen.getByRole('button', { name: /تحويل لوكالة أخرى/i }));

    // Compatible match (250 DH/day, 0 DH deposit) should be sorted first and pre-selected
    const select = screen.getByLabelText('اختر السيارة والوكالة البديلة') as HTMLSelectElement;
    expect(select.value).toBe(IDS.carMatching);
    expect(screen.getByText(/توافق كامل: السعر اليومي مطابق والضمانة مطابقة أو أيسر/)).toBeDefined();

    // Submit button must stay disabled until operator checks confirmation
    const submitBtn = screen.getByRole('button', { name: 'تأكيد التحويل الآن' }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    // Switching to mismatched candidate displays explicit warning about frozen booking price/deposit vs target ad
    fireEvent.change(select, { target: { value: IDS.carHigher } });
    expect(screen.getByText(/تنبيه اختلاف السعر أو الضمانة عن الحجز الأصلي/)).toBeDefined();
    expect(screen.getByRole('button', { name: 'تفضيل الاسترجاع للعميل' })).toBeDefined();

    // Switching back to matching car and checking confirmation enables submit
    fireEvent.change(select, { target: { value: IDS.carMatching } });
    const confirmCheckbox = screen.getByRole('checkbox', {
      name: /أؤكد التواصل هاتفياً مع الوكالة البديلة/,
    }) as HTMLInputElement;
    fireEvent.click(confirmCheckbox);
    expect(submitBtn.disabled).toBe(false);

    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(actionLog).toContainEqual({
        action: 'reassign_booking',
        payload: {
          bookingId: IDS.booking,
          targetCarId: IDS.carMatching,
        },
      });
    });
  });
});
