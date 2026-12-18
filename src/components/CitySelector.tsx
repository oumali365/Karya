import React from 'react';
import { MapPin, Check } from 'lucide-react';
import { MOROCCAN_CITIES } from '../lib/supabase';

interface CityQuickOption {
  cityFr: string;
  cityAr: string;
}

const DELIVERY_CITY_SLUGS = [
  'casablanca',
  'rabat',
  'marrakech',
  'tangier',
  'fes',
  'agadir',
] as const;

const DELIVERY_CITIES: CityQuickOption[] = DELIVERY_CITY_SLUGS.map((slug) => {
  const city = MOROCCAN_CITIES.find((c) => c.slug === slug);
  return {
    cityFr: city?.nameFr ?? slug,
    cityAr: city?.nameAr ?? slug,
  };
});

interface CitySelectorProps {
  selectedCity: string;
  onSelectCity: (cityFr: string) => void;
}

export const CitySelector: React.FC<CitySelectorProps> = ({
  selectedCity,
  onSelectCity,
}) => {
  return (
    <section
      className="max-w-6xl mx-auto px-4 sm:px-6 pt-3.5 sm:pt-4 pb-0 karya-reveal"
      aria-label="التسليم داخل المدينة"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <h2 className="text-xs sm:text-[13px] font-extrabold text-[var(--karya-primary)] flex items-center gap-1.5">
          <MapPin className="w-3.5 h-3.5 text-[var(--karya-action)] shrink-0" aria-hidden="true" />
          <span>التبديل السريع بين المدن الرئيسية</span>
        </h2>
        <span className="text-[11px] font-medium text-[var(--karya-text-muted)]">
          اختر مدينة لتحديث العروض مباشرة
        </span>
      </div>

      <div className="flex md:grid md:grid-cols-6 gap-2 overflow-x-auto no-scrollbar snap-x snap-mandatory pb-1">
        {DELIVERY_CITIES.map((item) => {
          const isSelected = selectedCity.toLowerCase() === item.cityFr.toLowerCase();

          return (
            <button
              key={item.cityFr}
              type="button"
              onClick={() => onSelectCity(item.cityFr)}
              aria-pressed={isSelected}
              className={`snap-start shrink-0 min-w-[118px] md:min-w-0 min-h-[40px] rounded-xl border px-3 py-2 text-xs sm:text-[13px] font-extrabold transition-all duration-150 flex items-center justify-between gap-2 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] ${
                isSelected
                  ? 'bg-[var(--karya-primary)] border-[var(--karya-primary)] text-white shadow-xs'
                  : 'bg-[var(--karya-surface)] border-[var(--karya-border)] text-[var(--karya-primary)] hover:border-[var(--karya-action)]/45 hover:bg-[var(--karya-action-soft)]/35'
              }`}
            >
              <span className="truncate">{item.cityAr}</span>
              {isSelected && (
                <Check className="w-3.5 h-3.5 text-[var(--karya-accent)] shrink-0 stroke-[2.75]" aria-hidden="true" />
              )}
            </button>
          );
        })}
      </div>
    </section>
  );
};
