import type { CarOffer, PlatformSettings, TransmissionType } from '../types/karya';
import {
  computeCarSearchScore,
  DEFAULT_PLATFORM_SETTINGS,
} from './bookingPolicy';

export type CarSortMode = 'recommended' | 'price_asc' | 'deposit_asc';

export interface AgencyGroup {
  groupKey: string;
  agencyId: string;
  agencyName: string;
  agencyLogoUrl?: string | null;
  city: string;
  isVerified: boolean;
  isTrustedBadge: boolean;
  trustScore: number;
  boostPriority: number;
  restrictionLevel: 'none' | 'restricted' | 'suspended';
  ratingAvg: number;
  ratingCount: number;
  cars: CarOffer[];
  totalCount: number;
  availableNowCount: number;
  hasZeroDepositCar: boolean;
  minDailyPrice: number;
  minDepositAmount: number;
  agencyAdditionalTerms?: string | null;
}

export interface CarFilterCriteria {
  brandFilter?: string;
  transmissionFilter?: 'all' | TransmissionType;
  maxDailyPrice?: number | null;
  zeroDepositOnly?: boolean;
  availableNowOnly?: boolean;
  sortMode?: CarSortMode;
  settings?: PlatformSettings;
}

export function formatAgenciesCountAr(count: number): string {
  if (count === 1) return 'وكالة واحدة';
  if (count === 2) return 'وكالتان';
  if (count >= 3 && count <= 10) return `${count} وكالات`;
  return `${count} وكالة`;
}

export function formatCarsCountAr(count: number): string {
  if (count === 1) return 'سيارة واحدة';
  if (count === 2) return 'سيارتان';
  if (count >= 3 && count <= 10) return `${count} سيارات`;
  return `${count} سيارة`;
}

/**
 * Applies active filters (brand, transmission, maxDailyPrice, zeroDepositOnly, availableNowOnly) BEFORE grouping
 * so agency counts reflect strictly matching offers and non-matching agencies are excluded.
 */
export function filterCarOffers(
  cars: CarOffer[],
  {
    brandFilter = 'all',
    transmissionFilter = 'all',
    maxDailyPrice = null,
    zeroDepositOnly = false,
    availableNowOnly = false,
    sortMode = 'recommended',
    settings = DEFAULT_PLATFORM_SETTINGS,
  }: CarFilterCriteria,
): CarOffer[] {
  const cleanBrand = brandFilter.trim().toLowerCase();

  const matched = cars.filter((car) => {
    if (car.agency_restriction_level === 'suspended') return false;
    if (availableNowOnly && car.is_booked) return false;

    const brandOk =
      cleanBrand === 'all' ||
      cleanBrand === '' ||
      car.brand.trim().toLowerCase() === cleanBrand;
    if (!brandOk) return false;

    const transmissionOk =
      transmissionFilter === 'all' || car.transmission === transmissionFilter;
    if (!transmissionOk) return false;

    if (
      typeof maxDailyPrice === 'number' &&
      maxDailyPrice > 0 &&
      car.daily_price > maxDailyPrice
    ) {
      return false;
    }

    if (zeroDepositOnly && Number(car.deposit_amount ?? 0) !== 0) {
      return false;
    }

    return true;
  });

  const avgPrice =
    matched.length > 0
      ? matched.reduce((acc, c) => acc + c.daily_price, 0) / matched.length
      : 0;

  return [...matched].sort((a, b) => {
    const aBooked = a.is_booked ? 1 : 0;
    const bBooked = b.is_booked ? 1 : 0;
    if (aBooked !== bBooked) return aBooked - bBooked;

    if (sortMode === 'price_asc') {
      if (a.daily_price !== b.daily_price) return a.daily_price - b.daily_price;
      return Number(a.deposit_amount ?? 0) - Number(b.deposit_amount ?? 0);
    }

    if (sortMode === 'deposit_asc') {
      const aDep = Number(a.deposit_amount ?? 0);
      const bDep = Number(b.deposit_amount ?? 0);
      if (aDep !== bDep) return aDep - bDep;
      if (a.daily_price !== b.daily_price) return a.daily_price - b.daily_price;
    }

    const scoreA = computeCarSearchScore(a, avgPrice, settings);
    const scoreB = computeCarSearchScore(b, avgPrice, settings);
    if (Math.abs(scoreB - scoreA) > 0.5) return scoreB - scoreA;

    if (a.daily_price !== b.daily_price) return a.daily_price - b.daily_price;
    return `${a.brand} ${a.model}`.localeCompare(`${b.brand} ${b.model}`, 'en');
  });
}

