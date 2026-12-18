import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Building2,
  CarFront,
  CalendarCheck2,
  Settings,
  LogOut,
  Plus,
  Navigation,
  Loader2,
  CheckCircle2,
  Eye,
  EyeOff,
  Home,
  Pencil,
  Trash2,
  Check,
  X,
  Phone,
  Lock,
  ShieldCheck,
  AlertTriangle,
  KeyRound,
  Clock,
  Ban,
  RefreshCw,
  Menu,
  Bell,
  Calendar,
  MapPin,
  TrendingUp,
  ChevronRight,
  Search,
  Award,
  Lightbulb,
  ClipboardCheck,
  Star,
  ImagePlus,
  QrCode,
  Gauge,
  Fuel,
  FileCheck2,
  FileText,
} from 'lucide-react';
import {
  supabase,
  isSupabaseConfigured,
  MOROCCAN_CITIES,
  formatDH,
  getCityLabelAr,
} from '../lib/supabase';
import { useKaryaRealtimeSync } from '../lib/useKaryaRealtimeSync';
import {
  AGENCY_DEPOSIT_TIP_PRIMARY,
  AGENCY_DEPOSIT_TIP_SECONDARY,
  AGENCY_DEPOSIT_TIPS,
  canAgencyViewCustomerPii,
  computeAgencyTrustScore,
  computePriceBenchmark,
  fetchPlatformSettings,
  formatLicenseYearsLabelAr,
  getBookingStatusLabelAr,
  getCachedPlatformSettings,
  getDepositTierInfo,
  getEffectiveCommissionRate,
  sanitizeAgencyBookingPii,
  validateDepositAmount,
} from '../lib/bookingPolicy';
import {
  AGENCY_LOGO_ACCEPT_ATTR,
  AGENCY_LOGO_BUCKET,
  AGENCY_LOGO_MAX_BYTES,
  getAgencyLogoExtensionForMime,
} from '../lib/agencyLogo';
import { compressImageFile } from '../lib/imageCompression';
import {
  mapCatalogRow,
  resolveCatalogImage,
} from '../data/starterData';
import { FaqSection } from './FaqSection';
import { CarImage } from './CarImage';
import { AgencyLogoBadge } from './AgencyLogoBadge';
import { MoroccanContractModal } from './MoroccanContractModal';
import { useModalAccessibility } from '../lib/useModalAccessibility';
import {
  HANDOVER_INSPECTION_ITEMS,
  calculateHandoverMileage,
  compareHandoverFuel,
  formatFuelLevelAr,
} from '../lib/handoverProtocol';
import type {
  AgencyBookingRecord,
  AgencyProfile,
  AgencyVoucherVerificationResult,
  CarOffer,
  CatalogCar,
  FuelType,
  HandoverChecklistSnapshot,
  PlatformSettings,
  TransmissionType,
} from '../types/karya';

interface AgencyPortalProps {
  onGoToCustomer: () => void;
}

// Strict in-memory fallback token only (never written to localStorage/sessionStorage)
let inMemoryAgencyToken: string | null = null;

class AgencyApiError extends Error {
  status: number | null;
  suspended: boolean;
  transient: boolean;
  correlationId?: string;

  constructor(
    message: string,
    options: {
      status: number | null;
      suspended?: boolean;
      transient?: boolean;
      correlationId?: string;
    },
  ) {
    super(message);
    this.name = 'AgencyApiError';
    this.status = options.status;
    this.suspended = Boolean(options.suspended);
    this.transient = Boolean(options.transient);
    this.correlationId = options.correlationId;
  }
}

async function agencyFetchJson<T = Record<string, any>>(
  url: string,
  init: RequestInit = {},
): Promise<T> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'XMLHttpRequest',
    ...(init.headers as Record<string, string> | undefined),
  };
  if (inMemoryAgencyToken) {
    headers.Authorization = `Bearer ${inMemoryAgencyToken}`;
  }
  if (init.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      credentials: 'include',
      headers,
    });
  } catch {
    throw new AgencyApiError(
      'تعذر الاتصال بالخادم حالياً. يرجى التحقق من اتصال الشبكة والمحاولة مرة أخرى.',
      { status: null, transient: true },
    );
  }

  const payload = (await res.json().catch(() => ({}))) as T & {
    error?: string;
    suspended?: boolean;
    transient?: boolean;
    correlationId?: string;
  };
  if (!res.ok) {
    const fallbackMsg =
      res.status >= 500
        ? 'تعذر إتمام الطلب مؤقتاً بسبب خطأ في الخادم. يرجى المحاولة مرة أخرى.'
        : `تعذر إتمام الطلب (${res.status})`;
    throw new AgencyApiError(payload?.error || fallbackMsg, {
      status: res.status,
      suspended: Boolean(payload?.suspended) || res.status === 403,
      transient:
        Boolean(payload?.transient) ||
        res.status >= 500 ||
        res.status === 429 ||
        res.status === 408,
      correlationId: payload?.correlationId,
    });
  }
  return payload;
}

