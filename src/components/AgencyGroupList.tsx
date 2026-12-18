import React, { useEffect, useId, useState } from 'react';
import {
  Award,
  BadgeCheck,
  ChevronDown,
  MapPin,
  ShieldCheck,
  Star,
  FileText,
} from 'lucide-react';
import { AgencyLogoBadge } from './AgencyLogoBadge';
import { getCityLabelAr } from '../lib/supabase';
import {
  formatCarsCountAr,
  type AgencyGroup,
} from '../lib/agencyGrouping';
import {
  DEFAULT_PLATFORM_SETTINGS,
  type PriceBenchmarkResult,
} from '../lib/bookingPolicy';
import { CarOfferCard } from './CarOfferCard';
import type { CarOffer, PlatformSettings } from '../types/karya';

interface AgencyGroupListProps {
  groups: AgencyGroup[];
  searchDays: number;
  resetKey: string;
  onSelectCar: (car: CarOffer) => void;
  priceBenchmarkMap?: Map<string, PriceBenchmarkResult>;
  settings?: PlatformSettings;
}

export const AgencyGroupList: React.FC<AgencyGroupListProps> = ({
  groups,
  searchDays,
  resetKey,
  onSelectCar,
  priceBenchmarkMap,
  settings = DEFAULT_PLATFORM_SETTINGS,
}) => {
  const baseId = useId();
  const [openKeys, setOpenKeys] = useState<Set<string>>(() =>
    groups.length > 0 ? new Set([groups[0].groupKey]) : new Set(),
  );

  // Open the first agency by default when search/filter context changes
  useEffect(() => {
    if (groups.length > 0) {
      setOpenKeys(new Set([groups[0].groupKey]));
    } else {
      setOpenKeys(new Set());
    }
  }, [resetKey, groups.length > 0 ? groups[0]?.groupKey : '']);

  const toggleGroup = (groupKey: string) => {
    setOpenKeys((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) {
        next.delete(groupKey);
      } else {
        next.add(groupKey);
      }
      return next;
    });
  };

  return (
    <div className="space-y-3.5 sm:space-y-4">
      {groups.map((group, idx) => {
        const isOpen = openKeys.has(group.groupKey);
        const buttonId = `${baseId}-agency-btn-${idx}`;
        const panelId = `${baseId}-agency-panel-${idx}`;
        const hasMixedOrFullBooked = group.availableNowCount < group.totalCount;

        return (
          <section
            key={group.groupKey}
            aria-labelledby={buttonId}
            className={`bg-[var(--karya-surface)] rounded-2xl border transition-all duration-150 overflow-hidden ${
              isOpen
                ? 'border-[var(--karya-action)]/40 shadow-[0_8px_24px_-12px_rgba(23,59,87,0.14)]'
                : 'border-[var(--karya-border)] shadow-[0_2px_10px_-6px_rgba(23,59,87,0.08)] hover:border-slate-300'
            }`}
          >
            {/* Compact, Calm Agency Header */}
            <button
              id={buttonId}
              type="button"
              aria-expanded={isOpen}
              aria-controls={panelId}
              onClick={() => toggleGroup(group.groupKey)}
              className={`w-full flex items-center justify-between gap-3.5 text-right px-4 py-4 sm:px-5 sm:py-4 min-h-[68px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--karya-action)] ${
                isOpen
                  ? 'bg-[var(--karya-action-soft)]/35 hover:bg-[var(--karya-action-soft)]/50'
                  : 'bg-white hover:bg-[var(--karya-surface-muted)]'
              }`}
            >
              <div className="flex items-center gap-3 sm:gap-3.5 min-w-0">
                <AgencyLogoBadge
                  logoUrl={group.agencyLogoUrl}
                  agencyName={group.agencyName}
                  size="md"
                  isActive={isOpen}
                />

                <div className="min-w-0 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <h3 className="text-[15px] sm:text-base font-extrabold text-[var(--karya-primary)] leading-snug truncate">
                      {group.agencyName}
                    </h3>

                    {group.isTrustedBadge ? (
                      <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 border border-amber-200 text-amber-800 px-2 py-0.5 text-[11px] font-bold shrink-0">
                        <Award className="w-3.5 h-3.5 text-amber-600 shrink-0" aria-hidden="true" />
                        <span>التزام وتأكيد موثوق</span>
                      </span>
                    ) : group.isVerified ? (
                      <span className="inline-flex items-center gap-1 rounded-md bg-[var(--karya-action-soft)]/80 border border-[var(--karya-action)]/20 text-[var(--karya-primary)] px-2 py-0.5 text-[11px] font-bold shrink-0">
                        <BadgeCheck
                          className="w-3.5 h-3.5 text-[var(--karya-action)] shrink-0"
                          aria-hidden="true"
                        />
                        <span>وكالة موثقة</span>
                      </span>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--karya-text-muted)]">
                    <span className="inline-flex items-center gap-1">
                      <MapPin className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>{getCityLabelAr(group.city)}</span>
                    </span>

                    {group.ratingCount > 0 && group.ratingAvg > 0 && (
                      <span className="inline-flex items-center gap-1 font-bold text-[var(--karya-primary)]">
                        <Star
                          className="w-3.5 h-3.5 fill-[#D49A42] text-[#D49A42] shrink-0"
                          aria-hidden="true"
                        />
                        <span className="tabular-nums">
                          {group.ratingAvg.toFixed(1)}
                        </span>
                        <span className="font-normal text-[var(--karya-text-muted)]">
                          ({group.ratingCount})
                        </span>
                      </span>
                    )}

                    {group.hasZeroDepositCar && settings.allow_zero_deposit && (
                      <span className="inline-flex items-center gap-1 text-xs font-bold text-[var(--karya-action)]">
                        <ShieldCheck className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                        <span>توفر خيار بدون ضمانة مالية</span>
                      </span>
                    )}

                    {hasMixedOrFullBooked && (
                      <span className="text-xs font-medium text-[var(--karya-text-muted)]">
                        {group.availableNowCount > 0
                          ? `· ${group.availableNowCount} متاحة الآن`
                          : '· محجوزة في هذا التاريخ'}
                      </span>
                    )}

                    {group.agencyAdditionalTerms && (
                      <span className="inline-flex items-center gap-1 text-xs font-medium text-[var(--karya-primary)]">
                        <FileText className="w-3.5 h-3.5 text-[var(--karya-action)] shrink-0" aria-hidden="true" />
                        <span>شروط إضافية للوكالة</span>
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <span className="rounded-lg bg-[var(--karya-bg)] border border-[var(--karya-border)] px-2.5 py-1 text-[11px] sm:text-xs font-extrabold text-[var(--karya-primary)] whitespace-nowrap">
                  {formatCarsCountAr(group.totalCount)}
                </span>

                <span
                  className={`w-7 h-7 rounded-md flex items-center justify-center transition-colors ${
                    isOpen
                      ? 'text-[var(--karya-primary)]'
                      : 'text-[var(--karya-text-muted)]'
                  }`}
                  aria-hidden="true"
                >
                  <ChevronDown
                    className={`w-4 h-4 transition-transform duration-200 ${
                      isOpen ? 'rotate-180' : ''
                    }`}
                  />
                </span>
              </div>
            </button>

            {/* Collapsible Cars Grid */}
            <div
              id={panelId}
              role="region"
              aria-labelledby={buttonId}
              className={`grid transition-[grid-template-rows,opacity] duration-250 ease-out ${
                isOpen ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
              }`}
            >
              <div className="overflow-hidden">
                <div className="p-3.5 sm:p-5 border-t border-[var(--karya-border)]/80 bg-[var(--karya-surface-muted)]/70 space-y-3.5">
                  {group.agencyAdditionalTerms && (
                    <p className="flex items-start gap-2 rounded-xl border border-[var(--karya-border)] bg-[var(--karya-surface)] px-3.5 py-2.5 text-xs text-[var(--karya-text)] leading-relaxed">
                      <FileText className="w-4 h-4 text-[var(--karya-action)] shrink-0 mt-0.5" aria-hidden="true" />
                      <span>
                        <strong className="font-extrabold text-[var(--karya-primary)]">شروط إضافية للوكالة: </strong>
                        {group.agencyAdditionalTerms}
                      </span>
                    </p>
                  )}
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
                    {group.cars.map((car) => (
                      <CarOfferCard
                        key={car.id}
                        car={car}
                        searchDays={searchDays}
                        onSelect={onSelectCar}
                        priceBenchmark={priceBenchmarkMap?.get(car.id)}
                        settings={settings}
                      />
                    ))}
                  </div>
                </div>
              </div>
            </div>
          </section>
        );
      })}
    </div>
  );
};

