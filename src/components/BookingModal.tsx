import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  X,
  ShieldCheck,
  CheckCircle2,
  Copy,
  Check,
  Loader2,
  MapPin,
  CreditCard,
  AlertCircle,
  Star,
  Fuel,
  Gauge,
  Users,
  ArrowLeft,
  ArrowRight,
  Minus,
  Plus,
  Navigation,
  User,
  Phone,
  Calendar,
  FileCheck2,
  Clock,
} from 'lucide-react';
import {
  supabase,
  isSupabaseConfigured,
  formatDH,
  getCityLabelAr,
  findNearestMoroccanCity,
} from '../lib/supabase';
import {
  checkLicenseSeniority,
  fetchPlatformSettings,
  formatLicenseYearsLabelAr,
  getCachedPlatformSettings,
  getDepositTierInfo,
  getFuelLabelAr,
} from '../lib/bookingPolicy';
import { STARTER_BANKS } from '../data/starterData';
import { BankTransferCheckout } from './BankTransferCheckout';
import { CarImage } from './CarImage';
import { AgencyLogoBadge } from './AgencyLogoBadge';
import { useModalAccessibility } from '../lib/useModalAccessibility';
import { closeAfterDraftCancellation } from '../lib/bookingDraftCancellation';
import type { CarOffer, CreatedBooking, PlatformBank, PlatformSettings } from '../types/karya';

interface BookingModalProps {
  car: CarOffer;
  initialPickupDate?: string;
  initialDays?: number;
  settings?: PlatformSettings;
  onClose: () => void;
  onBookingCompleted: (booking: CreatedBooking) => void;
}

type StepKey = 'booking' | 'payment' | 'review';

const STEPS: { key: StepKey; label: string; number: number }[] = [
  { key: 'booking', label: 'بيانات الحجز', number: 1 },
  { key: 'payment', label: 'الدفع والوصل', number: 2 },
  { key: 'review', label: 'مراجعة وتأكيد', number: 3 },
];

const TIME_SLOTS: string[] = Array.from({ length: 34 }, (_, idx) => {
  const totalMinutes = 7 * 60 + idx * 30;
  const hours = String(Math.floor(totalMinutes / 60)).padStart(2, '0');
  const mins = String(totalMinutes % 60).padStart(2, '0');
  return `${hours}:${mins}`;
});

function getTodayDateString(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function getDefaultPickupDateString(): string {
  const dt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}`;
}

function formatDateAr(dateStr: string, addDays = 0): string {
  const parsed = new Date(`${dateStr}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  if (addDays > 0) {
    parsed.setDate(parsed.getDate() + addDays);
  }
  return parsed.toLocaleDateString('ar-MA', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });
}

interface FloatingFieldProps {
  id: string;
  label: string;
  icon: React.ReactNode;
  value: string;
  onChange: (val: string) => void;
  onFocus?: (e: React.FocusEvent<HTMLInputElement>) => void;
  type?: string;
  dir?: 'rtl' | 'ltr';
  required?: boolean;
  autoComplete?: string;
  inputMode?: React.HTMLAttributes<HTMLInputElement>['inputMode'];
  uppercase?: boolean;
  max?: string;
}

const FloatingField: React.FC<FloatingFieldProps> = ({
  id,
  label,
  icon,
  value,
  onChange,
  onFocus,
  type = 'text',
  dir = 'rtl',
  required = false,
  autoComplete,
  inputMode,
  uppercase = false,
  max,
}) => {
  const isDate = type === 'date';

  return (
    <div className="relative">
      <span
        className="absolute right-3.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none z-10"
        aria-hidden="true"
      >
        {icon}
      </span>
      <input
        id={id}
        type={type}
        required={required}
        dir={dir}
        autoComplete={autoComplete}
        inputMode={inputMode}
        max={max}
        placeholder=" "
        value={value}
        onFocus={onFocus}
        onChange={(e) => onChange(e.target.value)}
        className={`peer w-full min-h-[54px] rounded-lg border border-[var(--karya-border)] bg-white pr-10 pl-3.5 pt-5 pb-1.5 text-sm font-semibold text-[var(--karya-text)] transition-colors focus:border-[var(--karya-action)] focus:outline-none focus:ring-2 focus:ring-[var(--karya-action)]/15 ${
          dir === 'ltr' ? 'font-mono text-left' : ''
        } ${uppercase ? 'uppercase' : ''}`}
      />
      <label
        htmlFor={id}
        className={`pointer-events-none absolute right-10 transition-all duration-150 ${
          isDate
            ? 'top-1.5 text-[11px] font-bold text-[var(--karya-text-muted)]'
            : 'top-1.5 text-[11px] font-bold text-[var(--karya-text-muted)] peer-placeholder-shown:top-1/2 peer-placeholder-shown:-translate-y-1/2 peer-placeholder-shown:text-xs peer-placeholder-shown:font-semibold peer-placeholder-shown:text-slate-400 peer-focus:top-1.5 peer-focus:translate-y-0 peer-focus:text-[11px] peer-focus:font-bold peer-focus:text-[var(--karya-action)]'
        }`}
      >
        {label}
      </label>
    </div>
  );
};