export const AgencyPortal: React.FC<AgencyPortalProps> = ({ onGoToCustomer }) => {
  const [agency, setAgency] = useState<AgencyProfile | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState(false);
  const [retryingConnection, setRetryingConnection] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [logoutNotice, setLogoutNotice] = useState<string | null>(null);
  const [initialConnectionError, setInitialConnectionError] = useState<string | null>(null);
  const [dataRefreshError, setDataRefreshError] = useState<string | null>(null);
  const [view, setView] = useState<'dashboard' | 'cars' | 'bookings' | 'profile'>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const mobileMenuAsideRef = useRef<HTMLElement | null>(null);
  const mobileMenuCloseRef = useRef<HTMLButtonElement | null>(null);
  const logoutInFlightRef = useRef(false);
  const authEpochRef = useRef(0);
  const dataRequestSeqRef = useRef(0);
  const agencyRef = useRef<AgencyProfile | null>(null);

  const updateAgencyState = (next: AgencyProfile | null) => {
    agencyRef.current = next;
    setAgency(next);
  };

  const [cars, setCars] = useState<CarOffer[]>([]);
  const [marketPool, setMarketPool] = useState<CarOffer[]>([]);
  const [bookings, setBookings] = useState<AgencyBookingRecord[]>([]);
  const [catalog, setCatalog] = useState<CatalogCar[]>([]);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [platformSettings, setPlatformSettings] = useState<PlatformSettings>(() =>
    getCachedPlatformSettings(),
  );
  const [fleetReminderAckAt, setFleetReminderAckAt] = useState<number | null>(null);

  useEffect(() => {
    if (!agency?.id) {
      setFleetReminderAckAt(null);
      return;
    }
    try {
      const raw = window.localStorage.getItem(`karya_agency_fleet_check_${agency.id}`);
      const parsed = raw ? Number(raw) : NaN;
      setFleetReminderAckAt(Number.isFinite(parsed) && parsed > 0 ? parsed : null);
    } catch {
      setFleetReminderAckAt(null);
    }
  }, [agency?.id]);

  const loadMarketPool = async () => {
    if (!isSupabaseConfigured) {
      setMarketPool([]);
      return;
    }
    try {
      const { data, error } = await supabase.rpc('get_nearby_cars', {
        p_city: null,
        p_lat: null,
        p_lng: null,
        p_radius_km: 80,
        p_pickup_at: null,
        p_days: 3,
      });
      if (!error && Array.isArray(data)) {
        const mapped = data.map((row: Record<string, any>) => ({
          id: String(row.car_id || row.id),
          agency_id: String(row.agency_id),
          agency_name: String(row.agency_name || ''),
          agency_rating: Number(row.agency_rating ?? 5),
          agency_rating_count: Number(row.agency_rating_count ?? 0),
          brand: String(row.brand || ''),
          model: String(row.model || ''),
          model_year: row.model_year ? Number(row.model_year) : null,
          fuel_type: (row.fuel_type as FuelType) || 'diesel',
          transmission: (row.transmission as TransmissionType) || 'manual',
          seats: Number(row.seats ?? 5),
          primary_image_url: '',
          gallery_images: [],
          daily_price: Number(row.daily_price || 0),
          deposit_amount: Number(row.deposit_amount ?? 0),
          city: String(row.city || ''),
          status: 'available' as const,
          distance_km: null,
        }));
        setMarketPool(mapped);
      } else {
        setMarketPool([]);
      }
    } catch {
      setMarketPool([]);
    }
  };

  const loadCatalog = async () => {
    if (!isSupabaseConfigured) {
      setCatalog([]);
      setCatalogError('تعذر تحميل الكتالوج المركزي لأن الاتصال بقاعدة البيانات غير مهيأ.');
      return;
    }
    setCatalogError(null);
    try {
      const { data, error } = await supabase
        .from('car_catalog')
        .select(
          'id, brand, model, category, seats, default_fuel, default_transmission, image_url, created_at',
        )
        .order('brand', { ascending: true })
        .order('model', { ascending: true });

      if (!error && Array.isArray(data)) {
        setCatalog(data.map((row) => mapCatalogRow(row as Record<string, any>)));
        setCatalogError(null);
        return;
      }
      setCatalog([]);
      setCatalogError('تعذر تحميل موديلات الكتالوج المركزي حالياً. يرجى المحاولة مرة أخرى.');
    } catch {
      setCatalog([]);
      setCatalogError('تعذر الاتصال بخادم الكتالوج المركزي حالياً. يرجى المحاولة مرة أخرى.');
    }
  };

  const mapServerCars = (rawCars: Record<string, any>[], agencyName: string): CarOffer[] =>
    rawCars.map((row) => {
      const brand = String(row.brand || 'سيارة');
      const model = String(row.model || '');
      const img = resolveCatalogImage(brand, model, row.primary_image_url);
      return {
        id: String(row.id),
        agency_id: String(row.agency_id),
        catalog_id: row.catalog_id ? String(row.catalog_id) : null,
        agency_name: agencyName,
        agency_rating: 5,
        agency_rating_count: 0,
        brand,
        model,
        model_year: row.model_year ? Number(row.model_year) : null,
        color: row.color ? String(row.color) : null,
        fuel_type: (row.fuel_type as FuelType) || 'diesel',
        transmission: (row.transmission as TransmissionType) || 'manual',
        seats: Number(row.seats ?? 5),
        primary_image_url: img,
        gallery_images: [img],
        daily_price: Number(row.daily_price),
        deposit_amount: Number(row.deposit_amount ?? 0),
        city: String(row.city),
        status: row.status === 'unavailable' ? 'unavailable' : 'available',
        distance_km: null,
      };
    });

  const mapServerBookings = (
    rawBookings: Record<string, any>[],
    agencyProfile: AgencyProfile,
  ): AgencyBookingRecord[] => {
    const fallbackCommRate = getEffectiveCommissionRate(
      platformSettings,
      agencyProfile.commission_override,
    );
    return rawBookings.map((row) => {
      const totalAmt = Number(row.total_amount);
      const fallbackCommission = Number((totalAmt * fallbackCommRate).toFixed(2));
      const record: AgencyBookingRecord = {
        id: String(row.id),
        booking_code: String(row.booking_code || row.id.slice(0, 8)),
        agency_id: row.agency_id ? String(row.agency_id) : agencyProfile.id,
        agency_car_id: row.agency_car_id ? String(row.agency_car_id) : null,
        customer_name: String(row.customer_name || ''),
        customer_cin: String(row.customer_cin || ''),
        customer_phone: String(row.customer_phone || ''),
        customer_license_number: row.customer_license_number ?? null,
        customer_license_issue_date: row.customer_license_issue_date ?? null,
        pickup_location: row.pickup_location ?? null,
        days: Number(row.days),
        daily_price: Number(row.daily_price),
        deposit_amount: Number(row.deposit_amount ?? 0),
        min_license_years_required: Number(row.min_license_years_required ?? 2),
        total_amount: totalAmt,
        commission_amount: Number(row.commission_amount ?? fallbackCommission),
        agency_payout_amount: Number(
          row.agency_payout_amount ?? Number((totalAmt - fallbackCommission).toFixed(2)),
        ),
        delivery_at: String(row.delivery_at),
        status: row.status,
        selected_bank_code: row.selected_bank_code,
        receipt_url: row.receipt_url,
        created_at: String(row.created_at),
        car_brand: row.car_brand,
        car_model: row.car_model,
        car_image: row.car_image,
        car_city: row.car_city,
        agency_ack_status: row.agency_ack_status || 'pending',
        agency_ack_at: row.agency_ack_at ?? null,
        agency_ack_note: row.agency_ack_note ?? null,
        reassigned_at: row.reassigned_at ?? null,
        dispute_flag: row.dispute_flag ?? null,
        rejected_reason: row.rejected_reason ?? null,
        delivery_checklist: row.delivery_checklist ?? null,
        return_checklist: row.return_checklist ?? null,
      };
      return sanitizeAgencyBookingPii(record, agencyProfile.id);
    });
  };

  const clearLocalAgencySession = (notice: string | null = null) => {
    authEpochRef.current += 1;
    inMemoryAgencyToken = null;
    updateAgencyState(null);
    setCars([]);
    setBookings([]);
    setView('dashboard');
    setMobileMenuOpen(false);
    setDataRefreshError(null);
    setInitialConnectionError(null);
    setLogoutNotice(notice);
  };

  const fetchAgencyData = async (silent = false) => {
    const requestEpoch = authEpochRef.current;
    const reqSeq = ++dataRequestSeqRef.current;
    if (silent) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }

    try {
      const data = await agencyFetchJson<{
        ok: boolean;
        agency: AgencyProfile;
        cars: Record<string, any>[];
        bookings: Record<string, any>[];
      }>('/api/agency/data', { method: 'GET' });

      if (
        requestEpoch !== authEpochRef.current ||
        logoutInFlightRef.current ||
        reqSeq !== dataRequestSeqRef.current
      ) {
        return;
      }

      if (data.agency) {
        setInitialConnectionError(null);
        setDataRefreshError(null);
        updateAgencyState(data.agency);
        setCars(mapServerCars(data.cars || [], data.agency.name));
        setBookings(mapServerBookings(data.bookings || [], data.agency));
      } else {
        clearLocalAgencySession(null);
      }
    } catch (err) {
      if (
        requestEpoch !== authEpochRef.current ||
        logoutInFlightRef.current ||
        reqSeq !== dataRequestSeqRef.current
      ) {
        return;
      }

      if (err instanceof AgencyApiError && err.status === 401) {
        clearLocalAgencySession(null);
        return;
      }

      if (err instanceof AgencyApiError && (err.status === 403 || err.suspended)) {
        clearLocalAgencySession(
          err.message || 'حساب الوكالة موقوف حالياً ولا يمكن استخدام هذه الجلسة.',
        );
        return;
      }

      const transientMsg =
        err instanceof Error && err.message
          ? err.message
          : 'تعذر تحديث بيانات الوكالة مؤقتاً. يرجى المحاولة مرة أخرى.';

      if (agencyRef.current) {
        setDataRefreshError(transientMsg);
      } else {
        setInitialConnectionError(transientMsg);
      }
    } finally {
      if (reqSeq === dataRequestSeqRef.current) {
        setLoading(false);
        setRefreshing(false);
      }
    }
  };

  const checkSession = async () => {
    const requestEpoch = authEpochRef.current;
    const reqSeq = ++dataRequestSeqRef.current;
    setRetryingConnection(true);
    try {
      const res = await agencyFetchJson<{
        authenticated?: boolean;
        agency?: AgencyProfile | null;
        suspended?: boolean;
        error?: string;
      }>('/api/agency/session', { method: 'GET' });

      if (
        requestEpoch !== authEpochRef.current ||
        logoutInFlightRef.current ||
        reqSeq !== dataRequestSeqRef.current
      ) {
        return;
      }

      if (typeof res.authenticated !== 'boolean') {
        throw new AgencyApiError(
          'تعذر التحقق من استجابة الخادم مؤقتاً. يرجى المحاولة مرة أخرى.',
          { status: 503, transient: true },
        );
      }

      setInitialConnectionError(null);
      if (res.authenticated && res.agency) {
        updateAgencyState(res.agency);
        await fetchAgencyData(true);
      } else {
        inMemoryAgencyToken = null;
        updateAgencyState(null);
        setCars([]);
        setBookings([]);
        setDataRefreshError(null);
      }
    } catch (err) {
      if (
        requestEpoch !== authEpochRef.current ||
        logoutInFlightRef.current ||
        reqSeq !== dataRequestSeqRef.current
      ) {
        return;
      }

      if (err instanceof AgencyApiError && err.status === 401) {
        clearLocalAgencySession(null);
        return;
      }

      if (err instanceof AgencyApiError && (err.status === 403 || err.suspended)) {
        clearLocalAgencySession(
          err.message || 'حساب الوكالة موقوف حالياً ولا يمكن استخدام هذه الجلسة.',
        );
        return;
      }

      const msg =
        err instanceof Error && err.message
          ? err.message
          : 'تعذر الاتصال بالخادم للتحقق من الجلسة حالياً. يرجى المحاولة مرة أخرى.';
      setInitialConnectionError(msg);
    } finally {
      if (reqSeq === dataRequestSeqRef.current) {
        setLoading(false);
      }
      setRetryingConnection(false);
    }
  };

  useEffect(() => {
    void loadCatalog();
    void loadMarketPool();
    void fetchPlatformSettings().then((s) => setPlatformSettings(s));
    void checkSession();
  }, []);

  useEffect(() => {
    if (agency) {
      void fetchAgencyData(true);
    }
  }, [view]);

  useKaryaRealtimeSync({
    enabled: Boolean(agency),
    onSync: () => fetchAgencyData(true),
  });

  const handleAuthSuccess = async (profile: AgencyProfile, sessionToken?: string) => {
    authEpochRef.current += 1;
    setLogoutNotice(null);
    setInitialConnectionError(null);
    setDataRefreshError(null);
    if (sessionToken) {
      inMemoryAgencyToken = sessionToken;
    }
    updateAgencyState(profile);
    await Promise.all([loadCatalog(), fetchAgencyData(true)]);
  };

  const handleLogout = async () => {
    if (logoutInFlightRef.current) return;
    logoutInFlightRef.current = true;
    authEpochRef.current += 1;
    setLoggingOut(true);
    setLogoutNotice(null);

    const tokenToRevoke = inMemoryAgencyToken;
    const headers: Record<string, string> = {
      'X-Requested-With': 'XMLHttpRequest',
    };
    if (tokenToRevoke) {
      headers.Authorization = `Bearer ${tokenToRevoke}`;
    }

    let serverRevokedConfirmed = false;
    let failureNotice: string | null = null;

    try {
      const res = await fetch('/api/agency/logout', {
        method: 'POST',
        credentials: 'include',
        headers,
      });
      const payload = (await res.json().catch(() => null)) as
        | { ok?: boolean; error?: string }
        | null;

      if (res.ok && payload?.ok === true) {
        serverRevokedConfirmed = true;
      } else {
        const serverDetail =
          typeof payload?.error === 'string' && payload.error.trim()
            ? ` (${payload.error.trim()})`
            : '';
        failureNotice =
          `تم تسجيل الخروج محلياً ومسح بيانات الجلسة من هذا المتصفح، ولكن لم يتم تأكيد إبطال الجلسة على الخادم${serverDetail}.`;
      }
    } catch {
      failureNotice =
        'تم تسجيل الخروج محلياً ومسح بيانات الجلسة من هذا المتصفح، ولكن تعذر تأكيد إبطال الجلسة على الخادم بسبب فشل الاتصال بالشبكة.';
    } finally {
      inMemoryAgencyToken = null;
      updateAgencyState(null);
      setCars([]);
      setBookings([]);
      setView('dashboard');
      setMobileMenuOpen(false);
      setDataRefreshError(null);
      setInitialConnectionError(null);
      setLogoutNotice(serverRevokedConfirmed ? null : failureNotice);
      logoutInFlightRef.current = false;
      setLoggingOut(false);
    }
  };

  useModalAccessibility({
    isOpen: Boolean(agency && mobileMenuOpen),
    onClose: () => setMobileMenuOpen(false),
    containerRef: mobileMenuAsideRef,
    initialFocusRef: mobileMenuCloseRef,
  });

  if (loading) {
    return (
      <div className="min-h-[65vh] flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-[var(--karya-primary)]" />
      </div>
    );
  }

  if (!agency && initialConnectionError) {
    return (
      <div className="max-w-lg mx-auto px-4 py-12" dir="rtl">
        <div
          role="alert"
          className="bg-[var(--karya-surface)] rounded-xl border border-amber-300 shadow-xs p-6 text-center space-y-4"
        >
          <div className="w-12 h-12 rounded-xl bg-amber-50 text-amber-700 flex items-center justify-center mx-auto">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <div className="space-y-1.5">
            <h2 className="text-lg font-extrabold text-[var(--karya-primary)]">
              تعذر الاتصال بالخادم مؤقتاً
            </h2>
            <p className="text-xs sm:text-sm text-[var(--karya-text-muted)] leading-relaxed">
              {initialConnectionError}
            </p>
          </div>
          <div className="flex flex-col sm:flex-row items-center justify-center gap-2.5 pt-2">
            <button
              type="button"
              disabled={retryingConnection}
              onClick={() => void checkSession()}
              className="w-full sm:w-auto min-h-[44px] px-5 py-2.5 rounded-xl bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] disabled:opacity-65 text-white text-sm font-bold flex items-center justify-center gap-2 transition-colors"
            >
              <RefreshCw className={`w-4 h-4 ${retryingConnection ? 'animate-spin' : ''}`} />
              <span>{retryingConnection ? 'جاري إعادة المحاولة...' : 'إعادة المحاولة'}</span>
            </button>
            <button
              type="button"
              onClick={onGoToCustomer}
              className="w-full sm:w-auto min-h-[44px] px-4 py-2.5 rounded-xl border border-[var(--karya-border)] text-xs font-bold text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)] transition-colors"
            >
              العودة لواجهة العملاء
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!agency) {
    return (
      <AgencyPhoneAuthView
        onAuthenticated={handleAuthSuccess}
        onGoToCustomer={onGoToCustomer}
        logoutNotice={logoutNotice}
      />
    );
  }

  const isSameDay = (iso: string) => {
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return false;
    const now = new Date();
    return (
      dt.getFullYear() === now.getFullYear() &&
      dt.getMonth() === now.getMonth() &&
      dt.getDate() === now.getDate()
    );
  };

  const preAlertBookings = bookings.filter((b) => b.status === 'payment_uploaded');
  const verifiedBookings = bookings.filter((b) =>
    ['payment_verified', 'confirmed', 'ready_for_pickup'].includes(b.status),
  );
  const actionRequiredBookings = bookings.filter((b) =>
    [
      'payment_uploaded',
      'payment_verified',
      'confirmed',
      'ready_for_pickup',
      'car_delivered',
      'rental_in_progress',
    ].includes(b.status),
  );
  const todayConfirmedCount = bookings.filter(
    (b) =>
      [
        'payment_verified',
        'confirmed',
        'ready_for_pickup',
        'car_delivered',
        'rental_in_progress',
        'returned',
        'completed',
      ].includes(b.status) &&
      (isSameDay(b.delivery_at) || isSameDay(b.created_at)),
  ).length;
  const availableCarsCount = cars.filter((c) => c.status === 'available').length;
  const FLEET_REMINDER_INTERVAL_MS = 48 * 60 * 60 * 1000;
  const showFleetFreshnessReminder =
    availableCarsCount > 0 &&
    (!fleetReminderAckAt || Date.now() - fleetReminderAckAt >= FLEET_REMINDER_INTERVAL_MS);

  const handleAcknowledgeFleetFreshness = () => {
    const now = Date.now();
    setFleetReminderAckAt(now);
    try {
      window.localStorage.setItem(`karya_agency_fleet_check_${agency.id}`, String(now));
    } catch {
      // Ignore storage errors
    }
  };
  const totalPayoutExpected = bookings
    .filter((b) =>
      [
        'payment_verified',
        'confirmed',
        'ready_for_pickup',
        'car_delivered',
        'rental_in_progress',
        'returned',
        'completed',
      ].includes(b.status),
    )
    .reduce((sum, b) => sum + b.agency_payout_amount, 0);

  const computedTrustScore =
    agency.trust_score ??
    computeAgencyTrustScore({
      isVerified: agency.verification_status === 'verified',
      ratingAvg: agency.rating_avg || 0,
      ratingCount: agency.rating_count || 0,
      completedBookingsCount: agency.completed_bookings_count || 0,
      cancelledByAgencyCount: agency.cancelled_by_agency_count || 0,
      strikeCount: agency.strike_count || 0,
      warningCount: agency.warning_count || 0,
      restrictionLevel: agency.restriction_level,
      zeroDepositCarsCount: cars.filter((c) => Number(c.deposit_amount ?? 0) === 0).length,
    });

  const selectView = (nextView: 'dashboard' | 'cars' | 'bookings' | 'profile') => {
    setView(nextView);
    setMobileMenuOpen(false);
  };

  const navContent = (
    <>
      <div className="flex items-center gap-3 pb-3.5 border-b border-[var(--karya-border)]">
        <AgencyLogoBadge
          logoUrl={agency.logo_url}
          agencyName={agency.name}
          size="md"
          isActive
        />
        <div className="min-w-0 flex-1">
          <p className="text-[11px] text-[var(--karya-text-muted)]">بوابة الوكالات</p>
          <p className="font-extrabold text-[var(--karya-primary)] truncate">{agency.name}</p>
        </div>
      </div>

      <nav className="space-y-1">
        <button
          type="button"
          onClick={() => selectView('dashboard')}
          className={`w-full text-right px-3.5 min-h-[44px] py-2.5 rounded-xl text-sm font-bold flex items-center gap-2.5 transition-colors ${
            view === 'dashboard'
              ? 'bg-[var(--karya-primary)] text-white'
              : 'text-[var(--karya-text-muted)] hover:bg-[var(--karya-surface-muted)] hover:text-[var(--karya-primary)]'
          }`}
        >
          <Home className="w-4 h-4" />
          <span>الرئيسية</span>
        </button>

        <button
          type="button"
          onClick={() => selectView('cars')}
          className={`w-full text-right px-3.5 min-h-[44px] py-2.5 rounded-xl text-sm font-bold flex items-center gap-2.5 transition-colors ${
            view === 'cars'
              ? 'bg-[var(--karya-primary)] text-white'
              : 'text-[var(--karya-text-muted)] hover:bg-[var(--karya-surface-muted)] hover:text-[var(--karya-primary)]'
          }`}
        >
          <CarFront className="w-4 h-4" />
          <span>أسطول السيارات ({cars.length})</span>
        </button>

        <button
          type="button"
          onClick={() => selectView('bookings')}
          className={`w-full text-right px-3.5 min-h-[44px] py-2.5 rounded-xl text-sm font-bold flex items-center justify-between gap-2 transition-colors ${
            view === 'bookings'
              ? 'bg-[var(--karya-primary)] text-white'
              : 'text-[var(--karya-text-muted)] hover:bg-[var(--karya-surface-muted)] hover:text-[var(--karya-primary)]'
          }`}
        >
          <span className="flex items-center gap-2.5">
            <CalendarCheck2 className="w-4 h-4" />
            <span>الحجوزات ({bookings.length})</span>
          </span>
          {preAlertBookings.length > 0 && (
            <span
              className={`text-[11px] font-extrabold px-2 py-0.5 rounded-md ${
                view === 'bookings'
                  ? 'bg-[var(--karya-accent)] text-white'
                  : 'bg-amber-100 text-amber-900'
              }`}
            >
              {preAlertBookings.length} جديد
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => selectView('profile')}
          className={`w-full text-right px-3.5 min-h-[44px] py-2.5 rounded-xl text-sm font-bold flex items-center gap-2.5 transition-colors ${
            view === 'profile'
              ? 'bg-[var(--karya-primary)] text-white'
              : 'text-[var(--karya-text-muted)] hover:bg-[var(--karya-surface-muted)] hover:text-[var(--karya-primary)]'
          }`}
        >
          <Settings className="w-4 h-4" />
          <span>معلومات الوكالة</span>
        </button>
      </nav>

      <div className="pt-3 border-t border-[var(--karya-border)] space-y-1">
        <button
          type="button"
          disabled={loggingOut}
          onClick={handleLogout}
          className="w-full text-right px-3.5 min-h-[44px] py-2.5 text-sm font-bold text-red-600 hover:bg-red-50 disabled:opacity-60 rounded-xl flex items-center gap-2 transition-colors"
        >
          {loggingOut ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : (
            <LogOut className="w-4 h-4" />
          )}
          <span>{loggingOut ? 'جاري تسجيل الخروج...' : 'تسجيل الخروج'}</span>
        </button>
      </div>
    </>
  );

  const unreadNotificationsCount = preAlertBookings.length + verifiedBookings.length;

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-5 sm:py-8 space-y-6" dir="rtl">
      <header className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] shadow-xs px-4 py-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            aria-label="فتح قائمة الوكالة"
            aria-expanded={mobileMenuOpen}
            aria-controls="agency-nav-drawer"
            className="min-h-[44px] min-w-[44px] rounded-lg bg-[var(--karya-primary)] text-white flex items-center justify-center shrink-0 hover:bg-[var(--karya-primary-hover)] transition-colors"
          >
            <Menu className="w-5 h-5" />
          </button>
          <div className="min-w-0">
            <div className="text-[11px] font-semibold text-[var(--karya-text-muted)]">
              {view === 'dashboard' && 'بوابة الوكالات · الرئيسية'}
              {view === 'cars' && `أسطول السيارات (${cars.length})`}
              {view === 'bookings' && `الطلبات والحجوزات (${bookings.length})`}
              {view === 'profile' && 'إعدادات الوكالة'}
            </div>
            <div className="text-base font-extrabold text-[var(--karya-primary)] truncate">{agency.name}</div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={refreshing}
            onClick={() => fetchAgencyData(true)}
            aria-label="تحديث البيانات"
            className="min-h-[44px] min-w-[44px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-bg)] hover:bg-[var(--karya-surface-muted)] text-[var(--karya-primary)] flex items-center justify-center transition-colors"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
          </button>

          <button
            type="button"
            onClick={() => selectView('bookings')}
            aria-label="تنبيهات الحجوزات"
            className="relative min-h-[44px] min-w-[44px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-bg)] hover:bg-[var(--karya-surface-muted)] text-[var(--karya-primary)] flex items-center justify-center transition-colors"
          >
            <Bell className="w-4 h-4" />
            {unreadNotificationsCount > 0 && (
              <span className="absolute -top-1.5 -left-1.5 min-w-[20px] h-5 px-1 rounded-full bg-[var(--karya-action)] text-white text-[10px] font-bold flex items-center justify-center font-mono-tabular shadow-xs">
                {unreadNotificationsCount}
              </span>
            )}
          </button>
        </div>
      </header>

      {mobileMenuOpen && (
        <div
          id="agency-nav-drawer"
          className="fixed inset-0 z-50 bg-[#173B57]/55 backdrop-blur-xs flex"
          onClick={() => setMobileMenuOpen(false)}
          dir="rtl"
          role="dialog"
          aria-modal="true"
          aria-labelledby="agency-menu-title"
        >
          <aside
            ref={mobileMenuAsideRef}
            className="w-76 max-w-[85vw] h-full bg-[var(--karya-surface)] shadow-xl p-5 flex flex-col gap-5 overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <span id="agency-menu-title" className="text-xs font-bold text-[var(--karya-text-muted)]">
                قائمة إدارة الوكالة
              </span>
              <button
                ref={mobileMenuCloseRef}
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="إغلاق القائمة"
                className="min-h-[40px] min-w-[40px] rounded-lg flex items-center justify-center text-[var(--karya-text-muted)] hover:bg-[var(--karya-surface-muted)] hover:text-[var(--karya-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)]"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {navContent}
          </aside>
        </div>
      )}

      {/* Main Content */}
      <main className="min-w-0 space-y-6">
        {dataRefreshError && (
          <div
            role="alert"
            aria-live="polite"
            className="rounded-2xl bg-amber-50 border border-amber-300 px-4 py-3 text-xs sm:text-sm text-amber-950 flex flex-wrap items-center justify-between gap-3"
          >
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
              <span className="leading-relaxed">
                تعذر تحديث البيانات مؤقتاً ({dataRefreshError}). يتم عرض آخر بيانات محمّلة.
              </span>
            </div>
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void fetchAgencyData(true)}
              className="min-h-[38px] px-3.5 py-1.5 rounded-lg bg-amber-100 hover:bg-amber-200 disabled:opacity-60 text-amber-950 text-xs font-bold inline-flex items-center gap-1.5 transition-colors shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>إعادة المحاولة</span>
            </button>
          </div>
        )}

        {agency.verification_status === 'pending' && (
          <div className="rounded-2xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs sm:text-sm text-amber-900">
            حساب وكالتك قيد المراجعة والتوثيق من طرف مدير المنصة. يمكنك إضافة سياراتك الاقتصادية من الكتالوج وتعديل أسعارها الآن، وستظهر للعملاء فور التوثيق.
          </div>
        )}

        {agency.verification_status === 'suspended' && (
          <div className="rounded-2xl bg-red-50 border border-red-200 px-4 py-3 text-xs sm:text-sm text-red-800">
            تم إيقاف ظهور سيارات هذه الوكالة مؤقتاً من طرف الإدارة. تواصل مع إدارة المنصة لمزيد من التفاصيل.
          </div>
        )}

        {(agency.warning_count ?? 0) > 0 && (
          <div className="rounded-2xl bg-red-50 border border-red-200 px-4 py-3 text-xs sm:text-sm text-red-900 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0" />
            <span>
              تنبيه التزام: لديك <strong>{agency.warning_count}</strong> إنذار/تنبيه مسجل على حساب الوكالة{' '}
              {agency.restriction_level === 'restricted'
                ? '— تم تقييد ظهور الوكالة مؤقتاً في نتائج البحث.'
                : '— الالتزام بشروط المنصة ومنع التعامل خارج Karya يحمي ترتيب وكالتك.'}
            </span>
          </div>
        )}

        {(agency.strike_count ?? 0) > 0 && (
          <div className="rounded-2xl bg-amber-50 border border-amber-200 px-4 py-3 text-xs sm:text-sm text-amber-900 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
            <span>
              مؤشر الالتزام: سُجّل على وكالتك <strong>{agency.strike_count}</strong> حالة عدم توفر/تحويل طلب. الالتزام بالحجوزات المؤكدة يحمي حسابك من الإيقاف المؤقت.
            </span>
          </div>
        )}

        {showFleetFreshnessReminder && (view === 'dashboard' || view === 'cars') && (
          <div className="rounded-xl bg-[var(--karya-action-soft)]/70 border border-[var(--karya-action)]/25 px-4 py-3 text-xs sm:text-sm text-[var(--karya-primary)] flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <Lightbulb className="w-4 h-4 text-[var(--karya-action)] shrink-0" aria-hidden="true" />
              <span className="leading-relaxed font-semibold">
                تذكير دوري: تأكد من تعطيل أي سيارة مؤجرة خارجياً لتفادي الرفض وحماية مؤشر الثقة لديك ({computedTrustScore}/100).
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {view !== 'cars' && (
                <button
                  type="button"
                  onClick={() => selectView('cars')}
                  className="min-h-[36px] rounded-lg border border-[var(--karya-action)]/35 bg-white hover:bg-[var(--karya-surface-muted)] text-[var(--karya-primary)] px-3 py-1.5 text-xs font-bold transition-colors"
                >
                  مراجعة الأسطول
                </button>
              )}
              <button
                type="button"
                onClick={handleAcknowledgeFleetFreshness}
                className="min-h-[36px] rounded-lg bg-[var(--karya-primary)] hover:bg-[var(--karya-primary-hover)] text-white px-3 py-1.5 text-xs font-bold transition-colors"
              >
                أسطولي محدّث اليوم
              </button>
            </div>
          </div>
        )}

        {view === 'dashboard' && (
          <div className="space-y-5">
            {/* Welcoming Hero Section */}
            <section className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] shadow-xs p-5 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-2xl sm:text-3xl font-extrabold text-[var(--karya-primary)]">
                    مرحباً، {agency.name}
                  </h1>
                  {agency.is_trusted_badge && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 text-xs font-extrabold text-emerald-800">
                      <Award className="w-3.5 h-3.5 text-emerald-700" />
                      <span>وكالة موثوقة</span>
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-3 text-xs sm:text-sm text-[var(--karya-text-muted)]">
                  <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--karya-text)]">
                    <MapPin className="w-4 h-4 text-[var(--karya-text-muted)]" />
                    <span>{getCityLabelAr(agency.city)}</span>
                  </span>
                  <span className="text-[var(--karya-border)]" aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1.5 font-bold text-[var(--karya-action)]">
                    <ShieldCheck className="w-4 h-4" />
                    <span>
                      الضمانة المالية المرنة (0 — {platformSettings.max_deposit_amount} درهم)
                    </span>
                  </span>
                  <span className="text-[var(--karya-border)]" aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1 font-bold text-[var(--karya-primary)]">
                    <Star className="w-3.5 h-3.5 text-[#D49A42] fill-[#D49A42]" />
                    <span>مؤشر الثقة: {computedTrustScore}/100</span>
                  </span>
                </div>
              </div>

              <div className="rounded-xl bg-[var(--karya-bg)] border border-[var(--karya-border)] px-4 py-3 shrink-0">
                <div className="text-[11px] font-semibold text-[var(--karya-text-muted)]">
                  مستحقات الوكالة عند التسليم (90%)
                </div>
                <div className="text-xl font-bold text-[var(--karya-primary)] font-mono-tabular mt-0.5">
                  {formatDH(totalPayoutExpected)}
                </div>
              </div>
            </section>

            {/* Dashboard Stats Grid */}
            <section className="grid grid-cols-1 sm:grid-cols-2 gap-4" aria-label="إحصائيات الوكالة">
              <div className="rounded-xl bg-[var(--karya-surface)] border border-[var(--karya-border)] p-5 shadow-xs flex items-center justify-between gap-4">
                <div className="space-y-1">
                  <p className="text-xs sm:text-sm font-bold text-[var(--karya-text-muted)]">
                    الحجوزات المؤكدة اليوم
                  </p>
                  <p className="text-3xl sm:text-4xl font-bold text-[var(--karya-primary)] font-mono-tabular leading-none pt-1">
                    {todayConfirmedCount}
                  </p>
                  <p className="text-xs font-semibold text-[var(--karya-action)] pt-1">
                    جاهز للتسليم الآن: <span className="font-mono-tabular">{verifiedBookings.length}</span>
                  </p>
                </div>
                <div className="w-12 h-12 rounded-xl bg-[var(--karya-action-soft)] text-[var(--karya-action)] flex items-center justify-center shrink-0">
                  <Calendar className="w-6 h-6" />
                </div>
              </div>

              <div className="rounded-xl bg-[var(--karya-surface)] border border-[var(--karya-border)] p-5 shadow-xs flex items-center justify-between gap-4">
                <div className="space-y-1">
                  <p className="text-xs sm:text-sm font-bold text-[var(--karya-text-muted)]">
                    السيارات المتاحة
                  </p>
                  <p className="text-3xl sm:text-4xl font-bold text-[var(--karya-primary)] font-mono-tabular leading-none pt-1" dir="ltr">
                    {availableCarsCount} / {cars.length}
                  </p>
                  <p className="text-xs font-semibold text-[var(--karya-text-muted)] pt-1">
                    نشطة وظاهرة للعملاء في {getCityLabelAr(agency.city)}
                  </p>
                </div>
                <div className="w-12 h-12 rounded-xl bg-[var(--karya-primary-soft)] text-[var(--karya-primary)] flex items-center justify-center shrink-0">
                  <CarFront className="w-6 h-6" />
                </div>
              </div>
            </section>

            {/* Fleet directly visible on the main workspace */}
            <AgencyFleetManager
              agency={agency}
              catalog={catalog}
              catalogError={catalogError}
              onReloadCatalog={() => void loadCatalog()}
              cars={cars}
              marketPool={marketPool}
              settings={platformSettings}
              bookings={bookings}
              onRefresh={() => fetchAgencyData(true)}
              sectionTitle="أسطولي الحالي"
              sectionSubtitle="تظهر سياراتك هنا مباشرة بمجرد إضافتها مع السعر والضمانة المالية وحالة الحجوزات النشطة"
            />

            <AgencyBookingsManager
              agencyId={agency.id}
              agency={agency}
              bookings={actionRequiredBookings.slice(0, 8)}
              cars={cars}
              settings={platformSettings}
              onRefresh={() => fetchAgencyData(true)}
              title="الطلبات والحجوزات الجارية"
            />
          </div>
        )}

        {view === 'cars' && (
          <AgencyFleetManager
            agency={agency}
            catalog={catalog}
            catalogError={catalogError}
            onReloadCatalog={() => void loadCatalog()}
            cars={cars}
            marketPool={marketPool}
            settings={platformSettings}
            bookings={bookings}
            onRefresh={() => fetchAgencyData(true)}
          />
        )}

        {view === 'bookings' && (
          <AgencyBookingsManager
            agencyId={agency.id}
            agency={agency}
            bookings={bookings}
            cars={cars}
            settings={platformSettings}
            onRefresh={() => fetchAgencyData(true)}
          />
        )}

        {view === 'profile' && (
          <AgencyProfileSettings
            agency={agency}
            onSaved={(updatedProfile) => {
              updateAgencyState(updatedProfile);
              void fetchAgencyData(true);
            }}
            onPinChanged={() => {
              void fetchAgencyData(true);
            }}
            onDeleted={handleLogout}
          />
        )}
      </main>
    </div>
  );
};

/* ============================================================================
   1. SINGLE-SCREEN PHONE + PIN AUTH & REGISTRATION (NO EMAIL, NO BANK ACCOUNT)
   ============================================================================ */