/**
 * Groups already-filtered cars strictly by agency and applies fair, trust-weighted or user-selected sorting.
 */
export function groupCarsByAgency(
  filteredCars: CarOffer[],
  sortMode: CarSortMode = 'recommended',
): AgencyGroup[] {
  const buckets = new Map<string, AgencyGroup>();

  for (const car of filteredCars) {
    const cleanName = car.agency_name.trim() || 'وكالة معتمدة';
    const groupKey = `${car.agency_id}::${cleanName}`;

    const carVerified = car.agency_verified === true;
    const carTrusted = car.agency_trusted_badge === true;
    const carTrustScore = Number(
      car.agency_trust_score ?? (carVerified ? 78 : 55),
    );
    const carBoost = Number(car.agency_boost_priority ?? 0);
    const carRestriction = car.agency_restriction_level ?? 'none';
    const carRatingCount = Number(car.agency_rating_count ?? 0);
    const carRatingAvg = Number(car.agency_rating ?? 0);
    const carDeposit = Number(car.deposit_amount ?? 0);
    const carAdditionalTerms = car.agency_additional_terms?.trim() || null;

    let existing = buckets.get(groupKey);
    if (!existing) {
      existing = {
        groupKey,
        agencyId: car.agency_id,
        agencyName: cleanName,
        agencyLogoUrl: car.agency_logo_url ?? null,
        city: car.city,
        isVerified: carVerified,
        isTrustedBadge: carTrusted,
        trustScore: carTrustScore,
        boostPriority: carBoost,
        restrictionLevel: carRestriction,
        ratingAvg: carRatingCount > 0 && carRatingAvg > 0 ? carRatingAvg : 0,
        ratingCount: carRatingCount > 0 && carRatingAvg > 0 ? carRatingCount : 0,
        cars: [],
        totalCount: 0,
        availableNowCount: 0,
        hasZeroDepositCar: false,
        minDailyPrice: car.daily_price,
        minDepositAmount: carDeposit,
        agencyAdditionalTerms: carAdditionalTerms,
      };
      buckets.set(groupKey, existing);
    }

    existing.cars.push(car);
    existing.totalCount += 1;
    if (!car.is_booked) {
      existing.availableNowCount += 1;
    }
    if (carDeposit === 0) {
      existing.hasZeroDepositCar = true;
    }
    if (car.daily_price < existing.minDailyPrice) {
      existing.minDailyPrice = car.daily_price;
    }
    if (carDeposit < existing.minDepositAmount) {
      existing.minDepositAmount = carDeposit;
    }
    if (!existing.agencyAdditionalTerms && carAdditionalTerms) {
      existing.agencyAdditionalTerms = carAdditionalTerms;
    }
    if (carVerified) {
      existing.isVerified = true;
    }
    if (carTrusted) {
      existing.isTrustedBadge = true;
    }
    if (carTrustScore > existing.trustScore) {
      existing.trustScore = carTrustScore;
    }
    if (carBoost > existing.boostPriority) {
      existing.boostPriority = carBoost;
    }
    if (carRatingCount > existing.ratingCount && carRatingAvg > 0) {
      existing.ratingCount = carRatingCount;
      existing.ratingAvg = carRatingAvg;
    }
  }

  const groups = Array.from(buckets.values());

  for (const group of groups) {
    group.cars.sort((a, b) => {
      const aBooked = a.is_booked ? 1 : 0;
      const bBooked = b.is_booked ? 1 : 0;
      if (aBooked !== bBooked) return aBooked - bBooked;

      const aDep = Number(a.deposit_amount ?? 0);
      const bDep = Number(b.deposit_amount ?? 0);
      if (sortMode === 'deposit_asc') {
        if (aDep !== bDep) return aDep - bDep;
        if (a.daily_price !== b.daily_price) return a.daily_price - b.daily_price;
      } else if (sortMode === 'price_asc') {
        if (a.daily_price !== b.daily_price) return a.daily_price - b.daily_price;
        if (aDep !== bDep) return aDep - bDep;
      } else {
        const aZero = aDep === 0 ? 0 : 1;
        const bZero = bDep === 0 ? 0 : 1;
        if (aZero !== bZero && a.daily_price === b.daily_price) return aZero - bZero;
        if (a.daily_price !== b.daily_price) return a.daily_price - b.daily_price;
      }
      return `${a.brand} ${a.model}`.localeCompare(`${b.brand} ${b.model}`, 'en');
    });
  }

  groups.sort((a, b) => {
    const aHasAvailable = a.availableNowCount > 0 ? 1 : 0;
    const bHasAvailable = b.availableNowCount > 0 ? 1 : 0;
    if (bHasAvailable !== aHasAvailable) return bHasAvailable - aHasAvailable;

    // Penalize restricted agencies below compliant ones
    const aRestricted = a.restrictionLevel === 'restricted' ? 1 : 0;
    const bRestricted = b.restrictionLevel === 'restricted' ? 1 : 0;
    if (aRestricted !== bRestricted) return aRestricted - bRestricted;

    if (sortMode === 'price_asc') {
      if (a.minDailyPrice !== b.minDailyPrice) return a.minDailyPrice - b.minDailyPrice;
      if (a.minDepositAmount !== b.minDepositAmount) return a.minDepositAmount - b.minDepositAmount;
    }

    if (sortMode === 'deposit_asc') {
      if (a.minDepositAmount !== b.minDepositAmount) return a.minDepositAmount - b.minDepositAmount;
      if (a.minDailyPrice !== b.minDailyPrice) return a.minDailyPrice - b.minDailyPrice;
    }

    // Reward trusted/compliant/boosted agencies
    const aComposite =
      a.trustScore +
      (a.isTrustedBadge ? 10 : 0) +
      a.boostPriority +
      (a.hasZeroDepositCar ? 3 : 0);
    const bComposite =
      b.trustScore +
      (b.isTrustedBadge ? 10 : 0) +
      b.boostPriority +
      (b.hasZeroDepositCar ? 3 : 0);
    if (Math.abs(bComposite - aComposite) >= 5) return bComposite - aComposite;

    if (b.availableNowCount !== a.availableNowCount) {
      return b.availableNowCount - a.availableNowCount;
    }

    const aHasRealRating = a.ratingCount > 0 && a.ratingAvg > 0 ? 1 : 0;
    const bHasRealRating = b.ratingCount > 0 && b.ratingAvg > 0 ? 1 : 0;
    if (bHasRealRating !== aHasRealRating) return bHasRealRating - aHasRealRating;

    if (aHasRealRating && bHasRealRating) {
      if (b.ratingAvg !== a.ratingAvg) return b.ratingAvg - a.ratingAvg;
      if (b.ratingCount !== a.ratingCount) return b.ratingCount - a.ratingCount;
    }

    if (a.minDailyPrice !== b.minDailyPrice) {
      return a.minDailyPrice - b.minDailyPrice;
    }

    return a.agencyName.localeCompare(b.agencyName, 'ar');
  });

  return groups;
}
