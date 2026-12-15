import React, { useEffect, useRef, useState } from 'react';
import {
  Search,
  RotateCcw,
  Loader2,
  CheckCircle2,
  Clock,
  XCircle,
  CarFront,
  MapPin,
  CalendarClock,
  ShieldCheck,
  Phone,
  Hash,
  ClipboardCheck,
  X,
  Copy,
  Check,
  Fuel,
  Gauge,
  Star,
  AlertTriangle,
  QrCode,
  FileCheck2,
} from 'lucide-react';
import { supabase, isSupabaseConfigured, formatDH, getCityLabelAr } from '../lib/supabase';
import { useKaryaRealtimeSync } from '../lib/useKaryaRealtimeSync';
import { useModalAccessibility } from '../lib/useModalAccessibility';
import {
  canCustomerReviewBooking,
  fetchPlatformSettings,
  getBookingStatusLabelAr,
  getCachedPlatformSettings,
  getDepositTierInfo,
} from '../lib/bookingPolicy';
import { isBookingVoucherEligible } from '../lib/bookingVoucher';
import {
  HANDOVER_INSPECTION_ITEMS,
  calculateHandoverMileage,
  compareHandoverFuel,
  formatFuelLevelAr,
} from '../lib/handoverProtocol';
import { BookingVoucherModal } from './BookingVoucherModal';
import { CarImage } from './CarImage';
import type {
  BookingStatus,
  BookingVoucherData,
  ComplaintType,
  CreatedBooking,
  PlatformSettings,
} from '../types/karya';

const PICKUP_CHECKLIST_STORAGE_KEY = 'karya_pickup_checklist_v1';

const PICKUP_CHECKLIST_ITEMS = HANDOVER_INSPECTION_ITEMS;

type FuelLevelOption = '1/4' | '1/2' | '3/4' | '4/4';

interface PickupInspectionRecord {
  checkedIds: string[];
  odometerKm: string;
  fuelLevel: FuelLevelOption | '';
  notes: string;
  savedAt: string;
}