const AGENCY_FAQS = [
  {
    q: 'كيف تُحدَّد الضمانة المالية لسيارات وكالتي؟',
    a: 'أنت من يختار مستوى الضمانة المالية لكل سيارة بحرية ضمن الخيارات المعتمدة: بدون ضمانة مالية (0 درهم)، أو 1000 أو 2000 أو 3000 درهم كحد أقصى. ولا تعتمد المنصة شيك الضمان.',
  },
  {
    q: 'لماذا تشترط Karya سنتين (24 شهراً) على الأقل في رخصة السياقة؟',
    a: 'شرط السنتين يفتح سوقاً أوسع للوكالات مع الحفاظ على حدّ آمن من الخبرة في السياقة، ويكتمل بتأكيد الحجز (10%) وتوقيع عقد الكراء الرسمي عند الاستلام.',
  },
  {
    q: 'كيف تسير مراحل الحجز ومتى أستلم الـ 90%؟',
    a: 'يؤدي الزبون 10% لتأكيد الجدّية، وبعد تحقق الإدارة وتأكيد وكالتك لتوفر السيارة، تظهر لك بيانات التواصل للتسليم. وتستلم الـ 90% المتبقية مباشرة من الزبون عند تسليم السيارة، مع توثيق التسليم والإرجاع في البوابة.',
  },
  {
    q: 'كيف أتصرف إذا لم يحضر الزبون أو كانت رخصته أقل من سنتين؟',
    a: 'من تفاصيل الحجز في لوحة الوكالة، يمكنك الإبلاغ مباشرة عن عدم الحضور أو عدم استيفاء شرط السنتين، ليتم توثيق الحالة وحفظ حق وكالتك لدى الإدارة.',
  },
  {
    q: 'هل لي الحرية في تسعير سياراتي؟',
    a: 'نعم، تحدد السعر اليومي وتعدّله متى شئت. كما توفر لك Karya مؤشراً ذكياً يقارن سعرك بعروض مدينتك لمساعدتك على البقاء تنافسياً وجذب حجوزات أكثر.',
  },
  {
    q: 'ما المطلوب لتسجيل وكالتي في Karya؟',
    a: 'التسجيل يتم في خطوة واحدة عبر: اسم الوكالة، رقم الهاتف، المدينة، والرمز السري — دون الحاجة لبريد إلكتروني أو إيداع رقم حساب بنكي.',
  },
];