export const BookingModal: React.FC<BookingModalProps> = ({
  car,
  initialPickupDate,
  initialDays,
  settings: propSettings,
  onClose,
  onBookingCompleted,
}) => {
  const todayStr = useMemo(() => getTodayDateString(), []);

  const [platformSettings, setPlatformSettings] = useState<PlatformSettings>(
    () => propSettings || getCachedPlatformSettings(),
  );
  const [step, setStep] = useState<StepKey>('booking');

  // Step 1 state: booking settings & customer details
  const [days, setDays] = useState(() =>
    initialDays && initialDays >= 3 && initialDays <= 90 ? initialDays : 3,
  );
  const [pickupDate, setPickupDate] = useState(() =>
    initialPickupDate && initialPickupDate >= todayStr
      ? initialPickupDate
      : getDefaultPickupDateString(),
  );
  const [pickupTime, setPickupTime] = useState('10:00');

  const [customerName, setCustomerName] = useState('');
  const [customerCin, setCustomerCin] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerLicenseNumber, setCustomerLicenseNumber] = useState('');
  const [customerLicenseIssueDate, setCustomerLicenseIssueDate] = useState('');
  const [pickupLocation, setPickupLocation] = useState('');
  const [detectingLocation, setDetectingLocation] = useState(false);
  const [locationCoords, setLocationCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [locationNote, setLocationNote] = useState<string | null>(null);
  const [driverPledgeAccepted, setDriverPledgeAccepted] = useState(false);

  // Step 2 state: banks & receipt upload (persisted across back/forward navigation)
  const allowDevBankFallback = !isSupabaseConfigured && !import.meta.env.PROD;
  const [banks, setBanks] = useState<PlatformBank[]>(allowDevBankFallback ? STARTER_BANKS : []);
  const [selectedBank, setSelectedBank] = useState<PlatformBank | null>(
    allowDevBankFallback ? STARTER_BANKS[0] : null,
  );
  const [banksLoading, setBanksLoading] = useState<boolean>(!allowDevBankFallback);
  const [banksError, setBanksError] = useState<string | null>(null);
  const [receiptFile, setReceiptFile] = useState<File | null>(null);
  const [receiptPreviewUrl, setReceiptPreviewUrl] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [transferReference, setTransferReference] = useState('');
  const [senderAccountName, setSenderAccountName] = useState('');
  const [transferChannelType, setTransferChannelType] = useState('bank');
  const [transferReferenceError, setTransferReferenceError] = useState<string | null>(null);
  const [senderAccountNameError, setSenderAccountNameError] = useState<string | null>(null);

  // Step 3 state: submission & final success
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [createdBooking, setCreatedBooking] = useState<CreatedBooking | null>(null);
  const [draftSignature, setDraftSignature] = useState<string | null>(null);
  const [submittedSuccess, setSubmittedSuccess] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);

  const modalBodyRef = useRef<HTMLDivElement | null>(null);
  const dialogPanelRef = useRef<HTMLDivElement | null>(null);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);

  const isCancellingRef = useRef(false);
  const pendingCloseRef = useRef(false);
  const createdBookingRef = useRef<CreatedBooking | null>(null);
  const draftAccessTokensRef = useRef<Map<string, string>>(new Map());
  const submittedSuccessRef = useRef(submittedSuccess);
  submittedSuccessRef.current = submittedSuccess;

  useEffect(() => {
    createdBookingRef.current = createdBooking;
  }, [createdBooking]);

  const formatBookingApiError = (status: number, rawServerError?: string): string => {
    const cleanServerError =
      typeof rawServerError === 'string' &&
      rawServerError.trim().length > 0 &&
      !/token|hash|postgres|supabase|service_role|sql|stack|receipts\//i.test(rawServerError)
        ? rawServerError.trim()
        : '';

    if (status === 401) {
      return 'انتهت صلاحية جلسة التحقق أو تعذر تأكيدها. يرجى تحديث الصفحة والمحاولة مرة أخرى.';
    }
    if (status === 403) {
      return 'تعذر التحقق من صلاحية الطلب أو ملكية الحجز. يرجى إتمام العملية من النافذة الرسمية.';
    }
    if (status === 409) {
      return (
        cleanServerError ||
        'لا يمكن إتمام العملية في حالة الحجز الحالية أو بعد انتهاء المهلة.'
      );
    }
    if (status === 429) {
      return (
        cleanServerError ||
        'محاولات كثيرة متتالية. يرجى الانتظار قليلاً ثم المحاولة مرة أخرى.'
      );
    }
    if (status === 503) {
      return 'الخدمة غير متاحة مؤقتاً أو تعذر تأكيد نتيجة التسجيل. يرجى التحقق من حالة حجزك قبل إعادة المحاولة.';
    }
    return cleanServerError || 'تعذر إرسال طلب الحجز، يرجى التحقق من الاتصال والمحاولة مرة أخرى.';
  };

  const cancelPendingBookingSafely = async (bookingId: string, bookingCode: string): Promise<boolean> => {
    if (isCancellingRef.current) return false;
    isCancellingRef.current = true;
    try {
      const accessToken =
        draftAccessTokensRef.current.get(bookingId) ||
        (createdBookingRef.current?.booking_id === bookingId
          ? createdBookingRef.current.customer_access_token
          : undefined);

      if (!accessToken) {
        return false;
      }

      const res = await fetch('/api/bookings/cancel-draft', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          bookingId,
          bookingCode,
        }),
      });

      const payload = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        cancelled?: boolean;
        error?: string;
      };

      if (res.ok && payload.ok && payload.cancelled === true) {
        draftAccessTokensRef.current.delete(bookingId);
        return true;
      }

      if (res.status === 409) {
        return false;
      }

      throw new Error(formatBookingApiError(res.status, payload.error || 'فشل إلغاء الحجز المعلق.'));
    } finally {
      isCancellingRef.current = false;
    }
  };

  // Lock background scroll cleanly while modal is mounted
  useEffect(() => {
    const prevBodyOverflow = document.body.style.overflow;
    const prevHtmlOverflow = document.documentElement.style.overflow;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overflow = prevHtmlOverflow;
      // Last-resort best-effort fallback only. Normal modal closure must await cancellation in handleCloseModal.
      const currentBooking = createdBookingRef.current;
      if (
        currentBooking &&
        !submittedSuccessRef.current &&
        currentBooking.status === 'pending_payment'
      ) {
        void cancelPendingBookingSafely(currentBooking.booking_id, currentBooking.booking_code).catch((err) => {
          console.error('Draft cancellation failed on unmount:', err);
        });
      }
    };
  }, []);

  const loadActiveBanks = async (isMounted?: () => boolean) => {
    if (!isSupabaseConfigured && !import.meta.env.PROD) {
      setBanks(STARTER_BANKS);
      setSelectedBank((prev) => prev || STARTER_BANKS[0]);
      setBanksLoading(false);
      setBanksError(null);
      return;
    }

    setBanksLoading(true);
    setBanksError(null);
    try {
      const { data, error } = await supabase
        .from('platform_banks')
        .select(
          'id, code, short_name, display_name_ar, account_holder_name, rib, logo_url, channel_type, sort_order, is_active, created_at',
        )
        .eq('is_active', true)
        .order('sort_order', { ascending: true });

      if (isMounted && !isMounted()) return;

      if (error || !Array.isArray(data) || data.length === 0) {
        setBanks([]);
        setSelectedBank(null);
        setBanksError('تعذر تحميل الحسابات البنكية المعتمدة للمنصة. يرجى المحاولة مرة أخرى.');
      } else {
        const list = data as PlatformBank[];
        setBanks(list);
        setSelectedBank((prev) => (prev && list.find((b) => b.id === prev.id)) || list[0]);
        setBanksError(null);
      }
    } catch {
      if (isMounted && !isMounted()) return;
      setBanks([]);
      setSelectedBank(null);
      setBanksError('تعذر الاتصال بخادم الحسابات البنكية المعتمدة. يرجى المحاولة مرة أخرى.');
    } finally {
      if (!isMounted || isMounted()) {
        setBanksLoading(false);
      }
    }
  };

  // Load active platform banks and latest policy settings once
  useEffect(() => {
    let mounted = true;
    void loadActiveBanks(() => mounted);
    if (!propSettings) {
      fetchPlatformSettings().then((s) => {
        if (mounted) setPlatformSettings(s);
      });
    }
    return () => {
      mounted = false;
    };
  }, [propSettings]);

  // Revoke object URL on cleanup
  useEffect(() => {
    return () => {
      if (receiptPreviewUrl) URL.revokeObjectURL(receiptPreviewUrl);
    };
  }, [receiptPreviewUrl]);

  // Reset modal scroll position cleanly when switching steps
  useEffect(() => {
    if (modalBodyRef.current) {
      modalBodyRef.current.scrollTop = 0;
    }
  }, [step, submittedSuccess]);

  const activeStepIndex = STEPS.findIndex((s) => s.key === step);
  const resolvedPickupLocation = pickupLocation.trim();

  const minLicenseYears = platformSettings.min_license_years || 2;
  const minLicenseYearsLabel = formatLicenseYearsLabelAr(minLicenseYears);
  const carDepositAmount = Number(car.deposit_amount ?? 0);
  const depositTier = useMemo(() => getDepositTierInfo(carDepositAmount), [carDepositAmount]);
  const showZeroDepositBadge =
    depositTier.isZeroDeposit && platformSettings.allow_zero_deposit;

  const licenseInfo = useMemo(
    () => checkLicenseSeniority(customerLicenseIssueDate, minLicenseYears),
    [customerLicenseIssueDate, minLicenseYears],
  );

  const estimatedTotalAmount = Number((car.daily_price * days).toFixed(2));
  const returnDateLabel = useMemo(() => formatDateAr(pickupDate, days), [pickupDate, days]);
  const pickupDateLabel = useMemo(() => formatDateAr(pickupDate, 0), [pickupDate]);

  const currentBookingSignature = useMemo(
    () =>
      JSON.stringify({
        carId: car.id,
        days,
        pickupDate,
        pickupTime,
        name: customerName.trim(),
        cin: customerCin.trim().toUpperCase(),
        phone: customerPhone.trim(),
        license: customerLicenseNumber.trim().toUpperCase(),
        issueDate: customerLicenseIssueDate,
        pickupLocation: resolvedPickupLocation,
      }),
    [
      car.id,
      days,
      pickupDate,
      pickupTime,
      customerName,
      customerCin,
      customerPhone,
      customerLicenseNumber,
      customerLicenseIssueDate,
      resolvedPickupLocation,
    ],
  );

  const handleFieldFocus = (e: React.FocusEvent<HTMLInputElement | HTMLSelectElement>) => {
    const container = modalBodyRef.current;
    const target = e.currentTarget;
    if (!container) return;

    window.setTimeout(() => {
      const containerRect = container.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const offsetTop = targetRect.top - containerRect.top;
      if (offsetTop < 24 || targetRect.bottom > containerRect.bottom - 24) {
        const prefersReducedMotion =
          typeof window !== 'undefined' &&
          window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
        container.scrollTo({
          top: Math.max(0, container.scrollTop + offsetTop - 80),
          behavior: prefersReducedMotion ? 'auto' : 'smooth',
        });
      }
    }, 180);
  };

  const handleDetectCurrentLocation = () => {
    if (!navigator.geolocation) {
      setLocationNote('المتصفح لا يدعم تحديد الموقع، اكتب عنوان الاستلام أدناه.');
      return;
    }

    setDetectingLocation(true);
    setLocationNote(null);
    setErrorMsg(null);

    navigator.geolocation.getCurrentPosition(
      (position) => {
        const lat = position.coords.latitude;
        const lng = position.coords.longitude;
        const nearest = findNearestMoroccanCity(lat, lng);
        const formattedLocation = `الموقع الحالي (${nearest.city.nameAr}) — ${lat.toFixed(5)}, ${lng.toFixed(5)}`;
        setLocationCoords({ lat, lng });
        setPickupLocation(formattedLocation);
        setLocationNote(`تم تحديد موقعك قرب ${nearest.city.nameAr} لتسهيل تسليم السيارة.`);
        setDetectingLocation(false);
      },
      () => {
        setLocationNote('تعذر الوصول للموقع تلقائياً، يرجى كتابة عنوان الاستلام أدناه.');
        setDetectingLocation(false);
      },
      { enableHighAccuracy: true, timeout: 8000 },
    );
  };

  const handleReceiptSelected = (file: File | null, previewUrl: string | null) => {
    if (receiptPreviewUrl && receiptPreviewUrl !== previewUrl) {
      URL.revokeObjectURL(receiptPreviewUrl);
    }
    if (receiptUploadRef.current?.path) {
      previousUncommittedPathRef.current = receiptUploadRef.current.path;
    }
    setReceiptFile(file);
    setReceiptPreviewUrl(previewUrl);
    receiptUploadRef.current = null;
    receiptKeyRef.current = crypto.randomUUID();
  };

  const [creatingDraft, setCreatingDraft] = useState(false);

  // Step 1 -> Step 2 validation & create booking draft (authoritative server calculation)
  const handleContinueToPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (days < 3) {
      setErrorMsg('الحد الأدنى للكراء في المنصة هو 3 أيام.');
      return;
    }

    if (!pickupDate || !pickupTime) {
      setErrorMsg('يرجى تحديد تاريخ ووقت الاستلام.');
      return;
    }

    const deliveryDateObj = new Date(`${pickupDate}T${pickupTime}`);
    if (Number.isNaN(deliveryDateObj.getTime())) {
      setErrorMsg('تاريخ أو وقت الاستلام غير صالح.');
      return;
    }

    if (
      !customerName.trim() ||
      !customerCin.trim() ||
      !customerPhone.trim() ||
      !customerLicenseNumber.trim() ||
      !customerLicenseIssueDate
    ) {
      setErrorMsg('يرجى ملء جميع بيانات السائق والتواصل المطلوبة.');
      return;
    }

    const phoneDigits = customerPhone.replace(/[^0-9]/g, '');
    if (phoneDigits.length < 8) {
      setErrorMsg('يرجى إدخال رقم هاتف صحيح للتواصل بخصوص الحجز.');
      return;
    }

    if (customerCin.trim().length < 4) {
      setErrorMsg('يرجى إدخال رقم البطاقة الوطنية (CIN) بشكل صحيح.');
      return;
    }

    if (!licenseInfo || !licenseInfo.valid) {
      setErrorMsg(
        licenseInfo?.message ||
          `يجب أن تكون لديك رخصة سياقة منذ ${minLicenseYearsLabel} على الأقل (${minLicenseYears * 12} شهراً) لإتمام الحجز.`,
      );
      return;
    }

    if (!resolvedPickupLocation) {
      setErrorMsg('يرجى تحديد موقعك الحالي أو كتابة عنوان الاستلام.');
      return;
    }

    if (!driverPledgeAccepted) {
      setErrorMsg(
        `يرجى تأكيد الإقرار بصحة رخصة السياقة (منذ ${minLicenseYearsLabel}+) والبطاقة الوطنية والموافقة على شروط الكراء والضمانة المالية قبل المتابعة.`,
      );
      return;
    }

    if (!selectedBank) {
      setErrorMsg('يرجى انتظار تحميل الحسابات البنكية المعتمدة للمنصة أو اختيار بنك.');
      return;
    }

    setCreatingDraft(true);
    setErrorMsg(null);

    const packedNotes = [
      `مكان الاستلام: ${resolvedPickupLocation}`,
      `رخصة السياقة: ${customerLicenseNumber.trim().toUpperCase()}`,
      `تاريخ الإصدار: ${customerLicenseIssueDate}`,
    ].join(' | ');

    try {
      if (!isSupabaseConfigured) {
        throw new Error('تعذر إنشاء مسودة الحجز لأن الاتصال بقاعدة البيانات غير مهيأ حالياً.');
      }

      let activeBooking = createdBooking;

      // If user edited details after a previous draft, cancel stale draft first with strict verification
      if (
        activeBooking &&
        activeBooking.status === 'pending_payment' &&
        draftSignature !== currentBookingSignature
      ) {
        try {
          const cancelledOk = await cancelPendingBookingSafely(
            activeBooking.booking_id,
            activeBooking.booking_code,
          );
          if (!cancelledOk) {
            throw new Error('تعذر إلغاء مسودة الحجز القديمة بأمان. يرجى تحديث الصفحة والمحاولة مرة أخرى.');
          }
        } catch (cancelErr) {
          setErrorMsg(
            cancelErr instanceof Error
              ? cancelErr.message
              : 'تعذر إلغاء مسودة الحجز القديمة قبل إنشاء مسودة بديلة.',
          );
          setCreatingDraft(false);
          return;
        }
        activeBooking = null;
        draftKeyRef.current = crypto.randomUUID();
        receiptKeyRef.current = crypto.randomUUID();
        receiptUploadRef.current = null;
        previousUncommittedPathRef.current = null;
        createdBookingRef.current = null;
        setCreatedBooking(null);
        setDraftSignature(null);
      }

      // Create draft booking if not already created for current signature
      if (!activeBooking) {
        const createRes = await fetch('/api/bookings/create', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
          body: JSON.stringify({
            agencyCarId: car.id,
            customerName: customerName.trim(),
            customerCin: customerCin.trim().toUpperCase(),
            customerPhone: customerPhone.trim(),
            days,
            deliveryAt: deliveryDateObj.toISOString(),
            platformBankId: selectedBank.id,
            deliveryNotes: packedNotes,
            customerLicenseNumber: customerLicenseNumber.trim().toUpperCase(),
            customerLicenseIssueDate,
            pickupLocation: resolvedPickupLocation,
            idempotencyKey: draftKeyRef.current,
          }),
        });

        const createPayload = (await createRes.json().catch(() => ({}))) as {
          ok?: boolean;
          booking?: Record<string, any>;
          error?: string;
        };

        if (!createRes.ok || !createPayload.ok || !createPayload.booking) {
          throw new Error(
            formatBookingApiError(
              createRes.status,
              createPayload.error || 'تعذر إنشاء طلب الحجز، يرجى المحاولة مرة أخرى.',
            ),
          );
        }

        const row = createPayload.booking;
        activeBooking = {
          booking_id: String(row.booking_id),
          booking_code: String(row.booking_code),
          car_label: `${car.brand} ${car.model}`,
          car_image: car.primary_image_url,
          agency_id: car.agency_id,
          agency_car_id: car.id,
          agency_name: car.agency_name,
          city: car.city,
          pickup_location: resolvedPickupLocation,
          customer_license_number: customerLicenseNumber.trim().toUpperCase(),
          customer_license_issue_date: customerLicenseIssueDate,
          days,
          daily_price: car.daily_price,
          deposit_amount: Number(row.deposit_amount ?? carDepositAmount),
          min_license_years_required: minLicenseYears,
          rental_terms_snapshot: car.agency_additional_terms ?? null,
          total_amount: Number(row.total_amount),
          commission_amount: Number(row.commission_amount),
          agency_payout_amount: Number(row.agency_payout_amount),
          delivery_at: `${pickupDate}T${pickupTime}`,
          status: 'pending_payment',
          customer_phone: customerPhone.trim(),
          agency_ack_status: 'pending',
          customer_access_token: row.customer_access_token
            ? String(row.customer_access_token)
            : undefined,
        };

        if (activeBooking.customer_access_token) {
          draftAccessTokensRef.current.set(
            activeBooking.booking_id,
            activeBooking.customer_access_token,
          );
        }
        createdBookingRef.current = activeBooking;
        setCreatedBooking(activeBooking);
        setDraftSignature(currentBookingSignature);

        if (pendingCloseRef.current) {
          const closeResult = await closeAfterDraftCancellation({
            booking: activeBooking,
            submittedSuccess,
            cancelDraft: cancelPendingBookingSafely,
            onDraftCancelled: () => {
              createdBookingRef.current = null;
              setCreatedBooking(null);
            },
            onClose: () => {
              pendingCloseRef.current = false;
              onClose();
            },
          });

          if (closeResult.status !== 'closed') {
            const message = closeResult.status === 'failed' && closeResult.error instanceof Error
              ? closeResult.error.message
              : 'تعذر تأكيد إلغاء المسودة تلقائياً عند الإغلاق. تم الاحتفاظ بالمرجع، يرجى المحاولة مرة أخرى.';
            setErrorMsg(message);
            pendingCloseRef.current = false;
            return;
          }
          return;
        }
      }

      setStep('payment');
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'تعذر إنشاء مسودة الحجز، يرجى التحقق من الاتصال والمحاولة مرة أخرى.',
      );
      if (pendingCloseRef.current) {
        // A failed create_booking request can have an ambiguous server outcome.
        // Keep the modal mounted so the customer can retry with the same idempotency key.
        pendingCloseRef.current = false;
        setErrorMsg('تعذر تأكيد نتيجة إنشاء مسودة الحجز. بقيت النافذة مفتوحة لتتمكن من إعادة المحاولة بأمان.');
      }
    } finally {
      setCreatingDraft(false);
    }
  };

  // Step 2 -> Step 3 validation
  const handleContinueToReview = () => {
    setErrorMsg(null);
    setFileError(null);
    setTransferReferenceError(null);
    setSenderAccountNameError(null);

    let hasError = false;

    if (!transferReference.trim()) {
      setTransferReferenceError('يرجى إدخال مرجع التحويل البنكي.');
      hasError = true;
    }

    if (!senderAccountName.trim()) {
      setSenderAccountNameError('يرجى إدخال اسم صاحب الحساب أو المرسل.');
      hasError = true;
    }

    if (!selectedBank) {
      setErrorMsg('يرجى انتظار تحميل الحسابات البنكية المعتمدة للمنصة أو إعادة المحاولة.');
      hasError = true;
    }

    if (!receiptFile) {
      setFileError(
        'يرجى إرفاق وصل التحويل البنكي بصيغة JPG أو PNG أو PDF (الحد الأقصى 5MB) قبل المتابعة.',
      );
      hasError = true;
    }

    if (hasError) {
      setErrorMsg('يرجى إكمال بيانات التحويل المطلوبة وإرفاق الوصل قبل المتابعة.');
      return;
    }

    setStep('review');
  };

  const draftKeyRef = useRef<string>(crypto.randomUUID());
  const receiptKeyRef = useRef<string>(crypto.randomUUID());
  const receiptUploadRef = useRef<{ fingerprint: string; path: string } | null>(null);
  const previousUncommittedPathRef = useRef<string | null>(null);

  const formatReceiptApiError = formatBookingApiError;

  // Step 3 final submission: request signed upload URL -> upload receipt -> submit receipt via server API
  const handleFinalSubmitBooking = async () => {
    if (submittingRef.current || submitting || submittedSuccess) return;

    if (!selectedBank) {
      setErrorMsg('تعذر تحديد الحساب البنكي المعتمد. يرجى العودة وتحديث قائمة البنوك.');
      return;
    }

    if (!receiptFile) {
      setErrorMsg('وصل التحويل البنكي مفقود. يرجى العودة وإرفاق الوصل.');
      return;
    }

    if (!createdBooking) {
      setErrorMsg('مسودة الحجز غير متوفرة. يرجى العودة وإعادة إدخال البيانات.');
      return;
    }

    const accessToken = createdBooking.customer_access_token?.trim() || '';
    if (!accessToken) {
      setErrorMsg('تعذر التحقق من جلسة الحجز. يرجى تحديث الصفحة أو إنشاء طلب حجز جديد.');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    setErrorMsg(null);

    try {
      if (!isSupabaseConfigured) {
        throw new Error('تعذر إرسال طلب الحجز لأن الاتصال بقاعدة البيانات غير مهيأ حالياً.');
      }

      // Reuse the exact uploaded object when recovering an ambiguous submission.
      // A changed file or transfer payload starts a fresh idempotency scope.
      const receiptFingerprint = JSON.stringify({
        bookingId: createdBooking.booking_id,
        platformBankId: selectedBank.id,
        transferReference: transferReference.trim(),
        senderAccountName: senderAccountName.trim(),
        transferChannelType: transferChannelType.trim(),
        fileName: receiptFile.name,
        fileSize: receiptFile.size,
        fileType: receiptFile.type,
        fileLastModified: receiptFile.lastModified,
      });

      if (receiptUploadRef.current && receiptUploadRef.current.fingerprint !== receiptFingerprint) {
        previousUncommittedPathRef.current = receiptUploadRef.current.path;
        receiptUploadRef.current = null;
        receiptKeyRef.current = crypto.randomUUID();
      }

      let receiptPath = receiptUploadRef.current?.path ?? null;
      if (!receiptPath) {
        const uploadMetaRes = await fetch('/api/bookings/receipt-upload', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({
            bookingId: createdBooking.booking_id,
            bookingCode: createdBooking.booking_code,
            contentType: receiptFile.type || 'image/jpeg',
            fileSize: receiptFile.size,
            ...(previousUncommittedPathRef.current
              ? { previousPath: previousUncommittedPathRef.current }
              : {}),
          }),
        });

        const uploadMeta = (await uploadMetaRes.json().catch(() => ({}))) as {
          ok?: boolean;
          path?: string;
          token?: string;
          error?: string;
        };

        if (!uploadMetaRes.ok || !uploadMeta.ok || !uploadMeta.path || !uploadMeta.token) {
          throw new Error(formatReceiptApiError(uploadMetaRes.status, uploadMeta.error));
        }

        previousUncommittedPathRef.current = null;

        const { error: uploadErr } = await supabase.storage
          .from('payment-receipts')
          .uploadToSignedUrl(uploadMeta.path, uploadMeta.token, receiptFile);

        if (uploadErr) {
          throw new Error('تعذر رفع وصل التحويل البنكي. يرجى التحقق من الاتصال والمحاولة مرة أخرى.');
        }

        receiptPath = uploadMeta.path;
        receiptUploadRef.current = { fingerprint: receiptFingerprint, path: receiptPath };
      }

      // 2. Submit payment receipt exclusively through server-side API (no direct browser RPC)
      const submitRes = await fetch('/api/bookings/receipt-submit', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({
          bookingId: createdBooking.booking_id,
          bookingCode: createdBooking.booking_code,
          platformBankId: selectedBank.id,
          receiptUrl: receiptPath,
          idempotencyKey: receiptKeyRef.current,
          transferReference: transferReference.trim(),
          senderAccountName: senderAccountName.trim(),
          transferChannelType: transferChannelType.trim(),
        }),
      });

      const submitBody = (await submitRes.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };

      if (!submitRes.ok || !submitBody.ok) {
        throw new Error(formatReceiptApiError(submitRes.status, submitBody.error));
      }

      const finalBooking: CreatedBooking = {
        ...createdBooking,
        status: 'payment_uploaded',
        selected_bank_code: selectedBank.short_name,
        receipt_url: receiptPath,
      };

      createdBookingRef.current = finalBooking;
      submittedSuccessRef.current = true;
      previousUncommittedPathRef.current = null;
      draftAccessTokensRef.current.delete(finalBooking.booking_id);
      setCreatedBooking(finalBooking);
      setSubmittedSuccess(true);
      onBookingCompleted(finalBooking);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : 'تعذر إرسال طلب الحجز، يرجى التحقق من الاتصال والمحاولة مرة أخرى.',
      );
    } finally {
      setSubmitting(false);
      submittingRef.current = false;
    }
  };

  const copyBookingCode = async () => {
    if (!createdBooking) return;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(createdBooking.booking_code);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = createdBooking.booking_code;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      setCopiedCode(false);
    }
  };

  const handleCloseModal = async () => {
    if (submitting) return;
    if (creatingDraft) {
      pendingCloseRef.current = true;
      setErrorMsg('جاري إنشاء مسودة الحجز... يرجى الانتظار لحين اكتمال العملية.');
      return;
    }
    const closeResult = await closeAfterDraftCancellation({
      booking: createdBookingRef.current,
      submittedSuccess,
      cancelDraft: cancelPendingBookingSafely,
      onDraftCancelled: () => {
        createdBookingRef.current = null;
        setCreatedBooking(null);
      },
      onClose,
    });

    if (closeResult.status === 'not_cancelled') {
      setErrorMsg('تعذر تأكيد إلغاء مسودة الحجز. تم الاحتفاظ بالمرجع لإعادة المحاولة.');
    } else if (closeResult.status === 'failed') {
      setErrorMsg(
        closeResult.error instanceof Error
          ? closeResult.error.message
          : 'تعذر إلغاء مسودة الحجز عند الإغلاق بسبب خطأ في الاتصال.',
      );
    }
  };

  useModalAccessibility({
    isOpen: true,
    onClose: handleCloseModal,
    containerRef: dialogPanelRef,
    initialFocusRef: closeButtonRef,
    canClose: !submitting,
  });

  return (
    <div
      className="fixed inset-0 z-[70] bg-[#0F283D]/90 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-5 overflow-hidden overscroll-none"
      dir="rtl"
      role="dialog"
      aria-modal="true"
      aria-labelledby="booking-modal-title"
    >
      <div
        ref={dialogPanelRef}
        className="bg-[var(--karya-surface)] w-full max-w-xl h-[100dvh] sm:h-auto sm:max-h-[90dvh] rounded-none sm:rounded-2xl shadow-2xl border-0 sm:border sm:border-[var(--karya-border)] overflow-hidden flex flex-col"
      >
        {/* Sticky Modal Header */}
        <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-3.5 border-b border-[var(--karya-border)] bg-white shrink-0">
          <div className="min-w-0">
            <h3
              id="booking-modal-title"
              className="font-extrabold text-base sm:text-lg text-[var(--karya-primary)] truncate"
            >
              {submittedSuccess
                ? 'تم استلام طلب الحجز بنجاح'
                : step === 'booking'
                  ? 'بيانات الحجز'
                  : step === 'payment'
                    ? 'دفع لتأكيد الحجز'
                    : 'مراجعة وتأكيد الطلب'}
            </h3>
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            disabled={submitting}
            onClick={handleCloseModal}
            aria-label="إغلاق نافذة الحجز"
            className="min-h-[42px] min-w-[42px] rounded-lg flex items-center justify-center text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)] hover:bg-[var(--karya-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] disabled:opacity-50 transition-colors shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* 3-Step Progress Indicator */}
        {!submittedSuccess && (
          <div className="px-5 sm:px-8 py-3.5 bg-[var(--karya-bg)] border-b border-[var(--karya-border)] shrink-0">
            <div className="relative flex items-center justify-between">
              <div
                className="absolute top-4 right-6 left-6 h-0.5 bg-slate-200 overflow-hidden"
                aria-hidden="true"
              >
                <div
                  className="h-full bg-[var(--karya-action)] transition-all duration-300"
                  style={{
                    width: `${(activeStepIndex / (STEPS.length - 1)) * 100}%`,
                  }}
                />
              </div>

              {STEPS.map((s, idx) => {
                const isCompleted = idx < activeStepIndex;
                const isActive = idx === activeStepIndex;

                return (
                  <div
                    key={s.key}
                    className="relative z-10 flex flex-col items-center gap-1"
                  >
                    <div
                      className={`w-8 h-8 rounded-full flex items-center justify-center text-xs font-extrabold transition-all ${
                        isCompleted
                          ? 'bg-[var(--karya-action)] text-white shadow-xs'
                          : isActive
                            ? 'bg-[var(--karya-primary)] text-white ring-4 ring-[#173B57]/15 shadow-xs'
                            : 'bg-white border-2 border-slate-300 text-[var(--karya-text-muted)]'
                      }`}
                    >
                      {isCompleted ? (
                        <Check className="w-4 h-4 stroke-[2.5]" />
                      ) : (
                        <span className="font-mono-tabular">{s.number}</span>
                      )}
                    </div>
                    <span
                      className={`text-[11px] font-bold whitespace-nowrap ${
                        isCompleted
                          ? 'text-[var(--karya-action)]'
                          : isActive
                            ? 'text-[var(--karya-primary)]'
                            : 'text-[var(--karya-text-muted)]'
                      }`}
                    >
                      {s.label}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Scrollable Content Body */}
        <div
          ref={modalBodyRef}
          className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-6 py-4 sm:py-5 space-y-5 bg-[var(--karya-surface)]"
        >
          {/* STEP 1: BOOKING DATA (CAR SUMMARY + DATES/DURATION + CUSTOMER INFO) */}
          {step === 'booking' && (
            <form
              id="booking-step1-form"
              noValidate
              onSubmit={handleContinueToPayment}
              className="space-y-5"
            >
              {/* Compact Car Summary with Collapsible Secondary Details */}
              <div className="rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] p-3.5 space-y-3">
                <div className="flex items-start gap-3">
                  <CarImage
                    src={car.primary_image_url}
                    brand={car.brand}
                    model={car.model}
                    alt={`${car.brand} ${car.model}`}
                    className="w-24 h-[68px] sm:w-28 sm:h-20 rounded-lg object-cover border border-[var(--karya-border)] bg-white shrink-0"
                  />
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex items-start justify-between gap-2">
                      <h4 className="font-extrabold text-sm sm:text-base text-[var(--karya-primary)] truncate">
                        {car.brand} {car.model}
                      </h4>
                      {car.agency_rating_count > 0 && car.agency_rating > 0 && (
                        <span className="inline-flex items-center gap-1 text-xs font-extrabold text-[var(--karya-primary)] shrink-0">
                          <Star className="w-3.5 h-3.5 fill-[#D49A42] text-[#D49A42]" />
                          <span className="font-mono-tabular">{car.agency_rating.toFixed(1)}</span>
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 text-xs text-[var(--karya-text-muted)] truncate">
                      {car.agency_logo_url && (
                        <AgencyLogoBadge
                          logoUrl={car.agency_logo_url}
                          agencyName={car.agency_name}
                          size="xs"
                        />
                      )}
                      <span className="truncate">
                        {car.agency_name} · {getCityLabelAr(car.city)}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-bold text-[var(--karya-text)] pt-0.5">
                      <span className="inline-flex items-center gap-1">
                        <Fuel className="w-3 h-3 text-[var(--karya-text-muted)]" />
                        <span>{getFuelLabelAr(car.fuel_type)}</span>
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Gauge className="w-3 h-3 text-[var(--karya-text-muted)]" />
                        <span>{car.transmission === 'automatic' ? 'أوتوماتيك' : 'يدوي'}</span>
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Users className="w-3 h-3 text-[var(--karya-text-muted)]" />
                        <span>{car.seats} مقاعد</span>
                      </span>
                    </div>
                  </div>
                </div>

                <div className="pt-2 border-t border-[var(--karya-border)] space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-extrabold ${
                        showZeroDepositBadge
                          ? 'bg-emerald-50 border border-emerald-200 text-emerald-800'
                          : 'bg-[var(--karya-action-soft)] text-[var(--karya-primary)]'
                      }`}
                    >
                      <ShieldCheck
                        className={`w-3.5 h-3.5 ${
                          showZeroDepositBadge ? 'text-emerald-700' : 'text-[var(--karya-action)]'
                        }`}
                      />
                      <span>
                        {showZeroDepositBadge
                          ? 'الكراء بدون ضمانة مالية (0 درهم)'
                          : `${depositTier.shortLabelAr} (${depositTier.titleAr})`}
                      </span>
                    </span>
                    <span className="font-mono-tabular text-xs font-bold text-[var(--karya-primary)]">
                      {formatDH(car.daily_price)} / يوم
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--karya-text-muted)] leading-relaxed">
                    {depositTier.descriptionAr}
                  </p>
                  {car.agency_additional_terms && (
                    <div className="rounded-lg bg-white border border-[var(--karya-border)] px-2.5 py-1.5 text-[11px] text-[var(--karya-text)]">
                      <strong className="text-[var(--karya-primary)]">شروط إضافية من الوكالة:</strong>{' '}
                      {car.agency_additional_terms}
                    </div>
                  )}
                </div>
              </div>

              {/* Booking Settings */}
              <div className="space-y-3">
                <h4 className="text-sm font-extrabold text-[var(--karya-primary)]">
                  إعدادات الحجز
                </h4>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                  <div>
                    <label
                      htmlFor="overview-pickup-date"
                      className="block text-xs font-bold text-[var(--karya-primary)] mb-1"
                    >
                      تاريخ الاستلام
                    </label>
                    <input
                      id="overview-pickup-date"
                      type="date"
                      dir="ltr"
                      min={todayStr}
                      value={pickupDate}
                      onChange={(e) => setPickupDate(e.target.value)}
                      className="date-input-centered w-full min-h-[46px] rounded-lg border border-[var(--karya-border)] bg-white px-3 py-2 text-xs sm:text-sm font-mono-tabular text-center focus:border-[var(--karya-action)] focus:outline-none"
                    />
                  </div>

                  <div>
                    <label
                      htmlFor="overview-pickup-time"
                      className="block text-xs font-bold text-[var(--karya-primary)] mb-1"
                    >
                      وقت الاستلام
                    </label>
                    <select
                      id="overview-pickup-time"
                      dir="ltr"
                      value={pickupTime}
                      onChange={(e) => setPickupTime(e.target.value)}
                      className="w-full min-h-[46px] rounded-lg border border-[var(--karya-border)] bg-white px-3 py-2 text-xs sm:text-sm font-mono-tabular text-center focus:border-[var(--karya-action)] focus:outline-none"
                    >
                      {TIME_SLOTS.map((slot) => (
                        <option key={slot} value={slot}>
                          {slot}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="col-span-2 sm:col-span-1">
                    <label
                      htmlFor="overview-days"
                      className="block text-xs font-bold text-[var(--karya-primary)] mb-1"
                    >
                      مدة الكراء (أقل مدة 3)
                    </label>
                    <div className="flex items-center justify-between rounded-lg border border-[var(--karya-border)] bg-white px-2 min-h-[46px]">
                      <button
                        type="button"
                        onClick={() => setDays((d) => Math.max(3, d - 1))}
                        disabled={days <= 3}
                        aria-label="تقليل الأيام"
                        className="w-9 h-9 rounded-md hover:bg-[var(--karya-bg)] disabled:opacity-40 flex items-center justify-center text-[var(--karya-primary)]"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <span
                        id="overview-days"
                        className="font-mono-tabular font-bold text-sm text-[var(--karya-primary)]"
                      >
                        {days} {days <= 10 ? 'أيام' : 'يوماً'}
                      </span>
                      <button
                        type="button"
                        onClick={() => setDays((d) => Math.min(90, d + 1))}
                        aria-label="زيادة الأيام"
                        className="w-9 h-9 rounded-md hover:bg-[var(--karya-bg)] flex items-center justify-center text-[var(--karya-primary)]"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>

              {/* Customer Info */}
              <div className="space-y-3 pt-1 border-t border-[var(--karya-border)]">
                <h4 className="text-sm font-extrabold text-[var(--karya-primary)] pt-1">
                  معلومات الزبون
                </h4>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="sm:col-span-2">
                    <FloatingField
                      id="booking-customer-name"
                      label="الاسم الكامل"
                      icon={<User className="w-4 h-4" />}
                      value={customerName}
                      onChange={setCustomerName}
                      onFocus={handleFieldFocus}
                      autoComplete="name"
                      required
                    />
                  </div>

                  <FloatingField
                    id="booking-customer-phone"
                    label="رقم الهاتف"
                    icon={<Phone className="w-4 h-4" />}
                    value={customerPhone}
                    onChange={setCustomerPhone}
                    onFocus={handleFieldFocus}
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    dir="ltr"
                    required
                  />

                  <FloatingField
                    id="booking-customer-cin"
                    label="رقم البطاقة الوطنية (CIN)"
                    icon={<CreditCard className="w-4 h-4" />}
                    value={customerCin}
                    onChange={setCustomerCin}
                    onFocus={handleFieldFocus}
                    dir="ltr"
                    uppercase
                    required
                  />

                  <FloatingField
                    id="booking-license-number"
                    label="رقم رخصة السياقة"
                    icon={<CreditCard className="w-4 h-4" />}
                    value={customerLicenseNumber}
                    onChange={setCustomerLicenseNumber}
                    onFocus={handleFieldFocus}
                    dir="ltr"
                    uppercase
                    required
                  />

                  <FloatingField
                    id="booking-license-date"
                    label={`تاريخ إصدار الرخصة (منذ ${minLicenseYearsLabel}+)`}
                    icon={<Calendar className="w-4 h-4" />}
                    value={customerLicenseIssueDate}
                    onChange={setCustomerLicenseIssueDate}
                    onFocus={handleFieldFocus}
                    type="date"
                    max={todayStr}
                    required
                  />

                  {licenseInfo && (
                    <div
                      className={`sm:col-span-2 text-xs px-3.5 py-2 rounded-lg border flex items-center gap-2 ${
                        !licenseInfo.valid
                          ? 'bg-red-50 border-red-200 text-red-700 font-bold'
                          : 'bg-emerald-50 border-emerald-200 text-emerald-800 font-semibold'
                      }`}
                    >
                      <AlertCircle className="w-4 h-4 shrink-0" />
                      <span>{licenseInfo.message}</span>
                    </div>
                  )}

                  <div className="sm:col-span-2 space-y-2 pt-1">
                    <FloatingField
                      id="booking-pickup-location"
                      label={`عنوان الاستلام داخل ${getCityLabelAr(car.city)}`}
                      icon={<MapPin className="w-4 h-4" />}
                      value={pickupLocation}
                      onChange={setPickupLocation}
                      onFocus={handleFieldFocus}
                      required
                    />

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={handleDetectCurrentLocation}
                        disabled={detectingLocation}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-bold transition-colors ${
                          locationCoords
                            ? 'border-[var(--karya-action)] bg-[var(--karya-action-soft)] text-[var(--karya-primary)]'
                            : 'border-[var(--karya-border)] bg-[var(--karya-bg)] text-[var(--karya-primary)] hover:bg-slate-200/70'
                        }`}
                      >
                        {detectingLocation ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Navigation className="w-3.5 h-3.5" />
                        )}
                        <span>
                          {detectingLocation
                            ? 'جاري تحديد موقعك...'
                            : locationCoords
                              ? 'تحديث موقعي الحالي'
                              : 'استخدام موقعي الحالي (GPS)'}
                        </span>
                      </button>

                      {locationNote && (
                        <span
                          className={`text-[11px] ${
                            locationCoords
                              ? 'text-[var(--karya-action)] font-semibold'
                              : 'text-[var(--karya-text-muted)]'
                          }`}
                        >
                          {locationNote}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Pre-submission price & guarantee clarity box */}
                <div className="rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] p-3.5 space-y-1.5 text-xs">
                  <div className="font-extrabold text-[var(--karya-primary)]">
                    ملخص التكلفة والضمانة المالية (قيمة تقديرية قبل الاعتماد النهائي)
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--karya-text-muted)]">
                      الإجمالي التقديري ({days} {days <= 10 ? 'أيام' : 'يوماً'} × {formatDH(car.daily_price)})
                    </span>
                    <span className="font-mono-tabular font-bold text-[var(--karya-primary)]">
                      {formatDH(estimatedTotalAmount)}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--karya-text-muted)]">عمولة المنصة والتسبيق</span>
                    <span className="font-semibold text-[var(--karya-primary)]">
                      تُحتسب وتُعتمد خادمياً فور إنشاء مسودة الحجز
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--karya-text-muted)]">الضمانة المالية المستقلة</span>
                    <span className="font-bold text-[var(--karya-primary)]">
                      {showZeroDepositBadge
                        ? 'بدون ضمانة مالية (0 درهم)'
                        : `${formatDH(carDepositAmount)} (عند الاستلام فقط)`}
                    </span>
                  </div>
                  <p className="text-[11px] text-[var(--karya-text-muted)] pt-1 border-t border-[var(--karya-border)] leading-relaxed">
                    {platformSettings.cheque_policy_note}
                  </p>
                </div>

                <label className="flex items-start gap-2.5 rounded-lg border border-[var(--karya-border)] bg-[var(--karya-bg)] p-3 text-xs text-[var(--karya-text)] cursor-pointer select-none leading-relaxed">
                  <input
                    type="checkbox"
                    checked={driverPledgeAccepted}
                    onChange={(e) => setDriverPledgeAccepted(e.target.checked)}
                    className="mt-0.5 w-4 h-4 rounded border-slate-300 text-[var(--karya-action)] focus:ring-[var(--karya-action)] shrink-0"
                  />
                  <span>
                    أقرّ بصحة تاريخ رخصة السياقة (منذ {minLicenseYearsLabel} على الأقل) وتقديم البطاقة الوطنية وتوقيع عقد الكراء وفق الضمانة المالية المعلنة (
                    {showZeroDepositBadge ? 'بدون ضمانة مالية' : formatDH(carDepositAmount)}) عند الاستلام.
                  </span>
                </label>
              </div>

              {errorMsg && (
                <div
                  role="alert"
                  className="rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs sm:text-sm text-red-700 flex items-center gap-2 font-semibold"
                >
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}
            </form>
          )}

          {/* STEP 2: PAYMENT & RECEIPT UPLOAD AND BANK TRANSFER */}
          {step === 'payment' && createdBooking && (
            <BankTransferCheckout
              dailyPrice={car.daily_price}
              days={createdBooking.days}
              totalAmount={createdBooking.total_amount}
              commissionAmount={createdBooking.commission_amount}
              agencyPayoutAmount={createdBooking.agency_payout_amount}
              depositAmount={createdBooking.deposit_amount}
              banks={banks}
              selectedBank={selectedBank}
              banksLoading={banksLoading}
              banksError={banksError}
              onRetryLoadBanks={() => void loadActiveBanks()}
              onSelectBank={setSelectedBank}
              receiptFile={receiptFile}
              receiptPreviewUrl={receiptPreviewUrl}
              fileError={fileError}
              onReceiptSelected={handleReceiptSelected}
              onFileError={setFileError}
              transferReference={transferReference}
              onTransferReferenceChange={setTransferReference}
              senderAccountName={senderAccountName}
              onSenderAccountNameChange={setSenderAccountName}
              transferChannelType={transferChannelType}
              onTransferChannelTypeChange={setTransferChannelType}
              transferReferenceError={transferReferenceError}
              senderAccountNameError={senderAccountNameError}
            />
          )}

          {/* STEP 3: REVIEW & CONFIRM (BEFORE SUBMIT) */}
          {step === 'review' && !submittedSuccess && createdBooking && (
            <div className="space-y-4">
              <div className="rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] divide-y divide-[var(--karya-border)] text-xs sm:text-sm">
                <div className="px-4 py-3 flex items-center justify-between gap-3">
                  <span className="text-[var(--karya-text-muted)]">السيارة المختارة</span>
                  <span className="font-extrabold text-[var(--karya-primary)]">
                    {car.brand} {car.model}
                  </span>
                </div>

                <div className="px-4 py-3 flex items-center justify-between gap-3">
                  <span className="text-[var(--karya-text-muted)]">الوكالة الشريكة والمدينة</span>
                  <span className="font-bold text-[var(--karya-text)]">
                    {car.agency_name} · {getCityLabelAr(car.city)}
                  </span>
                </div>

                <div className="px-4 py-3 flex items-center justify-between gap-3">
                  <span className="text-[var(--karya-text-muted)]">تاريخ ووقت الاستلام</span>
                  <span className="font-bold text-[var(--karya-text)] font-mono-tabular">
                    {pickupDateLabel} — {pickupTime}
                  </span>
                </div>

                <div className="px-4 py-3 flex items-center justify-between gap-3">
                  <span className="text-[var(--karya-text-muted)]">مدة الكراء</span>
                  <span className="font-bold text-[var(--karya-text)]">
                    {createdBooking.days} {createdBooking.days <= 10 ? 'أيام' : 'يوماً'} (حتى {returnDateLabel})
                  </span>
                </div>

                <div className="px-4 py-3 flex items-center justify-between gap-3">
                  <span className="text-[var(--karya-text-muted)]">قيمة الكراء الإجمالية المعتمدة</span>
                  <span className="font-mono-tabular font-bold text-[var(--karya-text)]">
                    {formatDH(createdBooking.total_amount)}
                  </span>
                </div>

                <div className="px-4 py-3 flex items-center justify-between gap-3 bg-[var(--karya-action-soft)]/50">
                  <span className="font-extrabold text-[var(--karya-primary)]">
                    مبلغ عمولة المنصة المستحق عبر Karya
                  </span>
                  <span className="font-mono-tabular font-bold text-[var(--karya-action)]">
                    {formatDH(createdBooking.commission_amount)}
                  </span>
                </div>

                <div className="px-4 py-3 flex items-center justify-between gap-3">
                  <span className="text-[var(--karya-text-muted)]">
                    مستحق الوكالة عند الاستلام
                  </span>
                  <span className="font-mono-tabular font-bold text-[var(--karya-primary)]">
                    {formatDH(createdBooking.agency_payout_amount)}
                  </span>
                </div>

                <div className="px-4 py-3 flex items-center justify-between gap-3">
                  <span className="text-[var(--karya-text-muted)]">الضمانة المالية المستقلة</span>
                  <span
                    className={`font-bold ${
                      showZeroDepositBadge ? 'text-emerald-700' : 'text-[var(--karya-primary)]'
                    }`}
                  >
                    {showZeroDepositBadge
                      ? 'الكراء بدون ضمانة مالية (0 درهم)'
                      : `${formatDH(createdBooking.deposit_amount)} (${depositTier.titleAr})`}
                  </span>
                </div>

                <div className="px-4 py-3 flex items-center justify-between gap-3">
                  <span className="text-[var(--karya-text-muted)]">شرط رخصة السياقة</span>
                  <span className="font-bold text-[var(--karya-text)]">
                    منذ {minLicenseYearsLabel} على الأقل
                  </span>
                </div>

                {car.agency_additional_terms && (
                  <div className="px-4 py-3 space-y-1">
                    <div className="text-[var(--karya-text-muted)]">شروط الوكالة</div>
                    <div className="font-semibold text-[var(--karya-text)]">
                      {car.agency_additional_terms}
                    </div>
                  </div>
                )}

                <div className="px-4 py-3 flex items-center justify-between gap-3">
                  <span className="text-[var(--karya-text-muted)]">مرجع التحويل البنكي</span>
                  <span className="font-mono font-bold text-[var(--karya-primary)] uppercase">
                    {transferReference}
                  </span>
                </div>

                <div className="px-4 py-3 flex items-center justify-between gap-3">
                  <span className="text-[var(--karya-text-muted)]">اسم صاحب الحساب أو المرسل</span>
                  <span className="font-bold text-[var(--karya-text)]">
                    {senderAccountName}
                  </span>
                </div>

                <div className="px-4 py-3 flex items-center justify-between gap-3">
                  <span className="text-[var(--karya-text-muted)]">قناة التحويل</span>
                  <span className="font-bold text-[var(--karya-text)]">
                    {transferChannelType === 'payment_agency'
                      ? 'وكالة أداء نقدي / وسيط'
                      : transferChannelType === 'virement_instantane'
                        ? 'تحويل فوري'
                        : 'تحويل بنكي تقليدي / مباشر'}
                  </span>
                </div>

                <div className="px-4 py-3 flex items-center justify-between gap-3">
                  <span className="text-[var(--karya-text-muted)]">حالة إرفاق الوصل</span>
                  <span className="inline-flex items-center gap-1.5 font-bold text-emerald-700 text-xs max-w-[60%] truncate">
                    <FileCheck2 className="w-4 h-4 shrink-0" />
                    <span className="truncate">
                      {receiptFile
                        ? `${receiptFile.name}${selectedBank ? ` (${selectedBank.short_name})` : ''}`
                        : 'غير مرفق'}
                    </span>
                  </span>
                </div>
              </div>

              <div className="rounded-lg bg-[var(--karya-bg)] border border-[var(--karya-border)] px-3.5 py-2.5 text-xs text-[var(--karya-text-muted)] leading-relaxed flex items-start gap-2">
                <ShieldCheck className="w-4 h-4 text-[var(--karya-action)] shrink-0 mt-0.5" />
                <span>
                  بياناتك الشخصية محمية ولا تُكشف للوكالة إلا بعد التحقق من الدفع وتأكيد الحجز لغرض التسليم. كما أن سياسة Karya المعتمدة: {platformSettings.cheque_policy_note}
                </span>
              </div>

              {errorMsg && (
                <div
                  role="alert"
                  className="rounded-lg bg-red-50 border border-red-200 px-3.5 py-2.5 text-xs sm:text-sm text-red-700 flex items-center gap-2 font-semibold"
                >
                  <AlertCircle className="w-4 h-4 shrink-0" />
                  <span>{errorMsg}</span>
                </div>
              )}
            </div>
          )}

          {/* SUCCESS CONFIRMATION VIEW (ONLY AFTER ACTUAL SUBMISSION SUCCEEDS) */}
          {submittedSuccess && createdBooking && (
            <div className="text-center space-y-5 py-3">
              <div className="w-16 h-16 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 mx-auto flex items-center justify-center">
                <CheckCircle2 className="w-9 h-9" />
              </div>

              <div className="space-y-1.5">
                <h4 className="text-xl font-extrabold text-[var(--karya-primary)]">
                  تم استلام طلب الحجز بنجاح
                </h4>
                <p className="text-xs sm:text-sm text-[var(--karya-text-muted)] max-w-md mx-auto leading-relaxed">
                  تم استلام طلب الحجز بنجاح. سنوافيك بتحديث حالة طلبك بعد التحقق من الدفع ومراجعة الوكالة.
                </p>
              </div>

              <div className="inline-flex items-center gap-1.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 px-3 py-1.5 text-xs font-bold">
                <Clock className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                <span>قيد مراجعة الدفع وتأكيد توفر السيارة من الوكالة</span>
              </div>

              <div className="rounded-xl bg-[var(--karya-bg)] border border-[var(--karya-border)] p-4 space-y-3">
                <div className="text-xs text-[var(--karya-text-muted)]">رقم الحجز</div>
                <div className="flex items-center justify-center gap-2">
                  <span className="font-mono-tabular text-lg font-bold text-[var(--karya-primary)]">
                    {createdBooking.booking_code}
                  </span>
                  <button
                    type="button"
                    onClick={copyBookingCode}
                    className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-bold min-h-[36px] transition-colors ${
                      copiedCode
                        ? 'bg-emerald-600 text-white'
                        : 'bg-[var(--karya-primary)] hover:bg-[var(--karya-primary-hover)] text-white'
                    }`}
                  >
                    {copiedCode ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedCode ? 'تم النسخ' : 'نسخ'}</span>
                  </button>
                </div>

                <div className="text-xs text-[var(--karya-text-muted)] pt-2.5 border-t border-[var(--karya-border)] flex flex-wrap items-center justify-between gap-2">
                  <span>
                    عمولة المنصة:{' '}
                    <strong className="font-mono-tabular text-[var(--karya-action)]">
                      {formatDH(createdBooking.commission_amount)}
                    </strong>
                  </span>
                  <span>
                    الضمانة المالية المستقلة:{' '}
                    <strong className="font-mono-tabular text-[var(--karya-primary)]">
                      {createdBooking.deposit_amount === 0
                        ? 'بدون ضمانة (0 درهم)'
                        : formatDH(createdBooking.deposit_amount)}
                    </strong>
                  </span>
                  <span>
                    مستحق الوكالة عند الاستلام:{' '}
                    <strong className="font-mono-tabular text-[var(--karya-primary)]">
                      {formatDH(createdBooking.agency_payout_amount)}
                    </strong>
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Sticky Modal Footer */}
        <div className="px-4 sm:px-6 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))] border-t border-[var(--karya-border)] bg-white shrink-0">
          {submittedSuccess ? (
            <button
              type="button"
              onClick={handleCloseModal}
              className="w-full min-h-[48px] rounded-lg bg-[var(--karya-primary)] hover:bg-[var(--karya-primary-hover)] text-white py-3 px-5 font-extrabold text-sm transition-colors"
            >
              إغلاق والعودة للسيارات
            </button>
          ) : step === 'booking' ? (
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={handleCloseModal}
                className="min-h-[48px] rounded-lg border border-[var(--karya-border)] bg-white hover:bg-[var(--karya-bg)] text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)] px-4 py-3 text-sm font-bold transition-colors shrink-0"
              >
                إلغاء
              </button>
              <button
                type="submit"
                form="booking-step1-form"
                disabled={(licenseInfo !== null && !licenseInfo.valid) || creatingDraft}
                className="flex-1 min-h-[48px] rounded-lg bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] disabled:opacity-60 disabled:cursor-not-allowed text-white py-3 px-5 font-extrabold text-sm transition-colors flex items-center justify-center gap-2 shadow-sm"
              >
                {creatingDraft ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>جاري تجهيز مسودة الحجز المعتمدة...</span>
                  </>
                ) : (
                  <>
                    <span>متابعة للدفع</span>
                    <ArrowLeft className="w-4 h-4" />
                  </>
                )}
              </button>
            </div>
          ) : step === 'payment' ? (
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  setErrorMsg(null);
                  setStep('booking');
                }}
                className="min-h-[48px] rounded-lg border border-[var(--karya-border)] bg-white hover:bg-[var(--karya-bg)] text-[var(--karya-primary)] px-4 py-3 text-sm font-bold transition-colors flex items-center gap-1.5 shrink-0"
              >
                <ArrowRight className="w-4 h-4" />
                <span>رجوع</span>
              </button>
              <button
                type="button"
                onClick={handleContinueToReview}
                className="flex-1 min-h-[48px] rounded-lg bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] text-white py-3 px-5 font-extrabold text-sm transition-colors flex items-center justify-center gap-2 shadow-sm"
              >
                <span>تأكيد الدفع وإرفاق الوصل</span>
                <ArrowLeft className="w-4 h-4" />
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-3">
              <button
                type="button"
                disabled={submitting}
                onClick={() => {
                  setErrorMsg(null);
                  setStep('payment');
                }}
                className="min-h-[48px] rounded-lg border border-[var(--karya-border)] bg-white hover:bg-[var(--karya-bg)] disabled:opacity-50 text-[var(--karya-primary)] px-4 py-3 text-sm font-bold transition-colors flex items-center gap-1.5 shrink-0"
              >
                <ArrowRight className="w-4 h-4" />
                <span>رجوع للتعديل</span>
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={handleFinalSubmitBooking}
                className="flex-1 min-h-[48px] rounded-lg bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] disabled:opacity-65 disabled:cursor-not-allowed text-white py-3 px-5 font-extrabold text-sm transition-colors flex items-center justify-center gap-2 shadow-sm"
              >
                {submitting ? (
                  <>
                    <Loader2 className="w-4 h-4 animate-spin" />
                    <span>جاري إرسال الطلب...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="w-4 h-4" />
                    <span>إرسال طلب الحجز</span>
                  </>
                )}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
