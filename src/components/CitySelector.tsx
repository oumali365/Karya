import React from 'react';
import { MapPin, Check } from 'lucide-react';
import { MOROCCAN_CITIES } from '../lib/supabase';

interface CityCardOption {
  cityFr: string;
  cityAr: string;
  subtitle: string;
}

const DELIVERY_CITY_SLUGS = [
  'casablanca',
  'rabat',
  'marrakech',
  'tangier',
  'fes',
  'agadir',
] as const;

const DELIVERY_CITIES: CityCardOption[] = DELIVERY_CITY_SLUGS.map((slug) => {
  const city = MOROCCAN_CITIES.find((c) => c.slug === slug);
  return {
    cityFr: city?.nameFr ?? slug,
    cityAr: city?.nameAr ?? slug,
    subtitle: 'استلام في المدينة',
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
      className="max-w-6xl mx-auto px-4 sm:px-6 pt-5 sm:pt-7 pb-1 karya-reveal"
      aria-label="التسليم داخل المدينة"
    >
      <div className="flex items-center justify-between gap-2 mb-2.5">
        <h2 className="text-sm sm:text-base font-extrabold text-[var(--karya-primary)]">
          التسليم داخل المدينة
        </h2>
        <span className="text-xs font-medium text-[var(--karya-text-muted)]">
          اختر مدينة الاستلام لتحديث العروض
        </span>
      </div>

      <div className="flex md:grid md:grid-cols-3 xl:grid-cols-6 gap-2.5 overflow-x-auto no-scrollbar snap-x snap-mandatory pb-1.5">
        {DELIVERY_CITIES.map((item) => {
          const isSelected = selectedCity.toLowerCase() === item.cityFr.toLowerCase();

          return (
            <button
              key={item.cityFr}
              type="button"
              onClick={() => onSelectCity(item.cityFr)}
              aria-pressed={isSelected}
              className={`snap-start shrink-0 min-w-[196px] md:min-w-0 min-h-[56px] text-right rounded-xl border px-3 xl:px-2.5 py-2.5 transition-all duration-200 flex items-center gap-2.5 karya-card-lift focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] ${
                isSelected
                  ? 'bg-[var(--karya-action-soft)] border-[var(--karya-action)] shadow-xs ring-1 ring-[var(--karya-action)]/20'
                  : 'bg-[var(--karya-surface)] border-[var(--karya-border)] hover:border-[var(--karya-action)]/45'
              }`}
            >
              <span
                className={`w-8 h-8 xl:w-7 xl:h-7 rounded-lg flex items-center justify-center shrink-0 transition-colors ${
                  isSelected
                    ? 'bg-[var(--karya-primary)] text-white'
                    : 'bg-[var(--karya-bg)] text-[var(--karya-text-muted)]'
                }`}
                aria-hidden="true"
              >
                <MapPin className="w-4 h-4 xl:w-3.5 xl:h-3.5" />
              </span>

              <div className="flex-1 min-w-0">
                <div className="flex items-center justify-between gap-1.5">
                  <span
                    className={`text-[13px] font-extrabold leading-tight whitespace-nowrap truncate ${
                      isSelected ? 'text-[var(--karya-primary)]' : 'text-[var(--karya-text)]'
                    }`}
                  >
                    {item.cityAr}
                  </span>
                  {isSelected && (
                    <span
                      className="w-4 h-4 rounded bg-[var(--karya-action)] text-white flex items-center justify-center shrink-0"
                      aria-hidden="true"
                    >
                      <Check className="w-2.5 h-2.5 stroke-[3]" />
                    </span>
                  )}
                </div>
                <div className="text-[11px] font-medium text-[var(--karya-text-muted)] leading-snug whitespace-nowrap mt-0.5">
                  {item.subtitle}
                </div>
              </div>
            </button>
          );
        })}
      </div>
    </section>
  );
};
