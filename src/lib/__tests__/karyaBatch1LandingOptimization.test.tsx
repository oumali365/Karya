// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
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

import { filterCarOffers } from '../agencyGrouping';
import { DEFAULT_PLATFORM_SETTINGS } from '../bookingPolicy';
import { CustomerPortal } from '../../components/CustomerPortal';
import type { CarOffer, CreatedBooking } from '../../types/karya';

const ROOT_DIR = path.resolve(__dirname, '../../..');

const SAMPLE_RPC_CARS = [
  {
    car_id: 'car-1',
    agency_id: 'agency-1',
    agency_name: 'وكالة النخيل',
    agency_logo_url: null,
    agency_trusted_badge: true,
    agency_trust_score: 94,
    agency_boost_priority: 0,
    agency_restriction_level: 'none',
    agency_additional_terms: null,
    agency_rating: 4.8,
    agency_rating_count: 12,
    brand: 'Dacia',
    model: 'Logan',
    model_year: 2024,
    fuel_type: 'diesel',
    transmission: 'manual',
    seats: 5,
    primary_image_url: '/car-1.jpg',
    gallery_images: [],
    daily_price: 260,
    deposit_amount: 0,
    city: 'Casablanca',
    distance_km: null,
    is_booked: false,
    booked_until: null,
  },
  {
    car_id: 'car-2',
    agency_id: 'agency-1',
    agency_name: 'وكالة النخيل',
    agency_logo_url: null,
    agency_trusted_badge: true,
    agency_trust_score: 94,
    agency_boost_priority: 0,
    agency_restriction_level: 'none',
    agency_additional_terms: null,
    agency_rating: 4.8,
    agency_rating_count: 12,
    brand: 'Renault',
    model: 'Clio',
    model_year: 2024,
    fuel_type: 'essence',
    transmission: 'automatic',
    seats: 5,
    primary_image_url: '/car-2.jpg',
    gallery_images: [],
    daily_price: 340,
    deposit_amount: 1000,
    city: 'Casablanca',
    distance_km: null,
    is_booked: true,
    booked_until: '2026-12-25T10:00:00Z',
  },
];

const SAMPLE_CAR_OFFER: CarOffer = {
  id: 'car-1',
  agency_id: 'agency-1',
  agency_name: 'وكالة النخيل',
  agency_rating: 4.8,
  agency_rating_count: 12,
  brand: 'Dacia',
  model: 'Logan',
  model_year: 2024,
  fuel_type: 'diesel',
  transmission: 'manual',
  seats: 5,
  primary_image_url: '/car-1.jpg',
  gallery_images: [],
  daily_price: 260,
  deposit_amount: 0,
  city: 'Casablanca',
  status: 'available',
  distance_km: null,
  is_booked: false,
};

const SAMPLE_RECENT_BOOKING: CreatedBooking = {
  booking_id: 'b-1',
  booking_code: 'KR-9042',
  car_label: 'Dacia Logan 2024',
  car_image: '/car-1.jpg',
  agency_name: 'وكالة النخيل',
  city: 'Casablanca',
  days: 4,
  daily_price: 260,
  deposit_amount: 0,
  total_amount: 1040,
  commission_amount: 104,
  agency_payout_amount: 936,
  delivery_at: '2026-12-20T10:00:00Z',
  status: 'pending_payment',
};

describe('Batch 1 — Landing Page Optimization & Conversion Clarity', () => {
  beforeEach(() => {
    vi.clearAllMocks();

    mockFrom.mockImplementation(() => ({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          maybeSingle: vi.fn().mockResolvedValue({ data: DEFAULT_PLATFORM_SETTINGS, error: null }),
        }),
      }),
    }));

    mockRpc.mockImplementation(async (fnName: string) => {
      if (fnName === 'get_nearby_cars') {
        return { data: SAMPLE_RPC_CARS, error: null };
      }
      return { data: null, error: null };
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('removes false GPS claim from index.html metadata', () => {
    const html = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf-8');
    expect(html).not.toContain('GPS');
    expect(html).toContain('12 مدينة');
    expect(html).toContain('دون شيك');
  });

  it('filters out booked vehicles cleanly when availableNowOnly is enabled', () => {
    const bookedCar: CarOffer = { ...SAMPLE_CAR_OFFER, id: 'car-2', is_booked: true };
    const all = filterCarOffers([SAMPLE_CAR_OFFER, bookedCar], {
      brandFilter: 'all',
      transmissionFilter: 'all',
      maxDailyPrice: null,
      zeroDepositOnly: false,
      availableNowOnly: false,
      settings: DEFAULT_PLATFORM_SETTINGS,
    });
    expect(all).toHaveLength(2);

    const availableOnly = filterCarOffers([SAMPLE_CAR_OFFER, bookedCar], {
      brandFilter: 'all',
      transmissionFilter: 'all',
      maxDailyPrice: null,
      zeroDepositOnly: false,
      availableNowOnly: true,
      settings: DEFAULT_PLATFORM_SETTINGS,
    });
    expect(availableOnly.map((c) => c.id)).toEqual(['car-1']);
  });

  it('renders clarified default rates, bank transfer 2h notice, 3-90 day range, returning bar, and available-now filter', async () => {
    const onOpenMyBookings = vi.fn();

    render(
      <CustomerPortal
        onBookingCreated={vi.fn()}
        onGoToAgency={vi.fn()}
        recentBookings={[SAMPLE_RECENT_BOOKING]}
        onOpenMyBookings={onOpenMyBookings}
      />,
    );

    // Compact hero & search metadata
    expect(screen.getByText(/12 مدينة مغربية/)).toBeTruthy();
    expect(screen.getAllByText(/\(افتراضياً\)/).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/ابتداءً من اليوم/)).toBeTruthy();
    expect(screen.getAllByText(/إرفاق الوصل خلال ساعتين/).length).toBeGreaterThanOrEqual(1);

    // Duration range 3 to 90 days
    const daysSelect = screen.getByLabelText(/عدد أيام الكراء/) as HTMLSelectElement;
    const optionValues = Array.from(daysSelect.options).map((o) => Number(o.value));
    expect(optionValues).toEqual([3, 4, 5, 7, 10, 14, 21, 30, 45, 60, 90]);

    // Returning customer bar with 2-hour pending_payment reminder
    expect(screen.getByText('KR-9042')).toBeTruthy();
    expect(screen.getByText(/خلال ساعتين لتفادي إلغاء الطلب تلقائياً/)).toBeTruthy();
    const continueBtn = screen.getByRole('button', { name: /إرفاق الوصل ومتابعة الحجز/ });
    fireEvent.click(continueBtn);
    expect(onOpenMyBookings).toHaveBeenCalledTimes(1);

    // Wait for cars to load, then toggle "المتاحة الآن فقط"
    await waitFor(() => {
      expect(screen.getAllByText(/سيارتان/).length).toBeGreaterThanOrEqual(1);
    });

    const availableOnlyBtn = screen.getByRole('button', { name: /المتاحة الآن فقط/ });
    expect(availableOnlyBtn.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(availableOnlyBtn);

    await waitFor(() => {
      expect(availableOnlyBtn.getAttribute('aria-pressed')).toBe('true');
      expect(screen.getAllByText(/سيارة واحدة/).length).toBeGreaterThanOrEqual(1);
    });
  });
});
