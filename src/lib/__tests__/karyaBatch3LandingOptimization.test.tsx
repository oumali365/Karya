// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { filterCarOffers, groupCarsByAgency } from '../agencyGrouping';
import { DEFAULT_PLATFORM_SETTINGS } from '../bookingPolicy';
import { AgencyGroupList } from '../../components/AgencyGroupList';
import { getRouteSeoConfig, syncDocumentSeoMetadata } from '../seoMetadata';
import type { CarOffer } from '../../types/karya';

const ROOT_DIR = path.resolve(__dirname, '../../..');

const BASE_CAR: CarOffer = {
  id: 'car-1',
  agency_id: 'agency-1',
  agency_name: 'وكالة الأطلس',
  agency_rating: 4.8,
  agency_rating_count: 10,
  agency_verified: true,
  agency_trusted_badge: true,
  agency_additional_terms: 'التسليم في المطار برسوم رمزية إضافية عند الطلب',
  brand: 'Dacia',
  model: 'Logan',
  model_year: 2024,
  fuel_type: 'diesel',
  transmission: 'manual',
  seats: 5,
  primary_image_url: '/car-1.jpg',
  gallery_images: [],
  daily_price: 300,
  deposit_amount: 2000,
  city: 'Casablanca',
  status: 'available',
  distance_km: null,
  is_booked: false,
};

describe('Batch 3 — SEO Structured Data, Quick Sort, Agency Terms Hint & Doc Hygiene', () => {
  afterEach(() => {
    cleanup();
    document.head.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('emits AutoRental + FAQPage JSON-LD and dynamic description ONLY on / homepage and removes on private/tracking routes', () => {
    const discoverCfg = getRouteSeoConfig('discover', {
      configuredSiteUrl: 'https://karya.ma',
      runtimeOrigin: 'https://karya.ma',
      vercelEnv: 'production',
      search: '',
    });

    expect(discoverCfg.description).toContain('12 مدينة');
    expect(discoverCfg.structuredDataJsonLd).toBeTruthy();

    syncDocumentSeoMetadata(discoverCfg, document);

    const descMeta = document.head.querySelector('meta[name="description"]');
    const ogDescMeta = document.head.querySelector('meta[property="og:description"]');
    const ldScript = document.head.querySelector('script[data-karya-seo="structured-data"]');

    expect(descMeta?.getAttribute('content')).toBe(discoverCfg.description);
    expect(ogDescMeta?.getAttribute('content')).toBe(discoverCfg.description);
    expect(ldScript?.getAttribute('type')).toBe('application/ld+json');

    const parsed = JSON.parse(ldScript!.textContent || '{}') as {
      '@context'?: string;
      '@graph'?: Array<{ '@type': string; url?: string }>;
    };
    expect(parsed['@context']).toBe('https://schema.org');
    expect(parsed['@graph']?.map((n) => n['@type'])).toEqual(['AutoRental', 'FAQPage']);
    expect(parsed['@graph']?.[0]?.url).toBe('https://karya.ma/');

    // Must remove JSON-LD on ?track= and private routes (/agency, /bookings, /admin)
    for (const cfg of [
      getRouteSeoConfig('discover', { search: '?track=KRY-101' }),
      getRouteSeoConfig('agency'),
      getRouteSeoConfig('bookings'),
      getRouteSeoConfig('admin'),
    ]) {
      expect(cfg.structuredDataJsonLd).toBeNull();
      syncDocumentSeoMetadata(cfg, document);
      expect(document.head.querySelector('script[data-karya-seo="structured-data"]')).toBeNull();
      expect(document.head.querySelector('meta[name="description"]')?.getAttribute('content')).toBe(
        cfg.description,
      );
    }
  });

  it('sorts offers and agency groups accurately by price_asc and deposit_asc while keeping booked cars last', () => {
    const cheapHighDeposit: CarOffer = {
      ...BASE_CAR,
      id: 'car-cheap',
      agency_id: 'a-cheap',
      agency_name: 'وكالة السعر',
      daily_price: 210,
      deposit_amount: 3000,
    };
    const zeroDepositMidPrice: CarOffer = {
      ...BASE_CAR,
      id: 'car-zero',
      agency_id: 'a-zero',
      agency_name: 'وكالة بدون ضمانة',
      daily_price: 280,
      deposit_amount: 0,
    };
    const bookedCheap: CarOffer = {
      ...BASE_CAR,
      id: 'car-booked',
      agency_id: 'a-booked',
      agency_name: 'وكالة محجوزة',
      daily_price: 150,
      deposit_amount: 0,
      is_booked: true,
    };

    const byPrice = filterCarOffers([zeroDepositMidPrice, bookedCheap, cheapHighDeposit], {
      sortMode: 'price_asc',
      settings: DEFAULT_PLATFORM_SETTINGS,
    });
    expect(byPrice.map((c) => c.id)).toEqual(['car-cheap', 'car-zero', 'car-booked']);

    const groupsByPrice = groupCarsByAgency(byPrice, 'price_asc');
    expect(groupsByPrice.map((g) => g.agencyId)).toEqual(['a-cheap', 'a-zero', 'a-booked']);

    const byDeposit = filterCarOffers([cheapHighDeposit, zeroDepositMidPrice, bookedCheap], {
      sortMode: 'deposit_asc',
      settings: DEFAULT_PLATFORM_SETTINGS,
    });
    expect(byDeposit.map((c) => c.id)).toEqual(['car-zero', 'car-cheap', 'car-booked']);

    const groupsByDeposit = groupCarsByAgency(byDeposit, 'deposit_asc');
    expect(groupsByDeposit.map((g) => g.agencyId)).toEqual(['a-zero', 'a-cheap', 'a-booked']);
  });

  it('surfaces agency_additional_terms hint in AgencyGroupList header and expanded fleet panel', () => {
    const groups = groupCarsByAgency([BASE_CAR]);
    expect(groups[0].agencyAdditionalTerms).toBe(BASE_CAR.agency_additional_terms);

    render(
      <AgencyGroupList
        groups={groups}
        searchDays={3}
        resetKey="terms-test"
        onSelectCar={vi.fn()}
      />,
    );

    expect(screen.getByText('شروط إضافية للوكالة')).toBeTruthy();
    expect(screen.getByText(/التسليم في المطار برسوم رمزية إضافية عند الطلب/)).toBeTruthy();

    // Toggling collapsed keeps header badge visible
    fireEvent.click(screen.getByRole('button', { expanded: true }));
    expect(screen.getByText('شروط إضافية للوكالة')).toBeTruthy();
  });

  it('cleans all stale 09_FRONTEND_AND_EXPERIENCE_ARCHITECTURE.md source comments', () => {
    const checkedFiles = [
      'src/components/CustomerPortal.tsx',
      'src/components/CarOfferCard.tsx',
      'src/components/FaqSection.tsx',
      'src/index.css',
    ];

    for (const relPath of checkedFiles) {
      const content = fs.readFileSync(path.join(ROOT_DIR, relPath), 'utf-8');
      expect(content).not.toContain('09_FRONTEND_AND_EXPERIENCE_ARCHITECTURE.md');
      expect(content).toContain('08_FRONTEND_ARCHITECTURE.md');
    }
  });
});