function loadAllChecklists(): Record<string, PickupInspectionRecord> {
  try {
    const raw = window.localStorage.getItem(PICKUP_CHECKLIST_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function saveChecklistForCode(code: string, record: PickupInspectionRecord): void {
  try {
    const all = loadAllChecklists();
    all[code] = record;
    window.localStorage.setItem(PICKUP_CHECKLIST_STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Ignore storage quota errors
  }
}

interface MyBookingsViewProps {
  recentBookings: CreatedBooking[];
  onUpdateBookingStatus: (bookingCode: string, nextStatus: BookingStatus) => void;
  onBrowseCars: () => void;
}

function getStatusBadge(status: BookingStatus): {
  label: string;
  badgeClasses: string;
  icon: React.ReactNode;
} {
  const label = getBookingStatusLabelAr(status);
  switch (status) {
    case 'payment_verified':
    case 'confirmed':
    case 'ready_for_pickup':
      return {
        label,
        badgeClasses: 'bg-emerald-50 text-emerald-800 border border-emerald-200',
        icon: <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />,
      };
    case 'car_delivered':
    case 'rental_in_progress':
      return {
        label,
        badgeClasses:
          'bg-[var(--karya-primary-soft)] text-[var(--karya-primary)] border border-[var(--karya-border)]',
        icon: <CarFront className="w-3.5 h-3.5 text-[var(--karya-primary)] shrink-0" />,
      };
    case 'returned':
    case 'completed':
    case 'refunded':
      return {
        label,
        badgeClasses: 'bg-emerald-50 text-emerald-800 border border-emerald-200',
        icon: <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />,
      };
    case 'refund_requested':
    case 'rejected':
    case 'disputed':
      return {
        label,
        badgeClasses: 'bg-red-50 text-red-700 border border-red-200',
        icon: <RotateCcw className="w-3.5 h-3.5 text-red-600 shrink-0" />,
      };
    case 'cancelled':
      return {
        label,
        badgeClasses:
          'bg-slate-100 text-[var(--karya-text-muted)] border border-[var(--karya-border)]',
        icon: <XCircle className="w-3.5 h-3.5 text-[var(--karya-text-muted)] shrink-0" />,
      };
    case 'pending_payment':
    case 'payment_uploaded':
    default:
      return {
        label,
        badgeClasses: 'bg-amber-50 text-amber-800 border border-amber-200',
        icon: <Clock className="w-3.5 h-3.5 text-amber-600 shrink-0" />,
      };
  }
}

function validateRefundDestination(raw: string): {
  valid: boolean;
  value: string;
  error?: string;
} {
  const trimmed = raw.trim();
  const compact = trimmed.replace(/[\s\-().]/g, '');

  if (!compact) {
    return {
      valid: false,
      value: trimmed,
      error: 'يرجى إدخال رقم الحساب أو رقم الهاتف لاسترجاع مبلغ تأكيد الحجز.',
    };
  }

  const moroccanMobileRegex = /^(?:0[67]\d{8}|(?:\+212|00212)[67]\d{8})$/;
  if (moroccanMobileRegex.test(compact)) {
    return { valid: true, value: trimmed };
  }

  if (/^(?:0[67]|\+?212|00212)/.test(compact) && compact.length < 16) {
    return {
      valid: false,
      value: trimmed,
      error:
        'رقم الهاتف المغربي غير مكتمل. يجب أن يبدأ بـ 06 أو 07 ويتكون من 10 أرقام، أو أدخل رقم حسابك البنكي.',
    };
  }

  const flexibleAccountRegex = /^(?=(?:.*\d){6,})[A-Za-z0-9]{8,34}$/;
  if (flexibleAccountRegex.test(compact)) {
    return { valid: true, value: trimmed };
  }

  return {
    valid: false,
    value: trimmed,
    error:
      'يرجى إدخال رقم هاتف مغربي صحيح (يبدأ بـ 06 أو 07) أو رقم حساب بنكي صحيح (8 أرقام على الأقل).',
  };
}

function getRefundEligibility(booking: CreatedBooking): {
  eligible: boolean;
  blockedMessage: string | null;
} {
  if (
    booking.status !== 'payment_uploaded' &&
    booking.status !== 'payment_verified' &&
    booking.status !== 'confirmed' &&
    booking.status !== 'rejected'
  ) {
    return { eligible: false, blockedMessage: null };
  }

  if (booking.dispute_flag) {
    return {
      eligible: false,
      blockedMessage:
        'تم تسجيل عدم التزام الزبون على الحجز من طرف الوكالة (عدم تطابق الرخصة أو عدم الحضور) — تواصل مع الإدارة.',
    };
  }

  if (
    booking.status === 'rejected' ||
    booking.agency_ack_status === 'unavailable' ||
    booking.refund_allowed_by_admin
  ) {
    return { eligible: true, blockedMessage: null };
  }

  const deliveryTime = new Date(booking.delivery_at).getTime();
  if (
    (booking.status === 'payment_verified' || booking.status === 'confirmed') &&
    !Number.isNaN(deliveryTime) &&
    Date.now() > deliveryTime
  ) {
    return { eligible: true, blockedMessage: null };
  }

  if (booking.agency_ack_status === 'available') {
    return {
      eligible: false,
      blockedMessage:
        'الوكالة أكدت توفر السيارة والتزامها بالتسليم في الموعد — الاسترجاع متاح فقط إذا لم تتمكن الوكالة من تسليم السيارة.',
    };
  }

  return {
    eligible: false,
    blockedMessage:
      'يُفتح خيار الاسترجاع تلقائياً إذا أعلنت الوكالة عدم توفر السيارة أو لم تتمكن من تسليمها في الموعد.',
  };
}

function sanitizeCustomerRpcError(message: string | undefined, fallback: string): string {
  if (!message) return fallback;
  const lower = message.toLowerCase();
  if (
    lower.includes('permission denied') ||
    lower.includes('jwt') ||
    lower.includes('secret') ||
    lower.includes('apikey') ||
    lower.includes('service_role') ||
    lower.includes('postgres://') ||
    lower.includes('postgresql://') ||
    lower.includes('syntax error') ||
    lower.includes('pgrst') ||
    lower.includes('function public.') ||
    lower.includes('violates ')
  ) {
    return fallback;
  }
  return message;
}

export const MyBookingsView: React.FC<MyBookingsViewProps> = ({
  recentBookings,
  onUpdateBookingStatus,
  onBrowseCars,
}) => {
  const [accountBookings, setAccountBookings] = useState<CreatedBooking[]>([]);
  const [accountBookingsError, setAccountBookingsError] = useState<string | null>(null);
  const [lookupBookings, setLookupBookings] = useState<CreatedBooking[]>([]);

  const [trackCode, setTrackCode] = useState('');
  const [trackPhone, setTrackPhone] = useState('');
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);

  const [refundTarget, setRefundTarget] = useState<CreatedBooking | null>(null);
  const [refundPhone, setRefundPhone] = useState('');
  const [refundRib, setRefundRib] = useState('');
  const [refundReason, setRefundReason] = useState('عدم توفر السيارة لدى الوكالة');
  const [refundSubmitting, setRefundSubmitting] = useState(false);
  const [refundFeedback, setRefundFeedback] = useState<string | null>(null);
  const [refundError, setRefundError] = useState<string | null>(null);

  const [platformSettings, setPlatformSettings] = useState<PlatformSettings>(() =>
    getCachedPlatformSettings(),
  );
  const [checklistsByCode, setChecklistsByCode] = useState<Record<string, PickupInspectionRecord>>(() =>
    loadAllChecklists(),
  );
  const [checklistTarget, setChecklistTarget] = useState<CreatedBooking | null>(null);
  const [draftCheckedIds, setDraftCheckedIds] = useState<string[]>([]);
  const [draftOdometer, setDraftOdometer] = useState('');
  const [draftFuelLevel, setDraftFuelLevel] = useState<FuelLevelOption | ''>('');
  const [draftNotes, setDraftNotes] = useState('');
  const [checklistSavedMsg, setChecklistSavedMsg] = useState<string | null>(null);
  const [checklistCopied, setChecklistCopied] = useState(false);

  // Verified Review State (only after returned / completed)
  const [reviewTarget, setReviewTarget] = useState<CreatedBooking | null>(null);
  const [reviewRating, setReviewRating] = useState(5);
  const [reviewComment, setReviewComment] = useState('');
  const [reviewPhone, setReviewPhone] = useState('');
  const [reviewSubmitting, setReviewSubmitting] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewFeedback, setReviewFeedback] = useState<string | null>(null);

  // Anti-circumvention & Policy Complaint State
  const [complaintTarget, setComplaintTarget] = useState<CreatedBooking | null>(null);
  const [complaintType, setComplaintType] = useState<ComplaintType>('off_platform_solicitation');
  const [complaintDescription, setComplaintDescription] = useState('');
  const [complaintPhone, setComplaintPhone] = useState('');
  const [complaintSubmitting, setComplaintSubmitting] = useState(false);
  const [complaintError, setComplaintError] = useState<string | null>(null);
  const [complaintFeedback, setComplaintFeedback] = useState<string | null>(null);

  // Verified Booking Voucher + QR State
  const [activeVoucher, setActiveVoucher] = useState<BookingVoucherData | null>(null);
  const [voucherLoadingCode, setVoucherLoadingCode] = useState<string | null>(null);
  const [voucherError, setVoucherError] = useState<string | null>(null);

  const checklistPanelRef = useRef<HTMLDivElement | null>(null);
  const checklistCloseRef = useRef<HTMLButtonElement | null>(null);
  const reviewPanelRef = useRef<HTMLFormElement | null>(null);
  const reviewCloseRef = useRef<HTMLButtonElement | null>(null);
  const complaintPanelRef = useRef<HTMLFormElement | null>(null);
  const complaintCloseRef = useRef<HTMLButtonElement | null>(null);

  const resolveBookingToken = (booking?: CreatedBooking | null): string => {
    const direct = booking?.customer_access_token?.trim() || '';
    if (direct.length >= 12) return direct;
    if (typeof window !== 'undefined') {
      const urlToken = new URLSearchParams(window.location.search).get('track')?.trim() || '';
      if (urlToken.length >= 12) return urlToken;
    }
    return '';
  };

  const syncAllBookings = async () => {
    if (!isSupabaseConfigured) return;
    const tokenParam =
      typeof window !== 'undefined'
        ? new URLSearchParams(window.location.search).get('track')?.trim()
        : '';

    const tokensToFetch = Array.from(
      new Set(
        [
          tokenParam,
          ...recentBookings
            .filter((b) => Boolean(b.customer_access_token))
            .map((b) => b.customer_access_token),
        ].filter((t): t is string => Boolean(t && t.length >= 12)),
      ),
    );

    const tokenRefreshed: CreatedBooking[] = [];
    for (const accessToken of tokensToFetch) {
      try {
        const res = await fetch('/api/bookings/lookup', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            Authorization: `Bearer ${accessToken}`,
          },
          body: JSON.stringify({ mode: 'token' }),
        });
        const payload = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          bookings?: Record<string, any>[];
        };
        if (res.ok && payload.ok && Array.isArray(payload.bookings) && payload.bookings.length > 0) {
          for (const r of payload.bookings) {
            const existingRecent = recentBookings.find(
              (b) => b.booking_code === String(r.booking_code),
            );
            if (existingRecent && r.status && r.status !== existingRecent.status) {
              onUpdateBookingStatus(String(r.booking_code), r.status);
            }
            tokenRefreshed.push({
              booking_id: String(r.booking_id),
              booking_code: String(r.booking_code),
              car_label: String(r.car_label),
              car_image: String(r.car_image || ''),
              agency_id: r.agency_id ? String(r.agency_id) : undefined,
              agency_name: String(r.agency_name),
              city: String(r.city),
              days: Number(r.days),
              daily_price: Number(r.daily_price ?? 0),
              deposit_amount: Number(r.deposit_amount ?? 0),
              min_license_years_required: Number(r.min_license_years_required ?? 2),
              rental_terms_snapshot: r.rental_terms_snapshot ?? null,
              has_review: Boolean(r.has_review),
              total_amount: Number(r.total_amount),
              commission_amount: Number(r.commission_amount),
              agency_payout_amount: Number(r.agency_payout_amount),
              delivery_at: String(r.delivery_at),
              status: r.status,
              agency_ack_status: r.agency_ack_status ?? 'pending',
              dispute_flag: r.dispute_flag ?? null,
              rejected_reason: r.rejected_reason ?? null,
              refund_allowed_by_admin: Boolean(r.refund_allowed_by_admin),
              delivery_checklist: r.delivery_checklist ?? null,
              return_checklist: r.return_checklist ?? null,
              customer_access_token: accessToken,
            });
          }
        }
      } catch {
        // Ignore single token lookup error
      }
    }

    const toRefresh = recentBookings.filter((b) => Boolean(b.customer_phone));
    const phoneRefreshed: CreatedBooking[] = [];
    for (const item of toRefresh) {
      try {
        const res = await fetch('/api/bookings/lookup', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
          },
          body: JSON.stringify({
            mode: 'phone',
            bookingCode: item.booking_code,
            customerPhone: item.customer_phone,
          }),
        });
        const payload = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          bookings?: Record<string, any>[];
        };
        if (res.ok && payload.ok && Array.isArray(payload.bookings) && payload.bookings.length > 0) {
          const r = payload.bookings[0];
          if (r.status && r.status !== item.status) {
            onUpdateBookingStatus(item.booking_code, r.status);
          }
          phoneRefreshed.push({
            ...item,
            booking_id: String(r.booking_id),
            car_image: item.car_image || String(r.car_image || ''),
            agency_id: r.agency_id ? String(r.agency_id) : item.agency_id,
            daily_price: Number(r.daily_price ?? item.daily_price ?? 0),
            deposit_amount: Number(r.deposit_amount ?? item.deposit_amount ?? 0),
            min_license_years_required: Number(
              r.min_license_years_required ?? item.min_license_years_required ?? 2,
            ),
            rental_terms_snapshot: r.rental_terms_snapshot ?? item.rental_terms_snapshot ?? null,
            has_review: Boolean(r.has_review ?? item.has_review),
            status: r.status,
            agency_ack_status: r.agency_ack_status ?? 'pending',
            dispute_flag: r.dispute_flag ?? null,
            rejected_reason: r.rejected_reason ?? item.rejected_reason ?? null,
            refund_allowed_by_admin: Boolean(r.refund_allowed_by_admin),
            delivery_checklist: r.delivery_checklist ?? item.delivery_checklist ?? null,
            return_checklist: r.return_checklist ?? item.return_checklist ?? null,
          });
        }
      } catch {
        // Ignore single refresh failure
      }
    }

    const combined = [...tokenRefreshed, ...phoneRefreshed];
    if (combined.length > 0) {
      setLookupBookings((prev) => {
        const nextMap = new Map(prev.map((x) => [x.booking_code, x]));
        for (const r of combined) {
          const existing = nextMap.get(r.booking_code);
          nextMap.set(r.booking_code, { ...existing, ...r });
        }
        return Array.from(nextMap.values());
      });
    }
  };

  useEffect(() => {
    let active = true;
    fetchPlatformSettings().then((s) => {
      if (active) setPlatformSettings(s);
    });

    const loadAuthenticatedCustomerBookings = async () => {
      if (!isSupabaseConfigured) return;
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (!session?.user) {
          if (active) {
            setAccountBookings([]);
            setAccountBookingsError(null);
          }
          return;
        }

        const { data, error } = await supabase
          .from('bookings')
          .select(
            [
              'id',
              'booking_code',
              'agency_id',
              'agency_car_id',
              'pickup_location',
              'days',
              'daily_price',
              'deposit_amount',
              'min_license_years_required',
              'rental_terms_snapshot',
              'total_amount',
              'commission_amount',
              'agency_payout_amount',
              'delivery_at',
              'status',
              'customer_phone',
              'selected_bank_code',
              'agency_ack_status',
              'dispute_flag',
              'rejected_reason',
              'refund_allowed_by_admin',
              'delivery_checklist',
              'return_checklist',
              'created_at',
              'agencies(name)',
              'agency_cars(brand, model, primary_image_url, city)',
            ].join(', '),
          )
          .order('created_at', { ascending: false });

        if (!active) return;

        if (error) {
          setAccountBookings([]);
          setAccountBookingsError(
            'تعذر تحميل حجوزات حسابك حالياً. يمكنك تتبع أي حجز عبر رمز الطلب ورقم الهاتف.',
          );
          return;
        }

        if (Array.isArray(data)) {
          setAccountBookingsError(null);
          setAccountBookings(
            data.map((row: Record<string, any>) => ({
              booking_id: String(row.id),
              booking_code: String(row.booking_code),
              car_label: `${row.agency_cars?.brand || ''} ${row.agency_cars?.model || ''}`.trim(),
              car_image: String(row.agency_cars?.primary_image_url || ''),
              agency_id: row.agency_id ? String(row.agency_id) : undefined,
              agency_car_id: row.agency_car_id ? String(row.agency_car_id) : undefined,
              agency_name: String(row.agencies?.name || ''),
              city: String(row.agency_cars?.city || ''),
              pickup_location: row.pickup_location ?? undefined,
              days: Number(row.days),
              daily_price: Number(row.daily_price),
              deposit_amount: Number(row.deposit_amount ?? 0),
              min_license_years_required: row.min_license_years_required
                ? Number(row.min_license_years_required)
                : 2,
              rental_terms_snapshot: row.rental_terms_snapshot ?? null,
              total_amount: Number(row.total_amount),
              commission_amount: Number(row.commission_amount),
              agency_payout_amount: Number(row.agency_payout_amount),
              delivery_at: String(row.delivery_at),
              status: row.status,
              customer_phone: row.customer_phone ?? undefined,
              selected_bank_code: row.selected_bank_code ?? undefined,
              agency_ack_status: row.agency_ack_status ?? 'pending',
              dispute_flag: row.dispute_flag ?? null,
              rejected_reason: row.rejected_reason ?? null,
              refund_allowed_by_admin: Boolean(row.refund_allowed_by_admin),
              delivery_checklist: row.delivery_checklist ?? null,
              return_checklist: row.return_checklist ?? null,
            })),
          );
        }
      } catch {
        if (active) {
          setAccountBookings([]);
          setAccountBookingsError(
            'تعذر الاتصال بخدمة الحجوزات حالياً. يمكنك تتبع أي حجز عبر رمز الطلب ورقم الهاتف.',
          );
        }
      }
    };

    void loadAuthenticatedCustomerBookings();
    void syncAllBookings();
    return () => {
      active = false;
    };
  }, [recentBookings]);

  useKaryaRealtimeSync({
    enabled: isSupabaseConfigured,
    onSync: syncAllBookings,
  });

  const handleLookupByPhone = async (e: React.FormEvent) => {
    e.preventDefault();
    setLookupError(null);

    if (!trackCode.trim() || !trackPhone.trim()) {
      setLookupError('أدخل رمز الحجز ورقم الهاتف المرتبط بالحجز.');
      return;
    }

    if (!isSupabaseConfigured) {
      setLookupError('خدمة تتبع الحجوزات السحابية غير مفعّلة في بيئة العرض المحلية.');
      return;
    }

    setLookupLoading(true);
    try {
      const res = await fetch('/api/bookings/lookup', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({
          mode: 'phone',
          bookingCode: trackCode.trim().toUpperCase(),
          customerPhone: trackPhone.trim(),
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        bookings?: Record<string, any>[];
        error?: string;
      };

      if (res.ok && payload.ok && Array.isArray(payload.bookings) && payload.bookings.length > 0) {
        const r = payload.bookings[0];
        const found: CreatedBooking = {
          booking_id: String(r.booking_id),
          booking_code: String(r.booking_code),
          car_label: String(r.car_label),
          car_image: String(r.car_image || ''),
          agency_id: r.agency_id ? String(r.agency_id) : undefined,
          agency_name: String(r.agency_name),
          city: String(r.city),
          days: Number(r.days),
          daily_price: Number(r.daily_price ?? 0),
          deposit_amount: Number(r.deposit_amount ?? 0),
          min_license_years_required: Number(r.min_license_years_required ?? 2),
          rental_terms_snapshot: r.rental_terms_snapshot ?? null,
          has_review: Boolean(r.has_review),
          total_amount: Number(r.total_amount),
          commission_amount: Number(r.commission_amount),
          agency_payout_amount: Number(r.agency_payout_amount),
          delivery_at: String(r.delivery_at),
          status: r.status,
          customer_phone: trackPhone.trim(),
          agency_ack_status: r.agency_ack_status ?? 'pending',
          dispute_flag: r.dispute_flag ?? null,
          rejected_reason: r.rejected_reason ?? null,
          refund_allowed_by_admin: Boolean(r.refund_allowed_by_admin),
          delivery_checklist: r.delivery_checklist ?? null,
          return_checklist: r.return_checklist ?? null,
        };
        setLookupBookings((prev) => [
          found,
          ...prev.filter((item) => item.booking_code !== found.booking_code),
        ]);
      } else {
        setLookupError(
          !res.ok && payload.error
            ? sanitizeCustomerRpcError(payload.error, 'لم يتم العثور على حجز مطابق لرمز الحجز ورقم الهاتف.')
            : 'لم يتم العثور على حجز مطابق لرمز الحجز ورقم الهاتف.',
        );
      }
    } catch {
      setLookupError('تعذر البحث عن الحجز حالياً.');
    } finally {
      setLookupLoading(false);
    }
  };

  const mergedMap = new Map<string, CreatedBooking>();
  for (const b of recentBookings) mergedMap.set(b.booking_code, b);
  for (const b of accountBookings) mergedMap.set(b.booking_code, b);
  for (const b of lookupBookings) mergedMap.set(b.booking_code, b);
  const displayedBookings = Array.from(mergedMap.values());

  const openRefundForBooking = (booking: CreatedBooking) => {
    setRefundTarget(booking);
    setRefundPhone(booking.customer_phone || trackPhone.trim() || '');
    setRefundError(null);
    setRefundFeedback(null);
    window.setTimeout(() => {
      const prefersReducedMotion =
        typeof window !== 'undefined' &&
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      document
        .getElementById('refund-request-panel')
        ?.scrollIntoView({ behavior: prefersReducedMotion ? 'auto' : 'smooth', block: 'center' });
    }, 80);
  };

  const openChecklistForBooking = (booking: CreatedBooking) => {
    const existing = checklistsByCode[booking.booking_code];
    setChecklistTarget(booking);
    setDraftCheckedIds(
      existing?.checkedIds?.length
        ? existing.checkedIds
        : (booking.delivery_checklist?.checkedIds ?? []),
    );
    setDraftOdometer(existing?.odometerKm || booking.delivery_checklist?.odometerKm || '');
    setDraftFuelLevel(
      (existing?.fuelLevel || booking.delivery_checklist?.fuelLevel || '') as FuelLevelOption | '',
    );
    setDraftNotes(existing?.notes || booking.delivery_checklist?.notes || '');
    setChecklistSavedMsg(null);
    setChecklistCopied(false);
  };

  const toggleChecklistItem = (itemId: string) => {
    setDraftCheckedIds((prev) =>
      prev.includes(itemId) ? prev.filter((id) => id !== itemId) : [...prev, itemId],
    );
    setChecklistSavedMsg(null);
  };

  const handleSaveChecklist = () => {
    if (!checklistTarget) return;
    const record: PickupInspectionRecord = {
      checkedIds: draftCheckedIds,
      odometerKm: draftOdometer.trim(),
      fuelLevel: draftFuelLevel,
      notes: draftNotes.trim(),
      savedAt: new Date().toISOString(),
    };
    saveChecklistForCode(checklistTarget.booking_code, record);
    setChecklistsByCode((prev) => ({
      ...prev,
      [checklistTarget.booking_code]: record,
    }));
    setChecklistSavedMsg('تم حفظ قائمة الفحص وحالة السيارة على جهازك بنجاح.');
  };

  const handleCopyChecklistSummary = async () => {
    if (!checklistTarget) return;
    const checkedTitles = PICKUP_CHECKLIST_ITEMS.filter((item) =>
      draftCheckedIds.includes(item.id),
    ).map((item) => `✓ ${item.title}`);
    const fuelLabels: Record<FuelLevelOption, string> = {
      '1/4': 'ربع (1/4)',
      '1/2': 'نصف (1/2)',
      '3/4': 'ثلاثة أرباع (3/4)',
      '4/4': 'ممتلئ (4/4)',
    };
    const summaryLines = [
      `توثيق استلام سيارة — منصة Karya`,
      `• رمز الحجز: ${checklistTarget.booking_code}`,
      `• السيارة: ${checklistTarget.car_label}`,
      `• الوكالة: ${checklistTarget.agency_name} (${getCityLabelAr(checklistTarget.city)})`,
      `• المبلغ المتبقي عند الاستلام (90%): ${formatDH(checklistTarget.agency_payout_amount)}`,
      draftOdometer.trim() ? `• قراءة العداد عند الاستلام: ${draftOdometer.trim()} كم` : '',
      draftFuelLevel ? `• مستوى الوقود: ${fuelLabels[draftFuelLevel]}` : '',
      `• البنود المفحوصة (${checkedTitles.length}/${PICKUP_CHECKLIST_ITEMS.length}):`,
      ...(checkedTitles.length > 0 ? checkedTitles : ['- لم يتم تأشير بنود بعد']),
      draftNotes.trim() ? `• ملاحظات الحالة: ${draftNotes.trim()}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    try {
      await navigator.clipboard.writeText(summaryLines);
      setChecklistCopied(true);
      window.setTimeout(() => setChecklistCopied(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleOpenVoucher = async (booking: CreatedBooking) => {
    if (!isBookingVoucherEligible(booking.status)) return;
    setVoucherError(null);

    const urlToken =
      typeof window !== 'undefined'
        ? new URLSearchParams(window.location.search).get('track')?.trim() || ''
        : '';
    const token = booking.customer_access_token || (urlToken.length >= 12 ? urlToken : '');
    const phone = (booking.customer_phone || trackPhone || '').trim();

    if (!token && phone.replace(/[^0-9]/g, '').length < 8) {
      setVoucherError('يرجى إدخال رقم الهاتف في نموذج التتبع أعلاه أولاً لفتح بطاقة الحجز الموثّقة.');
      return;
    }

    setVoucherLoadingCode(booking.booking_code);
    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }

      const res = await fetch('/api/bookings/voucher', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          bookingCode: booking.booking_code,
          ...(phone ? { customerPhone: phone } : {}),
        }),
      });

      const payload = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        voucher?: BookingVoucherData;
        error?: string;
      };

      if (!res.ok || !payload.ok || !payload.voucher) {
        throw new Error(payload.error || 'تعذر تحميل بطاقة الحجز الموثّقة حالياً.');
      }

      setActiveVoucher(payload.voucher);
    } catch (err) {
      setVoucherError(
        err instanceof Error ? err.message : 'تعذر تحميل بطاقة الحجز الموثّقة حالياً.',
      );
    } finally {
      setVoucherLoadingCode(null);
    }
  };

  const handleSubmitRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    setRefundError(null);
    setRefundFeedback(null);

    if (!refundTarget) {
      setRefundError('يرجى تحديد الحجز المؤهل للاسترجاع أولاً.');
      return;
    }

    const activeCode = refundTarget.booking_code.trim().toUpperCase();

    const accountValidation = validateRefundDestination(refundRib);
    if (!accountValidation.valid) {
      setRefundError(accountValidation.error || 'يرجى إدخال رقم حساب أو رقم هاتف صحيح.');
      return;
    }

    setRefundSubmitting(true);
    try {
      const eligibility = getRefundEligibility(refundTarget);
      if (!eligibility.eligible) {
        throw new Error(
          eligibility.blockedMessage ||
            'لا يمكن طلب استرجاع مبلغ تأكيد الحجز ما دامت الوكالة ملتزمة بتوفير السيارة في الموعد.',
        );
      }

      const token = resolveBookingToken(refundTarget);
      const phoneInput = (refundPhone.trim() || refundTarget.customer_phone || trackPhone.trim() || '').trim();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }

      const res = await fetch('/api/bookings/refund', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          bookingId: refundTarget.booking_id,
          bookingCode: refundTarget.booking_code,
          customerRib: accountValidation.value,
          reason: refundReason,
          customerPhone: phoneInput,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };
      if (!res.ok || !payload.ok) {
        throw new Error(sanitizeCustomerRpcError(payload.error, 'تعذر تسجيل طلب الاسترجاع.'));
      }

      onUpdateBookingStatus(activeCode, 'refund_requested');
      setLookupBookings((prev) =>
        prev.map((item) =>
          item.booking_code === activeCode ? { ...item, status: 'refund_requested' } : item,
        ),
      );
      setAccountBookings((prev) =>
        prev.map((item) =>
          item.booking_code === activeCode ? { ...item, status: 'refund_requested' } : item,
        ),
      );

      setRefundFeedback(
        'تم تسجيل طلب الاسترجاع بنجاح. سيتم مراجعة طلبك وإرجاع المبلغ كاملاً وفق إجراءات الاسترجاع المعتمدة، إلى رقم هاتفك أو حسابك البنكي.',
      );
      setRefundRib('');
      setRefundPhone('');
      setRefundTarget(null);
    } catch (err) {
      setRefundError(
        sanitizeCustomerRpcError(
          err instanceof Error ? err.message : undefined,
          'تعذر تسجيل طلب الاسترجاع.',
        ),
      );
    } finally {
      setRefundSubmitting(false);
    }
  };

  const openReviewForBooking = (booking: CreatedBooking) => {
    setReviewTarget(booking);
    setReviewRating(5);
    setReviewComment('');
    setReviewPhone(booking.customer_phone || trackPhone.trim() || '');
    setReviewError(null);
    setReviewFeedback(null);
  };

  const handleSubmitReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reviewTarget) return;
    setReviewError(null);

    if (!canCustomerReviewBooking(reviewTarget.status, reviewTarget.has_review)) {
      setReviewError('التقييم متاح فقط مرة واحدة بعد إرجاع السيارة أو إغلاق الحجز.');
      return;
    }

    setReviewSubmitting(true);
    try {
      const token = resolveBookingToken(reviewTarget);
      const phoneInput = (reviewPhone.trim() || reviewTarget.customer_phone || trackPhone.trim() || '').trim();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }

      const res = await fetch('/api/bookings/review', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          bookingId: reviewTarget.booking_id,
          bookingCode: reviewTarget.booking_code,
          customerPhone: phoneInput,
          rating: reviewRating,
          comment: reviewComment.trim(),
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };
      if (!res.ok || !payload.ok) {
        throw new Error(sanitizeCustomerRpcError(payload.error, 'تعذر إرسال التقييم حالياً.'));
      }

      const code = reviewTarget.booking_code;
      setLookupBookings((prev) =>
        prev.map((b) => (b.booking_code === code ? { ...b, has_review: true } : b)),
      );
      setAccountBookings((prev) =>
        prev.map((b) => (b.booking_code === code ? { ...b, has_review: true } : b)),
      );
      setReviewFeedback('شكراً لك! تم تسجيل تقييمك للوكالة بنجاح.');
      setReviewTarget(null);
    } catch (err) {
      setReviewError(
        sanitizeCustomerRpcError(
          err instanceof Error ? err.message : undefined,
          'تعذر إرسال التقييم حالياً.',
        ),
      );
    } finally {
      setReviewSubmitting(false);
    }
  };

  const openComplaintForBooking = (booking: CreatedBooking) => {
    setComplaintTarget(booking);
    setComplaintType('off_platform_solicitation');
    setComplaintDescription('');
    setComplaintPhone(booking.customer_phone || trackPhone.trim() || '');
    setComplaintError(null);
    setComplaintFeedback(null);
  };

  const handleSubmitComplaint = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!complaintTarget) return;
    setComplaintError(null);

    if (complaintDescription.trim().length < 10) {
      setComplaintError('يرجى كتابة وصف واضح للمخالفة أو تفاصيل الحادثة (10 أحرف على الأقل).');
      return;
    }

    setComplaintSubmitting(true);
    try {
      const token = resolveBookingToken(complaintTarget);
      const phoneInput = (complaintPhone.trim() || complaintTarget.customer_phone || trackPhone.trim() || '').trim();
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
      };
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }

      const res = await fetch('/api/bookings/complaint', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          bookingId: complaintTarget.booking_id,
          bookingCode: complaintTarget.booking_code,
          customerPhone: phoneInput,
          complaintType,
          description: complaintDescription.trim(),
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };
      if (!res.ok || !payload.ok) {
        throw new Error(sanitizeCustomerRpcError(payload.error, 'تعذر إرسال البلاغ حالياً.'));
      }

      setComplaintFeedback(
        'تم استلام بلاغك بسرية تامة وستراجعه إدارة Karya لاتخاذ الإجراءات اللازمة وحماية حقوقك.',
      );
      setComplaintTarget(null);
    } catch (err) {
      setComplaintError(
        sanitizeCustomerRpcError(
          err instanceof Error ? err.message : undefined,
          'تعذر إرسال البلاغ حالياً.',
        ),
      );
    } finally {
      setComplaintSubmitting(false);
    }
  };

  useModalAccessibility({
    isOpen: Boolean(checklistTarget),
    onClose: () => setChecklistTarget(null),
    containerRef: checklistPanelRef,
    initialFocusRef: checklistCloseRef,
  });

  useModalAccessibility({
    isOpen: Boolean(reviewTarget),
    onClose: () => {
      if (!reviewSubmitting) setReviewTarget(null);
    },
    containerRef: reviewPanelRef,
    initialFocusRef: reviewCloseRef,
    canClose: !reviewSubmitting,
  });

  useModalAccessibility({
    isOpen: Boolean(complaintTarget),
    onClose: () => {
      if (!complaintSubmitting) setComplaintTarget(null);
    },
    containerRef: complaintPanelRef,
    initialFocusRef: complaintCloseRef,
    canClose: !complaintSubmitting,
  });

  return (
    <section className="max-w-5xl mx-auto px-4 sm:px-6 py-8 sm:py-10 space-y-6" dir="rtl">
      {/* Page Title */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div className="space-y-1">
          <h1 className="text-2xl sm:text-3xl font-extrabold text-[var(--karya-primary)]">حجوزاتي</h1>
          <p className="text-xs sm:text-sm text-[var(--karya-text-muted)]">
            تابع حالة طلبك برمز الحجز ورقم الهاتف، مع تفاصيل مبلغ تأكيد الحجز والمبلغ المتبقي عند الاستلام.
          </p>
        </div>
        <button
          type="button"
          onClick={onBrowseCars}
          className="self-start sm:self-auto inline-flex items-center justify-center rounded-lg bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] text-white px-4 py-2.5 min-h-[44px] text-xs sm:text-sm font-extrabold transition-colors shadow-xs"
        >
          حجز سيارة جديدة
        </button>
      </div>

      {/* Track Booking Search Card */}
      <form
        onSubmit={handleLookupByPhone}
        className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] p-4 sm:p-5 space-y-3"
      >
        <div className="text-xs font-extrabold text-[var(--karya-primary)]">تتبع حجز برمز الطلب</div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="relative">
            <Hash className="w-4 h-4 text-[var(--karya-text-muted)] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              dir="ltr"
              placeholder="KRY-XXXXXX"
              value={trackCode}
              onChange={(e) => setTrackCode(e.target.value)}
              className="w-full min-h-[46px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-bg)] pr-9 pl-3.5 py-2 text-sm font-mono uppercase focus:bg-white focus:border-[var(--karya-action)] focus:outline-none"
            />
          </div>
          <div className="relative">
            <Phone className="w-4 h-4 text-[var(--karya-text-muted)] absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="tel"
              dir="ltr"
              placeholder="06XXXXXXXX"
              value={trackPhone}
              onChange={(e) => setTrackPhone(e.target.value)}
              className="w-full min-h-[46px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-bg)] pr-9 pl-3.5 py-2 text-sm font-mono focus:bg-white focus:border-[var(--karya-action)] focus:outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={lookupLoading}
            className="min-h-[46px] rounded-lg bg-[var(--karya-primary)] hover:bg-[var(--karya-primary-hover)] text-white px-5 py-2 text-xs sm:text-sm font-bold transition-colors flex items-center justify-center gap-2"
          >
            {lookupLoading ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Search className="w-4 h-4" />
            )}
            <span>عرض الحجز</span>
          </button>
        </div>
        {lookupError && (
          <div role="alert" className="text-xs font-semibold text-red-600">
            {lookupError}
          </div>
        )}
      </form>

      {refundFeedback && (
        <div
          role="status"
          className="rounded-xl bg-emerald-50 border border-emerald-200 px-5 py-3.5 text-xs sm:text-sm text-emerald-800 flex items-center gap-2.5"
        >
          <CheckCircle2 className="w-5 h-5 shrink-0 text-emerald-700" />
          <span>{refundFeedback}</span>
        </div>
      )}

      {reviewFeedback && (
        <div
          role="status"
          className="rounded-xl bg-emerald-50 border border-emerald-200 px-5 py-3.5 text-xs sm:text-sm text-emerald-800 flex items-center gap-2.5"
        >
          <Star className="w-5 h-5 shrink-0 text-[#D49A42] fill-[#D49A42]" />
          <span>{reviewFeedback}</span>
        </div>
      )}

      {complaintFeedback && (
        <div
          role="status"
          className="rounded-xl bg-amber-50 border border-amber-200 px-5 py-3.5 text-xs sm:text-sm text-amber-900 flex items-center gap-2.5"
        >
          <ShieldCheck className="w-5 h-5 shrink-0 text-amber-700" />
          <span>{complaintFeedback}</span>
        </div>
      )}

      {accountBookingsError && (
        <div
          role="alert"
          className="rounded-xl bg-red-50 border border-red-200 px-5 py-3.5 text-xs sm:text-sm text-red-700 flex items-center gap-2.5"
        >
          <AlertTriangle className="w-5 h-5 shrink-0 text-red-600" />
          <span>{accountBookingsError}</span>
        </div>
      )}

      {voucherError && (
        <div
          role="alert"
          className="rounded-xl bg-red-50 border border-red-200 px-5 py-3.5 text-xs sm:text-sm text-red-700 flex items-center justify-between gap-2.5"
        >
          <span className="flex items-center gap-2">
            <AlertTriangle className="w-5 h-5 shrink-0 text-red-600" />
            <span>{voucherError}</span>
          </span>
          <button
            type="button"
            onClick={() => setVoucherError(null)}
            className="text-xs font-bold underline shrink-0"
          >
            إخفاء
          </button>
        </div>
      )}

      {/* BOOKING CARDS */}
      {displayedBookings.length === 0 ? (
        <div className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] p-10 text-center space-y-3">
          <CarFront className="w-10 h-10 text-slate-300 mx-auto" aria-hidden="true" />
          <h2 className="font-bold text-lg text-[var(--karya-primary)]">لا توجد حجوزات مسجلة حالياً</h2>
          <p className="text-xs sm:text-sm text-[var(--karya-text-muted)] max-w-md mx-auto">
            يمكنك تتبع أي حجز عبر إدخال رمز الطلب ورقم الهاتف أعلاه، أو تصفح السيارات المتاحة لإجراء حجز جديد.
          </p>
          <button
            type="button"
            onClick={onBrowseCars}
            className="inline-flex items-center justify-center mt-2 px-5 py-2.5 min-h-[44px] rounded-lg bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] text-white text-xs sm:text-sm font-extrabold transition-colors"
          >
            تصفح السيارات المتاحة
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {displayedBookings.map((booking) => {
            const badge = getStatusBadge(booking.status);
            const refundEligibility = getRefundEligibility(booking);
            const formattedDate = (() => {
              const dt = new Date(booking.delivery_at);
              return Number.isNaN(dt.getTime())
                ? booking.delivery_at
                : dt.toLocaleDateString('ar-MA', {
                    year: 'numeric',
                    month: 'short',
                    day: 'numeric',
                    hour: '2-digit',
                    minute: '2-digit',
                  });
            })();

            return (
              <article
                key={booking.booking_code}
                className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] overflow-hidden flex flex-col sm:flex-row"
              >
                <div className="w-full sm:w-52 md:w-60 h-44 sm:h-auto bg-slate-100 shrink-0 relative overflow-hidden">
                  <CarImage
                    src={booking.car_image}
                    brand={booking.car_label}
                    alt={booking.car_label}
                    className="w-full h-full object-cover"
                  />
                </div>

                <div className="flex-1 p-4 sm:p-5 flex flex-col justify-between gap-4 min-w-0">
                  <div className="space-y-2.5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <h2 className="text-lg sm:text-xl font-extrabold text-[var(--karya-primary)] truncate">
                          {booking.car_label}
                        </h2>
                        <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--karya-text-muted)] mt-0.5">
                          <span className="font-mono-tabular font-bold text-[var(--karya-primary)]">
                            {booking.booking_code}
                          </span>
                          <span aria-hidden="true">·</span>
                          <span>{booking.agency_name}</span>
                        </div>
                      </div>

                      <span
                        className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-extrabold whitespace-nowrap shrink-0 ${badge.badgeClasses}`}
                      >
                        {badge.icon}
                        <span>{badge.label}</span>
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[var(--karya-text-muted)]">
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="w-3.5 h-3.5 text-[var(--karya-text-muted)]" />
                        <span>{getCityLabelAr(booking.city)}</span>
                      </span>
                      <span className="text-slate-300" aria-hidden="true">·</span>
                      <span>{booking.days} أيام</span>
                      <span className="text-slate-300" aria-hidden="true">·</span>
                      <span className="inline-flex items-center gap-1">
                        <CalendarClock className="w-3.5 h-3.5 text-[var(--karya-text-muted)]" />
                        <span>{formattedDate}</span>
                      </span>
                    </div>

                    {booking.pickup_location && (
                      <div className="text-xs text-[var(--karya-text-muted)] truncate">
                        مكان التسليم: <strong className="text-[var(--karya-text)]">{booking.pickup_location}</strong>
                      </div>
                    )}
                  </div>

                  {/* Price Breakdown */}
                  <div className="rounded-lg bg-[var(--karya-bg)] border border-[var(--karya-border)]/70 p-3.5 grid grid-cols-2 sm:grid-cols-3 gap-3 items-center">
                    <div>
                      <div className="text-[11px] font-semibold text-[var(--karya-text-muted)]">
                        التسبيق لتأكيد الحجز (10%)
                      </div>
                      <div className="text-base sm:text-lg font-bold text-[var(--karya-action)] font-mono-tabular mt-0.5">
                        {formatDH(booking.commission_amount)}
                      </div>
                    </div>

                    <div>
                      <div className="text-[11px] font-semibold text-[var(--karya-text-muted)]">
                        المبلغ المتبقي عند الاستلام (90%)
                      </div>
                      <div className="text-base sm:text-lg font-bold text-[var(--karya-primary)] font-mono-tabular mt-0.5">
                        {formatDH(booking.agency_payout_amount)}
                      </div>
                    </div>

                    {(() => {
                      const depositAmt = Number(booking.deposit_amount ?? 0);
                      const depositInfo = getDepositTierInfo(depositAmt);
                      const isZero = depositInfo.isZeroDeposit && platformSettings.allow_zero_deposit;
                      return (
                        <div className="col-span-2 sm:col-span-1 flex sm:justify-end">
                          <div
                            className={`inline-flex items-center gap-1.5 text-xs font-extrabold ${
                              isZero ? 'text-emerald-700' : 'text-[var(--karya-primary)]'
                            }`}
                          >
                            <ShieldCheck
                              className={`w-4 h-4 ${
                                isZero ? 'text-emerald-700' : 'text-[var(--karya-action)]'
                              }`}
                            />
                            <span>
                              {isZero ? 'الكراء بدون ضمانة مالية' : depositInfo.shortLabelAr}
                            </span>
                          </div>
                        </div>
                      );
                    })()}
                  </div>

                  {booking.rental_terms_snapshot && (
                    <div className="rounded-lg bg-slate-50 border border-[var(--karya-border)] px-3 py-2 text-[11px] text-[var(--karya-text)]">
                      <strong className="text-[var(--karya-primary)]">شروط الوكالة:</strong>{' '}
                      {booking.rental_terms_snapshot}
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <span className="text-[11px] text-[var(--karya-text-muted)]">
                      أي تمديد خارج المنصة لا يشمله مسار حماية التسبيق أو الدعم.
                    </span>

                    {(booking.agency_ack_status === 'unavailable' || booking.status === 'rejected') &&
                      ['payment_uploaded', 'payment_verified', 'confirmed', 'rejected'].includes(
                        booking.status,
                      ) && (
                        <div className="w-full rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs font-semibold text-red-800">
                          اعتذرت الوكالة عن توفير السيارة
                          {booking.rejected_reason ? ` (${booking.rejected_reason})` : ''} — يمكنك الآن طلب استرجاع التسبيق كاملاً.
                        </div>
                      )}

                    {(booking.delivery_checklist || booking.return_checklist) && (
                      <div className="w-full rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 space-y-2 text-xs text-emerald-950">
                        <div className="flex items-center justify-between font-extrabold text-[12px] text-emerald-900 border-b border-emerald-200/80 pb-1.5">
                          <span className="flex items-center gap-1.5">
                            <FileCheck2 className="w-4 h-4 text-emerald-700" aria-hidden="true" />
                            <span>محضر فحص وتسليم السيارة المعتمد في المنصة</span>
                          </span>
                          <span className="text-[10.5px] font-bold text-emerald-800 bg-white border border-emerald-200 px-2 py-0.5 rounded-md">
                            معتمد بقاعدة البيانات
                          </span>
                        </div>

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
                          {booking.delivery_checklist && (
                            <div className="bg-white rounded-lg p-2.5 border border-emerald-200/70 space-y-1">
                              <div className="font-extrabold text-[var(--karya-primary)] flex items-center justify-between">
                                <span>حالة الاستلام (التسليم):</span>
                                <span className="font-normal text-slate-400">
                                  {booking.delivery_checklist.recordedAt
                                    ? new Date(booking.delivery_checklist.recordedAt).toLocaleDateString('ar-MA')
                                    : ''}
                                </span>
                              </div>
                              <div className="flex items-center justify-between text-slate-700">
                                <span>عداد الكيلومتر:</span>
                                <strong className="font-mono-tabular text-[var(--karya-primary)]">
                                  {booking.delivery_checklist.odometerKm
                                    ? `${Number(booking.delivery_checklist.odometerKm).toLocaleString('ar-MA')} كم`
                                    : 'غير مسجل'}
                                </strong>
                              </div>
                              <div className="flex items-center justify-between text-slate-700">
                                <span>مستوى الوقود:</span>
                                <strong>{formatFuelLevelAr(booking.delivery_checklist.fuelLevel)}</strong>
                              </div>
                              <div className="flex items-center justify-between text-slate-700">
                                <span>النقاط المفحوصة:</span>
                                <span className="font-mono-tabular font-bold text-emerald-700">
                                  {booking.delivery_checklist.checkedIds?.length ?? 0}/{HANDOVER_INSPECTION_ITEMS.length}
                                </span>
                              </div>
                              {booking.delivery_checklist.notes && (
                                <div className="text-[10.5px] text-slate-600 bg-slate-50 rounded p-1 border border-slate-100 mt-1">
                                  <strong className="text-slate-800">ملاحظات: </strong>
                                  {booking.delivery_checklist.notes}
                                </div>
                              )}
                            </div>
                          )}

                          {booking.return_checklist ? (
                            <div className="bg-white rounded-lg p-2.5 border border-emerald-200/70 space-y-1">
                              <div className="font-extrabold text-[var(--karya-primary)] flex items-center justify-between">
                                <span>حالة الإرجاع:</span>
                                <span className="font-normal text-slate-400">
                                  {booking.return_checklist.recordedAt
                                    ? new Date(booking.return_checklist.recordedAt).toLocaleDateString('ar-MA')
                                    : ''}
                                </span>
                              </div>
                              <div className="flex items-center justify-between text-slate-700">
                                <span>عداد الكيلومتر:</span>
                                <strong className="font-mono-tabular text-[var(--karya-primary)]">
                                  {booking.return_checklist.odometerKm
                                    ? `${Number(booking.return_checklist.odometerKm).toLocaleString('ar-MA')} كم`
                                    : 'غير مسجل'}
                                </strong>
                              </div>
                              <div className="flex items-center justify-between text-slate-700">
                                <span>مستوى الوقود:</span>
                                <strong>{formatFuelLevelAr(booking.return_checklist.fuelLevel)}</strong>
                              </div>
                              <div className="flex items-center justify-between text-slate-700">
                                <span>النقاط المفحوصة:</span>
                                <span className="font-mono-tabular font-bold text-emerald-700">
                                  {booking.return_checklist.checkedIds?.length ?? 0}/{HANDOVER_INSPECTION_ITEMS.length}
                                </span>
                              </div>
                              {booking.return_checklist.notes && (
                                <div className="text-[10.5px] text-slate-600 bg-slate-50 rounded p-1 border border-slate-100 mt-1">
                                  <strong className="text-slate-800">ملاحظات: </strong>
                                  {booking.return_checklist.notes}
                                </div>
                              )}
                            </div>
                          ) : (
                            <div className="bg-white/60 rounded-lg p-2.5 border border-dashed border-emerald-200 flex flex-col items-center justify-center text-center text-slate-400 space-y-1">
                              <Clock className="w-4 h-4 text-slate-300" />
                              <span>في انتظار إرجاع السيارة وتسجيل محضر الإغلاق</span>
                            </div>
                          )}
                        </div>

                        {/* Calculated comparison summary if both exist */}
                        {booking.delivery_checklist && booking.return_checklist && (() => {
                          const mileage = calculateHandoverMileage(
                            booking.delivery_checklist?.odometerKm,
                            booking.return_checklist?.odometerKm,
                          );
                          const fuelComp = compareHandoverFuel(
                            booking.delivery_checklist?.fuelLevel,
                            booking.return_checklist?.fuelLevel,
                          );
                          return (
                            <div className="bg-white rounded-lg p-2 border border-emerald-300 text-[11px] flex flex-wrap items-center justify-between gap-1.5 font-bold text-emerald-950">
                              <span>
                                {mileage.distanceKm !== null ? (
                                  <span>المسافة المقطوعة الفعلية: <strong className="font-mono-tabular">{mileage.distanceKm.toLocaleString('ar-MA')} كم</strong> · </span>
                                ) : null}
                                <span>{fuelComp.labelAr}</span>
                              </span>
                              <span className="text-[10px] text-emerald-700">تمت التسوية بنجاح</span>
                            </div>
                          );
                        })()}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      {isBookingVoucherEligible(booking.status) && (
                        <button
                          type="button"
                          disabled={voucherLoadingCode === booking.booking_code}
                          onClick={() => handleOpenVoucher(booking)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--karya-primary)] hover:bg-[var(--karya-primary-hover)] disabled:opacity-60 text-white px-3.5 py-2 min-h-[38px] text-xs font-extrabold transition-colors whitespace-nowrap shadow-xs"
                        >
                          {voucherLoadingCode === booking.booking_code ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <QrCode className="w-3.5 h-3.5 text-[var(--karya-accent)]" />
                          )}
                          <span>بطاقة الحجز الموثّقة</span>
                        </button>
                      )}

                      {!['cancelled', 'refund_requested', 'refunded', 'rejected'].includes(booking.status) && (() => {
                        const savedChecklist = checklistsByCode[booking.booking_code];
                        const checkedCount = savedChecklist?.checkedIds.length ?? 0;
                        const totalItems = PICKUP_CHECKLIST_ITEMS.length;
                        const isComplete = checkedCount === totalItems;
                        return (
                          <button
                            type="button"
                            onClick={() => openChecklistForBooking(booking)}
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-3.5 py-2 min-h-[38px] text-xs font-bold transition-colors whitespace-nowrap ${
                              isComplete
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                                : 'border-[var(--karya-action)]/30 bg-[var(--karya-action-soft)] text-[var(--karya-primary)] hover:bg-blue-100/60'
                            }`}
                          >
                            <ClipboardCheck
                              className={`w-3.5 h-3.5 ${
                                isComplete ? 'text-emerald-700' : 'text-[var(--karya-action)]'
                              }`}
                            />
                            <span>قائمة التحقق عند الاستلام</span>
                            {checkedCount > 0 && (
                              <span
                                className={`font-mono-tabular text-[11px] px-1.5 py-0.5 rounded ${
                                  isComplete
                                    ? 'bg-emerald-600 text-white'
                                    : 'bg-[var(--karya-primary)] text-white'
                                }`}
                              >
                                {checkedCount}/{totalItems}
                              </span>
                            )}
                          </button>
                        );
                      })()}

                      {canCustomerReviewBooking(booking.status, booking.has_review) && (
                        <button
                          type="button"
                          onClick={() => openReviewForBooking(booking)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 px-3.5 py-2 min-h-[38px] text-xs font-extrabold transition-colors whitespace-nowrap"
                        >
                          <Star className="w-3.5 h-3.5 text-[#D49A42] fill-[#D49A42]" />
                          <span>تقييم الوكالة</span>
                        </button>
                      )}

                      {booking.has_review && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md px-2.5 py-1.5">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          <span>تم إرسال التقييم</span>
                        </span>
                      )}

                      {!['pending_payment', 'cancelled'].includes(booking.status) && (
                        <button
                          type="button"
                          onClick={() => openComplaintForBooking(booking)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--karya-border)] bg-white hover:bg-slate-50 text-[var(--karya-text-muted)] hover:text-red-700 px-3 py-2 min-h-[38px] text-xs font-bold transition-colors whitespace-nowrap"
                        >
                          <AlertTriangle className="w-3.5 h-3.5" />
                          <span>الإبلاغ عن مخالفة</span>
                        </button>
                      )}

                      {refundEligibility.eligible && (
                        <button
                          type="button"
                          onClick={() => openRefundForBooking(booking)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 px-4 py-2 min-h-[38px] text-xs font-extrabold transition-colors whitespace-nowrap"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>طلب استرجاع مبلغ التأكيد</span>
                        </button>
                      )}
                    </div>

                    {!refundEligibility.eligible && refundEligibility.blockedMessage && (
                      <div className="w-full text-[11px] text-[var(--karya-text-muted)] leading-relaxed">
                        {refundEligibility.blockedMessage}
                      </div>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Refund Request Panel */}
      {refundTarget && (
        <form
          id="refund-request-panel"
          onSubmit={handleSubmitRefund}
          className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] shadow-sm p-5 sm:p-6 space-y-4"
        >
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-0.5">
              <h2 className="text-base sm:text-lg font-extrabold text-[var(--karya-primary)] flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-[var(--karya-action)]" />
                <span>طلب استرجاع مبلغ تأكيد الحجز ({refundTarget.booking_code})</span>
              </h2>
              <p className="text-xs text-[var(--karya-text-muted)]">
                سيتم مراجعة طلبك وإرجاع المبلغ كاملاً وفق إجراءات الاسترجاع المعتمدة إلى رقم هاتفك أو حسابك البنكي — متاح عند عدم توفر السيارة أو عدم تمكن الوكالة من التسليم.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setRefundTarget(null)}
              className="text-xs font-bold text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]"
            >
              إلغاء
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-[var(--karya-primary)] mb-1.5">
                رقم الهاتف المرتبط بالحجز (للتحقق)
              </label>
              <input
                required
                type="tel"
                dir="ltr"
                placeholder="06XXXXXXXX"
                value={refundPhone}
                onChange={(e) => setRefundPhone(e.target.value)}
                className="w-full min-h-[44px] rounded-lg border border-[var(--karya-border)] px-3.5 py-2 text-sm font-mono bg-white focus:border-[var(--karya-action)] focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="refund-destination-input"
                className="block text-xs font-bold text-[var(--karya-primary)] mb-1.5"
              >
                رقم الهاتف (06/07) أو رقم الحساب البنكي للاسترجاع
              </label>
              <input
                id="refund-destination-input"
                required
                type="text"
                dir={refundRib ? 'ltr' : 'rtl'}
                placeholder="06XXXXXXXX أو رقم الحساب"
                value={refundRib}
                onChange={(e) => setRefundRib(e.target.value)}
                className="w-full min-h-[44px] rounded-lg border border-[var(--karya-border)] px-3.5 py-2 text-sm font-mono focus:border-[var(--karya-action)] focus:outline-none placeholder:font-sans placeholder:text-xs"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-[var(--karya-primary)] mb-1.5">السبب</label>
            <select
              value={refundReason}
              onChange={(e) => setRefundReason(e.target.value)}
              className="w-full min-h-[44px] rounded-lg border border-[var(--karya-border)] bg-white px-3.5 py-2 text-sm focus:border-[var(--karya-action)] focus:outline-none"
            >
              <option value="عدم توفر السيارة لدى الوكالة">عدم توفر السيارة لدى الوكالة</option>
              <option value="تأخر تسليم السيارة عن الموعد المحدد">تأخر تسليم السيارة عن الموعد المحدد</option>
              <option value="إلغاء بتوجيه من إدارة المنصة">إلغاء بتوجيه من إدارة المنصة</option>
            </select>
          </div>

          {refundError && (
            <div role="alert" className="rounded-lg bg-red-50 border border-red-200 px-4 py-2.5 text-xs sm:text-sm text-red-700">
              {refundError}
            </div>
          )}

          <button
            type="submit"
            disabled={refundSubmitting}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] disabled:opacity-65 text-white px-5 py-2.5 min-h-[44px] text-sm font-extrabold transition-colors"
          >
            {refundSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
            <span>إرسال طلب الاسترجاع</span>
          </button>
        </form>
      )}

      {/* Pickup Inspection Checklist Modal */}
      {checklistTarget && (
        <div
          className="fixed inset-0 z-50 bg-[#173B57]/60 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
          dir="rtl"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pickup-checklist-title"
          onClick={() => setChecklistTarget(null)}
        >
          <div
            ref={checklistPanelRef}
            className="bg-[var(--karya-surface)] w-full sm:max-w-xl h-[92dvh] sm:h-auto sm:max-h-[90vh] rounded-t-2xl sm:rounded-xl shadow-2xl border border-[var(--karya-border)] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div className="px-4 sm:px-6 py-4 border-b border-[var(--karya-border)] flex items-start justify-between gap-3 bg-[var(--karya-surface)] shrink-0">
              <div className="space-y-1 min-w-0">
                <h2
                  id="pickup-checklist-title"
                  className="text-base sm:text-lg font-extrabold text-[var(--karya-primary)] flex items-center gap-2"
                >
                  <ClipboardCheck className="w-5 h-5 text-[var(--karya-action)] shrink-0" />
                  <span>قائمة التحقق عند الاستلام</span>
                </h2>
                <p className="text-xs text-[var(--karya-text-muted)] truncate">
                  {checklistTarget.car_label} · <span className="font-mono-tabular font-bold">{checklistTarget.booking_code}</span> · {checklistTarget.agency_name}
                </p>
              </div>
              <button
                ref={checklistCloseRef}
                type="button"
                onClick={() => setChecklistTarget(null)}
                aria-label="إغلاق قائمة التحقق"
                className="w-9 h-9 rounded-lg flex items-center justify-center text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)] hover:bg-[var(--karya-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] shrink-0"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Body */}
            <div className="flex-1 overflow-y-auto overscroll-contain px-4 sm:px-6 py-4 space-y-4">
              {/* Agency Handover Snapshot if available */}
              {checklistTarget.delivery_checklist && (
                <div className="rounded-xl border border-emerald-300 bg-emerald-50/80 p-3 space-y-1.5 text-xs text-emerald-950">
                  <div className="flex items-center justify-between font-extrabold text-[12px]">
                    <span className="flex items-center gap-1.5 text-emerald-900">
                      <FileCheck2 className="w-4 h-4 text-emerald-700" />
                      <span>محضر الوكالة المعتمد في المنصة (مطابقة فورية):</span>
                    </span>
                    <span className="text-[10.5px] bg-white border border-emerald-200 px-2 py-0.5 rounded text-emerald-800">
                      معتمد
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-2 text-[11.5px]">
                    <div>عداد التسليم: <strong className="font-mono-tabular text-emerald-900">{checklistTarget.delivery_checklist.odometerKm || 'غير مسجل'} كم</strong></div>
                    <div>مستوى الوقود: <strong>{formatFuelLevelAr(checklistTarget.delivery_checklist.fuelLevel)}</strong></div>
                  </div>
                  {checklistTarget.delivery_checklist.notes && (
                    <div className="text-[11px] text-slate-600 bg-white/70 rounded p-1.5 border border-emerald-100">
                      <strong>ملاحظات الوكالة: </strong>{checklistTarget.delivery_checklist.notes}
                    </div>
                  )}
                </div>
              )}

              {/* Progress Bar */}
              <div className="rounded-lg bg-[var(--karya-bg)] border border-[var(--karya-border)] p-3 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-bold text-[var(--karya-primary)]">
                    تقدم فحص السيارة وتوثيق الحالة
                  </span>
                  <span className="font-mono-tabular font-bold text-[var(--karya-action)]">
                    {draftCheckedIds.length} / {PICKUP_CHECKLIST_ITEMS.length}
                  </span>
                </div>
                <div className="h-2 w-full rounded-full bg-slate-200 overflow-hidden">
                  <div
                    className={`h-full transition-all duration-300 ${
                      draftCheckedIds.length === PICKUP_CHECKLIST_ITEMS.length
                        ? 'bg-emerald-600'
                        : 'bg-[var(--karya-action)]'
                    }`}
                    style={{
                      width: `${Math.round((draftCheckedIds.length / PICKUP_CHECKLIST_ITEMS.length) * 100)}%`,
                    }}
                  />
                </div>
                <p className="text-[11px] text-[var(--karya-text-muted)] leading-relaxed">
                  افحص السيارة مع مسؤول الوكالة قبل تسليم المبلغ المتبقي (<strong className="text-[var(--karya-primary)] font-mono-tabular">{formatDH(checklistTarget.agency_payout_amount)}</strong>) وتأكيد الضمانة المالية (<strong className="text-[var(--karya-primary)] font-mono-tabular">{Number(checklistTarget.deposit_amount ?? 0) === 0 ? 'بدون ضمانة (0 درهم)' : formatDH(Number(checklistTarget.deposit_amount ?? 0))}</strong>) وتوقيع العقد، لتفادي أي خلاف عند الإرجاع.
                </p>
              </div>

              {/* Checklist Items */}
              <div className="divide-y divide-[var(--karya-border)] rounded-xl border border-[var(--karya-border)] bg-[var(--karya-surface)] overflow-hidden">
                {PICKUP_CHECKLIST_ITEMS.map((item) => {
                  const checked = draftCheckedIds.includes(item.id);
                  return (
                    <label
                      key={item.id}
                      className={`flex items-start gap-3 p-3.5 cursor-pointer select-none transition-colors ${
                        checked ? 'bg-emerald-50/50' : 'hover:bg-[var(--karya-surface-muted)]'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleChecklistItem(item.id)}
                        className="mt-0.5 w-4.5 h-4.5 rounded border-slate-300 text-emerald-600 focus:ring-[var(--karya-action)] shrink-0"
                      />
                      <div className="min-w-0 space-y-0.5">
                        <div
                          className={`text-xs sm:text-sm font-bold ${
                            checked ? 'text-emerald-900' : 'text-[var(--karya-primary)]'
                          }`}
                        >
                          {item.title}
                        </div>
                        <p className="text-[11px] text-[var(--karya-text-muted)] leading-relaxed">
                          {item.hint}
                        </p>
                      </div>
                    </label>
                  );
                })}
              </div>

              {/* Odometer & Fuel Snapshot */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-1">
                <div>
                  <label
                    htmlFor="pickup-odometer-input"
                    className="flex items-center gap-1.5 text-xs font-bold text-[var(--karya-primary)] mb-1.5"
                  >
                    <Gauge className="w-3.5 h-3.5 text-[var(--karya-text-muted)]" />
                    <span>قراءة العداد عند الاستلام (كم)</span>
                  </label>
                  <input
                    id="pickup-odometer-input"
                    type="text"
                    inputMode="numeric"
                    dir="ltr"
                    placeholder="مثال: 68420"
                    value={draftOdometer}
                    onChange={(e) => {
                      setDraftOdometer(e.target.value.replace(/[^0-9]/g, ''));
                      setChecklistSavedMsg(null);
                    }}
                    className="w-full min-h-[44px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-bg)] px-3.5 py-2 text-sm font-mono-tabular focus:bg-white focus:border-[var(--karya-action)] focus:outline-none"
                  />
                </div>

                <div>
                  <span className="flex items-center gap-1.5 text-xs font-bold text-[var(--karya-primary)] mb-1.5">
                    <Fuel className="w-3.5 h-3.5 text-[var(--karya-text-muted)]" />
                    <span>مستوى الوقود عند الاستلام</span>
                  </span>
                  <div className="grid grid-cols-4 gap-1.5">
                    {(
                      [
                        { value: '1/4', label: '1/4' },
                        { value: '1/2', label: '1/2' },
                        { value: '3/4', label: '3/4' },
                        { value: '4/4', label: 'ممتلئ' },
                      ] as const
                    ).map((opt) => {
                      const active = draftFuelLevel === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => {
                            setDraftFuelLevel(active ? '' : opt.value);
                            setChecklistSavedMsg(null);
                          }}
                          className={`min-h-[44px] rounded-lg border text-xs font-bold transition-colors ${
                            active
                              ? 'border-[var(--karya-action)] bg-[var(--karya-action-soft)] text-[var(--karya-primary)]'
                              : 'border-[var(--karya-border)] bg-[var(--karya-bg)] text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Condition / Scratches Notes */}
              <div>
                <label
                  htmlFor="pickup-notes-input"
                  className="block text-xs font-bold text-[var(--karya-primary)] mb-1.5"
                >
                  ملاحظات الحالة أو الخدوش الموجودة مسبقاً (اختياري)
                </label>
                <textarea
                  id="pickup-notes-input"
                  rows={2}
                  placeholder="مثال: خدش خفيف في الصدام الأمامي الأيسر تم تصويره بحضور مسؤول الوكالة..."
                  value={draftNotes}
                  onChange={(e) => {
                    setDraftNotes(e.target.value);
                    setChecklistSavedMsg(null);
                  }}
                  className="w-full rounded-lg border border-[var(--karya-border)] bg-[var(--karya-bg)] px-3.5 py-2.5 text-xs sm:text-sm focus:bg-white focus:border-[var(--karya-action)] focus:outline-none"
                />
              </div>

              {checklistSavedMsg && (
                <div
                  role="status"
                  className="rounded-lg bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-xs font-bold text-emerald-800 flex items-center gap-2"
                >
                  <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
                  <span>{checklistSavedMsg}</span>
                </div>
              )}

              {checklistsByCode[checklistTarget.booking_code]?.savedAt && !checklistSavedMsg && (
                <p className="text-[11px] text-[var(--karya-text-muted)]">
                  آخر توثيق محفوظ:{' '}
                  {new Date(checklistsByCode[checklistTarget.booking_code].savedAt).toLocaleString('ar-MA')}
                </p>
              )}
            </div>

            {/* Footer Actions */}
            <div className="px-4 sm:px-6 py-3.5 border-t border-[var(--karya-border)] bg-[var(--karya-surface)] flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-2.5 shrink-0">
              <button
                type="button"
                onClick={handleCopyChecklistSummary}
                className="min-h-[44px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-surface)] hover:bg-[var(--karya-bg)] text-[var(--karya-primary)] px-4 py-2 text-xs font-bold inline-flex items-center justify-center gap-1.5 transition-colors"
              >
                {checklistCopied ? (
                  <>
                    <Check className="w-4 h-4 text-emerald-700" />
                    <span>تم نسخ ملخص الفحص</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-4 h-4 text-[var(--karya-text-muted)]" />
                    <span>نسخ ملخص التوثيق</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={handleSaveChecklist}
                className="min-h-[44px] rounded-lg bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] text-white px-5 py-2.5 text-xs sm:text-sm font-extrabold inline-flex items-center justify-center gap-2 transition-colors"
              >
                <ClipboardCheck className="w-4 h-4" />
                <span>حفظ قائمة التحقق</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Verified Post-Return Agency Review Modal */}
      {reviewTarget && (
        <div
          className="fixed inset-0 z-50 bg-[#173B57]/60 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
          dir="rtl"
          role="dialog"
          aria-modal="true"
          aria-labelledby="review-modal-title"
          onClick={() => !reviewSubmitting && setReviewTarget(null)}
        >
          <form
            ref={reviewPanelRef}
            onSubmit={handleSubmitReview}
            onClick={(e) => e.stopPropagation()}
            className="bg-[var(--karya-surface)] w-full sm:max-w-md rounded-t-2xl sm:rounded-xl shadow-2xl border border-[var(--karya-border)] p-5 space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="review-modal-title" className="text-base font-extrabold text-[var(--karya-primary)]">
                  تقييم تجربة الكراء مع {reviewTarget.agency_name}
                </h2>
                <p className="text-xs text-[var(--karya-text-muted)] mt-0.5">
                  {reviewTarget.car_label} · <span className="font-mono-tabular">{reviewTarget.booking_code}</span>
                </p>
              </div>
              <button
                ref={reviewCloseRef}
                type="button"
                disabled={reviewSubmitting}
                onClick={() => setReviewTarget(null)}
                aria-label="إغلاق نافذة التقييم"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-[var(--karya-text-muted)] hover:bg-[var(--karya-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs font-bold text-[var(--karya-primary)]">التقييم العام</div>
              <div className="flex items-center gap-2">
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    type="button"
                    onClick={() => setReviewRating(star)}
                    className="p-1.5 rounded-lg hover:bg-amber-50 transition-colors"
                    aria-label={`تقييم ${star} من 5`}
                  >
                    <Star
                      className={`w-7 h-7 ${
                        star <= reviewRating
                          ? 'text-[#D49A42] fill-[#D49A42]'
                          : 'text-slate-300'
                      }`}
                    />
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-[var(--karya-primary)] mb-1">
                رقم الهاتف المرتبط بالحجز (للتحقق)
              </label>
              <input
                type="tel"
                dir="ltr"
                required
                placeholder="06XXXXXXXX"
                value={reviewPhone}
                onChange={(e) => setReviewPhone(e.target.value)}
                className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] bg-white px-3 py-2 text-sm font-mono focus:border-[var(--karya-action)] focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[var(--karya-primary)] mb-1">
                ملاحظتك حول نظافة السيارة والالتزام بالموعد والضمانة المالية (اختياري)
              </label>
              <textarea
                rows={3}
                value={reviewComment}
                onChange={(e) => setReviewComment(e.target.value)}
                placeholder="شاركنا تجربتك بموضوعية لمساعدة العملاء الآخرين..."
                className="w-full rounded-lg border border-[var(--karya-border)] bg-white px-3 py-2 text-xs sm:text-sm focus:border-[var(--karya-action)] focus:outline-none"
              />
            </div>

            {reviewError && (
              <div role="alert" className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700 font-semibold">
                {reviewError}
              </div>
            )}

            <button
              type="submit"
              disabled={reviewSubmitting}
              className="w-full min-h-[44px] rounded-lg bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] disabled:opacity-60 text-white font-extrabold text-sm flex items-center justify-center gap-2"
            >
              {reviewSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>إرسال التقييم الموثق</span>
            </button>
          </form>
        </div>
      )}

      {/* Policy / Anti-Circumvention Complaint Modal */}
      {complaintTarget && (
        <div
          className="fixed inset-0 z-50 bg-[#173B57]/60 backdrop-blur-xs flex items-end sm:items-center justify-center sm:p-4"
          dir="rtl"
          role="dialog"
          aria-modal="true"
          aria-labelledby="complaint-modal-title"
          onClick={() => !complaintSubmitting && setComplaintTarget(null)}
        >
          <form
            ref={complaintPanelRef}
            onSubmit={handleSubmitComplaint}
            onClick={(e) => e.stopPropagation()}
            className="bg-[var(--karya-surface)] w-full sm:max-w-md rounded-t-2xl sm:rounded-xl shadow-2xl border border-[var(--karya-border)] p-5 space-y-4"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 id="complaint-modal-title" className="text-base font-extrabold text-[var(--karya-primary)] flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 text-red-600" />
                  <span>الإبلاغ عن مخالفة ({complaintTarget.booking_code})</span>
                </h2>
                <p className="text-xs text-[var(--karya-text-muted)] mt-0.5">
                  {complaintTarget.agency_name} · بلاغك يُعالج بسرية لحماية حقوقك
                </p>
              </div>
              <button
                ref={complaintCloseRef}
                type="button"
                disabled={complaintSubmitting}
                onClick={() => setComplaintTarget(null)}
                aria-label="إغلاق نافذة الإبلاغ عن مخالفة"
                className="w-8 h-8 rounded-lg flex items-center justify-center text-[var(--karya-text-muted)] hover:bg-[var(--karya-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div>
              <label className="block text-xs font-bold text-[var(--karya-primary)] mb-1">
                نوع المخالفة
              </label>
              <select
                value={complaintType}
                onChange={(e) => setComplaintType(e.target.value as ComplaintType)}
                className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] bg-white px-3 py-2 text-xs sm:text-sm focus:border-[var(--karya-action)] focus:outline-none"
              >
                <option value="off_platform_solicitation">
                  طلب إلغاء الحجز وإتمام الكراء خارج منصة Karya
                </option>
                <option value="deposit_mismatch">
                  طلب ضمانة مالية مخالفة للمعلن أو طلب شيك ضمان
                </option>
                <option value="car_condition">عدم مطابقة السيارة للمواصفات أو الحالة</option>
                <option value="hidden_fees">طلب مصاريف إضافية غير معلنة</option>
                <option value="other">مخالفة أخرى</option>
              </select>
            </div>

            <div>
              <label className="block text-xs font-bold text-[var(--karya-primary)] mb-1">
                رقم الهاتف المرتبط بالحجز (للتحقق)
              </label>
              <input
                type="tel"
                dir="ltr"
                required
                placeholder="06XXXXXXXX"
                value={complaintPhone}
                onChange={(e) => setComplaintPhone(e.target.value)}
                className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] bg-white px-3 py-2 text-sm font-mono focus:border-[var(--karya-action)] focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[var(--karya-primary)] mb-1">
                تفاصيل المخالفة
              </label>
              <textarea
                rows={3}
                required
                value={complaintDescription}
                onChange={(e) => setComplaintDescription(e.target.value)}
                placeholder="اذكر ما حدث بوضوح (مثل طلب ضمانة أعلى من المعلن أو محاولة تحويل الكراء خارج المنصة)..."
                className="w-full rounded-lg border border-[var(--karya-border)] bg-white px-3 py-2 text-xs sm:text-sm focus:border-[var(--karya-action)] focus:outline-none"
              />
            </div>

            {complaintError && (
              <div role="alert" className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700 font-semibold">
                {complaintError}
              </div>
            )}

            <button
              type="submit"
              disabled={complaintSubmitting}
              className="w-full min-h-[44px] rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white font-extrabold text-sm flex items-center justify-center gap-2"
            >
              {complaintSubmitting && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>إرسال البلاغ للإدارة</span>
            </button>
          </form>
        </div>
      )}

      <BookingVoucherModal
        voucher={activeVoucher}
        allowZeroDeposit={platformSettings.allow_zero_deposit}
        onClose={() => setActiveVoucher(null)}
      />
    </section>
  );
};
