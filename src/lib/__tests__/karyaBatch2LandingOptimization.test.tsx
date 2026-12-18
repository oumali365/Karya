// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { CitySelector } from '../../components/CitySelector';
import { AgencyGroupList } from '../../components/AgencyGroupList';
import { TrustSafetySection } from '../../components/TrustSafetySection';
import { PartnerAgenciesSection } from '../../components/PartnerAgenciesSection';
import { HowItWorksSection } from '../../components/HowItWorksSection';
import { CustomerPortal } from '../../components/CustomerPortal';
import type { AgencyGroup } from '../agencyGrouping';
import type { CarOffer } from '../../types/karya';

const MOCK_CAR: CarOffer = {
  id: 'car-1',
  agency_id: 'agency-1',
  agency_name: 'وكالة الشمال',
  agency_rating: 4.9,
  agency_rating_count: 10,
  agency_verified: true,
  agency_trusted_badge: true,
  brand: 'Dacia',
  model: 'Stepway',
  model_year: 2024,
  fuel_type: 'diesel',
  transmission: 'automatic',
  seats: 5,
  primary_image_url: '/car.jpg',
  gallery_images: [],
  daily_price: 290,
  deposit_amount: 0,
  city: 'Tangier',
  status: 'available',
  distance_km: null,
};

describe('Batch 2 — Structural Deduplication & Partner Empowerment', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders slim CitySelector strip without repetitive subtitle', () => {
    const onSelectCity = vi.fn();
    render(<CitySelector selectedCity="Casablanca" onSelectCity={onSelectCity} />);

    expect(screen.queryByText('استلام في المدينة')).toBeNull();
    const tangierBtn = screen.getByRole('button', { name: 'طنجة' });
    fireEvent.click(tangierBtn);
    expect(onSelectCity).toHaveBeenCalledWith('Tangier');
  });

  it('unifies verified + trusted badges in AgencyGroupList into single التزام وتأكيد موثوق badge', () => {
    const trustedGroup: AgencyGroup = {
      groupKey: 'g-1',
      agencyId: 'agency-1',
      agencyName: 'وكالة الشمال',
      city: 'Tangier',
      isVerified: true,
      isTrustedBadge: true,
      trustScore: 95,
      boostPriority: 0,
      restrictionLevel: 'none',
      ratingAvg: 4.9,
      ratingCount: 10,
      cars: [MOCK_CAR],
      totalCount: 1,
      availableNowCount: 1,
      hasZeroDepositCar: true,
      minDailyPrice: 290,
      minDepositAmount: 0,
    };

    const verifiedOnlyGroup: AgencyGroup = {
      ...trustedGroup,
      groupKey: 'g-2',
      agencyId: 'agency-2',
      agencyName: 'وكالة الجنوب',
      isTrustedBadge: false,
      isVerified: true,
    };

    const { container } = render(
      <AgencyGroupList
        groups={[trustedGroup, verifiedOnlyGroup]}
        searchDays={3}
        resetKey="batch2-test"
        onSelectCar={vi.fn()}
      />,
    );

    const headerButtons = container.querySelectorAll('button[aria-expanded]');
    expect(headerButtons).toHaveLength(2);
    expect(headerButtons[0].textContent).toContain('التزام وتأكيد موثوق');
    expect(headerButtons[0].textContent).not.toContain('وكالة موثقة');
    expect(headerButtons[1].textContent).toContain('وكالة موثقة');
    expect(headerButtons[1].textContent).not.toContain('التزام وتأكيد موثوق');
    expect(screen.queryByText('موثوقية عالية')).toBeNull();
  });

  it('removes redundant summary table from TrustSafetySection and highlights protected reassignment & QR handover', () => {
    const onScrollToOffers = vi.fn();
    render(
      <TrustSafetySection
        minLicenseYears={2}
        maxDepositAmount={3000}
        allowZeroDeposit={true}
        commissionPercent={10}
        agencyPayoutPercent={90}
        onScrollToOffers={onScrollToOffers}
      />,
    );

    expect(screen.queryByText('ثوابت الحماية في المنصة')).toBeNull();
    expect(screen.getByText(/البديل المحمي أو استرجاع العربون/)).toBeTruthy();
    expect(screen.getByText(/دون زيادة مخفية في السعر أو الضمانة/)).toBeTruthy();
    expect(screen.getByText(/تذكرة QR للتحقق الآمن عند التسليم/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /اختيار سيارة بشروط واضحة/ }));
    expect(onScrollToOffers).toHaveBeenCalledTimes(1);
  });

  it('renders empowering B2B PartnerAgenciesSection and inline HowItWorks callout without عمولة wording', () => {
    const onGoToAgency = vi.fn();
    const { container } = render(
      <>
        <HowItWorksSection
          minLicenseYears={2}
          maxDepositAmount={3000}
          allowZeroDeposit={true}
          commissionPercent={10}
          agencyPayoutPercent={90}
          onScrollToOffers={vi.fn()}
        />
        <PartnerAgenciesSection
          maxDepositAmount={3000}
          allowZeroDeposit={true}
          minLicenseYears={2}
          commissionPercent={10}
          agencyPayoutPercent={90}
          onGoToAgency={onGoToAgency}
        />
      </>,
    );

    expect(container.textContent).not.toContain('عمولة');
    expect(screen.getByText(/اعتماد بديل محمي بنفس الشروط المتفق عليها/)).toBeTruthy();
    expect(screen.getByText(/تحصيل فوري لمستحقاتك/)).toBeTruthy();
    expect(screen.getByText(/تذكرة QR · محاضر رقمية/)).toBeTruthy();

    fireEvent.click(screen.getByRole('link', { name: /انضم كشريك الآن/ }));
    expect(onGoToAgency).toHaveBeenCalledTimes(1);
  });

  it('slims CustomerPortal FAQs to 5 focused items covering protected reassignment and flexible deposits', () => {
    render(<CustomerPortal onBookingCreated={vi.fn()} onGoToAgency={vi.fn()} />);

    const faqSection = document.getElementById('faq');
    expect(faqSection).toBeTruthy();
    const questionButtons = faqSection!.querySelectorAll('button[aria-expanded]');
    expect(questionButtons).toHaveLength(5);
    expect(faqSection!.textContent).toContain('تحويل محمي لسيارة بديلة');
  });
});
