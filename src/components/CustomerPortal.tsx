/**
 * @reference docs/karya-technical-references/08_FRONTEND_ARCHITECTURE.md
 * مرجع القالب التجريبي: مستوحى من شريط شارات الأمان والثقة (Trust Badges Row) والبطاقات الزجاجية
 * المدمجة ضمن الهوية البصرية الرسمية لمنصة Karya.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  MapPin,
  Search,
  CarFront,
  Calendar,
  Clock,
  ShieldCheck,
  ChevronDown,
  Building2,
  CheckCircle2,
  AlertCircle,
  Banknote,
  ArrowLeft,
  Receipt,
} from 'lucide-react';
import {
  supabase,
  SUPABASE_URL,
  isSupabaseConfigured,
  MOROCCAN_CITIES,
  getCityLabelAr,
} from '../lib/supabase';
import { resolveAgencyLogoDisplayUrl } from '../lib/agencyLogo';
import { useKaryaRealtimeSync } from '../lib/useKaryaRealtimeSync';
import { useKaryaScrollReveal } from '../lib/useKaryaScrollReveal';
import {
  HERO_IMAGE_URL,
  resolveCatalogImage,
} from '../data/starterData';
import { AgencyGroupList } from './AgencyGroupList';
import {
  filterCarOffers,
  formatAgenciesCountAr,
  formatCarsCountAr,
  groupCarsByAgency,
  type CarSortMode,
} from '../lib/agencyGrouping';
import {
  computePriceBenchmark,
  fetchPlatformSettings,
  formatDaysAr,
  formatLicenseYearsLabelAr,
  getCachedPlatformSettings,
  getEffectiveCommissionRate,
  type PriceBenchmarkResult,
} from '../lib/bookingPolicy';
import { BookingModal } from './BookingModal';
import { CarOfferCard } from './CarOfferCard';
import { CitySelector } from './CitySelector';
import { FaqSection } from './FaqSection';
import { HowItWorksSection } from './HowItWorksSection';
import { TrustSafetySection } from './TrustSafetySection';
import { PartnerAgenciesSection } from './PartnerAgenciesSection';
import type {
  CarOffer,
  CreatedBooking,
  PlatformSettings,
  RestrictionLevel,
  TransmissionType,
} from '../types/karya';

interface CustomerPortalProps {
  onBookingCreated: (booking: CreatedBooking) => void;
  onGoToAgency: () => void;
  recentBookings?: CreatedBooking[];
  onOpenMyBookings?: () => void;
}

function getTodayLocalDate(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function getDefaultPickupDate(): string {
  const dt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}

function buildCustomerFaqs(
  commissionPercent: number,
  agencyPayoutPercent: number,
  maxDepositAmount: number,
  minLicenseYears: number,
) {
  const depositRangeText =
    maxDepositAmount === 3000
      ? 'من 0 درهم (بدون ضمانة مالية) إلى 3000 درهم كحد أقصى'
      : `من 0 درهم (بدون ضمانة مالية) إلى ${maxDepositAmount} درهم كحد أقصى`;
  const minLicenseLabel = formatLicenseYearsLabelAr(minLicenseYears);

  return [
    {
      q: 'كيف تعمل الضمانة المالية في Karya؟ وهل تتوفر جميع السيارات بدون ضمانة؟',
      a: `لا تتوفر جميع السيارات بدون ضمانة؛ إذ تُحدَّد الضمانة المالية حسب السيارة والوكالة بمرونة ${depositRangeText} دون شيك ضمان. تظهر قيمة الضمانة الخاصة بكل سيارة قبل الحجز، وهي مستقلة تماماً عن عربون تأكيد الحجز وتُسوّى مباشرة مع الوكالة عند الاستلام وتُسترد عند الإرجاع بالحالة المتفق عليها.`,
    },
    {
      q: `ما هو عربون تأكيد الحجز (${commissionPercent}% افتراضياً)، ومتى أدفع المبلغ المتبقي؟`,
      a: `تؤدي ${commissionPercent}% (افتراضياً أو حسب إعداد الوكالة) بالتحويل البنكي عبر Karya مع إرفاق الوصل خلال ساعتين لتأكيد الحجز، وهو جزء من السعر الإجمالي وليس رسماً إضافياً. أما المبلغ المتبقي (${agencyPayoutPercent}% افتراضياً) فتؤديه مباشرة للوكالة عند الاستلام بعد المعاينة وتوقيع العقد، ولا تتسلم Karya هذا المبلغ.`,
    },
    {
      q: 'ماذا لو تعذّر التسليم أو اعتذرت الوكالة عن الحجز؟',
      a: `عند اعتذار الوكالة أو تعذّر توفير السيارة، يمكنك طلب استرجاع عربون تأكيد الحجز (${commissionPercent}% افتراضياً) كاملاً من صفحة «حجوزاتي» عبر حسابك البنكي أو هاتفك، أو اعتماد تحويل محمي لسيارة بديلة من فريق Karya ضمن نفس الشروط السعرية والضمانة المتفق عليها دون زيادة مخفية.`,
    },
    {
      q: 'ما هي شروط الأهلية والعقد الرسمي عند الاستلام؟',
      a: `يشترط إحضار البطاقة الوطنية السارية ورخصة سياقة أقدميتها ${minLicenseLabel} على الأقل، لمدة كراء من 3 إلى 90 يوماً، مع توقيع العقد الرسمي ومحضر الحالة لدى الوكالة. في حال التغيّب عن الموعد أو نقص شروط الرخصة يحق للوكالة رفض التسليم ولا يُسترجع عربون التأكيد.`,
    },
    {
      q: 'كيف أتابع حجزي وأضمن التزام الوكالة بالسعر والضمانة؟',
      a: 'من صفحة «حجوزاتي» برمز الحجز ورقم الهاتف يمكنك متابعة المراحل وتنزيل تذكرة QR وتقييم الوكالة بعد الإرجاع. الوكالة ملزمة بالسعر الإجمالي والضمانة المثبتين عند الحجز، ويمكنك إرسال بلاغ فوري وسري لأي مخالفة أو طلب خارج المنصة.',
    },
  ];
}

export const CustomerPortal: React.FC<CustomerPortalProps> = ({
  onBookingCreated,
  onGoToAgency,
  recentBookings = [],
  onOpenMyBookings,
}) => {
  const [platformSettings, setPlatformSettings] = useState<PlatformSettings>(() =>
    getCachedPlatformSettings(),
  );
  const commissionPercent = Math.round(getEffectiveCommissionRate(platformSettings) * 100);
  const agencyPayoutPercent = 100 - commissionPercent;
  const [selectedCity, setSelectedCity] = useState<string>('Casablanca');
  const [searchPickupDate, setSearchPickupDate] = useState<string>(getDefaultPickupDate);
  const [searchDays, setSearchDays] = useState<number>(3);
  const [searchError, setSearchError] = useState<string | null>(null);
  const pickupDateInputRef = useRef<HTMLInputElement | null>(null);
  const daysSelectRef = useRef<HTMLSelectElement | null>(null);

  const [cars, setCars] = useState<CarOffer[]>([]);
  const [loadingCars, setLoadingCars] = useState(true);
  const [dbConnected, setDbConnected] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [brandFilter, setBrandFilter] = useState<string>('all');
  const [transmissionFilter, setTransmissionFilter] = useState<'all' | TransmissionType>('all');
  const [maxDailyPriceFilter, setMaxDailyPriceFilter] = useState<number | null>(null);
  const [zeroDepositOnly, setZeroDepositOnly] = useState<boolean>(false);
  const [availableNowOnly, setAvailableNowOnly] = useState<boolean>(false);
  const [sortMode, setSortMode] = useState<CarSortMode>('recommended');
  const [viewMode, setViewMode] = useState<'agencies' | 'cars'>('agencies');
  const [selectedCar, setSelectedCar] = useState<CarOffer | null>(null);

  useEffect(() => {
    fetchPlatformSettings().then((settings) => setPlatformSettings(settings));
  }, []);

  useKaryaScrollReveal([selectedCity, viewMode]);

  const loadCars = async (
    cityToLoad: string,
    pickupDateStr: string = searchPickupDate,
    daysCount: number = searchDays,
    silent = false,
  ) => {
    if (!silent) {
      setLoadingCars(true);
    }
    setLoadError(null);

    if (!isSupabaseConfigured) {
      setCars([]);
      setDbConnected(false);
      setLoadError(
        'تعذر الاتصال بقاعدة البيانات حالياً. يرجى التحقق من تهيئة الاتصال وإعادة المحاولة.',
      );
      setLoadingCars(false);
      return;
    }

    try {
      const pickupIso = pickupDateStr
        ? new Date(`${pickupDateStr}T10:00:00`).toISOString()
        : null;

      const rpcRes = await supabase.rpc('get_nearby_cars', {
        p_city: cityToLoad,
        p_lat: null,
        p_lng: null,
        p_radius_km: 80,
        p_pickup_at: pickupIso,
        p_days: daysCount,
      });

      if (rpcRes.error || !Array.isArray(rpcRes.data)) {
        throw new Error(rpcRes.error?.message || 'تعذر التحقق من التوفر');
      }

      const mapped: CarOffer[] = rpcRes.data
        .filter((row: Record<string, unknown>) => row.agency_restriction_level !== 'suspended')
        .map((row: Record<string, unknown>) => {
          const brand = String(row.brand);
          const model = String(row.model);
          const img = resolveCatalogImage(brand, model, String(row.primary_image_url || ''));
          return {
            id: String(row.car_id),
            agency_id: String(row.agency_id),
            agency_name: String(row.agency_name || 'وكالة معتمدة'),
            agency_logo_url: resolveAgencyLogoDisplayUrl(row.agency_logo_url, SUPABASE_URL),
            agency_verified: true,
            agency_trusted_badge: Boolean(row.agency_trusted_badge),
            agency_trust_score:
              row.agency_trust_score != null ? Number(row.agency_trust_score) : undefined,
            agency_boost_priority:
              row.agency_boost_priority != null ? Number(row.agency_boost_priority) : 0,
            agency_restriction_level:
              (row.agency_restriction_level as RestrictionLevel) || 'none',
            agency_additional_terms: row.agency_additional_terms
              ? String(row.agency_additional_terms)
              : null,
            agency_rating: Number(row.agency_rating ?? 5),
            agency_rating_count: Number(row.agency_rating_count ?? 0),
            brand,
            model,
            model_year: row.model_year ? Number(row.model_year) : null,
            fuel_type: (row.fuel_type as CarOffer['fuel_type']) || 'diesel',
            transmission: (row.transmission as CarOffer['transmission']) || 'manual',
            seats: Number(row.seats ?? 5),
            primary_image_url: img,
            gallery_images:
              Array.isArray(row.gallery_images) && row.gallery_images.length > 0
                ? (row.gallery_images as string[])
                : [img],
            daily_price: Number(row.daily_price),
            deposit_amount: Number(row.deposit_amount ?? 0),
            city: String(row.city),
            status: 'available',
            distance_km: row.distance_km != null ? Number(row.distance_km) : null,
            is_booked: Boolean(row.is_booked),
            booked_until: row.booked_until ? String(row.booked_until) : null,
          };
        });

      setCars(mapped);
      setDbConnected(true);
      setLoadError(null);
      setLoadingCars(false);
    } catch {
      setCars([]);
      setDbConnected(false);
      setLoadError(
        'تعذر الاتصال بقاعدة البيانات أو التحقق من السيارات المتاحة حالياً. يرجى المحاولة مرة أخرى.',
      );
      setLoadingCars(false);
    }
  };

  useEffect(() => {
    setBrandFilter('all');
    setTransmissionFilter('all');
    setMaxDailyPriceFilter(null);
    setZeroDepositOnly(false);
    setAvailableNowOnly(false);
  }, [selectedCity]);

  useEffect(() => {
    loadCars(selectedCity, searchPickupDate, searchDays);
  }, [selectedCity, searchPickupDate, searchDays]);

  useKaryaRealtimeSync({
    enabled: isSupabaseConfigured,
    onSync: () => loadCars(selectedCity, searchPickupDate, searchDays, true),
  });

  const scrollToFleetOffers = () => {
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    document.getElementById('fleet-offers')?.scrollIntoView({
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
      block: 'start',
    });
  };

  const scrollToHeroSearch = () => {
    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    document.getElementById('hero-search')?.scrollIntoView({
      behavior: prefersReducedMotion ? 'auto' : 'smooth',
      block: 'center',
    });
  };

  const handleDiscoverClick = (e: React.FormEvent) => {
    e.preventDefault();

    const todayStr = getTodayLocalDate();
    if (!searchPickupDate || searchPickupDate < todayStr) {
      setSearchError('يرجى اختيار تاريخ استلام صالح ابتداءً من اليوم.');
      pickupDateInputRef.current?.focus();
      return;
    }

    if (!Number.isFinite(searchDays) || searchDays < 3) {
      setSearchError('الحد الأدنى لمدة الكراء المعتمدة في المنصة هو 3 أيام.');
      daysSelectRef.current?.focus();
      return;
    }

    setSearchError(null);
    loadCars(selectedCity, searchPickupDate, searchDays);
    scrollToFleetOffers();
  };

  const handleSelectQuickCity = (cityFr: string) => {
    setSearchError(null);
    setSelectedCity(cityFr);
    scrollToFleetOffers();
  };

  const availableBrands = useMemo(() => {
    const counts = new Map<string, number>();
    const displayNames = new Map<string, string>();

    for (const car of cars) {
      const cleanBrand = car.brand?.trim();
      if (!cleanBrand) continue;
      const key = cleanBrand.toLowerCase();
      if (!displayNames.has(key)) displayNames.set(key, cleanBrand);
      counts.set(key, (counts.get(key) || 0) + 1);
    }

    return Array.from(displayNames.entries())
      .map(([key, brand]) => ({
        brand,
        count: counts.get(key) || 0,
      }))
      .filter((item) => item.count > 0)
      .sort((a, b) => b.count - a.count || a.brand.localeCompare(b.brand, 'en'));
  }, [cars]);

  const latestBooking = useMemo(() => {
    if (!recentBookings || recentBookings.length === 0) return null;
    const priorityStatuses = new Set([
      'pending_payment',
      'payment_uploaded',
      'payment_verified',
      'confirmed',
      'ready_for_pickup',
      'car_delivered',
      'rental_in_progress',
    ]);
    return recentBookings.find((b) => priorityStatuses.has(b.status)) || recentBookings[0];
  }, [recentBookings]);

  const filteredCars = useMemo(
    () =>
      filterCarOffers(cars, {
        brandFilter,
        transmissionFilter,
        maxDailyPrice: maxDailyPriceFilter,
        zeroDepositOnly,
        availableNowOnly,
        sortMode,
        settings: platformSettings,
      }),
    [
      cars,
      brandFilter,
      transmissionFilter,
      maxDailyPriceFilter,
      zeroDepositOnly,
      availableNowOnly,
      sortMode,
      platformSettings,
    ],
  );

  const agencyGroups = useMemo(
    () => groupCarsByAgency(filteredCars, sortMode),
    [filteredCars, sortMode],
  );

  const priceBenchmarkMap = useMemo(() => {
    const map = new Map<string, PriceBenchmarkResult>();
    for (const car of cars) {
      map.set(car.id, computePriceBenchmark(car, cars, platformSettings));
    }
    return map;
  }, [cars, platformSettings]);

  const fieldClasses =
    'w-full min-h-[50px] rounded-xl bg-[var(--karya-bg)] border border-[var(--karya-border)] px-3.5 py-2.5 text-sm font-bold text-[var(--karya-text)] karya-hero-transition transition-colors hover:bg-white hover:border-[var(--karya-action)]/45 focus:bg-white focus:border-[var(--karya-action)] focus:outline-none focus:ring-3 focus:ring-[var(--karya-action)]/15';

  return (
    <div dir="rtl" className="bg-[var(--karya-bg)] min-h-screen">
      {/* ===================== SCREEN 1: HERO ===================== */}
      <section
        aria-label="المقدمة والبحث في Karya"
        className="relative w-full overflow-hidden bg-gradient-to-br from-[#173B57] via-[#1B4A6D] to-[#102B40] min-h-[320px] sm:min-h-[370px] lg:min-h-[400px] flex flex-col justify-end pt-7 sm:pt-10 pb-20 sm:pb-24 lg:pb-24"
      >
        <img
          src={HERO_IMAGE_URL}
          alt="سيارة كراء في الطريق الساحلي المغربي"
          width={1600}
          height={900}
          decoding="async"
          fetchPriority="high"
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover object-center"
        />

        {/* Atlantic directional + bottom contrast scrim */}
        <div
          className="absolute inset-0 bg-gradient-to-l from-[#173B57]/95 via-[#173B57]/82 to-[#173B57]/40"
          aria-hidden="true"
        />
        <div
          className="absolute inset-0 bg-gradient-to-t from-[#173B57]/95 via-[#173B57]/45 to-[#173B57]/25"
          aria-hidden="true"
        />
        {/* Subtle static Atlantic & Amber atmospheric touch */}
        <div
          className="absolute inset-0 pointer-events-none karya-hero-glow"
          aria-hidden="true"
        />

        <div className="relative z-10 w-full max-w-6xl mx-auto px-4 sm:px-6">
          <div className="max-w-3xl space-y-3.5 sm:space-y-4">
            {/* Brand signature kicker */}
            <div className="inline-flex flex-wrap items-center gap-2.5 text-xs sm:text-sm font-bold text-slate-100">
              <span
                dir="ltr"
                className="font-['Plus_Jakarta_Sans',sans-serif] text-base sm:text-lg font-bold tracking-[-0.025em] text-white inline-flex items-baseline"
              >
                <span>Karya</span>
                <span className="text-[var(--karya-accent)] font-bold ms-[1.5px]" aria-hidden="true">
                  .
                </span>
              </span>
              <span className="w-px h-3.5 bg-white/30" aria-hidden="true" />
              <span className="text-slate-100/95">منصة كراء السيارات في 12 مدينة مغربية</span>
            </div>

            <div className="space-y-2">
              <h1 className="text-[25px] sm:text-4xl lg:text-[42px] font-extrabold text-white leading-[1.28] [text-wrap:balance]">
                اكري سيارتك من وكالات موثقة،{' '}
                <span className="text-[var(--karya-accent)]">
                  بأسعار واضحة وشروط شفافة.
                </span>
              </h1>

              <p className="text-slate-100/95 text-sm sm:text-base lg:text-[17px] leading-relaxed font-medium max-w-2xl">
                قارن عروض السيارات في مدينتك، وأكّد حجزك بتحويل بنكي لـ{' '}
                <strong className="font-extrabold text-white">{commissionPercent}%</strong> (افتراضياً) كعربون تأكيد عبر المنصة، والـ{' '}
                <strong className="font-extrabold text-white">{agencyPayoutPercent}%</strong> المتبقية مباشرة للوكالة عند الاستلام.
              </p>
            </div>

            {/* Unboxed Inline Trust & Eligibility Strip */}
            <p
              aria-label="الشروط الأساسية للاستفادة من خدمة Karya"
              className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs sm:text-[13px] font-semibold text-slate-100/95 leading-relaxed pt-0.5"
            >
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck
                  className="w-3.5 h-3.5 text-[var(--karya-accent)] shrink-0"
                  aria-hidden="true"
                />
                <span>
                  رخصة السياقة:{' '}
                  <strong className="font-extrabold text-white">
                    {platformSettings.min_license_years === 2
                      ? 'سنتان على الأقل'
                      : `${formatLicenseYearsLabelAr(platformSettings.min_license_years)} على الأقل`}
                  </strong>
                </span>
              </span>
              <span className="text-white/40" aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1.5">
                <Clock
                  className="w-3.5 h-3.5 text-[var(--karya-accent)] shrink-0"
                  aria-hidden="true"
                />
                <span>
                  المدة: <strong className="font-extrabold text-white">3 إلى 90 يوماً</strong>
                </span>
              </span>
              {!platformSettings.allow_check_guarantee && (
                <>
                  <span className="text-white/40" aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1.5">
                    <CheckCircle2
                      className="w-3.5 h-3.5 text-[var(--karya-accent)] shrink-0"
                      aria-hidden="true"
                    />
                    <span>لا يُطلب شيك ضمان</span>
                  </span>
                </>
              )}
              <span className="text-white/40" aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1.5">
                <Banknote
                  className="w-3.5 h-3.5 text-[var(--karya-accent)] shrink-0"
                  aria-hidden="true"
                />
                <span>
                  الضمانة المالية:{' '}
                  <strong className="font-extrabold text-white">
                    {platformSettings.allow_zero_deposit
                      ? `من 0 إلى ${platformSettings.max_deposit_amount} درهم`
                      : `حتى ${platformSettings.max_deposit_amount} درهم`}
                  </strong>
                </span>
              </span>
            </p>
          </div>
        </div>
      </section>

      {/* ===================== OVERLAPPING SEARCH CARD ===================== */}
      <div
        id="hero-search"
        className="relative z-20 max-w-5xl mx-auto px-4 sm:px-6 -mt-12 sm:-mt-16 scroll-mt-20"
      >
        <form
          onSubmit={handleDiscoverClick}
          noValidate
          className="bg-[var(--karya-surface)] rounded-2xl shadow-[0_18px_42px_-12px_rgba(23,59,87,0.22)] border border-[var(--karya-primary)]/15 p-4 sm:p-5 lg:p-6 space-y-3.5"
          aria-label="بحث عن سيارة للإيجار"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-1 border-b border-[var(--karya-border)]/70">
            <h2 className="text-sm sm:text-base font-extrabold text-[var(--karya-primary)] flex items-center gap-2">
              <CarFront className="w-4 h-4 text-[var(--karya-action)] shrink-0" aria-hidden="true" />
              <span>ابدأ البحث عن سيارة</span>
            </h2>
            <span className="text-[11.5px] sm:text-xs font-semibold text-[var(--karya-text-muted)]">
              اختر المدينة وتاريخ الاستلام وعدد الأيام
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-[1.25fr_1fr_0.95fr_auto] gap-3 sm:gap-3.5 items-end">
            <div className="min-w-0">
              <label
                htmlFor="hero-city-select"
                className="block text-xs sm:text-[13px] font-extrabold text-[var(--karya-primary)] mb-1.5"
              >
                المدينة
              </label>
              <div className="group relative">
                <MapPin
                  className="w-4 h-4 text-[var(--karya-action)] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                  aria-hidden="true"
                />
                <select
                  id="hero-city-select"
                  value={selectedCity}
                  onChange={(e) => {
                    setSearchError(null);
                    setSelectedCity(e.target.value);
                  }}
                  className={`${fieldClasses} appearance-none pr-10 pl-8 cursor-pointer`}
                >
                  {MOROCCAN_CITIES.map((city) => (
                    <option key={city.slug} value={city.nameFr}>
                      {city.nameAr} ({city.nameFr})
                    </option>
                  ))}
                </select>
                <ChevronDown
                  className="w-4 h-4 text-[var(--karya-text-muted)] group-focus-within:text-[var(--karya-action)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none karya-hero-transition transition-colors"
                  aria-hidden="true"
                />
              </div>
            </div>

            <div className="min-w-0">
              <label
                htmlFor="hero-pickup-date"
                className="flex items-center justify-between gap-2 text-xs sm:text-[13px] font-extrabold text-[var(--karya-primary)] mb-1.5"
              >
                <span>تاريخ الاستلام</span>
                <span className="text-[11px] font-semibold text-[var(--karya-text-muted)]">
                  ابتداءً من اليوم
                </span>
              </label>
              <div className="group relative">
                <Calendar
                  className="w-4 h-4 text-[var(--karya-action)] group-focus-within:text-[var(--karya-action)] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none karya-hero-transition transition-colors"
                  aria-hidden="true"
                />
                <input
                  ref={pickupDateInputRef}
                  id="hero-pickup-date"
                  type="date"
                  value={searchPickupDate}
                  min={getTodayLocalDate()}
                  aria-invalid={searchError ? true : undefined}
                  aria-describedby={searchError ? 'hero-search-error' : undefined}
                  onChange={(e) => {
                    setSearchError(null);
                    setSearchPickupDate(e.target.value);
                  }}
                  className={`${fieldClasses} font-mono-tabular min-w-0 max-w-full pr-10 pl-3 ${
                    searchError && (!searchPickupDate || searchPickupDate < getTodayLocalDate())
                      ? 'border-[var(--karya-danger)] focus:border-[var(--karya-danger)] focus:ring-[var(--karya-danger)]/15'
                      : ''
                  }`}
                />
              </div>
            </div>

            <div className="min-w-0">
              <label
                htmlFor="hero-days"
                className="flex items-center justify-between gap-2 text-xs sm:text-[13px] font-extrabold text-[var(--karya-primary)] mb-1.5"
              >
                <span>عدد أيام الكراء</span>
                <span className="text-[11px] font-semibold text-[var(--karya-text-muted)]">
                  3 إلى 90 يوماً
                </span>
              </label>
              <div className="group relative">
                <Clock
                  className="w-4 h-4 text-[var(--karya-action)] group-focus-within:text-[var(--karya-action)] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none karya-hero-transition transition-colors"
                  aria-hidden="true"
                />
                <select
                  ref={daysSelectRef}
                  id="hero-days"
                  value={searchDays}
                  onChange={(e) => {
                    setSearchError(null);
                    setSearchDays(Number(e.target.value));
                  }}
                  className={`${fieldClasses} appearance-none pr-10 pl-8 cursor-pointer`}
                >
                  {[3, 4, 5, 7, 10, 14, 21, 30, 45, 60, 90].map((d) => (
                    <option key={d} value={d}>
                      {formatDaysAr(d)}
                    </option>
                  ))}
                </select>
                <ChevronDown
                  className="w-4 h-4 text-[var(--karya-text-muted)] group-focus-within:text-[var(--karya-action)] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none karya-hero-transition transition-colors"
                  aria-hidden="true"
                />
              </div>
            </div>

            <button
              type="submit"
              className="w-full lg:w-auto lg:min-w-[196px] min-h-[52px] rounded-xl bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] active:scale-[0.99] text-white px-7 py-3 font-extrabold text-sm sm:text-base shadow-[0_8px_20px_-6px_rgba(37,106,154,0.45)] hover:shadow-[0_12px_24px_-6px_rgba(37,106,154,0.55)] karya-hero-transition transition-all duration-150 flex items-center justify-center gap-2 whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] focus-visible:ring-offset-2"
            >
              <Search className="w-4 h-4 shrink-0 stroke-[2.25]" aria-hidden="true" />
              <span>ابحث عن سيارة</span>
            </button>
          </div>

          {searchError && (
            <p
              id="hero-search-error"
              role="alert"
              className="flex items-center gap-1.5 text-xs font-bold text-[var(--karya-danger)] bg-[var(--karya-danger-soft)] border border-[var(--karya-danger-border)] rounded-lg px-3 py-2"
            >
              <AlertCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{searchError}</span>
            </p>
          )}

          <div className="pt-2.5 border-t border-[var(--karya-border)]/75 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11.5px] sm:text-xs text-[var(--karya-text-muted)] leading-relaxed">
            <p className="flex items-start sm:items-center gap-1.5">
              <ShieldCheck
                className="w-3.5 h-3.5 text-[var(--karya-action)] shrink-0 mt-0.5 sm:mt-0"
                aria-hidden="true"
              />
              <span>
                الضمانة المالية (
                {platformSettings.allow_zero_deposit
                  ? `من 0 إلى ${platformSettings.max_deposit_amount} درهم`
                  : `حتى ${platformSettings.max_deposit_amount} درهم`}
                ) مستقلة حسب كل سيارة، ودفع العربون بالتحويل البنكي مع إرفاق الوصل خلال ساعتين.
              </span>
            </p>
            <span className="font-bold text-[var(--karya-primary)] whitespace-nowrap shrink-0">
              {commissionPercent}% (افتراضياً) عربون تأكيد · {agencyPayoutPercent}% للوكالة عند الاستلام
            </span>
          </div>
        </form>
      </div>

      {/* ===================== SCREEN 7: CITY SELECTION COMPONENT ===================== */}
      <CitySelector
        selectedCity={selectedCity}
        onSelectCity={handleSelectQuickCity}
      />

      {/* ===================== SCREEN 5: FLEET LISTING ===================== */}
      <section
        id="fleet-offers"
        className="max-w-6xl mx-auto px-4 sm:px-6 pt-4 pb-7 sm:pt-5 sm:pb-10 space-y-3.5 scroll-mt-16 karya-reveal"
      >
        {latestBooking && onOpenMyBookings && (
          <div
            aria-label="متابعة حجزك الأخير"
            className="rounded-2xl border border-[var(--karya-action)]/30 bg-[var(--karya-action-soft)]/55 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
          >
            <div className="flex items-start sm:items-center gap-2.5 min-w-0">
              <Receipt
                className="w-4 h-4 text-[var(--karya-action)] shrink-0 mt-0.5 sm:mt-0"
                aria-hidden="true"
              />
              <div className="min-w-0 space-y-0.5">
                <p className="text-xs sm:text-[13px] font-extrabold text-[var(--karya-primary)] truncate">
                  لديك حجز مسجل: <span className="font-mono-tabular">{latestBooking.booking_code}</span> ·{' '}
                  {latestBooking.car_label}
                </p>
                <p className="text-[11.5px] sm:text-xs font-medium text-[var(--karya-text-muted)]">
                  {latestBooking.status === 'pending_payment'
                    ? 'بانتظار إرفاق وصل التحويل البنكي خلال ساعتين لتفادي إلغاء الطلب تلقائياً.'
                    : `حجزك محفوظ على هذا الجهاز (${getCityLabelAr(latestBooking.city)}) — تابع حالته أو حمّل التذكرة.`}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onOpenMyBookings}
              className="shrink-0 inline-flex items-center justify-center gap-1.5 rounded-xl bg-[var(--karya-primary)] hover:bg-[var(--karya-primary-hover)] text-white px-4 py-2 text-xs font-extrabold transition-colors cursor-pointer"
            >
              <span>
                {latestBooking.status === 'pending_payment'
                  ? 'إرفاق الوصل ومتابعة الحجز'
                  : 'متابعة حجزي'}
              </span>
              <ArrowLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
            </button>
          </div>
        )}

        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <h2 className="text-lg sm:text-2xl font-extrabold text-[var(--karya-primary)]">
                {viewMode === 'agencies'
                  ? `الوكالات المتاحة في ${getCityLabelAr(selectedCity)}`
                  : `السيارات المتاحة في ${getCityLabelAr(selectedCity)}`}
              </h2>
            </div>
          </div>

          {/* Unified View Switcher & Quick Filters Card */}
          <div className="rounded-3xl bg-[var(--karya-surface)] border border-[var(--karya-border)] p-3 sm:p-4 shadow-[0_4px_20px_-10px_rgba(23,59,87,0.08)] space-y-3">
            {/* Top Inner Frame: 2-Card View Switcher */}
            <div
              role="group"
              aria-label="طريقة عرض السيارات"
              className="rounded-2xl border border-[var(--karya-border)]/80 p-2 sm:p-2.5 grid grid-cols-2 gap-2.5 bg-[var(--karya-surface)]"
            >
              <button
                type="button"
                aria-pressed={viewMode === 'agencies'}
                onClick={() => setViewMode('agencies')}
                className={`flex flex-col items-center justify-center text-center gap-1 rounded-xl sm:rounded-2xl border px-3 py-3 sm:py-3.5 min-h-[80px] transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] ${
                  viewMode === 'agencies'
                    ? 'bg-[var(--karya-primary)] border-[var(--karya-primary)] text-white shadow-sm'
                    : 'bg-[var(--karya-bg)] border-[var(--karya-border)] text-[var(--karya-primary)] hover:border-[var(--karya-action)]/45 hover:bg-[var(--karya-action-soft)]/35'
                }`}
              >
                <Building2
                  className={`w-5 h-5 shrink-0 ${
                    viewMode === 'agencies' ? 'text-white' : 'text-[var(--karya-primary)]'
                  }`}
                  aria-hidden="true"
                />
                <span className="text-xs sm:text-sm font-extrabold leading-tight whitespace-nowrap">
                  حسب الوكالات
                </span>
                <span
                  className={`text-[10.5px] sm:text-xs font-medium leading-tight whitespace-nowrap ${
                    viewMode === 'agencies'
                      ? 'text-slate-200'
                      : 'text-[var(--karya-text-muted)]'
                  }`}
                >
                  الطريقة الموصى بها
                </span>
              </button>

              <button
                type="button"
                aria-pressed={viewMode === 'cars'}
                onClick={() => setViewMode('cars')}
                className={`flex flex-col items-center justify-center text-center gap-1 rounded-xl sm:rounded-2xl border px-3 py-3 sm:py-3.5 min-h-[80px] transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] ${
                  viewMode === 'cars'
                    ? 'bg-[var(--karya-primary)] border-[var(--karya-primary)] text-white shadow-sm'
                    : 'bg-[var(--karya-bg)] border-[var(--karya-border)] text-[var(--karya-primary)] hover:border-[var(--karya-action)]/45 hover:bg-[var(--karya-action-soft)]/35'
                }`}
              >
                <CarFront
                  className={`w-5 h-5 shrink-0 ${
                    viewMode === 'cars' ? 'text-white' : 'text-[var(--karya-primary)]'
                  }`}
                  aria-hidden="true"
                />
                <span className="text-xs sm:text-sm font-extrabold leading-tight whitespace-nowrap">
                  كل السيارات
                </span>
                <span
                  className={`text-[10.5px] sm:text-xs font-medium leading-tight whitespace-nowrap ${
                    viewMode === 'cars'
                      ? 'text-slate-200'
                      : 'text-[var(--karya-text-muted)]'
                  }`}
                >
                  عرض مباشر للمقارنة
                </span>
              </button>
            </div>

            {/* Responsive Pill Filter Grid: Transmission + Price Caps + Zero Deposit + Available Only */}
            {!loadingCars && cars.length > 0 && (
              <div className="space-y-2.5">
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
                  <button
                    type="button"
                    aria-pressed={transmissionFilter === 'automatic'}
                    onClick={() =>
                      setTransmissionFilter((prev) =>
                        prev === 'automatic' ? 'all' : 'automatic',
                      )
                    }
                    className={`w-full whitespace-nowrap rounded-full border px-3 py-2.5 min-h-[44px] text-xs sm:text-[13px] font-extrabold text-center inline-flex items-center justify-center transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] ${
                      transmissionFilter === 'automatic'
                        ? 'bg-[var(--karya-primary)] border-[var(--karya-primary)] text-white shadow-xs'
                        : 'bg-[var(--karya-bg)]/85 border-[var(--karya-border)] text-[var(--karya-primary)] hover:border-[var(--karya-action)]/45 hover:bg-[var(--karya-action-soft)]/45'
                    }`}
                  >
                    أوتوماتيك
                  </button>

                  <button
                    type="button"
                    aria-pressed={transmissionFilter === 'manual'}
                    onClick={() =>
                      setTransmissionFilter((prev) =>
                        prev === 'manual' ? 'all' : 'manual',
                      )
                    }
                    className={`w-full whitespace-nowrap rounded-full border px-3 py-2.5 min-h-[44px] text-xs sm:text-[13px] font-extrabold text-center inline-flex items-center justify-center transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] ${
                      transmissionFilter === 'manual'
                        ? 'bg-[var(--karya-primary)] border-[var(--karya-primary)] text-white shadow-xs'
                        : 'bg-[var(--karya-bg)]/85 border-[var(--karya-border)] text-[var(--karya-primary)] hover:border-[var(--karya-action)]/45 hover:bg-[var(--karya-action-soft)]/45'
                    }`}
                  >
                    يدوي
                  </button>

                  {platformSettings.quick_price_filters.map((cap) => {
                    const isSelected = maxDailyPriceFilter === cap;
                    return (
                      <button
                        key={cap}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() =>
                          setMaxDailyPriceFilter((prev) => (prev === cap ? null : cap))
                        }
                        className={`w-full whitespace-nowrap rounded-full border px-3 py-2.5 min-h-[44px] text-xs sm:text-[13px] font-extrabold text-center inline-flex items-center justify-center gap-1 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] ${
                          isSelected
                            ? 'bg-[var(--karya-action)] border-[var(--karya-action)] text-white shadow-xs'
                            : 'bg-[var(--karya-bg)]/85 border-[var(--karya-border)] text-[var(--karya-primary)] hover:border-[var(--karya-action)]/45 hover:bg-[var(--karya-action-soft)]/45'
                        }`}
                      >
                        <span>حتى</span>
                        <span className="tabular-nums">{cap}</span>
                        <span>درهم/يوم</span>
                      </button>
                    );
                  })}

                  {platformSettings.allow_zero_deposit && (
                    <button
                      type="button"
                      aria-pressed={zeroDepositOnly}
                      onClick={() => setZeroDepositOnly((v) => !v)}
                      className={`w-full whitespace-nowrap rounded-full border px-3 py-2.5 min-h-[44px] text-xs sm:text-[13px] font-extrabold text-center inline-flex items-center justify-center gap-1.5 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] ${
                        zeroDepositOnly
                          ? 'bg-[var(--karya-primary)] border-[var(--karya-primary)] text-white shadow-xs'
                          : 'bg-[var(--karya-bg)]/85 border-[var(--karya-border)] text-[var(--karya-primary)] hover:border-[var(--karya-action)]/45 hover:bg-[var(--karya-action-soft)]/45'
                      }`}
                    >
                      <ShieldCheck
                        className={`w-4 h-4 shrink-0 ${
                          zeroDepositOnly
                            ? 'text-[var(--karya-accent)]'
                            : 'text-[var(--karya-action)]'
                        }`}
                        aria-hidden="true"
                      />
                      <span>بدون ضمانة مالية</span>
                    </button>
                  )}

                  <button
                    type="button"
                    aria-pressed={availableNowOnly}
                    onClick={() => setAvailableNowOnly((v) => !v)}
                    className={`w-full whitespace-nowrap rounded-full border px-3 py-2.5 min-h-[44px] text-xs sm:text-[13px] font-extrabold text-center inline-flex items-center justify-center gap-1.5 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] ${
                      availableNowOnly
                        ? 'bg-[var(--karya-primary)] border-[var(--karya-primary)] text-white shadow-xs'
                        : 'bg-[var(--karya-bg)]/85 border-[var(--karya-border)] text-[var(--karya-primary)] hover:border-[var(--karya-action)]/45 hover:bg-[var(--karya-action-soft)]/45'
                    }`}
                  >
                    <CheckCircle2
                      className={`w-4 h-4 shrink-0 ${
                        availableNowOnly
                          ? 'text-[var(--karya-accent)]'
                          : 'text-[var(--karya-action)]'
                      }`}
                      aria-hidden="true"
                    />
                    <span>المتاحة الآن فقط</span>
                  </button>
                </div>

                {/* Brand Filter Strip (when multiple brands are available) */}
                {availableBrands.length > 1 && (
                  <div className="flex items-center gap-2 pt-2.5 border-t border-[var(--karya-border)]/70">
                    <span className="text-xs font-bold text-[var(--karya-text-muted)] shrink-0">
                      الماركة:
                    </span>
                    <div
                      className="flex items-center gap-1.5 overflow-x-auto no-scrollbar"
                      role="group"
                      aria-label="تصفية حسب الماركة"
                    >
                      <button
                        type="button"
                        aria-pressed={brandFilter === 'all'}
                        onClick={() => setBrandFilter('all')}
                        className={`shrink-0 whitespace-nowrap rounded-full border px-3 py-1.5 min-h-[34px] text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] ${
                          brandFilter === 'all'
                            ? 'bg-[var(--karya-action)] border-[var(--karya-action)] text-white shadow-xs'
                            : 'bg-[var(--karya-bg)]/85 border-[var(--karya-border)] text-[var(--karya-text)] hover:border-[var(--karya-action)]/45'
                        }`}
                      >
                        الكل <span className="tabular-nums">({cars.length})</span>
                      </button>

                      {availableBrands.map(({ brand, count }) => {
                        const isSelected = brandFilter.toLowerCase() === brand.toLowerCase();
                        return (
                          <button
                            key={brand}
                            type="button"
                            aria-pressed={isSelected}
                            onClick={() =>
                              setBrandFilter((prev) =>
                                prev.toLowerCase() === brand.toLowerCase() ? 'all' : brand,
                              )
                            }
                            className={`shrink-0 whitespace-nowrap rounded-full border px-3 py-1.5 min-h-[34px] text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] ${
                              isSelected
                                ? 'bg-[var(--karya-action)] border-[var(--karya-action)] text-white shadow-xs'
                                : 'bg-[var(--karya-bg)]/85 border-[var(--karya-border)] text-[var(--karya-text)] hover:border-[var(--karya-action)]/45'
                            }`}
                          >
                            {brand}{' '}
                            <span
                              className={`tabular-nums text-[11px] ${
                                isSelected ? 'text-white/90' : 'text-[var(--karya-text-muted)]'
                              }`}
                            >
                              ({count})
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Balanced Results Summary, Quick Sort & Inline Reset */}
          {!loadingCars && filteredCars.length > 0 && (
            <div className="pt-1 pb-0.5 flex flex-wrap items-center justify-between gap-2.5">
              <p className="text-[13.5px] sm:text-sm font-semibold text-[var(--karya-text-muted)] leading-relaxed">
                تم العثور على{' '}
                <strong className="font-extrabold text-[var(--karya-primary)]">
                  {formatAgenciesCountAr(agencyGroups.length)}
                </strong>{' '}
                توفر{' '}
                <strong className="font-extrabold text-[var(--karya-primary)]">
                  {formatCarsCountAr(filteredCars.length)}
                </strong>{' '}
                للحجز
              </p>

              <div className="flex flex-wrap items-center gap-2.5">
                <div className="flex items-center gap-1.5">
                  <label
                    htmlFor="fleet-sort-select"
                    className="text-xs font-bold text-[var(--karya-text-muted)] whitespace-nowrap"
                  >
                    الترتيب:
                  </label>
                  <select
                    id="fleet-sort-select"
                    value={sortMode}
                    onChange={(e) => setSortMode(e.target.value as CarSortMode)}
                    className="rounded-lg border border-[var(--karya-border)] bg-[var(--karya-surface)] px-2.5 py-1.5 text-xs font-bold text-[var(--karya-primary)] focus:border-[var(--karya-action)] focus:outline-none cursor-pointer"
                  >
                    <option value="recommended">الموصى به (الثقة والتوفر)</option>
                    <option value="price_asc">الأقل سعراً يومياً</option>
                    <option value="deposit_asc">الأقل ضمانة مالية</option>
                  </select>
                </div>

                {(brandFilter !== 'all' ||
                  transmissionFilter !== 'all' ||
                  maxDailyPriceFilter !== null ||
                  zeroDepositOnly ||
                  availableNowOnly ||
                  sortMode !== 'recommended') && (
                  <button
                    type="button"
                    onClick={() => {
                      setBrandFilter('all');
                      setTransmissionFilter('all');
                      setMaxDailyPriceFilter(null);
                      setZeroDepositOnly(false);
                      setAvailableNowOnly(false);
                      setSortMode('recommended');
                    }}
                    className="whitespace-nowrap text-xs font-bold text-[var(--karya-action)] hover:text-[var(--karya-primary)] hover:underline px-1.5 py-1 transition-colors cursor-pointer"
                  >
                    مسح الفلاتر
                  </button>
                )}
              </div>
            </div>
          )}
        </div>

        {loadingCars ? (
          <div className="space-y-4">
            {[1, 2, 3].map((n) => (
              <div
                key={n}
                className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] p-4 sm:p-5 animate-pulse"
                aria-hidden="true"
              >
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-center gap-3 flex-1">
                    <div className="w-10 h-10 rounded-lg bg-slate-200 shrink-0" />
                    <div className="space-y-2 flex-1 max-w-xs">
                      <div className="h-4 bg-slate-200 rounded w-2/3" />
                      <div className="h-3 bg-slate-100 rounded w-1/2" />
                    </div>
                  </div>
                  <div className="h-8 bg-slate-200 rounded-lg w-24 shrink-0" />
                </div>
              </div>
            ))}
          </div>
        ) : loadError ? (
          <div className="bg-[var(--karya-surface)] rounded-xl border border-red-200 p-10 text-center space-y-3">
            <CarFront className="w-10 h-10 text-red-400 mx-auto" aria-hidden="true" />
            <h3 className="font-bold text-lg text-[var(--karya-primary)]">
              تعذر التحقق من التوفر حالياً
            </h3>
            <p className="text-sm text-[var(--karya-text-muted)] max-w-md mx-auto">
              {loadError}
            </p>
            <button
              type="button"
              onClick={() => loadCars(selectedCity, searchPickupDate, searchDays)}
              className="inline-flex items-center gap-1.5 mt-2 px-5 py-2.5 rounded-lg bg-[var(--karya-primary)] text-white text-sm font-bold hover:bg-[var(--karya-primary-hover)] transition-colors"
            >
              إعادة التحقق من التوفر
            </button>
          </div>
        ) : filteredCars.length === 0 ? (
          <div className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] p-12 text-center space-y-3">
            <CarFront className="w-10 h-10 text-slate-300 mx-auto" aria-hidden="true" />
            <h3 className="font-bold text-lg text-[var(--karya-primary)]">
              {cars.length === 0
                ? `لا توجد سيارات متاحة حالياً في ${getCityLabelAr(selectedCity)}`
                : 'لا توجد سيارات مطابقة حالياً'}
            </h3>
            <p className="text-sm text-[var(--karya-text-muted)] max-w-md mx-auto leading-relaxed">
              {cars.length === 0
                ? 'يمكنك اختيار مدينة أخرى أو تعديل تاريخ الاستلام وعدد الأيام للبحث عن سيارات متاحة.'
                : 'جرّب إزالة أحد الفلاتر أو اختيار مدينة أخرى.'}
            </p>
            {cars.length === 0 ? (
              <div className="space-y-4 pt-1">
                <button
                  type="button"
                  onClick={scrollToHeroSearch}
                  className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-lg bg-[var(--karya-action)] text-white text-sm font-bold hover:bg-[var(--karya-action-hover)] transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] focus-visible:ring-offset-2"
                >
                  <Search className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>تعديل البحث واختيار مدينة أخرى</span>
                </button>
                <p className="pt-3 border-t border-[var(--karya-border)]/70 text-xs text-[var(--karya-text-muted)]">
                  هل تمثل وكالة كراء سيارات في {getCityLabelAr(selectedCity)}؟{' '}
                  <a
                    href="/agency"
                    onClick={(e) => {
                      e.preventDefault();
                      onGoToAgency();
                    }}
                    className="font-bold text-[var(--karya-primary)] hover:text-[var(--karya-action)] underline underline-offset-4 transition-colors"
                  >
                    انضم كشريك واعرض أسطولك
                  </a>
                </p>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setBrandFilter('all');
                  setTransmissionFilter('all');
                  setMaxDailyPriceFilter(null);
                  setZeroDepositOnly(false);
                  setAvailableNowOnly(false);
                }}
                className="inline-flex items-center gap-1.5 mt-2 px-5 py-2.5 rounded-lg bg-[var(--karya-primary)] text-white text-sm font-bold hover:bg-[var(--karya-primary-hover)] transition-colors"
              >
                إعادة تعيين الفلاتر
              </button>
            )}
          </div>
        ) : viewMode === 'agencies' ? (
          <AgencyGroupList
            groups={agencyGroups}
            searchDays={searchDays}
            resetKey={`${selectedCity}::${brandFilter}::${transmissionFilter}::${maxDailyPriceFilter ?? 'any'}::${zeroDepositOnly}::${availableNowOnly}::${sortMode}::${searchPickupDate}::${searchDays}`}
            onSelectCar={setSelectedCar}
            priceBenchmarkMap={priceBenchmarkMap}
            settings={platformSettings}
          />
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
            {filteredCars.map((car) => (
              <CarOfferCard
                key={car.id}
                car={car}
                searchDays={searchDays}
                onSelect={setSelectedCar}
                priceBenchmark={priceBenchmarkMap.get(car.id)}
                settings={platformSettings}
              />
            ))}
          </div>
        )}
      </section>

      {/* ===================== HOW IT WORKS SECTION ===================== */}
      <HowItWorksSection
        minLicenseYears={platformSettings.min_license_years}
        maxDepositAmount={platformSettings.max_deposit_amount}
        allowZeroDeposit={platformSettings.allow_zero_deposit}
        commissionPercent={commissionPercent}
        agencyPayoutPercent={agencyPayoutPercent}
        onScrollToOffers={scrollToFleetOffers}
      />

      {/* ===================== TRUST & SAFETY SECTION ===================== */}
      <TrustSafetySection
        minLicenseYears={platformSettings.min_license_years}
        maxDepositAmount={platformSettings.max_deposit_amount}
        allowZeroDeposit={platformSettings.allow_zero_deposit}
        commissionPercent={commissionPercent}
        agencyPayoutPercent={agencyPayoutPercent}
        onScrollToOffers={scrollToFleetOffers}
      />

      {/* ===================== PARTNER AGENCIES SECTION ===================== */}
      <PartnerAgenciesSection
        maxDepositAmount={platformSettings.max_deposit_amount}
        allowZeroDeposit={platformSettings.allow_zero_deposit}
        minLicenseYears={platformSettings.min_license_years}
        commissionPercent={commissionPercent}
        agencyPayoutPercent={agencyPayoutPercent}
        onGoToAgency={onGoToAgency}
        onBackToSearch={scrollToHeroSearch}
      />

      {/* ===================== CUSTOMER CARE FAQ SECTION ===================== */}
      <FaqSection
        id="faq"
        title="الأسئلة الشائعة – الزبائن"
        subtitle="إجابات مركّزة حول العربون، الضمانة المالية، وشروط الحجز والحماية عبر Karya"
        ariaLabel="أسئلة شائعة تهمّ عملاء Karya"
        items={buildCustomerFaqs(
          commissionPercent,
          agencyPayoutPercent,
          platformSettings.max_deposit_amount,
          platformSettings.min_license_years,
        )}
        className="max-w-6xl mx-auto px-4 sm:px-6 py-7 sm:py-10 pb-12 sm:pb-14 border-t border-[var(--karya-border)]/75 scroll-mt-16"
      />

      {selectedCar && (
        <BookingModal
          car={selectedCar}
          initialPickupDate={searchPickupDate}
          initialDays={searchDays}
          settings={platformSettings}
          onClose={() => setSelectedCar(null)}
          onBookingCompleted={(booking) => {
            onBookingCreated(booking);
            setCars((prev) =>
              prev.map((item) =>
                item.id === selectedCar.id ? { ...item, is_booked: true } : item,
              ),
            );
            loadCars(selectedCity, searchPickupDate, searchDays);
          }}
        />
      )}
    </div>
  );
};