const AgencyPhoneAuthView: React.FC<{
  onAuthenticated: (profile: AgencyProfile, sessionToken?: string) => void;
  onGoToCustomer: () => void;
  logoutNotice?: string | null;
}> = ({ onAuthenticated, onGoToCustomer, logoutNotice }) => {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [city, setCity] = useState('Casablanca');
  const [pin, setPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [termsAccepted, setTermsAccepted] = useState(false);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [gpsNote, setGpsNote] = useState<string | null>(null);
  const [showForgotPin, setShowForgotPin] = useState(false);

  const captureGps = () => {
    if (!navigator.geolocation) {
      setGpsNote('المتصفح لا يدعم GPS — المدينة المختارة كافية.');
      return;
    }
    setGpsNote('جاري تحديد الموقع...');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        setGpsNote('تم حفظ موقع الوكالة بنجاح.');
      },
      () => {
        setGpsNote('تعذر الوصول للموقع — يمكنك المتابعة باختيار المدينة.');
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    const cleanPhone = phone.trim();
    const cleanPin = pin.trim();

    if (!cleanPhone || !cleanPin) {
      setError('يرجى إدخال رقم الهاتف والرمز السري.');
      return;
    }

    if (mode === 'register') {
      if (!name.trim()) {
        setError('يرجى إدخال اسم الوكالة.');
        return;
      }
      if (cleanPin.length < 4) {
        setError('الرمز السري يجب أن يتكون من 4 أرقام أو رموز على الأقل.');
        return;
      }
      if (!termsAccepted) {
        setError('يجب الموافقة على شروط الانضمام إلى Karya لإتمام التسجيل.');
        return;
      }
    }

    setLoading(true);
    try {
      const authRes = await agencyFetchJson<{
        ok?: boolean;
        agency?: AgencyProfile;
        sessionToken?: string;
        error?: string;
      }>('/api/agency/auth', {
        method: 'POST',
        body: JSON.stringify(
          mode === 'login'
            ? {
                mode: 'login',
                phone: cleanPhone,
                pin: cleanPin,
              }
            : {
                mode: 'register',
                name: name.trim(),
                phone: cleanPhone,
                city,
                pin: cleanPin,
                lat: coords?.lat ?? null,
                lng: coords?.lng ?? null,
                termsAccepted,
              },
        ),
      });

      if (!authRes.ok || !authRes.agency) {
        throw new Error(authRes.error || 'تعذر التحقق من بيانات الوكالة.');
      }

      onAuthenticated(authRes.agency, authRes.sessionToken);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'حدث خطأ أثناء الاتصال بالخادم.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-10" dir="rtl">
      <div className="max-w-lg mx-auto bg-[var(--karya-surface)] p-6 sm:p-8 rounded-xl border border-[var(--karya-border)] shadow-xs space-y-6">
        <div className="text-center space-y-1">
          <h2 className="text-2xl font-extrabold text-[var(--karya-primary)]">
            {mode === 'login' ? 'دخول وكالات كراء السيارات' : 'انضم إلى شبكة وكالات Karya'}
          </h2>
          <p className="text-xs sm:text-sm text-[var(--karya-text-muted)]">
            {mode === 'login'
              ? 'ادخل برقم الهاتف والرمز السري لإدارة أسطولك والأسعار'
              : 'سجّل وكالتك في خطوة واحدة بدون بريد إلكتروني أو حساب بنكي'}
          </p>
        </div>

        {/* Mode switcher */}
        <div className="grid grid-cols-2 gap-1 p-1 bg-[var(--karya-bg)] border border-[var(--karya-border)] rounded-xl">
          <button
            type="button"
            onClick={() => {
              setMode('login');
              setError(null);
            }}
            className={`min-h-[40px] py-2 text-xs font-bold rounded-lg transition-colors ${
              mode === 'login'
                ? 'bg-[var(--karya-surface)] text-[var(--karya-primary)] shadow-xs'
                : 'text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]'
            }`}
          >
            تسجيل الدخول
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('register');
              setError(null);
              setShowForgotPin(false);
            }}
            className={`min-h-[40px] py-2 text-xs font-bold rounded-lg transition-colors ${
              mode === 'register'
                ? 'bg-[var(--karya-surface)] text-[var(--karya-primary)] shadow-xs'
                : 'text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]'
            }`}
          >
            تسجيل وكالة جديدة
          </button>
        </div>

        {logoutNotice && (
          <div
            role="alert"
            aria-live="assertive"
            className="rounded-xl bg-amber-50 border border-amber-300 p-3.5 text-xs sm:text-sm text-amber-950 flex items-start gap-2.5"
          >
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <span className="leading-relaxed">{logoutNotice}</span>
          </div>
        )}

        {error && (
          <div role="alert" className="rounded-xl bg-red-50 border border-red-200 p-3 text-xs sm:text-sm text-red-700">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {mode === 'register' && (
            <div>
              <label className="block text-xs font-semibold text-[var(--karya-text)] mb-1.5">
                اسم الوكالة / الشركة
              </label>
              <input
                type="text"
                required
                placeholder="مثال: أطلس كار الدار البيضاء"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full min-h-[44px] rounded-lg border border-[var(--karya-border)] px-3.5 py-2.5 text-sm text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
              />
            </div>
          )}

          <div>
            <label className="block text-xs font-semibold text-[var(--karya-text)] mb-1.5">
              رقم الهاتف
            </label>
            <div className="relative">
              <Phone className="w-4 h-4 text-[var(--karya-text-muted)] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="tel"
                required
                dir="ltr"
                placeholder="0612345678"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full min-h-[44px] rounded-lg border border-[var(--karya-border)] pr-9 pl-3.5 py-2.5 text-sm font-mono text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
              />
            </div>
          </div>

          {mode === 'register' && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-[var(--karya-text)] mb-1.5">
                  المدينة
                </label>
                <select
                  value={city}
                  onChange={(e) => setCity(e.target.value)}
                  className="w-full min-h-[44px] rounded-lg border border-[var(--karya-border)] px-3 py-2.5 text-sm text-[var(--karya-text)] bg-[var(--karya-surface)] focus:border-[var(--karya-action)] focus:outline-none"
                >
                  {MOROCCAN_CITIES.map((c) => (
                    <option key={c.slug} value={c.nameFr}>
                      {c.nameAr}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col justify-end">
                <button
                  type="button"
                  onClick={captureGps}
                  className={`min-h-[44px] rounded-lg border px-3 py-2.5 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors ${
                    coords
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                      : 'border-[var(--karya-border)] bg-[var(--karya-surface-muted)] hover:bg-[var(--karya-bg)] text-[var(--karya-text)]'
                  }`}
                >
                  <Navigation className="w-4 h-4" />
                  <span>{coords ? 'تم حفظ موقع الوكالة' : 'تحديد موقع GPS (اختياري)'}</span>
                </button>
                {gpsNote && (
                  <p className="text-[11px] text-[var(--karya-text-muted)] mt-1 text-center">{gpsNote}</p>
                )}
              </div>
            </div>
          )}

          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-xs font-semibold text-[var(--karya-text)]">
                الرمز السري (PIN)
              </label>
              {mode === 'login' && (
                <button
                  type="button"
                  onClick={() => setShowForgotPin((v) => !v)}
                  className="text-xs font-semibold text-[var(--karya-action)] hover:underline"
                >
                  نسيت الرمز السري؟
                </button>
              )}
            </div>
            <div className="relative">
              <Lock className="w-4 h-4 text-[var(--karya-text-muted)] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type={showPin ? 'text' : 'password'}
                required
                minLength={4}
                dir="ltr"
                placeholder="••••"
                value={pin}
                onChange={(e) => setPin(e.target.value)}
                className="w-full min-h-[44px] rounded-lg border border-[var(--karya-border)] pr-9 pl-10 py-2.5 text-sm font-mono text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPin((v) => !v)}
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)] p-1"
                aria-label={showPin ? 'إخفاء الرمز السري' : 'إظهار الرمز السري'}
              >
                {showPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
            {mode === 'login' && showForgotPin && (
              <div className="mt-2.5 rounded-xl border border-[var(--karya-border)] bg-[var(--karya-action-soft)] p-3 text-xs text-[var(--karya-text)] space-y-1 leading-relaxed">
                <div className="font-bold text-[var(--karya-primary)] flex items-center gap-1.5">
                  <KeyRound className="w-3.5 h-3.5 text-[var(--karya-action)]" />
                  <span>استرجاع حساب الوكالة برقم الهاتف</span>
                </div>
                <p>
                  بما أن التسجيل يعتمد على رقم الهاتف دون بريد إلكتروني، تواصل مع إدارة المنصة عبر الرقم المسجل لتزويدك برمز سري مؤقت بعد التحقق من هويتك، ثم قم بتغييره من قسم «الإعدادات» فور دخولك.
                </p>
              </div>
            )}
          </div>

          {mode === 'register' && (
            <label className="flex items-start gap-3 rounded-xl border border-[var(--karya-border)] bg-[var(--karya-action-soft)] p-3.5 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={termsAccepted}
                onChange={(e) => setTermsAccepted(e.target.checked)}
                className="mt-1 w-4 h-4 rounded border-[var(--karya-border)] text-[var(--karya-action)] focus:ring-[var(--karya-action)] shrink-0"
              />
              <span className="text-xs text-[var(--karya-text)] leading-relaxed space-y-1.5 block">
                <span className="font-bold text-[var(--karya-primary)] flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-[var(--karya-action)]" />
                  شروط الانضمام إلى Karya:
                </span>
                <span className="block">
                  <strong>1. شروط الكراء والضمانة المالية:</strong> ألتزم بالالتزام بمستوى{' '}
                  <strong>الضمانة المالية المعلن لكل سيارة</strong> (ضمن خيارات المنصة بحد أقصى 3000 درهم وبدون طلب شيك ضمان)، مع احترام مدة كراء لا تقل عن 3 أيام، ورخصة سياقة للزبون منذ سنتين على الأقل، وتوقيع عقد الكراء الرسمي عند التسليم.
                </span>
                <span className="block">
                  <strong>2. طريقة الأداء وعمولة المنصة:</strong> أوافق على أن يدفع الزبون <strong>10% من إجمالي مبلغ الكراء</strong> عبر المنصة لتأكيد الحجز (وهي عمولة المنصة)، وأن تستلم الوكالة <strong>المبلغ المتبقي (90%)</strong> مباشرة من الزبون عند تسليم السيارة.
                </span>
                <span className="block">
                  <strong>3. الالتزام ومكافحة الالتفاف:</strong> ألتزم بعدم تحويل عملاء Karya لإتمام الحجوزات خارج المنصة، وبحفظ سرية بيانات الزبائن وتحديث حالة التسليم والإرجاع بدقة.
                </span>
              </span>
            </label>
          )}

          <button
            type="submit"
            disabled={loading}
            className="w-full min-h-[46px] rounded-xl bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] disabled:opacity-65 text-white py-3 font-bold text-sm transition-colors flex items-center justify-center gap-2"
          >
            {loading && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>{mode === 'login' ? 'تسجيل الدخول' : 'تسجيل الوكالة والدخول مباشرة'}</span>
          </button>
        </form>

        <div className="text-center pt-2 border-t border-[var(--karya-border)]">
          <button
            type="button"
            onClick={onGoToCustomer}
            className="text-xs font-medium text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)] transition-colors"
          >
            العودة لواجهة العملاء
          </button>
        </div>
      </div>

      {/* Agency Partner FAQ Section */}
      <FaqSection
        title="الأسئلة الشائعة – الوكالات الشريكة"
        subtitle="كل ما يضمن حقوق وكالتك ويزيد أرباحك عبر Karya"
        ariaLabel="الأسئلة الشائعة للوكالات"
        items={AGENCY_FAQS}
      />
    </div>
  );
};

/* ============================================================================
   2. FLEET MANAGER (CATALOG-ONLY PICKER + INLINE PRICE EDIT + DELETE)
   ============================================================================ */
const AgencyFleetManager: React.FC<{
  agency: AgencyProfile;
  catalog: CatalogCar[];
  catalogError?: string | null;
  onReloadCatalog?: () => void;
  cars: CarOffer[];
  marketPool: CarOffer[];
  settings: PlatformSettings;
  bookings: AgencyBookingRecord[];
  onRefresh: () => void;
  sectionTitle?: string;
  sectionSubtitle?: string;
}> = ({
  agency,
  catalog,
  catalogError = null,
  onReloadCatalog,
  cars,
  marketPool,
  settings,
  bookings,
  onRefresh,
  sectionTitle = 'أسطول السيارات',
  sectionSubtitle = 'اختر سياراتك من الكتالوج وحدد السعر اليومي ومستوى الضمانة المالية لكل سيارة بحرية',
}) => {
  const [showAddModal, setShowAddModal] = useState(false);
  const [addStep, setAddStep] = useState<'select' | 'configure'>('select');
  const [catalogSearch, setCatalogSearch] = useState('');
  const [fleetFilter, setFleetFilter] = useState<'all' | 'available' | 'booked' | 'unavailable'>('all');
  const modalBodyRef = useRef<HTMLDivElement | null>(null);
  const addModalFormRef = useRef<HTMLFormElement | null>(null);
  const addModalCloseRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (showAddModal && modalBodyRef.current) {
      modalBodyRef.current.scrollTop = 0;
    }
  }, [addStep, showAddModal]);

  const brands = useMemo(
    () => Array.from(new Set(catalog.map((c) => c.brand))).sort(),
    [catalog],
  );
  const [selectedBrand, setSelectedBrand] = useState<string>('all');
  const [selectedModel, setSelectedModel] = useState<CatalogCar | null>(null);

  const [fuelType, setFuelType] = useState<FuelType>('diesel');
  const [transmission, setTransmission] = useState<TransmissionType>('manual');
  const [modelYear, setModelYear] = useState<number>(2025);
  const [color, setColor] = useState<string>('');
  const [dailyPrice, setDailyPrice] = useState<string>('');
  const [selectedDeposit, setSelectedDeposit] = useState<number>(0);
  const effectiveCommRate = getEffectiveCommissionRate(settings, agency.commission_override);
  const agencyPayoutRate = 1 - effectiveCommRate;
  const agencyPayoutPct = Math.round(agencyPayoutRate * 100);
  const [saving, setSaving] = useState(false);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  // Inline editing & delete state
  const [editingPriceId, setEditingPriceId] = useState<string | null>(null);
  const [priceDraft, setPriceDraft] = useState<number>(280);
  const [depositDraft, setDepositDraft] = useState<number>(0);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyCarId, setBusyCarId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const filteredCatalog = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    return catalog.filter((c) => {
      if (selectedBrand !== 'all' && c.brand !== selectedBrand) return false;
      if (q) {
        const hay = `${c.brand} ${c.model} ${c.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [catalog, selectedBrand, catalogSearch]);

  // Match active bookings 1-to-1 to fleet cars
  const activeBookingByCarId = useMemo(() => {
    const map = new Map<string, AgencyBookingRecord>();
    const now = Date.now();
    const activeStatuses = [
      'payment_uploaded',
      'payment_verified',
      'confirmed',
      'ready_for_pickup',
      'car_delivered',
      'rental_in_progress',
    ];
    const activeList = bookings.filter((b) => {
      if (!activeStatuses.includes(b.status)) {
        return false;
      }
      if (b.agency_ack_status === 'unavailable' || b.dispute_flag) return false;
      if (b.status === 'car_delivered' || b.status === 'rental_in_progress') return true;
      const startMs = new Date(b.delivery_at).getTime();
      if (Number.isNaN(startMs)) return true;
      const endMs = startMs + Math.max(1, b.days) * 24 * 60 * 60 * 1000;
      return endMs > now;
    });

    const usedBookingIds = new Set<string>();
    for (const car of cars) {
      const matched =
        activeList.find((b) => !usedBookingIds.has(b.id) && b.agency_car_id === car.id) ||
        activeList.find((b) => {
          if (usedBookingIds.has(b.id)) return false;
          const carKey = `${car.brand} ${car.model}`.trim().toLowerCase();
          const bKey = `${b.car_brand || ''} ${b.car_model || ''}`.trim().toLowerCase();
          return Boolean(bKey && bKey === carKey);
        });
      if (matched) {
        usedBookingIds.add(matched.id);
        map.set(car.id, matched);
      }
    }
    return map;
  }, [cars, bookings]);

  const filteredCars = useMemo(() => {
    return cars.filter((car) => {
      const isBooked = activeBookingByCarId.has(car.id);
      if (fleetFilter === 'booked') return isBooked;
      if (fleetFilter === 'available') return car.status === 'available' && !isBooked;
      if (fleetFilter === 'unavailable') return car.status === 'unavailable';
      return true;
    });
  }, [cars, fleetFilter, activeBookingByCarId]);

  const openAddCarModal = () => {
    setErrMsg(null);
    setCatalogSearch('');
    setSelectedBrand('all');
    setSelectedModel(null);
    setDailyPrice('');
    setSelectedDeposit(0);
    setColor('');
    setAddStep('select');
    setShowAddModal(true);
    if (catalog.length === 0) {
      onReloadCatalog?.();
    }
  };

  const handleSelectCatalogModel = (item: CatalogCar) => {
    setSelectedModel(item);
    setFuelType(item.default_fuel);
    setTransmission(item.default_transmission);
    setErrMsg(null);
  };

  const handleAddCar = async (e: React.FormEvent) => {
    e.preventDefault();
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (
      !selectedModel ||
      !uuidRe.test(selectedModel.id) ||
      !catalog.some((item) => item.id === selectedModel.id)
    ) {
      setErrMsg('يرجى اختيار موديل صالح من الكتالوج المركزي أولاً.');
      return;
    }
    const parsedPrice = Number(dailyPrice);
    if (!dailyPrice.trim() || !Number.isFinite(parsedPrice) || parsedPrice <= 0) {
      setErrMsg('يرجى تحديد السعر اليومي بالدرهم.');
      return;
    }

    const maxModelYear = new Date().getUTCFullYear() + 2;
    if (!Number.isInteger(modelYear) || modelYear < 2015 || modelYear > maxModelYear) {
      setErrMsg(`يرجى إدخال سنة صنع صالحة بين 2015 و ${maxModelYear}.`);
      return;
    }

    const depositCheck = validateDepositAmount(selectedDeposit, settings);
    if (!depositCheck.valid) {
      setErrMsg(depositCheck.error || 'قيمة الضمانة المالية غير معتمدة.');
      return;
    }

    setSaving(true);
    setErrMsg(null);

    try {
      await agencyFetchJson('/api/agency/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'add_car',
          payload: {
            catalogId: selectedModel.id,
            fuelType,
            transmission,
            dailyPrice: parsedPrice,
            modelYear,
            seats: selectedModel.seats || 5,
            color: color.trim() || null,
            depositAmount: selectedDeposit,
          },
        }),
      });

      setShowAddModal(false);
      setAddStep('select');
      setSelectedModel(null);
      setDailyPrice('');
      setColor('');
      onRefresh();
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'حدث خطأ أثناء إضافة السيارة.');
    } finally {
      setSaving(false);
    }
  };

  const toggleStatus = async (car: CarOffer) => {
    setBusyCarId(car.id);
    setActionError(null);
    const nextStatus = car.status === 'available' ? 'unavailable' : 'available';
    try {
      await agencyFetchJson('/api/agency/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'update_car',
          payload: {
            carId: car.id,
            status: nextStatus,
          },
        }),
      });
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'تعذر تحديث حالة السيارة.');
    } finally {
      setBusyCarId(null);
    }
  };

  const handleSavePrice = async (carId: string) => {
    if (!priceDraft || priceDraft <= 0) {
      setActionError('يرجى إدخال سعر يومي أكبر من 0 درهم.');
      return;
    }
    const depositCheck = validateDepositAmount(depositDraft, settings);
    if (!depositCheck.valid) {
      setActionError(depositCheck.error || 'قيمة الضمانة المالية غير معتمدة.');
      return;
    }

    setBusyCarId(carId);
    setActionError(null);
    try {
      await agencyFetchJson('/api/agency/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'update_car',
          payload: {
            carId,
            dailyPrice: priceDraft,
            depositAmount: depositDraft,
          },
        }),
      });
      setEditingPriceId(null);
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'تعذر حفظ السعر الجديد.');
    } finally {
      setBusyCarId(null);
    }
  };

  const handleDeleteCar = async (carId: string) => {
    setBusyCarId(carId);
    setActionError(null);
    try {
      await agencyFetchJson('/api/agency/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'delete_car',
          payload: { carId },
        }),
      });
      setConfirmDeleteId(null);
      onRefresh();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'تعذر حذف السيارة.');
    } finally {
      setBusyCarId(null);
    }
  };

  const modalPriceBenchmark = useMemo(() => {
    const parsed = Number(dailyPrice);
    if (!selectedModel || !parsed || parsed <= 0) return null;
    return computePriceBenchmark(
      {
        brand: selectedModel.brand,
        model: selectedModel.model,
        city: agency.city,
        daily_price: parsed,
      },
      marketPool,
      settings,
    );
  }, [selectedModel, dailyPrice, agency.city, marketPool, settings]);

  const bookedCount = activeBookingByCarId.size;
  const freeAvailableCount = cars.filter(
    (c) => c.status === 'available' && !activeBookingByCarId.has(c.id),
  ).length;
  const unavailableCount = cars.filter((c) => c.status === 'unavailable').length;

  useModalAccessibility({
    isOpen: showAddModal,
    onClose: () => {
      if (!saving) setShowAddModal(false);
    },
    containerRef: addModalFormRef,
    initialFocusRef: addModalCloseRef,
    canClose: !saving,
  });

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg sm:text-xl font-extrabold text-[var(--karya-primary)]">
            {sectionTitle}
          </h2>
          <p className="text-xs text-[var(--karya-text-muted)] mt-0.5">{sectionSubtitle}</p>
        </div>
        <button
          type="button"
          onClick={openAddCarModal}
          className="inline-flex items-center gap-2 min-h-[44px] rounded-xl bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] text-white px-4 py-2.5 text-sm font-extrabold shadow-xs transition-colors"
        >
          <Plus className="w-4 h-4" />
          <span>إضافة سيارة من الكتالوج</span>
        </button>
      </div>

      {cars.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { key: 'all', label: `الكل (${cars.length})` },
              { key: 'available', label: `متاحة الآن (${freeAvailableCount})` },
              { key: 'booked', label: `محجوزة حالياً (${bookedCount})` },
              { key: 'unavailable', label: `غير متاحة (${unavailableCount})` },
            ] as const
          ).map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => setFleetFilter(f.key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                fleetFilter === f.key
                  ? 'bg-[var(--karya-primary)] text-white'
                  : 'bg-[var(--karya-surface)] border border-[var(--karya-border)] text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      )}

      {actionError && (
        <div role="alert" className="rounded-xl bg-red-50 border border-red-200 px-4 py-2.5 text-xs sm:text-sm text-red-700">
          {actionError}
        </div>
      )}

      {cars.length === 0 ? (
        <div className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] shadow-xs p-8 sm:p-10 text-center space-y-3">
          <div className="w-12 h-12 rounded-xl bg-[var(--karya-action-soft)] text-[var(--karya-action)] flex items-center justify-center mx-auto">
            <CarFront className="w-6 h-6" />
          </div>
          <p className="font-extrabold text-base text-[var(--karya-primary)]">
            لم تقم بإضافة أي سيارة بعد
          </p>
          <p className="text-xs sm:text-sm text-[var(--karya-text-muted)] max-w-md mx-auto leading-relaxed">
            اختر موديل سياراتك من الكتالوج المركزي وحدد سعرك اليومي في أقل من دقيقة لتظهر فوراً للعملاء.
          </p>
          <button
            type="button"
            onClick={openAddCarModal}
            className="inline-flex items-center gap-2 min-h-[44px] rounded-xl bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] text-white px-5 py-2.5 text-xs sm:text-sm font-extrabold transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>إضافة أول سيارة الآن</span>
          </button>
        </div>
      ) : filteredCars.length === 0 ? (
        <div className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] shadow-xs p-8 text-center text-xs sm:text-sm text-[var(--karya-text-muted)]">
          لا توجد سيارات مطابقة لهذا التصنيف حالياً.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filteredCars.map((car) => {
            const isEditingPrice = editingPriceId === car.id;
            const isDeleting = confirmDeleteId === car.id;
            const isBusy = busyCarId === car.id;
            const activeBooking = activeBookingByCarId.get(car.id);

            const bookedUntilLabel = (() => {
              if (!activeBooking) return null;
              const startMs = new Date(activeBooking.delivery_at).getTime();
              if (Number.isNaN(startMs)) return null;
              const endDt = new Date(startMs + Math.max(1, activeBooking.days) * 24 * 60 * 60 * 1000);
              return endDt.toLocaleDateString('ar-MA', { month: 'short', day: 'numeric' });
            })();

            return (
              <div
                key={car.id}
                className={`bg-[var(--karya-surface)] rounded-xl shadow-xs overflow-hidden flex flex-col transition-colors ${
                  activeBooking
                    ? 'border border-[var(--karya-action)]/45'
                    : 'border border-[var(--karya-border)]'
                }`}
              >
                <div className="aspect-[16/10] bg-[var(--karya-surface-muted)] relative">
                  <CarImage
                    src={car.primary_image_url}
                    brand={car.brand}
                    model={car.model}
                    alt={`${car.brand} ${car.model}`}
                    className="w-full h-full object-cover"
                  />
                  {activeBooking && (
                    <div
                      className={`absolute top-2.5 right-2.5 inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] font-extrabold shadow-xs ${
                        activeBooking.status === 'payment_uploaded' &&
                        activeBooking.agency_ack_status === 'pending'
                          ? 'bg-amber-500 text-white'
                          : 'bg-[var(--karya-primary)] text-white'
                      }`}
                    >
                      <CalendarCheck2 className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {activeBooking.status === 'payment_uploaded' &&
                        activeBooking.agency_ack_status === 'pending'
                          ? `طلب جديد (${activeBooking.booking_code})`
                          : bookedUntilLabel
                            ? `محجوزة · إلى ${bookedUntilLabel}`
                            : 'محجوزة حالياً'}
                      </span>
                    </div>
                  )}
                </div>
                <div className="p-4 flex-1 flex flex-col justify-between gap-3">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="font-extrabold text-[var(--karya-primary)] truncate">
                        {car.brand} {car.model} {car.model_year ? `(${car.model_year})` : ''}
                      </h3>
                      <span
                        className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-extrabold border shrink-0 ${
                          activeBooking
                            ? 'bg-amber-50 border-amber-200 text-amber-800'
                            : car.status === 'available'
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                              : 'bg-slate-100 border-slate-200 text-[var(--karya-text-muted)]'
                        }`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            activeBooking
                              ? 'bg-amber-500'
                              : car.status === 'available'
                                ? 'bg-emerald-600'
                                : 'bg-slate-400'
                          }`}
                          aria-hidden="true"
                        />
                        <span>
                          {activeBooking
                            ? 'محجوزة حالياً'
                            : car.status === 'available'
                              ? 'متاحة الآن'
                              : 'غير متاحة'}
                        </span>
                      </span>
                    </div>

                    {activeBooking && (
                      <div className="rounded-lg bg-[var(--karya-action-soft)] border border-[var(--karya-action)]/20 px-2.5 py-1.5 text-[11px] font-semibold text-[var(--karya-primary)] flex items-center justify-between gap-2">
                        <span>{getBookingStatusLabelAr(activeBooking.status)}</span>
                        <span className="font-mono-tabular font-bold text-[var(--karya-action)]">
                          {activeBooking.booking_code}
                        </span>
                      </div>
                    )}

                    {/* Financial Guarantee badge per car */}
                    {(() => {
                      const depAmt = Number(car.deposit_amount ?? 0);
                      const tier = getDepositTierInfo(depAmt);
                      const isZero = depAmt === 0;
                      return (
                        <div
                          className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold flex items-center justify-between gap-2 ${
                            isZero
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                              : 'bg-[var(--karya-bg)] border-[var(--karya-border)] text-[var(--karya-primary)]'
                          }`}
                        >
                          <span>الضمانة المالية: {tier.titleAr}</span>
                          <span className="font-mono-tabular font-bold">{tier.amount} DH</span>
                        </div>
                      );
                    })()}

                    {isEditingPrice ? (
                      <div className="space-y-2 rounded-xl border border-[var(--karya-action)]/30 bg-[var(--karya-bg)] p-2.5">
                        <div className="text-[11px] font-semibold text-[var(--karya-text-muted)]">
                          تعديل السعر اليومي والضمانة المالية
                        </div>
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            min={1}
                            aria-label="السعر اليومي"
                            value={priceDraft}
                            onChange={(e) => setPriceDraft(Number(e.target.value))}
                            className="w-28 rounded-lg border border-[var(--karya-action)] bg-white px-2.5 py-1 text-sm font-mono-tabular text-[var(--karya-text)] focus:outline-none"
                          />
                          <span className="text-xs text-[var(--karya-text-muted)]">DH</span>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleSavePrice(car.id)}
                            className="p-1.5 rounded-lg bg-[var(--karya-action)] text-white hover:bg-[var(--karya-action-hover)]"
                            aria-label="حفظ التعديلات"
                          >
                            <Check className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingPriceId(null)}
                            className="p-1.5 rounded-lg bg-white border border-[var(--karya-border)] text-[var(--karya-text-muted)] hover:bg-[var(--karya-surface-muted)]"
                            aria-label="إلغاء"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        <label className="block text-[11px] font-bold text-[var(--karya-primary)]" htmlFor={`car-deposit-${car.id}`}>
                          الضمانة المالية (0–{settings.max_deposit_amount} DH)
                        </label>
                        <input
                          id={`car-deposit-${car.id}`}
                          type="number"
                          min={0}
                          max={settings.max_deposit_amount}
                          step={0.01}
                          value={depositDraft}
                          onChange={(e) => setDepositDraft(e.target.value === '' ? Number.NaN : Number(e.target.value))}
                          className="w-full rounded-lg border border-[var(--karya-border)] bg-white px-2.5 py-2 text-sm font-mono-tabular focus:border-[var(--karya-action)] focus:outline-none"
                        />
                        <div className="flex flex-wrap gap-1">
                          {[0, 1000, 2000, 3000].filter((amount) => amount <= settings.max_deposit_amount).map((amount) => (
                            <button
                              key={amount}
                              type="button"
                              onClick={() => setDepositDraft(amount)}
                              className="px-2 py-1 rounded-md text-[10px] font-bold border border-[var(--karya-border)] bg-white text-[var(--karya-text-muted)]"
                            >
                              {amount} DH
                            </button>
                          ))}
                        </div>

                        {(() => {
                          const bench = computePriceBenchmark(
                            {
                              id: car.id,
                              brand: car.brand,
                              model: car.model,
                              city: car.city,
                              daily_price: priceDraft,
                            },
                            marketPool,
                            settings,
                          );
                          if (bench.tier === 'high' && bench.agencyWarning) {
                            return (
                              <div className="rounded-lg bg-amber-50 border border-amber-200 px-2 py-1.5 text-[10px] font-semibold text-amber-900">
                                {bench.agencyWarning}
                              </div>
                            );
                          }
                          return null;
                        })()}

                        <div className="text-[11px] font-semibold text-[var(--karya-action)] font-mono-tabular">
                          مستحقات الوكالة ({agencyPayoutPct}%): {formatDH(Math.max(0, priceDraft || 0) * agencyPayoutRate)} / يوم
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-0.5">
                        <div className="flex items-start justify-between gap-2">
                          <div>
                            <div className="text-[11px] font-semibold text-[var(--karya-text-muted)]">
                              السعر اليومي
                            </div>
                            <div className="font-mono-tabular font-bold text-sm text-[var(--karya-primary)]">
                              {formatDH(car.daily_price)} / يوم
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingPriceId(car.id);
                              setPriceDraft(car.daily_price);
                              setDepositDraft(Number(car.deposit_amount ?? 0));
                            }}
                            className="text-xs font-semibold text-[var(--karya-text-muted)] hover:text-[var(--karya-action)] inline-flex items-center gap-1 transition-colors mt-0.5"
                          >
                            <Pencil className="w-3 h-3" />
                            <span>تعديل السعر والضمانة</span>
                          </button>
                        </div>
                        <div className="text-[11px] font-semibold text-[var(--karya-action)] font-mono-tabular">
                          مستحقات الوكالة ({agencyPayoutPct}%): {formatDH(car.daily_price * agencyPayoutRate)} / يوم
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="space-y-2 pt-2 border-t border-[var(--karya-border)]">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => toggleStatus(car)}
                      className={`w-full min-h-[40px] rounded-lg py-2 px-3 text-xs font-bold flex items-center justify-center gap-1.5 border transition-colors ${
                        car.status === 'available'
                          ? 'bg-[var(--karya-surface-muted)] border-[var(--karya-border)] text-[var(--karya-text)] hover:bg-[var(--karya-bg)]'
                          : 'bg-emerald-50 border-emerald-200 text-emerald-800 hover:bg-emerald-100'
                      }`}
                    >
                      {car.status === 'available' ? (
                        <>
                          <EyeOff className="w-3.5 h-3.5" />
                          <span>إيقاف إتاحة السيارة</span>
                        </>
                      ) : (
                        <>
                          <Eye className="w-3.5 h-3.5" />
                          <span>إتاحة السيارة للحجز</span>
                        </>
                      )}
                    </button>

                    {isDeleting ? (
                      <div className="rounded-lg border border-red-300 bg-red-50/75 p-2.5 space-y-2">
                        <p className="text-[11px] font-bold text-red-800 text-center">
                          هل تريد حذف هذه السيارة من الأسطول؟
                        </p>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleDeleteCar(car.id)}
                            className="flex-1 min-h-[38px] rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white px-3 py-1.5 text-xs font-extrabold transition-colors"
                          >
                            تأكيد الحذف
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteId(null)}
                            className="min-h-[38px] rounded-lg border border-[var(--karya-border)] bg-white hover:bg-[var(--karya-bg)] px-3.5 py-1.5 text-xs font-bold text-[var(--karya-text-muted)] transition-colors"
                          >
                            إلغاء
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(car.id)}
                        className="w-full min-h-[40px] rounded-lg border border-red-200 bg-white hover:bg-red-50 hover:border-red-300 px-3 py-2 text-xs font-bold text-red-600 flex items-center justify-center gap-1.5 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>حذف السيارة من الأسطول</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Professional 2-Step Add Car From Catalog Modal */}
      {showAddModal && (
        <div
          className="fixed inset-0 z-50 bg-[#173B57]/60 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
          dir="rtl"
          role="dialog"
          aria-modal="true"
          aria-labelledby="add-catalog-car-title"
          onClick={() => !saving && setShowAddModal(false)}
        >
          <form
            ref={addModalFormRef}
            noValidate
            onSubmit={handleAddCar}
            onClick={(e) => e.stopPropagation()}
            className="bg-[var(--karya-surface)] w-full sm:max-w-3xl h-[92dvh] sm:h-auto sm:max-h-[90vh] rounded-t-2xl sm:rounded-xl shadow-2xl border border-[var(--karya-border)] flex flex-col overflow-hidden"
          >
            {/* Modal Header */}
            <div className="px-4 sm:px-6 py-4 border-b border-[var(--karya-border)] flex items-center justify-between gap-3 shrink-0 bg-[var(--karya-surface)]">
              <div className="space-y-1 min-w-0">
                <div className="flex items-center gap-2">
                  <h3
                    id="add-catalog-car-title"
                    className="text-base sm:text-lg font-extrabold text-[var(--karya-primary)] truncate"
                  >
                    إضافة سيارة من الكتالوج المركزي
                  </h3>
                  <span className="inline-flex items-center rounded-md bg-[var(--karya-action-soft)] text-[var(--karya-action)] px-2 py-0.5 text-[11px] font-extrabold whitespace-nowrap">
                    {addStep === 'select' ? 'الخطوة 1 من 2' : 'الخطوة 2 من 2'}
                  </span>
                </div>
                <p className="text-xs text-[var(--karya-text-muted)] truncate">
                  {addStep === 'select'
                    ? 'اختر الموديل المناسب من الكتالوج ليتم تعبئة المواصفات والصور تلقائياً'
                    : 'حدد السعر اليومي ومواصفات السيارة لنشرها فوراً في أسطولك'}
                </p>
              </div>
              <button
                ref={addModalCloseRef}
                type="button"
                disabled={saving}
                onClick={() => setShowAddModal(false)}
                aria-label="إغلاق نافذة إضافة سيارة"
                className="w-9 h-9 rounded-lg flex items-center justify-center text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)] hover:bg-[var(--karya-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Scrollable Body */}
            <div
              ref={modalBodyRef}
              className="flex-1 overflow-y-auto overscroll-contain px-4 sm:px-6 py-4 space-y-4"
            >
              {addStep === 'select' ? (
                <>
                  {/* Search & Brand Filter */}
                  <div className="space-y-2.5">
                    <div className="relative">
                      <Search className="w-4 h-4 text-[var(--karya-text-muted)] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        placeholder="ابحث باسم الموديل أو الماركة (مثال: Logan, Clio, Duster...)"
                        value={catalogSearch}
                        onChange={(e) => setCatalogSearch(e.target.value)}
                        className="w-full min-h-[44px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-bg)] pr-10 pl-3.5 py-2 text-sm text-[var(--karya-text)] focus:bg-white focus:border-[var(--karya-action)] focus:outline-none"
                      />
                    </div>

                    <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                      <button
                        type="button"
                        onClick={() => setSelectedBrand('all')}
                        className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-colors ${
                          selectedBrand === 'all'
                            ? 'bg-[var(--karya-primary)] text-white'
                            : 'bg-[var(--karya-bg)] border border-[var(--karya-border)] text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]'
                        }`}
                      >
                        الكل ({catalog.length})
                      </button>
                      {brands.map((brand) => (
                        <button
                          key={brand}
                          type="button"
                          onClick={() => setSelectedBrand(brand)}
                          className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-colors ${
                            selectedBrand === brand
                              ? 'bg-[var(--karya-primary)] text-white'
                              : 'bg-[var(--karya-bg)] border border-[var(--karya-border)] text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]'
                          }`}
                        >
                          {brand}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Catalog Models Grid */}
                  {filteredCatalog.length === 0 ? (
                    <div className="rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] p-8 text-center space-y-3 text-xs sm:text-sm text-[var(--karya-text-muted)]">
                      <div>
                        {catalog.length === 0
                          ? catalogError ||
                            'تعذر تحميل موديلات الكتالوج المركزي حالياً. يرجى تحديث الصفحة أو المحاولة بعد قليل.'
                          : 'لا توجد سيارات مطابقة لبحثك. جرّب كلمة أخرى أو اختر «الكل».'}
                      </div>
                      {catalog.length === 0 && (
                        <button
                          type="button"
                          onClick={() => onReloadCatalog?.()}
                          className="inline-flex items-center justify-center rounded-lg bg-[var(--karya-action)] text-white px-4 py-2 text-xs font-bold hover:opacity-90 transition-opacity"
                        >
                          إعادة تحميل الكتالوج المركزي
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                      {filteredCatalog.map((item) => {
                        const active = selectedModel?.id === item.id;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => handleSelectCatalogModel(item)}
                            className={`group text-right rounded-xl border overflow-hidden transition-all flex flex-col ${
                              active
                                ? 'border-[var(--karya-action)] ring-2 ring-[var(--karya-action)]/20 bg-[var(--karya-action-soft)]'
                                : 'border-[var(--karya-border)] bg-[var(--karya-surface)] hover:border-[var(--karya-action)]/50 hover:shadow-xs'
                            }`}
                          >
                            <div className="aspect-[16/10] bg-[var(--karya-surface-muted)] w-full overflow-hidden relative">
                              <CarImage
                                src={item.image_url}
                                brand={item.brand}
                                model={item.model}
                                alt={`${item.brand} ${item.model}`}
                                className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                              />
                              {active && (
                                <span className="absolute top-2 left-2 w-6 h-6 rounded-full bg-[var(--karya-action)] text-white flex items-center justify-center shadow-xs">
                                  <Check className="w-3.5 h-3.5" />
                                </span>
                              )}
                            </div>
                            <div className="p-2.5 sm:p-3 space-y-0.5">
                              <div className="text-xs sm:text-sm font-extrabold text-[var(--karya-primary)] truncate">
                                {item.brand} {item.model}
                              </div>
                              <div className="text-[11px] text-[var(--karya-text-muted)] truncate">
                                {item.category} · {item.seats} مقاعد
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </>
              ) : (
                selectedModel && (
                  <div className="space-y-4">
                    {/* Selected Model Preview Strip */}
                    <div className="rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] p-3 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <CarImage
                          src={selectedModel.image_url}
                          brand={selectedModel.brand}
                          model={selectedModel.model}
                          alt={`${selectedModel.brand} ${selectedModel.model}`}
                          className="w-20 h-14 rounded-lg object-cover border border-[var(--karya-border)] bg-white shrink-0"
                        />
                        <div className="min-w-0">
                          <div className="text-sm sm:text-base font-extrabold text-[var(--karya-primary)] truncate">
                            {selectedModel.brand} {selectedModel.model}
                          </div>
                          <div className="text-xs text-[var(--karya-text-muted)]">
                            {selectedModel.category} · {selectedModel.seats} مقاعد · الضمانة المختارة: {getDepositTierInfo(selectedDeposit).titleAr}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => setAddStep('select')}
                        className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-[var(--karya-border)] bg-white hover:bg-[var(--karya-surface-muted)] text-[var(--karya-primary)] px-3 py-1.5 text-xs font-bold transition-colors"
                      >
                        <ChevronRight className="w-3.5 h-3.5" />
                        <span>تغيير الموديل</span>
                      </button>
                    </div>

                    {/* Daily Price + Quick Chips + Smart Price Alert */}
                    <div className="space-y-2.5">
                      <label
                        htmlFor="modal-daily-price"
                        className="block text-xs sm:text-sm font-extrabold text-[var(--karya-primary)]"
                      >
                        السعر اليومي (بالدرهم)
                      </label>
                      <div className="grid grid-cols-3 gap-2">
                        {[200, 250, 300, 350, 400, 450].map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => setDailyPrice(String(preset))}
                            className={`min-h-[40px] px-2.5 py-1.5 rounded-lg text-xs font-mono-tabular font-bold border transition-colors ${
                              Number(dailyPrice) === preset
                                ? 'border-[var(--karya-action)] bg-[var(--karya-action-soft)] text-[var(--karya-primary)] ring-1 ring-[var(--karya-action)]/30'
                                : 'border-[var(--karya-border)] bg-[var(--karya-bg)] text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]'
                            }`}
                          >
                            {preset} DH
                          </button>
                        ))}
                      </div>
                      <input
                        id="modal-daily-price"
                        required
                        type="number"
                        min={1}
                        placeholder="حدد سعراً آخر مناسباً لك (درهم/يوم)"
                        value={dailyPrice}
                        onChange={(e) => setDailyPrice(e.target.value)}
                        className="w-full min-h-[46px] rounded-lg border border-[var(--karya-border)] bg-white px-3.5 py-2 text-sm sm:text-base font-mono-tabular font-bold text-[var(--karya-primary)] placeholder:text-xs placeholder:font-sans placeholder:font-normal placeholder:text-[var(--karya-text-muted)] focus:border-[var(--karya-action)] focus:outline-none"
                      />

                      {modalPriceBenchmark && modalPriceBenchmark.tier !== 'insufficient_data' && (modalPriceBenchmark.agencyWarning || modalPriceBenchmark.customerLabel) && (
                        <div
                          className={`rounded-xl border px-3.5 py-2.5 text-xs flex items-start gap-2 ${
                            modalPriceBenchmark.tier === 'high'
                              ? 'bg-amber-50 border-amber-200 text-amber-900'
                              : modalPriceBenchmark.tier === 'competitive'
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                                : 'bg-[var(--karya-bg)] border-[var(--karya-border)] text-[var(--karya-text-muted)]'
                          }`}
                        >
                          <TrendingUp className="w-4 h-4 shrink-0 mt-0.5" />
                          <span>
                            {modalPriceBenchmark.agencyWarning ||
                              `${modalPriceBenchmark.customerLabel} (متوسط السوق: ${modalPriceBenchmark.medianPrice} درهم/يوم)`}
                          </span>
                        </div>
                      )}
                    </div>

                    {/* Partner-selected financial guarantee: any value from 0 to platform cap */}
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs sm:text-sm font-extrabold text-[var(--karya-primary)]">
                          سياسة الضمانة المالية لهذه السيارة
                        </span>
                        <span className="text-[11px] font-bold text-[var(--karya-text-muted)] font-mono-tabular">
                          الحد الأقصى المعتمد: {settings.max_deposit_amount} DH
                        </span>
                      </div>

                      <div className="space-y-2">
                        <label htmlFor="new-car-deposit" className="block text-xs font-bold text-[var(--karya-primary)]">
                          المبلغ الذي تختاره لهذه السيارة (درهم)
                        </label>
                        <input
                          id="new-car-deposit"
                          type="number"
                          min={0}
                          max={settings.max_deposit_amount}
                          step={0.01}
                          inputMode="decimal"
                          value={selectedDeposit}
                          onChange={(e) => setSelectedDeposit(e.target.value === '' ? Number.NaN : Number(e.target.value))}
                          className="w-full min-h-[46px] rounded-lg border border-[var(--karya-border)] bg-white px-3.5 py-2 text-sm font-mono-tabular font-bold text-[var(--karya-primary)] focus:border-[var(--karya-action)] focus:outline-none"
                        />
                        <div className="flex flex-wrap gap-2">
                          {[0, 1000, 2000, 3000].filter((amount) => amount <= settings.max_deposit_amount).map((amount) => (
                            <button
                              key={amount}
                              type="button"
                              onClick={() => setSelectedDeposit(amount)}
                              className={`rounded-lg border px-3 py-1.5 text-[11px] font-bold ${
                                selectedDeposit === amount
                                  ? 'border-[var(--karya-action)] bg-[var(--karya-action-soft)] text-[var(--karya-primary)]'
                                  : 'border-[var(--karya-border)] bg-white text-[var(--karya-text-muted)]'
                              }`}
                            >
                              {amount === 0 ? 'بدون ضمانة' : `${amount} DH`}
                            </button>
                          ))}
                        </div>
                        <p className="text-[11px] text-[var(--karya-text-muted)]">
                          يمكنك إدخال أي مبلغ، بما في ذلك المبالغ الوسيطة، من 0 إلى {settings.max_deposit_amount} درهم.
                        </p>
                      </div>

                      {/* Smart non-mandatory commercial advisory */}
                      <div className="rounded-xl bg-[var(--karya-accent-soft)]/50 border border-[var(--karya-accent)]/35 p-3.5 space-y-2 text-xs text-[var(--karya-primary)]">
                        <div className="flex items-center gap-2">
                          <Lightbulb className="w-4 h-4 text-[var(--karya-accent)] shrink-0" />
                          <p className="font-extrabold">{AGENCY_DEPOSIT_TIP_PRIMARY}</p>
                        </div>
                        <ul className="space-y-1.5 pr-6 list-disc text-[11.5px] leading-relaxed text-[var(--karya-text)]">
                          {AGENCY_DEPOSIT_TIPS.map((tip) => (
                            <li key={tip}>{tip}</li>
                          ))}
                        </ul>
                        <p className="text-[11px] text-[var(--karya-text-muted)] pr-6 font-medium pt-0.5 border-t border-[var(--karya-accent)]/20">
                          {AGENCY_DEPOSIT_TIP_SECONDARY} · سياسة المنصة: {settings.cheque_policy_note}
                        </p>
                      </div>
                    </div>

                    {/* Fuel & Transmission Segmented Controls + Year & Color */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      <div>
                        <span className="block text-xs font-bold text-[var(--karya-primary)] mb-1.5">
                          نوع الوقود
                        </span>
                        <div className="grid grid-cols-3 gap-1.5">
                          {(
                            [
                              { value: 'diesel', label: 'ديزل' },
                              { value: 'essence', label: 'بنزين' },
                              { value: 'hybrid', label: 'هجين' },
                            ] as const
                          ).map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() => setFuelType(opt.value)}
                              className={`min-h-[42px] rounded-lg border text-xs font-bold transition-colors ${
                                fuelType === opt.value
                                  ? 'border-[var(--karya-action)] bg-[var(--karya-action-soft)] text-[var(--karya-primary)]'
                                  : 'border-[var(--karya-border)] bg-[var(--karya-bg)] text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <span className="block text-xs font-bold text-[var(--karya-primary)] mb-1.5">
                          ناقل الحركة
                        </span>
                        <div className="grid grid-cols-2 gap-1.5">
                          {(
                            [
                              { value: 'manual', label: 'يدوي (Manuelle)' },
                              { value: 'automatic', label: 'أوتوماتيك (Auto)' },
                            ] as const
                          ).map((opt) => (
                            <button
                              key={opt.value}
                              type="button"
                              onClick={() => setTransmission(opt.value)}
                              className={`min-h-[42px] rounded-lg border text-xs font-bold transition-colors ${
                                transmission === opt.value
                                  ? 'border-[var(--karya-action)] bg-[var(--karya-action-soft)] text-[var(--karya-primary)]'
                                  : 'border-[var(--karya-border)] bg-[var(--karya-bg)] text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div>
                        <label
                          htmlFor="modal-model-year"
                          className="block text-xs font-bold text-[var(--karya-primary)] mb-1.5"
                        >
                          سنة الصنع
                        </label>
                        <input
                          id="modal-model-year"
                          type="number"
                          min={2015}
                          max={2027}
                          value={modelYear}
                          onChange={(e) => setModelYear(Number(e.target.value))}
                          className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] bg-white px-3.5 py-2 text-sm font-mono-tabular text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="modal-car-color"
                          className="block text-xs font-bold text-[var(--karya-primary)] mb-1.5"
                        >
                          اللون (اختياري)
                        </label>
                        <input
                          id="modal-car-color"
                          type="text"
                          placeholder="أبيض، رمادي، أسود..."
                          value={color}
                          onChange={(e) => setColor(e.target.value)}
                          className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] bg-white px-3.5 py-2 text-sm text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
                        />
                      </div>
                    </div>

                    {/* Live Net Handover Calculator */}
                    <div className="rounded-xl bg-[var(--karya-bg)] border border-[var(--karya-border)] p-3.5 sm:p-4 space-y-2.5">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-center">
                        <div>
                          <div className="text-[11px] font-semibold text-[var(--karya-text-muted)]">
                            مستحقات الوكالة يومياً ({agencyPayoutPct}%)
                          </div>
                          <div className="text-base sm:text-lg font-bold text-[var(--karya-action)] font-mono-tabular mt-0.5">
                            {formatDH(Math.max(0, Number(dailyPrice) || 0) * agencyPayoutRate)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] font-semibold text-[var(--karya-text-muted)]">
                            مستحقات الوكالة لأقل حجز (3 أيام — {agencyPayoutPct}%)
                          </div>
                          <div className="text-base sm:text-lg font-bold text-[var(--karya-primary)] font-mono-tabular mt-0.5">
                            {formatDH(Math.max(0, Number(dailyPrice) || 0) * 3 * agencyPayoutRate)}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] font-semibold text-[var(--karya-text-muted)]">
                            الضمانة المالية المختارة
                          </div>
                          <div className="text-sm font-bold text-[var(--karya-text)] font-mono-tabular mt-0.5">
                            {selectedDeposit === 0
                              ? 'الكراء بدون ضمانة مالية (0 درهم)'
                              : formatDH(selectedDeposit)}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-start gap-2 pt-2 border-t border-[var(--karya-border)] text-xs text-[var(--karya-text-muted)] leading-relaxed">
                        <TrendingUp className="w-4 h-4 text-[var(--karya-accent)] shrink-0 mt-0.5" />
                        <span>
                          <strong className="text-[var(--karya-text)]">مرونة كاملة في العرض:</strong>{' '}
                          يمكنك تعديل السعر اليومي أو مستوى الضمانة المالية لهذه السيارة في أي وقت من لوحة الأسطول.
                        </span>
                      </div>
                    </div>

                    {errMsg && (
                      <div role="alert" className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-700 font-semibold">
                        {errMsg}
                      </div>
                    )}
                  </div>
                )
              )}
            </div>

            {/* Modal Sticky Footer */}
            <div className="px-4 sm:px-6 py-3.5 border-t border-[var(--karya-border)] bg-[var(--karya-surface)] flex items-center justify-between gap-3 shrink-0">
              {addStep === 'select' ? (
                <>
                  <button
                    key="btn-step-select-cancel"
                    type="button"
                    onClick={() => setShowAddModal(false)}
                    className="min-h-[44px] px-4 py-2 text-xs sm:text-sm font-bold text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]"
                  >
                    إلغاء
                  </button>
                  <button
                    key="btn-step-select-continue"
                    type="button"
                    disabled={!selectedModel}
                    onClick={(e) => {
                      e.preventDefault();
                      if (!selectedModel) return;
                      if (document.activeElement instanceof HTMLElement) {
                        document.activeElement.blur();
                      }
                      setAddStep('configure');
                    }}
                    className="min-h-[44px] rounded-xl bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] disabled:opacity-50 disabled:cursor-not-allowed text-white px-5 py-2.5 text-xs sm:text-sm font-extrabold inline-flex items-center gap-2 transition-colors"
                  >
                    <span>
                      {selectedModel
                        ? `متابعة مع ${selectedModel.brand} ${selectedModel.model}`
                        : 'اختر سيارة للمتابعة'}
                    </span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    key="btn-step-configure-back"
                    type="button"
                    disabled={saving}
                    onClick={() => {
                      if (document.activeElement instanceof HTMLElement) {
                        document.activeElement.blur();
                      }
                      setAddStep('select');
                    }}
                    className="min-h-[44px] rounded-xl border border-[var(--karya-border)] bg-[var(--karya-surface)] hover:bg-[var(--karya-bg)] text-[var(--karya-primary)] px-4 py-2 text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 transition-colors"
                  >
                    <ChevronRight className="w-4 h-4" />
                    <span>رجوع</span>
                  </button>
                  <button
                    key="btn-step-configure-submit"
                    type="submit"
                    disabled={saving || !selectedModel}
                    className="min-h-[44px] rounded-xl bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] disabled:opacity-60 text-white px-5 py-2.5 text-xs sm:text-sm font-extrabold inline-flex items-center gap-2 transition-colors"
                  >
                    {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                    <span>نشر السيارة في أسطولي</span>
                  </button>
                </>
              )}
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

/* ============================================================================
   3. BOOKINGS MANAGER (CLOUD SYNCED BY PHONE + PIN)
   ============================================================================ */
function formatElapsedPendingAr(createdAt?: string | null): string {
  if (!createdAt) return 'طلب حديث';
  const createdMs = new Date(createdAt).getTime();
  if (Number.isNaN(createdMs)) return 'طلب حديث';
  const diffMinutes = Math.max(0, Math.floor((Date.now() - createdMs) / 60_000));
  if (diffMinutes < 1) return 'منذ أقل من دقيقة';
  if (diffMinutes < 60) return `منذ ${diffMinutes} دقيقة`;
  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `منذ ${diffHours} ساعة`;
  const diffDays = Math.floor(diffHours / 24);
  return `منذ ${diffDays} يوم`;
}

const AgencyBookingsManager: React.FC<{
  agencyId: string;
  agency: AgencyProfile | null;
  bookings: AgencyBookingRecord[];
  cars?: CarOffer[];
  settings: PlatformSettings;
  onRefresh: () => void;
  title?: string;
}> = ({ agencyId, agency, bookings, cars = [], settings, onRefresh, title = 'الحجوزات والطلبات الواردة' }) => {
  const [statusFilter, setStatusFilter] = useState<'all' | 'prealert' | 'verified' | 'closed'>('all');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [disputeOpenId, setDisputeOpenId] = useState<string | null>(null);
  const [actionErr, setActionErr] = useState<string | null>(null);
  const [unavailableGuardBooking, setUnavailableGuardBooking] = useState<AgencyBookingRecord | null>(null);
  const [disableCarOnUnavailable, setDisableCarOnUnavailable] = useState(true);
  const unavailableModalRef = useRef<HTMLDivElement | null>(null);
  const unavailableCloseRef = useRef<HTMLButtonElement | null>(null);
  const [handoverModal, setHandoverModal] = useState<{
    booking: AgencyBookingRecord;
    mode: 'deliver' | 'return';
  } | null>(null);
  const [odometerKm, setOdometerKm] = useState('');
  const [fuelLevel, setFuelLevel] = useState<'1/4' | '1/2' | '3/4' | '4/4'>('4/4');
  const [checklistNotes, setChecklistNotes] = useState('');
  const [checkedInspectionIds, setCheckedInspectionIds] = useState<string[]>([]);
  const handoverFormRef = useRef<HTMLFormElement | null>(null);
  const handoverCloseRef = useRef<HTMLButtonElement | null>(null);

  const [voucherPanelOpen, setVoucherPanelOpen] = useState(false);
  const [voucherLookupInput, setVoucherLookupInput] = useState('');
  const [voucherVerifying, setVoucherVerifying] = useState(false);
  const [voucherVerifyErr, setVoucherVerifyErr] = useState<string | null>(null);
  const [voucherVerification, setVoucherVerification] =
    useState<AgencyVoucherVerificationResult | null>(null);
  const [selectedContractBooking, setSelectedContractBooking] = useState<AgencyBookingRecord | null>(null);

  const minLicenseLabel = formatLicenseYearsLabelAr(settings.min_license_years);

  const preAlertCount = bookings.filter(
    (b) => b.status === 'pending_payment' || b.status === 'payment_uploaded',
  ).length;
  const activeCount = bookings.filter((b) =>
    [
      'payment_verified',
      'confirmed',
      'ready_for_pickup',
      'car_delivered',
      'rental_in_progress',
    ].includes(b.status),
  ).length;
  const closedCount = bookings.filter((b) =>
    ['returned', 'completed', 'refund_requested', 'refunded', 'cancelled', 'rejected', 'disputed'].includes(
      b.status,
    ),
  ).length;

  const filteredBookings = useMemo(() => {
    if (statusFilter === 'prealert') {
      return bookings.filter(
        (b) => b.status === 'pending_payment' || b.status === 'payment_uploaded',
      );
    }
    if (statusFilter === 'verified') {
      return bookings.filter((b) =>
        [
          'payment_verified',
          'confirmed',
          'ready_for_pickup',
          'car_delivered',
          'rental_in_progress',
        ].includes(b.status),
      );
    }
    if (statusFilter === 'closed') {
      return bookings.filter((b) =>
        [
          'returned',
          'completed',
          'refund_requested',
          'refunded',
          'cancelled',
          'rejected',
          'disputed',
        ].includes(b.status),
      );
    }
    return bookings;
  }, [bookings, statusFilter]);

  const handlePrecheck = async (bookingId: string, ackStatus: 'available' | 'unavailable') => {
    setBusyId(bookingId);
    setActionErr(null);
    try {
      await agencyFetchJson('/api/agency/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'respond_precheck',
          payload: {
            bookingId,
            ackStatus,
            note: ackStatus === 'unavailable' ? 'الوكالة أبلغت عن عدم توفر السيارة' : null,
          },
        }),
      });
      onRefresh();
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : 'تعذر إرسال رد الوكالة.');
    } finally {
      setBusyId(null);
    }
  };

  const openUnavailableGuard = (booking: AgencyBookingRecord) => {
    setActionErr(null);
    const linkedCar = cars.find((c) => c.id === booking.agency_car_id);
    setDisableCarOnUnavailable(!linkedCar || linkedCar.status === 'available');
    setUnavailableGuardBooking(booking);
  };

  useModalAccessibility({
    isOpen: Boolean(unavailableGuardBooking),
    onClose: () => {
      if (!unavailableGuardBooking || busyId !== unavailableGuardBooking.id) {
        setUnavailableGuardBooking(null);
      }
    },
    containerRef: unavailableModalRef,
    initialFocusRef: unavailableCloseRef,
    canClose: !unavailableGuardBooking || busyId !== unavailableGuardBooking.id,
  });

  const handleConfirmUnavailability = async (mode: 'unavailable' | 'reject') => {
    if (!unavailableGuardBooking) return;
    const booking = unavailableGuardBooking;
    setBusyId(booking.id);
    setActionErr(null);
    try {
      if (mode === 'unavailable') {
        await agencyFetchJson('/api/agency/action', {
          method: 'POST',
          body: JSON.stringify({
            action: 'respond_precheck',
            payload: {
              bookingId: booking.id,
              ackStatus: 'unavailable',
              note: 'الوكالة أبلغت عن عدم توفر السيارة',
            },
          }),
        });
      } else {
        await agencyFetchJson('/api/agency/action', {
          method: 'POST',
          body: JSON.stringify({
            action: 'reject_booking',
            payload: {
              bookingId: booking.id,
            },
          }),
        });
      }

      const linkedCar = cars.find((c) => c.id === booking.agency_car_id);
      if (
        disableCarOnUnavailable &&
        booking.agency_car_id &&
        (!linkedCar || linkedCar.status === 'available')
      ) {
        try {
          await agencyFetchJson('/api/agency/action', {
            method: 'POST',
            body: JSON.stringify({
              action: 'update_car',
              payload: {
                carId: booking.agency_car_id,
                status: 'unavailable',
              },
            }),
          });
        } catch {
          // Non-fatal if car status update fails after booking precheck/rejection
        }
      }

      setUnavailableGuardBooking(null);
      onRefresh();
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : 'تعذر تنفيذ الإجراء.');
    } finally {
      setBusyId(null);
    }
  };

  const handleLifecycleAction = async (
    actionName:
      | 'reject_booking'
      | 'confirm_booking'
      | 'ready_for_pickup'
      | 'mark_rental_in_progress',
    bookingId: string,
    extraPayload?: Record<string, unknown>,
  ) => {
    setBusyId(bookingId);
    setActionErr(null);
    try {
      await agencyFetchJson('/api/agency/action', {
        method: 'POST',
        body: JSON.stringify({
          action: actionName,
          payload: {
            bookingId,
            ...(extraPayload || {}),
          },
        }),
      });
      onRefresh();
      return true;
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : 'تعذر تحديث حالة الحجز.');
      return false;
    } finally {
      setBusyId(null);
    }
  };

  const openHandoverModal = (booking: AgencyBookingRecord, mode: 'deliver' | 'return') => {
    const existing = mode === 'deliver' ? booking.delivery_checklist : booking.return_checklist;
    setOdometerKm(existing?.odometerKm || '');
    setFuelLevel(
      (existing?.fuelLevel as '1/4' | '1/2' | '3/4' | '4/4' | undefined) || '4/4',
    );
    setChecklistNotes(existing?.notes || '');
    setCheckedInspectionIds(
      existing?.checkedIds && existing.checkedIds.length > 0
        ? existing.checkedIds
        : HANDOVER_INSPECTION_ITEMS.map((item) => item.id),
    );
    setHandoverModal({ booking, mode });
  };

  const handleSubmitHandoverModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!handoverModal) return;

    const checklist: HandoverChecklistSnapshot = {
      checkedIds: checkedInspectionIds,
      odometerKm: odometerKm.trim(),
      fuelLevel,
      notes: checklistNotes.trim(),
      recordedBy: 'agency',
      recordedAt: new Date().toISOString(),
    };

    const { booking, mode } = handoverModal;
    setBusyId(booking.id);
    setActionErr(null);

    try {
      await agencyFetchJson('/api/agency/action', {
        method: 'POST',
        body: JSON.stringify({
          action: mode === 'deliver' ? 'confirm_car_delivery' : 'confirm_car_return',
          payload: {
            bookingId: booking.id,
            checklist,
          },
        }),
      });
      setHandoverModal(null);
      onRefresh();
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : 'تعذر حفظ المحضر.');
    } finally {
      setBusyId(null);
    }
  };

  const handleReportIssue = async (
    bookingId: string,
    issueType: 'invalid_license' | 'customer_no_show',
  ) => {
    setBusyId(bookingId);
    setActionErr(null);
    const note =
      issueType === 'invalid_license'
        ? `رخصة سياقة أقل من ${minLicenseLabel} أو بيانات غير مطابقة عند التسليم`
        : 'تغيب العميل عن موعد استلام السيارة';
    try {
      await agencyFetchJson('/api/agency/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'report_customer_issue',
          payload: {
            bookingId,
            issueType,
            note,
          },
        }),
      });
      setDisputeOpenId(null);
      onRefresh();
    } catch (err) {
      setActionErr(err instanceof Error ? err.message : 'تعذر تسجيل البلاغ.');
    } finally {
      setBusyId(null);
    }
  };

  useModalAccessibility({
    isOpen: Boolean(handoverModal),
    onClose: () => {
      if (!handoverModal || busyId !== handoverModal.booking.id) {
        setHandoverModal(null);
      }
    },
    containerRef: handoverFormRef,
    initialFocusRef: handoverCloseRef,
    canClose: !handoverModal || busyId !== handoverModal.booking.id,
  });

  const handleVerifyVoucher = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = voucherLookupInput.trim();
    if (!cleaned) {
      setVoucherVerifyErr('يرجى إدخال رمز الحجز (KRY-...) أو لصق رمز التحقق QR.');
      setVoucherVerification(null);
      return;
    }

    setVoucherVerifying(true);
    setVoucherVerifyErr(null);
    setVoucherVerification(null);
    try {
      const res = await agencyFetchJson<{
        ok?: boolean;
        verification?: AgencyVoucherVerificationResult;
      }>('/api/agency/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'verify_voucher',
          payload: { lookupInput: cleaned },
        }),
      });
      if (!res.verification) {
        throw new Error('تعذر تأكيد نتيجة التحقق من البطاقة.');
      }
      setVoucherVerification(res.verification);
      onRefresh();
    } catch (err) {
      setVoucherVerifyErr(
        err instanceof Error ? err.message : 'تعذر التحقق من بطاقة الحجز.',
      );
    } finally {
      setVoucherVerifying(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h2 className="text-lg sm:text-xl font-extrabold text-[var(--karya-primary)]">{title}</h2>
          <p className="text-xs text-[var(--karya-text-muted)] mt-0.5">
            تُحجب بيانات العميل قبل التحقق من الدفع وبعد إغلاق الحجز لحماية الخصوصية · تستلم 90% عند التسليم
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          <button
            type="button"
            onClick={() => {
              setVoucherPanelOpen((prev) => !prev);
              setVoucherVerifyErr(null);
            }}
            className={`min-h-[40px] rounded-lg px-3.5 py-2 text-xs font-extrabold inline-flex items-center gap-1.5 shadow-xs transition-colors ${
              voucherPanelOpen
                ? 'bg-[var(--karya-primary)] text-white'
                : 'border border-[var(--karya-action)]/35 bg-[var(--karya-action-soft)] text-[var(--karya-primary)] hover:bg-blue-100/60'
            }`}
          >
            <QrCode className="w-3.5 h-3.5" aria-hidden="true" />
            <span>التحقق من بطاقة حجز (QR)</span>
          </button>

          <button
            type="button"
            onClick={onRefresh}
            className="min-h-[40px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-surface)] hover:bg-[var(--karya-surface-muted)] text-[var(--karya-primary)] px-3.5 py-2 text-xs font-bold inline-flex items-center gap-1.5 shadow-xs transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>تحديث الطلبات</span>
          </button>
        </div>
      </div>

      {voucherPanelOpen && (
        <div className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-action)]/35 p-4 sm:p-5 space-y-3.5 shadow-xs">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm sm:text-base font-extrabold text-[var(--karya-primary)] flex items-center gap-1.5">
                <QrCode className="w-4 h-4 text-[var(--karya-action)]" aria-hidden="true" />
                <span>التحقق الفوري من بطاقة الحجز الموثّقة</span>
              </h3>
              <p className="text-xs text-[var(--karya-text-muted)] mt-0.5">
                أدخل رمز الحجز (مثل KRY-XXXXXX) أو الصق رمز التحقق الممسوح من QR للتحقق المباشر من صحة الحجز والمبلغ المستحق.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setVoucherPanelOpen(false)}
              aria-label="إغلاق أداة التحقق من البطاقة"
              className="w-8 h-8 rounded-lg flex items-center justify-center text-[var(--karya-text-muted)] hover:bg-[var(--karya-bg)]"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <form onSubmit={handleVerifyVoucher} className="flex flex-col sm:flex-row gap-2.5">
            <input
              type="text"
              dir="ltr"
              value={voucherLookupInput}
              onChange={(e) => setVoucherLookupInput(e.target.value)}
              placeholder="KRY-XXXXXX أو KRYV1...."
              aria-label="رمز الحجز أو رمز التحقق QR"
              className="flex-1 min-h-[44px] rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] px-3.5 py-2 text-sm font-mono focus:bg-white focus:border-[var(--karya-action)] focus:outline-none"
            />
            <button
              type="submit"
              disabled={voucherVerifying}
              className="min-h-[44px] rounded-xl bg-[var(--karya-primary)] hover:bg-[var(--karya-primary-hover)] disabled:opacity-60 text-white px-5 py-2 text-xs sm:text-sm font-extrabold inline-flex items-center justify-center gap-2 transition-colors shrink-0"
            >
              {voucherVerifying ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <ShieldCheck className="w-4 h-4 text-[var(--karya-accent)]" />
              )}
              <span>تحقق الآن</span>
            </button>
          </form>

          {voucherVerifyErr && (
            <div role="alert" className="rounded-xl bg-red-50 border border-red-200 px-4 py-2.5 text-xs sm:text-sm text-red-700 font-semibold">
              {voucherVerifyErr}
            </div>
          )}

          {voucherVerification && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-emerald-900 font-extrabold text-sm">
                  <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0" aria-hidden="true" />
                  <span>بطاقة حجز موثّقة وأصلية</span>
                  <span className="font-mono-tabular text-xs bg-white border border-emerald-200 px-2 py-0.5 rounded-md">
                    {voucherVerification.booking_code}
                  </span>
                </div>
                <span className="text-[11px] font-bold text-emerald-800 bg-white border border-emerald-200 px-2.5 py-0.5 rounded-md">
                  عدد مرات التحقق: {voucherVerification.voucher_verified_count}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div>
                  <div className="text-[var(--karya-text-muted)]">السيارة والمدة</div>
                  <div className="font-extrabold text-[var(--karya-primary)] mt-0.5">
                    {voucherVerification.car_label} · {voucherVerification.days} أيام
                  </div>
                </div>
                <div>
                  <div className="text-[var(--karya-text-muted)]">المتبقي عند الاستلام</div>
                  <div className="font-mono-tabular font-extrabold text-[var(--karya-action)] mt-0.5">
                    {formatDH(voucherVerification.agency_payout_amount)}
                  </div>
                </div>
                <div>
                  <div className="text-[var(--karya-text-muted)]">الضمانة المالية</div>
                  <div className="font-extrabold text-[var(--karya-primary)] mt-0.5">
                    {voucherVerification.deposit_amount === 0
                      ? 'بدون ضمانة'
                      : formatDH(voucherVerification.deposit_amount)}
                  </div>
                </div>
                <div>
                  <div className="text-[var(--karya-text-muted)]">الحالة الحالية</div>
                  <div className="font-bold text-[var(--karya-primary)] mt-0.5">
                    {getBookingStatusLabelAr(voucherVerification.status)}
                  </div>
                </div>
              </div>

              {!voucherVerification.pii_masked && (voucherVerification.customer_name || voucherVerification.customer_phone) ? (
                <div className="text-xs text-emerald-950 border-t border-emerald-200/80 pt-2 flex flex-wrap items-center gap-3">
                  {voucherVerification.customer_name && (
                    <span>
                      الزبون: <strong>{voucherVerification.customer_name}</strong>
                    </span>
                  )}
                  {voucherVerification.customer_phone && (
                    <span>
                      الهاتف: <strong dir="ltr" className="font-mono">{voucherVerification.customer_phone}</strong>
                    </span>
                  )}
                </div>
              ) : (
                <div className="text-[11px] text-[var(--karya-text-muted)] border-t border-emerald-200/80 pt-2">
                  بيانات العميل محجوبة تلقائياً بعد إغلاق الحجز لحماية الخصوصية.
                </div>
              )}

              {/* Verified Handover Protocol Status */}
              {(voucherVerification.delivery_checklist || voucherVerification.return_checklist) && (
                <div className="rounded-lg bg-white border border-emerald-200 p-3 space-y-2 text-xs text-emerald-950">
                  <div className="flex items-center justify-between font-bold text-[11.5px] border-b border-emerald-100 pb-1.5">
                    <span className="flex items-center gap-1.5">
                      <FileCheck2 className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
                      <span>محضر فحص وتسليم السيارة المسجل في المنصة:</span>
                    </span>
                    <span className="text-[10px] text-emerald-800 bg-emerald-50 px-2 py-0.5 rounded border border-emerald-200">
                      معتمد رقمياً
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                    {voucherVerification.delivery_checklist && (
                      <div className="bg-slate-50 rounded p-2 border border-slate-100 space-y-0.5">
                        <div className="font-bold text-slate-800">التسليم:</div>
                        <div>العداد: <strong className="font-mono-tabular">{voucherVerification.delivery_checklist.odometerKm || 'غير مسجل'} كم</strong></div>
                        <div>الوقود: <strong>{formatFuelLevelAr(voucherVerification.delivery_checklist.fuelLevel)}</strong></div>
                        <div>النقاط المفحوصة: <strong>{voucherVerification.delivery_checklist.checkedIds?.length ?? 0}/{HANDOVER_INSPECTION_ITEMS.length}</strong></div>
                        {voucherVerification.delivery_checklist.notes && (
                          <div className="text-slate-500 italic truncate mt-0.5">«{voucherVerification.delivery_checklist.notes}»</div>
                        )}
                      </div>
                    )}

                    {voucherVerification.return_checklist ? (
                      <div className="bg-slate-50 rounded p-2 border border-slate-100 space-y-0.5">
                        <div className="font-bold text-slate-800">الإرجاع:</div>
                        <div>العداد: <strong className="font-mono-tabular">{voucherVerification.return_checklist.odometerKm || 'غير مسجل'} كم</strong></div>
                        <div>الوقود: <strong>{formatFuelLevelAr(voucherVerification.return_checklist.fuelLevel)}</strong></div>
                        <div>النقاط المفحوصة: <strong>{voucherVerification.return_checklist.checkedIds?.length ?? 0}/{HANDOVER_INSPECTION_ITEMS.length}</strong></div>
                        {voucherVerification.return_checklist.notes && (
                          <div className="text-slate-500 italic truncate mt-0.5">«{voucherVerification.return_checklist.notes}»</div>
                        )}
                      </div>
                    ) : (
                      <div className="bg-slate-50/60 rounded p-2 border border-dashed border-slate-200 flex items-center justify-center text-[10.5px] text-slate-400">
                        لم يتم تسجيل محضر الإرجاع بعد
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {bookings.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { key: 'all', label: `الكل (${bookings.length})` },
              { key: 'prealert', label: `بانتظار التأكيد (${preAlertCount})` },
              { key: 'verified', label: `نشط وجاري التسليم (${activeCount})` },
              { key: 'closed', label: `مكتمل / مرفوض / ملغى (${closedCount})` },
            ] as const
          ).map((f) => (
            <button
              key={f.key}
              type="button"
              onClick={() => setStatusFilter(f.key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                statusFilter === f.key
                  ? 'bg-[var(--karya-primary)] text-white'
                  : 'bg-[var(--karya-surface)] border border-[var(--karya-border)] text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]'
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
      )}

      {!handoverModal && actionErr && (
        <div role="alert" className="rounded-xl bg-red-50 border border-red-200 px-4 py-2.5 text-xs sm:text-sm text-red-700">
          {actionErr}
        </div>
      )}

      {filteredBookings.length === 0 ? (
        <div className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] shadow-xs p-10 text-center text-sm text-[var(--karya-text-muted)]">
          لا توجد طلبات أو حجوزات في هذه القائمة حالياً.
        </div>
      ) : (
        <div className="space-y-4">
          {filteredBookings.map((rawBooking) => {
            const b = sanitizeAgencyBookingPii(rawBooking, agencyId);
            const canViewPii = canAgencyViewCustomerPii(b.status, b.agency_id, agencyId);
            const isMaskedPreAlert =
              b.status === 'pending_payment' || b.status === 'payment_uploaded';
            const hasUrgentAlert =
              Boolean(b.dispute_flag) || b.agency_ack_status === 'unavailable';
            const isMissedPickup = b.dispute_flag === 'customer_no_show';
            const depositTier = getDepositTierInfo(Number(b.deposit_amount ?? 0));

            const formattedDelivery = (() => {
              const dt = new Date(b.delivery_at);
              return Number.isNaN(dt.getTime())
                ? b.delivery_at
                : dt.toLocaleDateString('ar-MA', {
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  });
            })();

            return (
              <article
                key={b.id}
                className={`bg-[var(--karya-surface)] rounded-xl overflow-hidden transition-all ${
                  hasUrgentAlert
                    ? 'border-2 border-red-500 shadow-xs'
                    : isMaskedPreAlert
                      ? 'border-2 border-amber-300 shadow-xs'
                      : 'border border-[var(--karya-border)] shadow-xs hover:border-[var(--karya-primary)]/30'
                }`}
              >
                {hasUrgentAlert && (
                  <div className="bg-red-600 text-white px-4 py-2 flex items-center justify-between gap-2 text-xs font-extrabold">
                    <span className="flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 shrink-0" />
                      <span>
                        {isMissedPickup
                          ? 'تنبيه عاجل: تغيب العميل عن موعد استلام السيارة'
                          : b.dispute_flag === 'invalid_license'
                            ? `تنبيه عاجل: رخصة العميل غير مطابقة (أقل من ${minLicenseLabel})`
                            : 'السيارة غير متاحة — بانتظار التحويل'}
                      </span>
                    </span>
                    <span className="font-mono-tabular text-[11px] bg-white/20 px-2 py-0.5 rounded">
                      {b.booking_code}
                    </span>
                  </div>
                )}

                <div className="p-4 sm:p-5 space-y-4">
                  {/* TOP CRITICAL INFO BAR */}
                  <div className="flex flex-wrap items-start justify-between gap-3 pb-3.5 border-b border-[var(--karya-border)]">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-base sm:text-lg font-extrabold text-[var(--karya-primary)]">
                          {b.car_brand} {b.car_model}
                        </h3>
                        <span className="font-mono-tabular text-xs font-bold text-[var(--karya-text-muted)] bg-[var(--karya-bg)] border border-[var(--karya-border)] px-2 py-0.5 rounded-md">
                          {b.booking_code}
                        </span>
                        {b.reassigned_at && (
                          <span className="rounded-md bg-[var(--karya-primary-soft)] text-[var(--karya-primary)] px-2 py-0.5 text-[11px] font-bold">
                            حجز محوّل إليكم
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2.5 text-xs text-[var(--karya-text-muted)]">
                        <span className="font-bold text-[var(--karya-primary)]">{formattedDelivery}</span>
                        <span className="text-[var(--karya-border)]">·</span>
                        <span>{b.days} أيام</span>
                        <span className="text-[var(--karya-border)]">·</span>
                        <span className="font-bold text-[var(--karya-primary)]">
                          {getBookingStatusLabelAr(b.status)}
                        </span>
                        <span className="text-[var(--karya-border)]">·</span>
                        <span
                          className={`font-bold px-2 py-0.5 rounded-md border ${
                            Number(b.deposit_amount ?? 0) === 0
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                              : 'bg-[var(--karya-bg)] border-[var(--karya-border)] text-[var(--karya-primary)]'
                          }`}
                        >
                          الضمانة المالية: {depositTier.shortLabelAr}
                        </span>
                      </div>
                    </div>

                    <div className="rounded-xl bg-[var(--karya-bg)] border border-[var(--karya-border)] px-3.5 py-2 text-right sm:text-left shrink-0">
                      <div className="text-[11px] font-semibold text-[var(--karya-text-muted)]">
                        مستحقات الوكالة (90%)
                      </div>
                      <div className="text-lg font-bold text-[var(--karya-primary)] font-mono-tabular">
                        {formatDH(b.agency_payout_amount)}
                      </div>
                    </div>
                  </div>

                  {/* Customer Info / Strict PII Privacy Mask */}
                  {!canViewPii ? (
                    <div className="rounded-xl bg-amber-50/70 border border-amber-200 px-3.5 py-2.5 text-xs text-[var(--karya-text)] flex items-center gap-2">
                      <Lock className="w-4 h-4 text-amber-700 shrink-0" />
                      <span>
                        {isMaskedPreAlert
                          ? 'بيانات الاتصال الشخصية للعميل محجوبة مؤقتاً حتى اعتماد الدفع، وتُكشف للوكالة المسؤولة فقط أثناء مرحلة التسليم النشط.'
                          : 'تم إرجاع السيارة أو إغلاق/إلغاء هذا الطلب — تُحجب بيانات الاتصال الشخصية بعد انتهاء الحجز حمايةً لخصوصية العميل.'}
                      </span>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-[var(--karya-text-muted)] bg-[var(--karya-bg)] border border-[var(--karya-border)] rounded-xl p-3">
                      <div>
                        العميل:{' '}
                        <strong className="text-[var(--karya-primary)] text-sm">{b.customer_name}</strong>
                      </div>
                      <div>
                        الهاتف:{' '}
                        <a
                          href={`tel:${b.customer_phone}`}
                          dir="ltr"
                          className="font-mono font-bold text-[var(--karya-action)] hover:underline"
                        >
                          {b.customer_phone}
                        </a>
                      </div>
                      <div>
                        البطاقة الوطنية:{' '}
                        <span className="font-mono font-semibold text-[var(--karya-primary)]">
                          {b.customer_cin}
                        </span>
                      </div>
                      {b.customer_license_number && (
                        <div>
                          رخصة السياقة:{' '}
                          <span className="font-mono font-semibold text-[var(--karya-primary)]">
                            {b.customer_license_number}
                          </span>
                        </div>
                      )}
                      {b.pickup_location && (
                        <div className="sm:col-span-2">
                          مكان التسليم:{' '}
                          <strong className="text-[var(--karya-primary)]">{b.pickup_location}</strong>
                        </div>
                      )}
                    </div>
                  )}

                  {/* Recorded Handover / Return Checklists */}
                  {(b.delivery_checklist || b.return_checklist) && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                      {b.delivery_checklist && (
                        <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3 space-y-1">
                          <div className="font-extrabold text-emerald-900 flex items-center gap-1.5">
                            <ClipboardCheck className="w-3.5 h-3.5" />
                            <span>محضر تسليم السيارة</span>
                          </div>
                          <div className="text-[var(--karya-text)]">
                            الوقود: <strong>{b.delivery_checklist.fuelLevel || '—'}</strong>
                            {b.delivery_checklist.odometerKm && (
                              <> · العداد: {b.delivery_checklist.odometerKm} km</>
                            )}
                          </div>
                          {b.delivery_checklist.notes && (
                            <div className="text-[11px] text-[var(--karya-text-muted)]">
                              {b.delivery_checklist.notes}
                            </div>
                          )}
                        </div>
                      )}
                      {b.return_checklist && (
                        <div className="rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] p-3 space-y-1">
                          <div className="font-extrabold text-[var(--karya-primary)] flex items-center gap-1.5">
                            <ClipboardCheck className="w-3.5 h-3.5 text-[var(--karya-action)]" />
                            <span>محضر إرجاع السيارة</span>
                          </div>
                          <div className="text-[var(--karya-text)]">
                            الوقود: <strong>{b.return_checklist.fuelLevel || '—'}</strong>
                            {b.return_checklist.odometerKm && (
                              <> · العداد: {b.return_checklist.odometerKm} km</>
                            )}
                          </div>
                          {b.return_checklist.notes && (
                            <div className="text-[11px] text-[var(--karya-text-muted)]">
                              {b.return_checklist.notes}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {/* DISTINCT LIFECYCLE ACTION AREA */}
                  {b.status === 'payment_uploaded' && (
                    <div className="pt-1 space-y-2">
                      {b.agency_ack_status === 'available' ? (
                        <div className="text-xs font-extrabold text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-2.5 text-center">
                          أكدتَ توفر السيارة — بانتظار اعتماد الإدارة لوصل التسبيق
                        </div>
                      ) : b.agency_ack_status === 'unavailable' ? (
                        <div className="text-xs font-extrabold text-red-700 bg-red-50 border border-red-200 rounded-xl px-4 py-2.5 text-center">
                          أبلغتَ بعدم التوفر — سيتم تحويل الطلب لوكالة أخرى
                        </div>
                      ) : (
                        <>
                          <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-[11px] font-bold text-amber-900 flex flex-wrap items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5">
                              <Clock className="w-3.5 h-3.5 text-amber-700 shrink-0" aria-hidden="true" />
                              <span>
                                بانتظار تأكيد التوفر المسبق · {formatElapsedPendingAr(b.created_at)}
                              </span>
                            </span>
                            <span className="text-[10.5px] font-semibold text-amber-800">
                              ردّك المبكر يسرّع اعتماد الطلب
                            </span>
                          </div>
                          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                            <button
                              type="button"
                              disabled={busyId === b.id}
                              onClick={() => handlePrecheck(b.id, 'available')}
                              className="flex-1 min-h-[46px] rounded-xl bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] disabled:opacity-60 text-white px-4 py-2.5 text-sm font-extrabold transition-colors flex items-center justify-center gap-2"
                            >
                              <Check className="w-4 h-4" />
                              <span>السيارة متاحة</span>
                            </button>
                            <button
                              type="button"
                              disabled={busyId === b.id}
                              onClick={() => openUnavailableGuard(b)}
                              className="min-h-[46px] rounded-xl border border-red-200 bg-white hover:bg-red-50 disabled:opacity-60 text-red-700 px-4 py-2.5 text-xs sm:text-sm font-bold transition-colors flex items-center justify-center gap-1.5"
                            >
                              <Ban className="w-4 h-4" />
                              <span>غير متاحة / اعتذار</span>
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  )}

                  {(b.status === 'payment_verified' ||
                    b.status === 'confirmed' ||
                    b.status === 'ready_for_pickup') && (
                    <div className="space-y-2.5 pt-1">
                      <div className="flex flex-wrap items-center gap-2">
                        {b.status === 'payment_verified' && (
                          <button
                            type="button"
                            disabled={busyId === b.id}
                            onClick={() => handleLifecycleAction('confirm_booking', b.id)}
                            className="min-h-[44px] rounded-xl border border-[var(--karya-primary)] bg-white hover:bg-[var(--karya-primary-soft)] text-[var(--karya-primary)] px-4 py-2 text-xs sm:text-sm font-extrabold transition-colors"
                          >
                            تأكيد الحجز
                          </button>
                        )}
                        {b.status === 'confirmed' && (
                          <button
                            type="button"
                            disabled={busyId === b.id}
                            onClick={() => handleLifecycleAction('ready_for_pickup', b.id)}
                            className="min-h-[44px] rounded-xl border border-[var(--karya-action)] bg-[var(--karya-action-soft)] hover:bg-[var(--karya-action)]/15 text-[var(--karya-primary)] px-4 py-2 text-xs sm:text-sm font-extrabold transition-colors"
                          >
                            جاهزة للاستلام
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busyId === b.id}
                          onClick={() => openHandoverModal(b, 'deliver')}
                          className="flex-1 min-h-[48px] rounded-xl bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] disabled:opacity-60 text-white px-5 py-2.5 text-sm font-extrabold transition-all flex items-center justify-center gap-2 shadow-xs"
                        >
                          {busyId === b.id ? (
                            <Loader2 className="w-5 h-5 animate-spin" />
                          ) : (
                            <ClipboardCheck className="w-5 h-5" />
                          )}
                          <span>توثيق وتسليم السيارة</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setSelectedContractBooking(b)}
                          className="min-h-[44px] rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 px-4 py-2 text-xs sm:text-sm font-extrabold transition-colors flex items-center gap-1.5 shrink-0 shadow-xs"
                        >
                          <FileText className="w-4 h-4 text-amber-700" />
                          <span>طباعة عقد الكراء الموحد</span>
                        </button>
                      </div>

                      {!b.dispute_flag && (
                        <div className="flex justify-center sm:justify-end">
                          {disputeOpenId === b.id ? (
                            <div className="flex flex-wrap items-center gap-2 justify-center sm:justify-end w-full pt-1">
                              <button
                                type="button"
                                disabled={busyId === b.id}
                                onClick={() => handleReportIssue(b.id, 'customer_no_show')}
                                className="rounded-lg bg-red-600 hover:bg-red-700 text-white px-3.5 py-2 text-xs font-extrabold transition-colors"
                              >
                                تغيب العميل
                              </button>
                              <button
                                type="button"
                                disabled={busyId === b.id}
                                onClick={() => handleReportIssue(b.id, 'invalid_license')}
                                className="rounded-lg bg-red-50 border border-red-200 text-red-700 px-3.5 py-2 text-xs font-bold hover:bg-red-100"
                              >
                                رخصة أقل من {minLicenseLabel}
                              </button>
                              <button
                                type="button"
                                onClick={() => setDisputeOpenId(null)}
                                className="text-xs font-semibold text-[var(--karya-text-muted)] px-2 py-1"
                              >
                                إلغاء
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setDisputeOpenId(b.id)}
                              className="text-xs font-semibold text-[var(--karya-text-muted)] hover:text-red-600 transition-colors"
                            >
                              مشكلة عند التسليم؟ (تغيب العميل / رخصة غير مطابقة)
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  {(b.status === 'car_delivered' || b.status === 'rental_in_progress') && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      {b.status === 'car_delivered' && (
                        <button
                          type="button"
                          disabled={busyId === b.id}
                          onClick={() => handleLifecycleAction('mark_rental_in_progress', b.id)}
                          className="min-h-[44px] rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] hover:bg-[var(--karya-surface-muted)] text-[var(--karya-primary)] px-4 py-2 text-xs font-extrabold"
                        >
                          تحديث الحالة: الكراء قيد التنفيذ
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busyId === b.id}
                        onClick={() => openHandoverModal(b, 'return')}
                        className="flex-1 min-h-[46px] rounded-xl bg-[var(--karya-primary)] hover:bg-[var(--karya-primary-hover)] text-white px-4 py-2.5 text-xs sm:text-sm font-extrabold flex items-center justify-center gap-2"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        <span>تأكيد إرجاع السيارة وإغلاق الحجز</span>
                      </button>
                    </div>
                  )}

                  {(b.status === 'returned' || b.status === 'completed') && (
                    <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-2.5 text-xs font-extrabold text-emerald-800 flex items-center justify-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      <span>تم إرجاع السيارة وإغلاق الحجز بنجاح</span>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Unavailability / Rejection Impact Guard Modal */}
      {unavailableGuardBooking && (
        <div
          className="fixed inset-0 z-50 bg-[#173B57]/60 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
          dir="rtl"
          role="dialog"
          aria-modal="true"
          aria-labelledby="unavailable-guard-modal-title"
          onClick={() =>
            busyId !== unavailableGuardBooking.id && setUnavailableGuardBooking(null)
          }
        >
          <div
            ref={unavailableModalRef}
            onClick={(e) => e.stopPropagation()}
            className="bg-[var(--karya-surface)] w-full sm:max-w-md rounded-t-2xl sm:rounded-xl border border-[var(--karya-border)] shadow-2xl p-5 space-y-4"
          >
            <div className="flex items-start justify-between gap-3 border-b border-[var(--karya-border)] pb-3">
              <div className="flex items-center gap-2">
                <span className="w-8 h-8 rounded-lg bg-red-50 text-red-700 flex items-center justify-center shrink-0">
                  <AlertTriangle className="w-4 h-4" aria-hidden="true" />
                </span>
                <div>
                  <h3
                    id="unavailable-guard-modal-title"
                    className="text-sm sm:text-base font-extrabold text-[var(--karya-primary)]"
                  >
                    تأكيد عدم توفر السيارة ({unavailableGuardBooking.booking_code})
                  </h3>
                  <p className="text-[11px] text-[var(--karya-text-muted)]">
                    {unavailableGuardBooking.car_brand} {unavailableGuardBooking.car_model}
                  </p>
                </div>
              </div>
              <button
                ref={unavailableCloseRef}
                type="button"
                disabled={busyId === unavailableGuardBooking.id}
                onClick={() => setUnavailableGuardBooking(null)}
                aria-label="إغلاق"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-[var(--karya-text-muted)] hover:bg-[var(--karya-bg)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-xs text-amber-950 leading-relaxed space-y-1">
              <p className="font-extrabold">تنبيه الأثر على مؤشر الثقة (Trust Score):</p>
              <p>
                الإبلاغ عن عدم التوفر أو رفض الطلب يسجّل حالة عدم التزام ويخصم نقاطاً من مؤشر الثقة
                (trust_score)، ما قد يؤثر على ترتيب ظهور سياراتك للعملاء.
              </p>
            </div>

            {unavailableGuardBooking.agency_car_id && (
              <label className="flex items-start gap-2.5 rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] p-3 text-xs font-bold text-[var(--karya-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={disableCarOnUnavailable}
                  onChange={(e) => setDisableCarOnUnavailable(e.target.checked)}
                  className="mt-0.5 rounded border-[var(--karya-border)] text-[var(--karya-action)] focus:ring-[var(--karya-action)]"
                />
                <span>
                  تعطيل إعلان هذه السيارة مؤقتاً عن الظهور للعملاء الآن (إذا كانت مؤجرة خارجياً) لمنع تكرار الطلبات عليها.
                </span>
              </label>
            )}

            {actionErr && (
              <div
                role="alert"
                className="rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-xs font-semibold text-red-700"
              >
                {actionErr}
              </div>
            )}

            <div className="space-y-2 pt-1">
              <button
                type="button"
                disabled={busyId === unavailableGuardBooking.id}
                onClick={() => void handleConfirmUnavailability('unavailable')}
                className="w-full min-h-[44px] rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white px-4 py-2.5 text-xs sm:text-sm font-extrabold transition-colors flex items-center justify-center gap-2"
              >
                <Ban className="w-4 h-4" />
                <span>إبلاغ بعدم التوفر (السماح بتحويل الطلب لوكالة بديلة)</span>
              </button>
              <button
                type="button"
                disabled={busyId === unavailableGuardBooking.id}
                onClick={() => void handleConfirmUnavailability('reject')}
                className="w-full min-h-[42px] rounded-xl border border-red-200 bg-white hover:bg-red-50 disabled:opacity-60 text-red-700 px-4 py-2 text-xs font-bold transition-colors"
              >
                رفض الحجز نهائياً (استرداد للعميل)
              </button>
              <button
                type="button"
                disabled={busyId === unavailableGuardBooking.id}
                onClick={() => setUnavailableGuardBooking(null)}
                className="w-full min-h-[40px] rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] hover:bg-[var(--karya-surface-muted)] text-[var(--karya-text-muted)] px-4 py-2 text-xs font-bold transition-colors"
              >
                تراجع وإبقاء الطلب
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Handover / Return Checklist Documentation Modal */}
      {handoverModal && (
        <div
          className="fixed inset-0 z-50 bg-[#173B57]/60 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
          dir="rtl"
          role="dialog"
          aria-modal="true"
          aria-labelledby="handover-modal-title"
          onClick={() => busyId !== handoverModal.booking.id && setHandoverModal(null)}
        >
          <form
            ref={handoverFormRef}
            onSubmit={handleSubmitHandoverModal}
            onClick={(e) => e.stopPropagation()}
            className="bg-[var(--karya-surface)] w-full sm:max-w-xl rounded-t-2xl sm:rounded-xl border border-[var(--karya-border)] shadow-2xl p-5 space-y-4 max-h-[92vh] flex flex-col"
          >
            <div className="flex items-center justify-between gap-2 border-b border-[var(--karya-border)] pb-3 shrink-0">
              <div>
                <h3 id="handover-modal-title" className="text-base font-extrabold text-[var(--karya-primary)] flex items-center gap-2">
                  <FileCheck2 className="w-4 h-4 text-[var(--karya-action)]" aria-hidden="true" />
                  <span>
                    {handoverModal.mode === 'deliver'
                      ? 'محضر فحص وتسليم السيارة (بداية الكراء)'
                      : 'محضر فحص وإرجاع السيارة (إنهاء الكراء)'}
                  </span>
                </h3>
                <p className="text-xs text-[var(--karya-text-muted)] mt-0.5 font-mono-tabular">
                  {handoverModal.booking.booking_code} · {handoverModal.booking.car_brand}{' '}
                  {handoverModal.booking.car_model}
                </p>
              </div>
              <button
                ref={handoverCloseRef}
                type="button"
                disabled={busyId === handoverModal.booking.id}
                onClick={() => setHandoverModal(null)}
                aria-label="إغلاق"
                className="p-1.5 rounded-lg text-[var(--karya-text-muted)] hover:bg-[var(--karya-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-3.5 overflow-y-auto pr-1">
              {/* Return comparison baseline if delivering previously recorded */}
              {handoverModal.mode === 'return' && handoverModal.booking.delivery_checklist && (
                <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3 space-y-1.5 text-xs text-blue-950">
                  <div className="font-bold flex items-center justify-between">
                    <span>محضر التسليم السابق (مرجع المقارنة):</span>
                    <span className="text-[11px] text-blue-800 font-mono-tabular">
                      {handoverModal.booking.delivery_checklist.recordedAt
                        ? new Date(handoverModal.booking.delivery_checklist.recordedAt).toLocaleDateString('ar-MA')
                        : ''}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-[11.5px]">
                    <div>عداد التسليم: <strong className="font-mono-tabular text-blue-900">{handoverModal.booking.delivery_checklist.odometerKm || 'غير مسجل'} كم</strong></div>
                    <div>وقود التسليم: <strong>{formatFuelLevelAr(handoverModal.booking.delivery_checklist.fuelLevel)}</strong></div>
                  </div>
                </div>
              )}

              {/* Odometer and Fuel Inputs */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-[var(--karya-primary)] mb-1 flex items-center gap-1">
                    <Gauge className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                    <span>قراءة العداد (كم)</span>
                  </label>
                  <input
                    type="number"
                    min={0}
                    placeholder="مثال: 45200"
                    value={odometerKm}
                    onChange={(e) => setOdometerKm(e.target.value)}
                    className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] px-3 py-2 text-sm font-mono-tabular focus:border-[var(--karya-action)] focus:outline-none"
                  />
                </div>

                <div>
                  <span className="block text-xs font-bold text-[var(--karya-primary)] mb-1 flex items-center gap-1">
                    <Fuel className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                    <span>مستوى الوقود عند {handoverModal.mode === 'deliver' ? 'التسليم' : 'الإرجاع'}</span>
                  </span>
                  <div className="grid grid-cols-4 gap-1.5">
                    {(['1/4', '1/2', '3/4', '4/4'] as const).map((lvl) => (
                      <button
                        key={lvl}
                        type="button"
                        onClick={() => setFuelLevel(lvl)}
                        className={`min-h-[42px] rounded-lg border text-xs font-mono-tabular font-bold ${
                          fuelLevel === lvl
                            ? 'border-[var(--karya-action)] bg-[var(--karya-action-soft)] text-[var(--karya-primary)]'
                            : 'border-[var(--karya-border)] bg-[var(--karya-bg)] text-[var(--karya-text-muted)] hover:bg-slate-50'
                        }`}
                      >
                        {lvl}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {/* Dynamic Live Mileage and Fuel Comparison upon return */}
              {handoverModal.mode === 'return' &&
                handoverModal.booking.delivery_checklist &&
                (odometerKm.trim() !== '' || fuelLevel) && (() => {
                  const mileage = calculateHandoverMileage(
                    handoverModal.booking.delivery_checklist?.odometerKm,
                    odometerKm,
                  );
                  const fuelComp = compareHandoverFuel(
                    handoverModal.booking.delivery_checklist?.fuelLevel,
                    fuelLevel,
                  );
                  return (
                    <div className="rounded-xl bg-slate-50 border border-slate-200 p-2.5 text-xs space-y-1 text-slate-900">
                      <div className="flex items-center justify-between font-bold">
                        <span>خلاصة المقارنة الفورية:</span>
                        {mileage.isValid && mileage.distanceKm !== null ? (
                          <span className="font-mono-tabular text-emerald-700">
                            المسافة: <strong>{mileage.distanceKm.toLocaleString('ar-MA')} كم</strong>
                          </span>
                        ) : mileage.warning ? (
                          <span className="text-amber-700 text-[11px]">{mileage.warning}</span>
                        ) : null}
                      </div>
                      <div className="text-[11px] text-slate-600">
                        {fuelComp.labelAr}
                      </div>
                    </div>
                  );
                })()}

              {/* 7-Point Inspection Checklist Items */}
              <div className="rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2 border-b border-[var(--karya-border)] pb-2">
                  <span className="text-xs font-bold text-[var(--karya-primary)]">
                    نقاط الفحص والمعاينة المشتركة ({checkedInspectionIds.length} من {HANDOVER_INSPECTION_ITEMS.length})
                  </span>
                  <div className="flex items-center gap-1.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setCheckedInspectionIds(HANDOVER_INSPECTION_ITEMS.map((i) => i.id))}
                      className="text-[var(--karya-action)] hover:underline font-bold"
                    >
                      تحديد الكل (سليمة)
                    </button>
                    <span className="text-slate-300">|</span>
                    <button
                      type="button"
                      onClick={() => setCheckedInspectionIds([])}
                      className="text-[var(--karya-text-muted)] hover:underline"
                    >
                      إلغاء التحديد
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5 max-h-44 overflow-y-auto pr-1">
                  {HANDOVER_INSPECTION_ITEMS.map((item) => {
                    const checked = checkedInspectionIds.includes(item.id);
                    return (
                      <label
                        key={item.id}
                        className={`flex items-start gap-2.5 p-2 rounded-lg border text-xs cursor-pointer transition-colors ${
                          checked
                            ? 'bg-white border-emerald-300 shadow-2xs'
                            : 'bg-white/60 border-[var(--karya-border)] opacity-85 hover:opacity-100'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            setCheckedInspectionIds((prev) =>
                              prev.includes(item.id)
                                ? prev.filter((id) => id !== item.id)
                                : [...prev, item.id],
                            );
                          }}
                          className="mt-0.5 rounded text-[var(--karya-action)] focus:ring-[var(--karya-action)]"
                        />
                        <div className="min-w-0">
                          <div className="font-bold text-[var(--karya-primary)]">{item.title}</div>
                          <div className="text-[10.5px] text-[var(--karya-text-muted)] leading-tight mt-0.5">
                            {item.hint}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Notes */}
              <div>
                <label className="block text-xs font-bold text-[var(--karya-primary)] mb-1">
                  ملاحظات الحالة والفحص المشترك (اختياري)
                </label>
                <textarea
                  rows={2}
                  placeholder="حالة الهيكل، خدوش سابقة، الوثائق، أو ملاحظات الاتفاق مع الزبون..."
                  value={checklistNotes}
                  onChange={(e) => setChecklistNotes(e.target.value)}
                  className="w-full rounded-lg border border-[var(--karya-border)] px-3 py-2 text-xs text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
                />
              </div>
            </div>

            {actionErr && (
              <div role="alert" className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs text-red-700 shrink-0">
                {actionErr}
              </div>
            )}

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--karya-border)] shrink-0">
              <button
                type="button"
                disabled={busyId === handoverModal.booking.id}
                onClick={() => setHandoverModal(null)}
                className="min-h-[40px] rounded-lg border border-[var(--karya-border)] px-4 py-2 text-xs font-bold text-[var(--karya-text-muted)] disabled:opacity-50"
              >
                إلغاء
              </button>
              <button
                type="submit"
                disabled={busyId === handoverModal.booking.id}
                className="min-h-[40px] rounded-lg bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] disabled:opacity-60 text-white px-5 py-2 text-xs font-extrabold inline-flex items-center gap-1.5"
              >
                {busyId === handoverModal.booking.id && (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                )}
                <span>
                  {handoverModal.mode === 'deliver'
                    ? 'حفظ المحضر وتأكيد التسليم'
                    : 'حفظ المحضر وإغلاق الحجز'}
                </span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Moroccan Rental Contract Print Modal */}
      <MoroccanContractModal
        booking={selectedContractBooking}
        agency={agency}
        onClose={() => setSelectedContractBooking(null)}
      />
    </div>
  );
};

/* ============================================================================
   4. AGENCY PROFILE SETTINGS + DELETE AGENCY ACCOUNT (NO BANK FIELDS)
   ============================================================================ */
const AgencyProfileSettings: React.FC<{
  agency: AgencyProfile;
  onSaved: (updated: AgencyProfile) => void;
  onPinChanged: () => void;
  onDeleted: () => void;
}> = ({ agency, onSaved, onPinChanged, onDeleted }) => {
  const [name, setName] = useState(agency.name);
  const [phone, setPhone] = useState(agency.phone);
  const [city, setCity] = useState(agency.city);
  const [additionalTerms, setAdditionalTerms] = useState(agency.additional_terms || '');
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(
    agency.latitude != null && agency.longitude != null
      ? { lat: agency.latitude, lng: agency.longitude }
      : null,
  );
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmNewPin, setConfirmNewPin] = useState('');
  const [changingPin, setChangingPin] = useState(false);
  const [pinSavedMsg, setPinSavedMsg] = useState<string | null>(null);
  const [pinErrMsg, setPinErrMsg] = useState<string | null>(null);

  const [showDeleteBox, setShowDeleteBox] = useState(false);
  const [deletePin, setDeletePin] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteErr, setDeleteErr] = useState<string | null>(null);
  const [gpsFeedback, setGpsFeedback] = useState<string | null>(null);

  const logoInputRef = useRef<HTMLInputElement | null>(null);
  const [logoUploading, setLogoUploading] = useState(false);
  const [logoRemoving, setLogoRemoving] = useState(false);
  const [logoErrMsg, setLogoErrMsg] = useState<string | null>(null);
  const [logoSavedMsg, setLogoSavedMsg] = useState<string | null>(null);

  const handleLogoFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setLogoErrMsg(null);
    setLogoSavedMsg(null);

    if (!getAgencyLogoExtensionForMime(file.type)) {
      setLogoErrMsg('صيغة الشعار غير مدعومة. يرجى اختيار صورة بصيغة PNG أو WebP أو JPG.');
      return;
    }

    if (!isSupabaseConfigured) {
      setLogoErrMsg('تعذر رفع الشعار لأن الاتصال بخدمة التخزين غير مهيأ حالياً.');
      return;
    }

    setLogoUploading(true);
    try {
      const compressed = await compressImageFile(file, {
        maxWidth: 512,
        maxHeight: 512,
        quality: 0.85,
        preserveTransparency: true,
      });
      const uploadFile = compressed.file;

      if (!getAgencyLogoExtensionForMime(uploadFile.type)) {
        throw new Error('صيغة الملف الناتج غير مدعومة لرفع الشعار.');
      }
      if (uploadFile.size <= 0 || uploadFile.size > AGENCY_LOGO_MAX_BYTES) {
        throw new Error('حجم الشعار يتجاوز الحد الأقصى المسموح به (2 ميجابايت).');
      }

      const uploadMeta = await agencyFetchJson<{
        ok?: boolean;
        path?: string;
        token?: string;
        error?: string;
      }>('/api/agency/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'request_logo_upload',
          payload: {
            contentType: uploadFile.type,
            fileSize: uploadFile.size,
          },
        }),
      });

      if (!uploadMeta.ok || !uploadMeta.path || !uploadMeta.token) {
        throw new Error(uploadMeta.error || 'تعذر تجهيز رابط رفع الشعار الآمن.');
      }

      const { error: storageErr } = await supabase.storage
        .from(AGENCY_LOGO_BUCKET)
        .uploadToSignedUrl(uploadMeta.path, uploadMeta.token, uploadFile);

      if (storageErr) {
        throw new Error('تعذر رفع ملف الشعار إلى التخزين السحابي. يرجى المحاولة مرة أخرى.');
      }

      const saveRes = await agencyFetchJson<{ ok?: boolean; data?: AgencyProfile }>(
        '/api/agency/action',
        {
          method: 'POST',
          body: JSON.stringify({
            action: 'set_logo',
            payload: { logoPath: uploadMeta.path },
          }),
        },
      );

      if (saveRes.data) {
        setLogoSavedMsg('تم رفع شعار الوكالة وتحديث ظهوره في واجهة العملاء بنجاح.');
        onSaved(saveRes.data);
      }
    } catch (err) {
      setLogoErrMsg(err instanceof Error ? err.message : 'تعذر رفع شعار الوكالة.');
    } finally {
      setLogoUploading(false);
    }
  };

  const handleRemoveLogo = async () => {
    setLogoErrMsg(null);
    setLogoSavedMsg(null);
    setLogoRemoving(true);
    try {
      const res = await agencyFetchJson<{ ok?: boolean; data?: AgencyProfile }>(
        '/api/agency/action',
        {
          method: 'POST',
          body: JSON.stringify({
            action: 'set_logo',
            payload: { logoPath: null },
          }),
        },
      );
      if (res.data) {
        setLogoSavedMsg('تمت إزالة شعار الوكالة والعودة للأيقونة الافتراضية.');
        onSaved(res.data);
      }
    } catch (err) {
      setLogoErrMsg(err instanceof Error ? err.message : 'تعذر إزالة شعار الوكالة.');
    } finally {
      setLogoRemoving(false);
    }
  };

  const captureGps = () => {
    if (!navigator.geolocation) {
      setGpsFeedback('المتصفح لا يدعم تحديد الموقع تلقائياً.');
      return;
    }
    setGpsFeedback('جاري تحديد الموقع...');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCoords({ lat: pos.coords.latitude, lng: pos.coords.longitude });
        setGpsFeedback('تم التقاط الإحداثيات بنجاح — اضغط «حفظ التغييرات» لتأكيدها.');
      },
      () => {
        setGpsFeedback('تعذر الوصول للموقع الحالي، يمكنك الاعتماد على المدينة المختارة.');
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedMsg(null);
    setErrMsg(null);

    try {
      const res = await agencyFetchJson<{ ok?: boolean; data?: AgencyProfile[] | AgencyProfile }>(
        '/api/agency/action',
        {
          method: 'POST',
          body: JSON.stringify({
            action: 'update_profile',
            payload: {
              name: name.trim(),
              phone: phone.trim(),
              city,
              lat: coords?.lat ?? null,
              lng: coords?.lng ?? null,
              additionalTerms: additionalTerms.trim() || null,
            },
          }),
        },
      );

      const updated = Array.isArray(res.data) ? res.data[0] : res.data;
      if (updated) {
        setSavedMsg('تم تحديث بيانات الوكالة ومزامنتها مع السحابة بنجاح.');
        onSaved(updated);
      }
    } catch (err) {
      setErrMsg(err instanceof Error ? err.message : 'تعذر حفظ التغييرات.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteAgency = async (e: React.FormEvent) => {
    e.preventDefault();
    setDeleteErr(null);

    if (!deletePin.trim()) {
      setDeleteErr('يرجى إدخال الرمز السري لتأكيد حذف الوكالة.');
      return;
    }

    setDeleting(true);
    try {
      await agencyFetchJson('/api/agency/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'delete_account',
          payload: { pin: deletePin.trim() },
        }),
      });
      inMemoryAgencyToken = null;
      onDeleted();
    } catch (err) {
      setDeleteErr(err instanceof Error ? err.message : 'تعذر حذف الوكالة.');
    } finally {
      setDeleting(false);
    }
  };

  const handleChangePin = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinErrMsg(null);
    setPinSavedMsg(null);

    const cleanCurrent = currentPin.trim();
    const cleanNew = newPin.trim();
    const cleanConfirm = confirmNewPin.trim();

    if (!cleanCurrent || !cleanNew) {
      setPinErrMsg('يرجى إدخال الرمز السري الحالي والجديد.');
      return;
    }
    if (cleanNew.length < 4) {
      setPinErrMsg('الرمز السري الجديد يجب أن يتكون من 4 أرقام أو رموز على الأقل.');
      return;
    }
    if (cleanNew !== cleanConfirm) {
      setPinErrMsg('تأكيد الرمز السري غير متطابق.');
      return;
    }

    setChangingPin(true);
    try {
      const res = await agencyFetchJson<{ ok?: boolean; sessionToken?: string }>(
        '/api/agency/action',
        {
          method: 'POST',
          body: JSON.stringify({
            action: 'change_pin',
            payload: {
              currentPin: cleanCurrent,
              newPin: cleanNew,
            },
          }),
        },
      );

      if (res.sessionToken) {
        inMemoryAgencyToken = res.sessionToken;
      }

      onPinChanged();
      setCurrentPin('');
      setNewPin('');
      setConfirmNewPin('');
      setPinSavedMsg('تم تغيير الرمز السري وتحديث الجلسة بنجاح.');
    } catch (err) {
      setPinErrMsg(err instanceof Error ? err.message : 'تعذر تغيير الرمز السري.');
    } finally {
      setChangingPin(false);
    }
  };

  return (
    <div className="space-y-6 max-w-xl">
      {/* Agency Logo Upload Card */}
      <section
        aria-labelledby="agency-logo-settings-heading"
        className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] shadow-xs p-6 space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2
              id="agency-logo-settings-heading"
              className="text-lg font-extrabold text-[var(--karya-primary)]"
            >
              شعار الوكالة
            </h2>
            <p className="text-xs text-[var(--karya-text-muted)] mt-0.5">
              يظهر شعار وكالتك للعملاء بجانب اسم الوكالة في نتائج البحث وبطاقات السيارات.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <AgencyLogoBadge
            logoUrl={agency.logo_url}
            agencyName={agency.name}
            size="lg"
          />

          <div className="flex-1 min-w-[200px] space-y-2.5">
            <input
              ref={logoInputRef}
              type="file"
              accept={AGENCY_LOGO_ACCEPT_ATTR}
              onChange={handleLogoFileSelected}
              className="hidden"
              aria-label="اختيار ملف شعار الوكالة"
            />

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={logoUploading || logoRemoving}
                onClick={() => logoInputRef.current?.click()}
                className="min-h-[42px] rounded-xl bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] disabled:opacity-60 text-white px-4 py-2 text-xs sm:text-sm font-bold inline-flex items-center gap-2 transition-colors"
              >
                {logoUploading ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>جاري رفع الشعار...</span>
                  </>
                ) : (
                  <>
                    <ImagePlus className="w-4 h-4" />
                    <span>{agency.logo_url ? 'تغيير الشعار' : 'رفع شعار الوكالة'}</span>
                  </>
                )}
              </button>

              {agency.logo_url && (
                <button
                  type="button"
                  disabled={logoUploading || logoRemoving}
                  onClick={handleRemoveLogo}
                  className="min-h-[42px] rounded-xl border border-[var(--karya-border)] bg-[var(--karya-surface-muted)] hover:bg-red-50 hover:border-red-200 hover:text-red-700 disabled:opacity-60 text-[var(--karya-text)] px-3.5 py-2 text-xs font-bold inline-flex items-center gap-1.5 transition-colors"
                >
                  {logoRemoving ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Trash2 className="w-3.5 h-3.5" />
                  )}
                  <span>إزالة الشعار</span>
                </button>
              )}
            </div>

            <p className="text-[11px] text-[var(--karya-text-muted)]">
              الصيغ المسموح بها: PNG أو WebP أو JPG · الحد الأقصى 2 ميجابايت · يُفضّل شعار مربع.
            </p>
          </div>
        </div>

        {logoErrMsg && (
          <div role="alert" className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2 text-xs text-red-700">
            {logoErrMsg}
          </div>
        )}
        {logoSavedMsg && (
          <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2 text-xs text-emerald-800">
            {logoSavedMsg}
          </div>
        )}
      </section>

      <form
        onSubmit={handleSave}
        className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] shadow-xs p-6 space-y-4"
      >
        <h2 className="text-xl font-extrabold text-[var(--karya-primary)]">معلومات الوكالة وشروطها</h2>
        <div className="space-y-3">
          <div>
            <label className="block text-xs font-semibold text-[var(--karya-text)] mb-1">اسم الوكالة</label>
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full min-h-[44px] rounded-lg border border-[var(--karya-border)] px-3.5 py-2.5 text-sm text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-[var(--karya-text)] mb-1">رقم الهاتف</label>
            <input
              required
              dir="ltr"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="w-full min-h-[44px] rounded-lg border border-[var(--karya-border)] px-3.5 py-2.5 text-sm font-mono text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[var(--karya-text)] mb-1">المدينة</label>
              <select
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="w-full min-h-[44px] rounded-lg border border-[var(--karya-border)] px-3 py-2.5 text-sm text-[var(--karya-text)] bg-[var(--karya-surface)] focus:border-[var(--karya-action)] focus:outline-none"
              >
                {MOROCCAN_CITIES.map((c) => (
                  <option key={c.slug} value={c.nameFr}>
                    {c.nameAr}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col justify-end">
              <button
                type="button"
                onClick={captureGps}
                className="min-h-[44px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-surface-muted)] hover:bg-[var(--karya-bg)] text-[var(--karya-text)] px-3 py-2.5 text-xs font-bold flex items-center justify-center gap-1.5 transition-colors"
              >
                <Navigation className="w-4 h-4 text-[var(--karya-text-muted)]" />
                <span>{coords ? 'تحديث إحداثيات GPS' : 'تحديد موقع الوكالة GPS'}</span>
              </button>
              {gpsFeedback && (
                <p className="text-[11px] text-[var(--karya-text-muted)] mt-1">{gpsFeedback}</p>
              )}
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-[var(--karya-text)] mb-1">
              شروط كراء إضافية للوكالة (اختياري — متوافقة مع سياسة Karya)
            </label>
            <textarea
              rows={3}
              placeholder="مثال: تسليم السيارة بخزان ممتلئ، السقف اليومي 300 كلم، يُمنع التدخين داخل السيارة..."
              value={additionalTerms}
              onChange={(e) => setAdditionalTerms(e.target.value)}
              className="w-full rounded-lg border border-[var(--karya-border)] px-3.5 py-2 text-xs text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
            />
            <p className="text-[11px] text-[var(--karya-text-muted)] mt-1">
              ملاحظة: لا يجوز تجاوز الحد الأقصى المعتمد للضمانة المالية أو طلب شيك ضمان خارج سياسة المنصة.
            </p>
          </div>
        </div>

        {errMsg && (
          <div role="alert" className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2 text-xs text-red-700">
            {errMsg}
          </div>
        )}
        {savedMsg && (
          <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2 text-xs text-emerald-800">
            {savedMsg}
          </div>
        )}

        <button
          type="submit"
          disabled={saving}
          className="min-h-[44px] rounded-xl bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] text-white px-5 py-2.5 text-sm font-bold transition-colors"
        >
          {saving ? 'جاري الحفظ...' : 'حفظ التغييرات'}
        </button>
      </form>

      {/* Change Agency PIN */}
      <form
        onSubmit={handleChangePin}
        className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] shadow-xs p-6 space-y-4"
      >
        <div className="flex items-start gap-2.5">
          <KeyRound className="w-5 h-5 text-[var(--karya-primary)] shrink-0 mt-0.5" />
          <div>
            <h3 className="font-bold text-[var(--karya-primary)] text-base">تغيير الرمز السري (PIN)</h3>
            <p className="text-xs text-[var(--karya-text-muted)] mt-0.5">
              يمكنك تحديث الرمز السري في أي وقت، خصوصاً بعد استلام رمز مؤقت من الإدارة.
            </p>
          </div>
        </div>

        <div className="space-y-3">
          <div>
            <label className="block text-xs font-semibold text-[var(--karya-text)] mb-1">
              الرمز السري الحالي
            </label>
            <input
              type="password"
              required
              dir="ltr"
              placeholder="••••"
              value={currentPin}
              onChange={(e) => setCurrentPin(e.target.value)}
              className="w-full min-h-[44px] rounded-lg border border-[var(--karya-border)] px-3.5 py-2.5 text-sm font-mono text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-[var(--karya-text)] mb-1">
                الرمز السري الجديد
              </label>
              <input
                type="password"
                required
                minLength={4}
                dir="ltr"
                placeholder="••••"
                value={newPin}
                onChange={(e) => setNewPin(e.target.value)}
                className="w-full min-h-[44px] rounded-lg border border-[var(--karya-border)] px-3.5 py-2.5 text-sm font-mono text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-[var(--karya-text)] mb-1">
                تأكيد الرمز الجديد
              </label>
              <input
                type="password"
                required
                minLength={4}
                dir="ltr"
                placeholder="••••"
                value={confirmNewPin}
                onChange={(e) => setConfirmNewPin(e.target.value)}
                className="w-full min-h-[44px] rounded-lg border border-[var(--karya-border)] px-3.5 py-2.5 text-sm font-mono text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
              />
            </div>
          </div>
        </div>

        {pinErrMsg && (
          <div role="alert" className="rounded-xl bg-red-50 border border-red-200 px-3.5 py-2 text-xs text-red-700">
            {pinErrMsg}
          </div>
        )}
        {pinSavedMsg && (
          <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2 text-xs text-emerald-800">
            {pinSavedMsg}
          </div>
        )}

        <button
          type="submit"
          disabled={changingPin}
          className="min-h-[44px] rounded-xl bg-[var(--karya-primary)] hover:bg-[var(--karya-primary-hover)] disabled:opacity-60 text-white px-5 py-2.5 text-sm font-bold inline-flex items-center gap-2 transition-colors"
        >
          {changingPin && <Loader2 className="w-4 h-4 animate-spin" />}
          <span>تحديث الرمز السري</span>
        </button>
      </form>

      {/* Danger Zone: Delete Agency */}
      <div className="bg-[var(--karya-surface)] rounded-xl border border-red-200/90 p-6 space-y-3">
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
          <div>
            <h3 className="font-bold text-[var(--karya-primary)] text-sm">حذف الوكالة من المنصة</h3>
            <p className="text-xs text-[var(--karya-text-muted)] mt-0.5 leading-relaxed">
              سيؤدي حذف الوكالة إلى إزالة حسابك وجميع السيارات المرتبطة به نهائياً من قاعدة البيانات السحابية. (لا يمكن الحذف إذا كانت هناك حجوزات نشطة قيد التنفيذ).
            </p>
          </div>
        </div>

        {!showDeleteBox ? (
          <button
            type="button"
            onClick={() => setShowDeleteBox(true)}
            className="min-h-[40px] rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 px-4 py-2 text-xs font-bold transition-colors inline-flex items-center gap-1.5"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>حذف الوكالة نهائياً</span>
          </button>
        ) : (
          <form onSubmit={handleDeleteAgency} className="space-y-3 pt-2 border-t border-red-100">
            <div>
              <label className="block text-xs font-semibold text-[var(--karya-text)] mb-1">
                أدخل الرمز السري (PIN) لتأكيد الحذف النهائي
              </label>
              <input
                type="password"
                required
                dir="ltr"
                placeholder="••••"
                value={deletePin}
                onChange={(e) => setDeletePin(e.target.value)}
                className="w-full min-h-[42px] rounded-lg border border-red-200 px-3.5 py-2 text-sm font-mono focus:border-red-500 focus:outline-none"
              />
            </div>
            {deleteErr && (
              <div role="alert" className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                {deleteErr}
              </div>
            )}
            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={deleting}
                className="min-h-[40px] rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white px-4 py-2 text-xs font-bold flex items-center gap-1.5"
              >
                {deleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>تأكيد الحذف النهائي</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowDeleteBox(false);
                  setDeletePin('');
                  setDeleteErr(null);
                }}
                className="min-h-[40px] rounded-lg border border-[var(--karya-border)] px-4 py-2 text-xs font-semibold text-[var(--karya-text-muted)]"
              >
                إلغاء
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
