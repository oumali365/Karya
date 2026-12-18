import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Check,
  Shield,
  Wallet,
  Building2,
  Loader2,
  LogOut,
  CarFront,
  Plus,
  Trash2,
  Upload,
  KeyRound,
  MessageCircle,
  ArrowRightLeft,
  AlertTriangle,
  FileText,
  X,
  RefreshCw,
  Search,
  Award,
  Settings,
  History,
  ShieldAlert,
  Landmark,
  XCircle,
  Scale,
  Percent,
} from 'lucide-react';
import { formatDH, getCityLabelAr, isSupabaseConfigured } from '../lib/supabase';
import {
  adminFetchJson,
  logoutAdminAccess,
  verifyAdminAccess,
} from '../lib/adminAuth';
import { useKaryaRealtimeSync } from '../lib/useKaryaRealtimeSync';
import {
  DEFAULT_PLATFORM_SETTINGS,
  formatLicenseYearsLabelAr,
  getBookingStatusLabelAr,
  getDepositTierInfo,
  getEffectiveCommissionRate,
  mergePlatformSettings,
  setCachedPlatformSettings,
} from '../lib/bookingPolicy';
import { compressImageFile, formatFileSize } from '../lib/imageCompression';
import {
  KNOWN_ECONOMIC_BRANDS,
  mapCatalogRow,
} from '../data/starterData';
import { useModalAccessibility } from '../lib/useModalAccessibility';
import { AdminPlatformBanksManager } from './AdminPlatformBanksManager';
import type {
  AdminReassignCarOption,
  AgencyBookingRecord,
  AgencyProfile,
  AuditLogEntry,
  BookingComplaint,
  CatalogCar,
  EnforcementAction,
  FuelType,
  PayoutRecord,
  PlatformBank,
  PlatformSettings,
  TransmissionType,
} from '../types/karya';

interface AdminConsoleProps {
  onUnauthorized: () => void;
  onLogout?: () => void;
}

type DisputeResolutionType = 'resolved_agency' | 'resolved_customer' | 'resolved_split';

export const AdminConsole: React.FC<AdminConsoleProps> = ({ onUnauthorized, onLogout }) => {
  const [tab, setTab] = useState<
    'receipts' | 'payouts' | 'banks' | 'agencies' | 'catalog' | 'complaints' | 'settings' | 'audit'
  >('receipts');
  const [loading, setLoading] = useState(true);
  const [authorized, setAuthorized] = useState(false);

  const [bookings, setBookings] = useState<AgencyBookingRecord[]>([]);
  const [payouts, setPayouts] = useState<PayoutRecord[]>([]);
  const [platformBanks, setPlatformBanks] = useState<PlatformBank[]>([]);
  const [agencies, setAgencies] = useState<AgencyProfile[]>([]);
  const [catalog, setCatalog] = useState<CatalogCar[]>([]);
  const [availableCars, setAvailableCars] = useState<AdminReassignCarOption[]>([]);
  const [platformSettings, setPlatformSettings] = useState<PlatformSettings>(
    DEFAULT_PLATFORM_SETTINGS,
  );
  const [settingsDraft, setSettingsDraft] = useState<PlatformSettings>(DEFAULT_PLATFORM_SETTINGS);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsFeedback, setSettingsFeedback] = useState<string | null>(null);
  const [complaints, setComplaints] = useState<BookingComplaint[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [complaintNotes, setComplaintNotes] = useState<Record<string, string>>({});
  const [busyActionId, setBusyActionId] = useState<string | null>(null);

  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Payment Verification & Rejection modal state
  const [verifyConfirmBooking, setVerifyConfirmBooking] = useState<AgencyBookingRecord | null>(null);
  const [rejectModalBooking, setRejectModalBooking] = useState<AgencyBookingRecord | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectError, setRejectError] = useState<string | null>(null);

  // Dispute Resolution modal state
  const [disputeModalBooking, setDisputeModalBooking] = useState<AgencyBookingRecord | null>(null);
  const [disputeResolution, setDisputeResolution] = useState<DisputeResolutionType>('resolved_agency');
  const [disputeSplitMode, setDisputeSplitMode] = useState<'amount' | 'percent'>('amount');
  const [disputeRefundInput, setDisputeRefundInput] = useState('');
  const [disputePercentInput, setDisputePercentInput] = useState('50');
  const [disputeReason, setDisputeReason] = useState('');
  const [disputeConfirmed, setDisputeConfirmed] = useState(false);
  const [disputeError, setDisputeError] = useState<string | null>(null);

  // Agency Commission Override inline state
  const [commissionEditAgencyId, setCommissionEditAgencyId] = useState<string | null>(null);
  const [commissionRatePctInput, setCommissionRatePctInput] = useState('');
  const [commissionConfirmReset, setCommissionConfirmReset] = useState(false);
  const [commissionConfirmSave, setCommissionConfirmSave] = useState(false);
  const [commissionError, setCommissionError] = useState<string | null>(null);

  // Payout Manual Transfer modal state
  const [payoutModalTarget, setPayoutModalTarget] = useState<PayoutRecord | null>(null);
  const [payoutTransferRef, setPayoutTransferRef] = useState('');
  const [payoutManualAck, setPayoutManualAck] = useState(false);
  const [payoutActionError, setPayoutActionError] = useState<string | null>(null);

  const [reassignBookingId, setReassignBookingId] = useState<string | null>(null);
  const [reassignTargetCarId, setReassignTargetCarId] = useState<string>('');
  const [reassignConfirmed, setReassignConfirmed] = useState(false);
  const [reassigning, setReassigning] = useState(false);
  const [reassignFeedback, setReassignFeedback] = useState<string | null>(null);
  const [resetAgencyId, setResetAgencyId] = useState<string | null>(null);
  const [resetPinValue, setResetPinValue] = useState('');
  const [resettingPin, setResettingPin] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [resetFeedback, setResetFeedback] = useState<string | null>(null);
  const [bookingFilter, setBookingFilter] = useState<
    'all' | 'pending' | 'unavailable' | 'disputes' | 'verified'
  >('all');
  const [bookingSearch, setBookingSearch] = useState('');
  const [payoutFilter, setPayoutFilter] = useState<'all' | 'pending' | 'sent' | 'other'>('all');
  const [agencyFilter, setAgencyFilter] = useState<'all' | 'pending' | 'verified' | 'suspended'>('all');
  const [agencySearch, setAgencySearch] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [lastRefreshedAt, setLastRefreshedAt] = useState<Date | null>(null);
  const [receiptLoadingId, setReceiptLoadingId] = useState<string | null>(null);
  const [bookingsLimit, setBookingsLimit] = useState(200);
  const [payoutsLimit, setPayoutsLimit] = useState(200);
  const [loadingMoreBookings, setLoadingMoreBookings] = useState(false);
  const [loadingMorePayouts, setLoadingMorePayouts] = useState(false);
  const [dashboardPagination, setDashboardPagination] = useState<{
    bookingsTotal: number;
    bookingsHasMore: boolean;
    payoutsTotal: number;
    payoutsHasMore: boolean;
  } | null>(null);
  const [operationalMetrics, setOperationalMetrics] = useState<{
    pending_receipts_over_15m: number;
    pending_actions_over_30m: number;
    stale_drafts_to_expire: number;
    open_complaints: number;
    pending_payouts: number;
  } | null>(null);
  const [receiptPreview, setReceiptPreview] = useState<{
    bookingId: string;
    bookingCode: string;
    customerName: string;
    bankCode?: string | null;
    commissionAmount: number;
    status: string;
    url: string;
    isPdf: boolean;
  } | null>(null);
  const receiptDialogRef = useRef<HTMLDivElement | null>(null);
  const receiptCloseRef = useRef<HTMLButtonElement | null>(null);
  const verifyModalRef = useRef<HTMLDivElement | null>(null);
  const verifyCloseRef = useRef<HTMLButtonElement | null>(null);
  const rejectModalRef = useRef<HTMLDivElement | null>(null);
  const rejectCloseRef = useRef<HTMLButtonElement | null>(null);
  const disputeModalRef = useRef<HTMLDivElement | null>(null);
  const disputeCloseRef = useRef<HTMLButtonElement | null>(null);
  const payoutModalRef = useRef<HTMLDivElement | null>(null);
  const payoutCloseRef = useRef<HTMLButtonElement | null>(null);

  const loadAdminData = async (
    silent = false,
    overrideBookingsLimit = bookingsLimit,
    overridePayoutsLimit = payoutsLimit,
  ) => {
    if (silent) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setErrorMsg(null);

    try {
      const { isAdmin } = await verifyAdminAccess();
      if (!isAdmin) {
        setAuthorized(false);
        onUnauthorized();
        return;
      }

      setAuthorized(true);
      const query = new URLSearchParams({
        bookingsLimit: String(overrideBookingsLimit),
        payoutsLimit: String(overridePayoutsLimit),
      });
      const payload = await adminFetchJson<Record<string, unknown>>(
        `/api/admin/dashboard?${query.toString()}`,
      );

      setBookings(((payload.bookings as AgencyBookingRecord[]) || []) as AgencyBookingRecord[]);
      setPayouts(((payload.payouts as PayoutRecord[]) || []) as PayoutRecord[]);
      const pagination = payload.pagination as
        | {
            bookingsTotal?: number;
            bookingsHasMore?: boolean;
            payoutsTotal?: number;
            payoutsHasMore?: boolean;
          }
        | undefined;
      setDashboardPagination(
        pagination
          ? {
              bookingsTotal: Number(pagination.bookingsTotal ?? 0),
              bookingsHasMore: Boolean(pagination.bookingsHasMore),
              payoutsTotal: Number(pagination.payoutsTotal ?? 0),
              payoutsHasMore: Boolean(pagination.payoutsHasMore),
            }
          : null,
      );
      setPlatformBanks(((payload.platform_banks as PlatformBank[]) || []) as PlatformBank[]);
      setAgencies(((payload.agencies as AgencyProfile[]) || []) as AgencyProfile[]);
      setAvailableCars(
        ((payload.available_cars as AdminReassignCarOption[]) || []) as AdminReassignCarOption[],
      );
      setCatalog(
        Array.isArray(payload.catalog) && payload.catalog.length > 0
          ? payload.catalog.map((r) => mapCatalogRow(r as Record<string, any>))
          : [],
      );
      const mergedSettings = mergePlatformSettings(
        ((payload.platform_settings ?? payload.settings) as Partial<PlatformSettings> | undefined) ||
          null,
      );
      setPlatformSettings(mergedSettings);
      setSettingsDraft(mergedSettings);
      setCachedPlatformSettings(mergedSettings);
      setComplaints(((payload.complaints as BookingComplaint[]) || []) as BookingComplaint[]);
      setAuditLogs(((payload.audit_logs as AuditLogEntry[]) || []) as AuditLogEntry[]);
      setOperationalMetrics(
        (payload.operational_metrics as {
          pending_receipts_over_15m: number;
          pending_actions_over_30m: number;
          stale_drafts_to_expire: number;
          open_complaints: number;
          pending_payouts: number;
        } | null) || null,
      );
      setLastRefreshedAt(new Date());
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر تحميل بيانات الإدارة من الخادم.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  const handleLoadMoreBookings = async () => {
    if (loadingMoreBookings || !dashboardPagination?.bookingsHasMore) return;
    setLoadingMoreBookings(true);
    setErrorMsg(null);
    try {
      if (bookingsLimit < 500) {
        const nextLimit = Math.min(500, bookingsLimit + 200);
        setBookingsLimit(nextLimit);
        await loadAdminData(true, nextLimit, payoutsLimit);
      } else {
        const query = new URLSearchParams({
          bookingsOffset: String(bookings.length),
          bookingsLimit: '500',
          payoutsLimit: '1',
        });
        const payload = await adminFetchJson<Record<string, unknown>>(
          `/api/admin/dashboard?${query.toString()}`,
        );
        const extra = ((payload.bookings as AgencyBookingRecord[]) || []) as AgencyBookingRecord[];
        const pagination = payload.pagination as
          | { bookingsTotal?: number; bookingsHasMore?: boolean }
          | undefined;
        setBookings((prev) => {
          const seen = new Set(prev.map((item) => item.id));
          return [...prev, ...extra.filter((item) => !seen.has(item.id))];
        });
        setDashboardPagination((prev) =>
          prev
            ? {
                ...prev,
                bookingsTotal: Number(pagination?.bookingsTotal ?? prev.bookingsTotal),
                bookingsHasMore: Boolean(pagination?.bookingsHasMore),
              }
            : prev,
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر تحميل المزيد من الحجوزات.');
    } finally {
      setLoadingMoreBookings(false);
    }
  };

  const handleLoadMorePayouts = async () => {
    if (loadingMorePayouts || !dashboardPagination?.payoutsHasMore) return;
    setLoadingMorePayouts(true);
    setErrorMsg(null);
    try {
      if (payoutsLimit < 500) {
        const nextLimit = Math.min(500, payoutsLimit + 200);
        setPayoutsLimit(nextLimit);
        await loadAdminData(true, bookingsLimit, nextLimit);
      } else {
        const query = new URLSearchParams({
          bookingsLimit: '1',
          payoutsOffset: String(payouts.length),
          payoutsLimit: '500',
        });
        const payload = await adminFetchJson<Record<string, unknown>>(
          `/api/admin/dashboard?${query.toString()}`,
        );
        const extra = ((payload.payouts as PayoutRecord[]) || []) as PayoutRecord[];
        const pagination = payload.pagination as
          | { payoutsTotal?: number; payoutsHasMore?: boolean }
          | undefined;
        setPayouts((prev) => {
          const seen = new Set(prev.map((item) => item.id));
          return [...prev, ...extra.filter((item) => !seen.has(item.id))];
        });
        setDashboardPagination((prev) =>
          prev
            ? {
                ...prev,
                payoutsTotal: Number(pagination?.payoutsTotal ?? prev.payoutsTotal),
                payoutsHasMore: Boolean(pagination?.payoutsHasMore),
              }
            : prev,
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر تحميل المزيد من طلبات التحويل.');
    } finally {
      setLoadingMorePayouts(false);
    }
  };

  useEffect(() => {
    loadAdminData();
  }, []);

  useKaryaRealtimeSync({
    enabled: authorized && isSupabaseConfigured,
    onSync: () => loadAdminData(true),
  });

  useModalAccessibility({
    isOpen: Boolean(receiptPreview),
    onClose: () => setReceiptPreview(null),
    containerRef: receiptDialogRef,
    initialFocusRef: receiptCloseRef,
  });

  useModalAccessibility({
    isOpen: Boolean(verifyConfirmBooking),
    onClose: () => {
      if (!busyActionId) setVerifyConfirmBooking(null);
    },
    containerRef: verifyModalRef,
    initialFocusRef: verifyCloseRef,
    canClose: !busyActionId,
  });

  useModalAccessibility({
    isOpen: Boolean(rejectModalBooking),
    onClose: () => {
      if (!busyActionId) {
        setRejectModalBooking(null);
        setRejectReason('');
        setRejectError(null);
      }
    },
    containerRef: rejectModalRef,
    initialFocusRef: rejectCloseRef,
    canClose: !busyActionId,
  });

  useModalAccessibility({
    isOpen: Boolean(disputeModalBooking),
    onClose: () => {
      if (!busyActionId) {
        setDisputeModalBooking(null);
        setDisputeError(null);
      }
    },
    containerRef: disputeModalRef,
    initialFocusRef: disputeCloseRef,
    canClose: !busyActionId,
  });

  useModalAccessibility({
    isOpen: Boolean(payoutModalTarget),
    onClose: () => {
      if (!busyActionId) {
        setPayoutModalTarget(null);
        setPayoutTransferRef('');
        setPayoutManualAck(false);
        setPayoutActionError(null);
      }
    },
    containerRef: payoutModalRef,
    initialFocusRef: payoutCloseRef,
    canClose: !busyActionId,
  });

  const handleVerifyPayment = async (bookingId: string, bookingCode?: string) => {
    if (busyActionId) return;
    setBusyActionId(bookingId);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await adminFetchJson('/api/admin/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'verify_payment',
          payload: { bookingId, idempotencyKey: `admin-verify:${bookingId}` },
        }),
      });
      setVerifyConfirmBooking(null);
      await loadAdminData(true);
      setSuccessMsg(
        bookingCode
          ? `تم تأكيد استلام الدفعة للحجز ${bookingCode} وانتقاله إلى "تم تأكيد الدفع".`
          : 'تم تأكيد استلام الدفعة بنجاح.',
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر تأكيد استلام الدفعة.');
    } finally {
      setBusyActionId(null);
    }
  };

  const openRejectPaymentModal = (booking: AgencyBookingRecord) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setRejectReason('');
    setRejectError(null);
    setRejectModalBooking(booking);
  };

  const handleRejectPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectModalBooking || busyActionId) return;

    const cleanReason = rejectReason.trim();
    if (!cleanReason) {
      setRejectError('يرجى كتابة سبب واضح لرفض وصل الدفع.');
      return;
    }

    const target = rejectModalBooking;
    setBusyActionId(target.id);
    setRejectError(null);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      await adminFetchJson('/api/admin/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'reject_payment',
          payload: { bookingId: target.id, reason: cleanReason },
        }),
      });
      setRejectModalBooking(null);
      setRejectReason('');
      await loadAdminData(true);
      setSuccessMsg(
        `تم رفض وصل الحجز ${target.booking_code} وإعادته لحالة "بانتظار رفع الوصل" مع مهلة 24 ساعة إضافية.`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذر رفض وصل الدفع.';
      setRejectError(msg);
      setErrorMsg(msg);
    } finally {
      setBusyActionId(null);
    }
  };

  const openDisputeResolutionModal = (booking: AgencyBookingRecord) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setDisputeResolution('resolved_agency');
    setDisputeSplitMode('amount');
    const halfCommission = Math.round((Number(booking.commission_amount || 0) / 2) * 100) / 100;
    setDisputeRefundInput(halfCommission > 0 ? String(halfCommission) : '');
    setDisputePercentInput('50');
    setDisputeReason('');
    setDisputeConfirmed(false);
    setDisputeError(null);
    setDisputeModalBooking(booking);
  };

  const handleResolveDispute = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!disputeModalBooking || busyActionId) return;

    const target = disputeModalBooking;
    const commissionTotal = Number(target.commission_amount || 0);
    const cleanReason = disputeReason.trim();

    if (!cleanReason) {
      setDisputeError('يرجى تدوين ملاحظة أو سبب قرار حسم النزاع لتوثيقه في سجل التدقيق.');
      return;
    }

    let computedRefundAmount = 0;
    if (disputeResolution === 'resolved_agency') {
      computedRefundAmount = 0;
    } else if (disputeResolution === 'resolved_customer') {
      computedRefundAmount = commissionTotal;
    } else if (disputeResolution === 'resolved_split') {
      if (disputeSplitMode === 'percent') {
        const pct = Number(disputePercentInput);
        if (!Number.isFinite(pct) || pct <= 0 || pct >= 100) {
          setDisputeError('نسبة الاسترداد للعميل يجب أن تكون أكبر من 0% وأقل من 100%.');
          return;
        }
        computedRefundAmount = Math.round(((commissionTotal * pct) / 100) * 100) / 100;
      } else {
        computedRefundAmount = Math.round(Number(disputeRefundInput) * 100) / 100;
      }

      if (
        !Number.isFinite(computedRefundAmount) ||
        computedRefundAmount <= 0 ||
        computedRefundAmount >= commissionTotal
      ) {
        setDisputeError(
          `مبلغ الاسترداد للعميل يجب أن يكون أكبر من 0 درهم وأقل من كامل العربون (${formatDH(commissionTotal)}).`,
        );
        return;
      }
    }

    if (!disputeConfirmed) {
      setDisputeError('يرجى تأكيد الموافقة على اعتماد قرار حسم النزاع.');
      return;
    }

    setBusyActionId(target.id);
    setDisputeError(null);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      await adminFetchJson('/api/admin/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'resolve_dispute',
          payload: {
            bookingId: target.id,
            resolution: disputeResolution,
            refundAmount: computedRefundAmount,
            reason: cleanReason,
          },
        }),
      });
      setDisputeModalBooking(null);
      await loadAdminData(true);
      setSuccessMsg(
        disputeResolution === 'resolved_agency'
          ? `تم حسم النزاع للحجز ${target.booking_code} لصالح الوكالة وإغلاقه محاسبياً.`
          : `تم حسم النزاع للحجز ${target.booking_code} وإنشاء أمر استرجاع بقيمة ${formatDH(computedRefundAmount)}.`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذر تنفيذ قرار حسم النزاع.';
      setDisputeError(msg);
      setErrorMsg(msg);
    } finally {
      setBusyActionId(null);
    }
  };

  const handleAllowRefund = async (bookingId: string) => {
    if (busyActionId) return;
    setBusyActionId(bookingId);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await adminFetchJson('/api/admin/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'allow_refund',
          payload: { bookingId },
        }),
      });
      setReassignFeedback('تم فتح خيار طلب الاسترجاع للعميل في صفحة "حجوزاتي".');
      await loadAdminData(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر فتح خيار الاسترجاع.');
    } finally {
      setBusyActionId(null);
    }
  };

  const openMarkPayoutSentModal = (payout: PayoutRecord) => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setPayoutTransferRef('');
    setPayoutManualAck(false);
    setPayoutActionError(null);
    setPayoutModalTarget(payout);
  };

  const handleMarkPayoutSent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payoutModalTarget || busyActionId) return;

    if (payoutModalTarget.status !== 'pending') {
      setPayoutActionError('لا يمكن توثيق الإرسال إلا للطلبات التي في حالة "بانتظار التحويل".');
      return;
    }

    const cleanRef = payoutTransferRef.trim();
    if (!cleanRef) {
      setPayoutActionError('يرجى إدخال مرجع التحويل البنكي الفعلي الصادر عن البنك أو وكالة التحويل.');
      return;
    }

    if (!payoutManualAck) {
      setPayoutActionError('يرجى الإقرار بأن التحويل نُفذ يدوياً خارج المنصة قبل التوثيق.');
      return;
    }

    const target = payoutModalTarget;
    setBusyActionId(target.id);
    setPayoutActionError(null);
    setErrorMsg(null);
    setSuccessMsg(null);

    try {
      await adminFetchJson('/api/admin/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'mark_payout_sent',
          payload: {
            payoutId: target.id,
            idempotencyKey: `admin-payout:${target.id}`,
            bankTransferReference: cleanRef,
          },
        }),
      });
      setPayoutModalTarget(null);
      setPayoutTransferRef('');
      setPayoutManualAck(false);
      await loadAdminData(true);
      setSuccessMsg(
        `تم تسجيل التحويل اليدوي لـ ${target.recipient_name} بنجاح (المرجع: ${cleanRef}).`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذر تأكيد إرسال الاسترجاع.';
      setPayoutActionError(msg);
      setErrorMsg(msg);
    } finally {
      setBusyActionId(null);
    }
  };

  const handleVerifyAgency = async (agencyId: string, status: 'verified' | 'suspended') => {
    setErrorMsg(null);
    try {
      await adminFetchJson('/api/admin/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'verify_agency',
          payload: { agencyId, status },
        }),
      });
      await loadAdminData(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر تحديث حالة الوكالة.');
    }
  };

  const handleResetAgencyPin = async (e: React.FormEvent, ag: AgencyProfile) => {
    e.preventDefault();
    setResetError(null);
    setResetFeedback(null);

    const cleanPin = resetPinValue.trim();
    if (cleanPin.length < 4) {
      setResetError('الرمز السري المؤقت يجب أن يتكون من 4 أرقام أو رموز على الأقل.');
      return;
    }

    setResettingPin(true);
    try {
      await adminFetchJson('/api/admin/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'reset_agency_pin',
          payload: { agencyId: ag.id, newPin: cleanPin },
        }),
      });

      setResetFeedback(
        `تم تعيين رمز سري مؤقت للوكالة "${ag.name}" (${ag.phone}): ${cleanPin} — يرجى إبلاغ صاحب الوكالة لتغييره بعد الدخول.`,
      );
      setResetAgencyId(null);
      setResetPinValue('');
    } catch (err) {
      setResetError(err instanceof Error ? err.message : 'تعذر إعادة تعيين الرمز السري.');
    } finally {
      setResettingPin(false);
    }
  };

  const handleReassignBooking = async (e: React.FormEvent, bookingId: string) => {
    e.preventDefault();
    if (!reassignTargetCarId || !reassignConfirmed) return;

    setReassigning(true);
    setErrorMsg(null);
    setReassignFeedback(null);
    try {
      await adminFetchJson('/api/admin/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'reassign_booking',
          payload: { bookingId, targetCarId: reassignTargetCarId },
        }),
      });

      setReassignFeedback('تم تحويل الطلب إلى الوكالة البديلة بنجاح. يمكنك الآن إشعار الوكالة الجديدة عبر واتساب.');
      setReassignBookingId(null);
      setReassignTargetCarId('');
      setReassignConfirmed(false);
      await loadAdminData(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر تحويل الطلب للوكالة البديلة.');
    } finally {
      setReassigning(false);
    }
  };

  const handleManageAgencyPerks = async (
    agencyId: string,
    patch: {
      is_trusted_badge?: boolean;
      boost_priority?: number;
      commission_override?: number | null;
      restriction_level?: 'none' | 'restricted' | 'suspended';
      reset_warnings?: boolean;
    },
    successNotice?: string,
  ) => {
    if (busyActionId) return false;
    setBusyActionId(agencyId);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      await adminFetchJson('/api/admin/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'manage_agency_perks',
          payload: {
            agencyId,
            is_trusted_badge: patch.is_trusted_badge ?? null,
            boost_priority: patch.boost_priority ?? null,
            commission_override:
              patch.commission_override === undefined ? null : patch.commission_override,
            restriction_level: patch.restriction_level ?? null,
            reset_warnings: patch.reset_warnings ?? false,
          },
        }),
      });
      await loadAdminData(true);
      if (successNotice) {
        setSuccessMsg(successNotice);
      }
      return true;
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر تحديث امتيازات الوكالة.');
      return false;
    } finally {
      setBusyActionId(null);
    }
  };

  const openCommissionEditor = (ag: AgencyProfile) => {
    setCommissionError(null);
    setCommissionConfirmSave(false);
    setCommissionConfirmReset(false);
    if (commissionEditAgencyId === ag.id) {
      setCommissionEditAgencyId(null);
      setCommissionRatePctInput('');
      return;
    }
    const activeDecimal =
      typeof ag.commission_override === 'number' && ag.commission_override > 0
        ? ag.commission_override
        : getEffectiveCommissionRate(platformSettings, null);
    setCommissionRatePctInput(String(Math.round(activeDecimal * 10000) / 100));
    setCommissionEditAgencyId(ag.id);
  };

  const parseValidatedCommissionDecimal = (rawPctInput: string): { valid: boolean; decimal?: number; error?: string } => {
    const trimmed = rawPctInput.trim();
    if (!trimmed) {
      return { valid: false, error: 'يرجى إدخال نسبة العمولة المخصصة للوكالة (بين 0.5% و 50%).' };
    }
    const pct = Number(trimmed);
    if (!Number.isFinite(pct) || pct <= 0 || pct > 50) {
      return { valid: false, error: 'نسبة العمولة المخصصة يجب أن تكون أكبر من 0% ولا تتجاوز 50%.' };
    }
    const decimal = Math.round((pct / 100) * 10000) / 10000;
    if (decimal <= 0 || decimal > 0.5) {
      return { valid: false, error: 'القيمة المدخلة خارج النطاق المسموح به (0.01% – 50%).' };
    }
    return { valid: true, decimal };
  };

  const handleSaveAgencyCommission = async (ag: AgencyProfile) => {
    const parsed = parseValidatedCommissionDecimal(commissionRatePctInput);
    if (!parsed.valid || parsed.decimal === undefined) {
      setCommissionError(parsed.error || 'نسبة العمولة غير صالحة.');
      setCommissionConfirmSave(false);
      return;
    }
    setCommissionError(null);
    const ok = await handleManageAgencyPerks(
      ag.id,
      { commission_override: parsed.decimal },
      `تم تحديد عمولة مخصصة للوكالة "${ag.name}" بنسبة ${(parsed.decimal * 100).toFixed(2).replace(/\.00$/, '')}% للحجوزات الجديدة.`,
    );
    if (ok) {
      setCommissionEditAgencyId(null);
      setCommissionConfirmSave(false);
    }
  };

  const handleResetAgencyCommission = async (ag: AgencyProfile) => {
    setCommissionError(null);
    const ok = await handleManageAgencyPerks(
      ag.id,
      { commission_override: 0 },
      `تم إلغاء تخصيص العمولة للوكالة "${ag.name}" والعودة إلى النسبة العامة للمنصة.`,
    );
    if (ok) {
      setCommissionEditAgencyId(null);
      setCommissionConfirmReset(false);
    }
  };

  const handleResolveComplaint = async (
    complaintId: string,
    action: EnforcementAction | 'dismissed',
  ) => {
    setBusyActionId(complaintId);
    setErrorMsg(null);
    const resolutionNote =
      complaintNotes[complaintId]?.trim() ||
      (action === 'dismissed'
        ? 'تمت مراجعة التبليغ وإغلاقه بدون مخالفة'
        : action === 'warning'
          ? 'تم توجيه تنبيه رسمي للوكالة بضرورة الالتزام بشروط المنصة'
          : action === 'restriction'
            ? 'تم تقييد ظهور الوكالة مؤقتاً لمخالفة السياسة'
            : 'تم تعليق حساب الوكالة بسبب مخالفة جسيمة أو تكرر التحايل');
    try {
      await adminFetchJson('/api/admin/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'handle_complaint',
          payload: {
            complaintId,
            enforcementAction: action,
            adminNote: resolutionNote,
          },
        }),
      });
      await loadAdminData(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر معالجة الشكوى.');
    } finally {
      setBusyActionId(null);
    }
  };

  const handleSavePlatformSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    setSettingsFeedback(null);
    setErrorMsg(null);

    try {
      const normalized = mergePlatformSettings({ ...settingsDraft, allow_zero_deposit: true });
      await adminFetchJson('/api/admin/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'update_platform_settings',
          payload: { settings: normalized },
        }),
      });
      setPlatformSettings(normalized);
      setSettingsDraft(normalized);
      setCachedPlatformSettings(normalized);
      setSettingsFeedback('تم حفظ إعدادات المنصة وتطبيقها مباشرة.');
      await loadAdminData(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر حفظ إعدادات المنصة.');
    } finally {
      setSavingSettings(false);
    }
  };

  const minLicenseLabel = formatLicenseYearsLabelAr(platformSettings.min_license_years);

  const buildAgencyWhatsAppUrl = (b: AgencyBookingRecord): string | null => {
    const rawPhone = (b.agency_phone || '').replace(/[^0-9]/g, '');
    if (!rawPhone) return null;

    let waPhone = rawPhone;
    if (waPhone.startsWith('00')) waPhone = waPhone.slice(2);
    else if (waPhone.startsWith('0')) waPhone = `212${waPhone.slice(1)}`;
    else if (!waPhone.startsWith('212')) waPhone = `212${waPhone}`;

    const formattedDate = (() => {
      const dt = new Date(b.delivery_at);
      return Number.isNaN(dt.getTime())
        ? b.delivery_at
        : dt.toLocaleDateString('ar-MA', {
            year: 'numeric',
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          });
    })();

    const depAmt = Number(b.deposit_amount ?? 0);
    const depLine =
      depAmt === 0
        ? 'الكراء بدون ضمانة مالية (0 درهم)'
        : `الضمانة المالية عند الاستلام: ${formatDH(depAmt)}`;

    const lines = [
      `السلام عليكم وكالة ${b.agency_name || ''}،`,
      `لديكم حجز مؤكد من منصة Karya (${depLine}):`,
      `• رمز الحجز: ${b.booking_code}`,
      `• السيارة: ${b.car_brand || ''} ${b.car_model || ''}`.trim(),
      `• المدة: ${b.days} أيام | موعد الاستلام: ${formattedDate}`,
      b.pickup_location ? `• مكان الاستلام: ${b.pickup_location}` : '',
      `• العميل: ${b.customer_name} | الهاتف: ${b.customer_phone}`,
      `• البطاقة الوطنية: ${b.customer_cin}${b.customer_license_number ? ` | الرخصة: ${b.customer_license_number}` : ''}`,
      `• المبلغ المتبقي عند التسليم (90%): ${formatDH(Number(b.agency_payout_amount))}`,
      `ملاحظة: يرجى التحقق من البطاقة الوطنية ورخصة السياقة (منذ ${minLicenseLabel}+) وتوقيع عقد الكراء الرسمي، ثم توثيق تسليم السيارة في بوابة الوكالات.`,
    ]
      .filter(Boolean)
      .join('\n');

    return `https://wa.me/${waPhone}?text=${encodeURIComponent(lines)}`;
  };

  const copyText = async (id: string, text: string) => {
    await navigator.clipboard.writeText(text.replace(/\s+/g, ''));
    setCopiedId(id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  const openReceiptPreview = async (b: AgencyBookingRecord) => {
    const receiptPath = b.receipt_url;
    if (!receiptPath || !receiptPath.startsWith('receipts/')) return;
    setReceiptLoadingId(b.id);
    setErrorMsg(null);
    try {
      const res = await adminFetchJson<{ ok: boolean; signedUrl: string; isPdf: boolean }>(
        `/api/admin/receipt-url?bookingId=${encodeURIComponent(b.id)}`,
      );
      setReceiptPreview({
        bookingId: b.id,
        bookingCode: b.booking_code,
        customerName: b.customer_name,
        bankCode: b.selected_bank_code,
        commissionAmount: Number(b.commission_amount || 0),
        status: b.status,
        url: res.signedUrl,
        isPdf: Boolean(res.isPdf),
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر تحميل رابط معاينة الوصل.');
    } finally {
      setReceiptLoadingId(null);
    }
  };

  if (loading) {
    return (
      <div className="min-h-[60vh] flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-[var(--karya-primary)]" />
      </div>
    );
  }

  if (!authorized) {
    return null;
  }

  const verifiedStatuses = [
    'payment_verified',
    'confirmed',
    'ready_for_pickup',
    'car_delivered',
    'rental_in_progress',
    'returned',
    'completed',
  ];

  const totalCommission = bookings
    .filter((b) => verifiedStatuses.includes(b.status))
    .reduce((sum, b) => sum + Number(b.commission_amount || 0), 0);

  const totalAgencyPayoutsVolume = bookings
    .filter((b) => verifiedStatuses.includes(b.status))
    .reduce((sum, b) => sum + Number(b.agency_payout_amount || 0), 0);

  const pendingReceiptsCount = bookings.filter((b) => b.status === 'payment_uploaded').length;
  const unavailableBookingsCount = bookings.filter((b) => b.agency_ack_status === 'unavailable').length;
  const disputeBookingsCount = bookings.filter(
    (b) => b.status === 'disputed' || Boolean(b.dispute_flag),
  ).length;
  const activeDisputedStatusCount = bookings.filter((b) => b.status === 'disputed').length;
  const pendingPayoutsCount = payouts.filter((p) => p.status === 'pending').length;
  const sentPayoutsCount = payouts.filter((p) => p.status === 'sent').length;
  const otherPayoutsCount = payouts.filter(
    (p) => p.status !== 'pending' && p.status !== 'sent',
  ).length;
  const pendingAgenciesCount = agencies.filter((a) => a.verification_status === 'pending').length;
  const verifiedAgenciesCount = agencies.filter((a) => a.verification_status === 'verified').length;
  const openComplaintsCount = complaints.filter(
    (c) => c.status === 'open' || c.status === 'under_review',
  ).length;
  const urgentActionsTotal =
    pendingReceiptsCount +
    unavailableBookingsCount +
    activeDisputedStatusCount +
    pendingPayoutsCount +
    pendingAgenciesCount +
    openComplaintsCount;

  const availableCarCountByAgency = availableCars.reduce<Record<string, number>>((acc, car) => {
    acc[car.agency_id] = (acc[car.agency_id] || 0) + 1;
    return acc;
  }, {});

  const getBookingStatusMeta = (status: AgencyBookingRecord['status']) => {
    const label = getBookingStatusLabelAr(status);
    switch (status) {
      case 'payment_uploaded':
        return { label, cls: 'text-amber-700' };
      case 'payment_verified':
      case 'confirmed':
      case 'ready_for_pickup':
      case 'returned':
      case 'completed':
        return { label, cls: 'text-emerald-700' };
      case 'car_delivered':
      case 'rental_in_progress':
        return { label, cls: 'text-[var(--karya-primary)]' };
      case 'refund_requested':
      case 'refunded':
      case 'cancelled':
      case 'rejected':
      case 'disputed':
        return { label, cls: 'text-red-700' };
      default:
        return { label, cls: 'text-[var(--karya-text-muted)]' };
    }
  };

  const handleLogout = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await logoutAdminAccess();
      if (onLogout) {
        onLogout();
      } else {
        onUnauthorized();
      }
    } finally {
      setLoggingOut(false);
    }
  };

  return (
    <section className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-6" dir="rtl">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="text-xs font-semibold text-[var(--karya-text-muted)] mb-0.5">الإدارة / مراجعة العمليات</div>
          <h1 className="text-2xl font-extrabold text-[var(--karya-primary)]">لوحة إدارة الوساطة</h1>
          <p className="text-xs sm:text-sm text-[var(--karya-text-muted)] mt-0.5">
            تأكيد وصولات الحجز (10%)، متابعة طلبات الاسترجاع، توثيق الوكالات، وإدارة الكتالوج المركزي.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          {lastRefreshedAt && (
            <span className="text-[11px] text-[var(--karya-text-muted)] font-mono-tabular hidden sm:inline">
              آخر تحديث:{' '}
              {lastRefreshedAt.toLocaleTimeString('ar-MA', { hour: '2-digit', minute: '2-digit' })}
            </span>
          )}
          <button
            type="button"
            disabled={refreshing || loggingOut}
            onClick={() => loadAdminData(true)}
            className="min-h-[42px] rounded-xl border border-[var(--karya-border)] bg-[var(--karya-surface)] hover:bg-[var(--karya-surface-muted)] text-[var(--karya-primary)] px-3.5 py-2 text-xs font-bold transition-colors flex items-center gap-1.5 shadow-xs"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            <span>تحديث البيانات</span>
          </button>
          <button
            type="button"
            disabled={loggingOut}
            onClick={handleLogout}
            className="min-h-[42px] rounded-xl border border-[var(--karya-border)] bg-[var(--karya-surface)] hover:bg-red-50 hover:border-red-200 disabled:opacity-60 text-[var(--karya-text-muted)] hover:text-red-700 px-3.5 py-2 text-xs font-bold transition-colors flex items-center gap-1.5 shadow-xs"
          >
            <LogOut className="w-4 h-4" />
            <span>{loggingOut ? 'جاري القفل...' : 'قفل الإدارة'}</span>
          </button>
        </div>
      </div>

      {/* 3-Column KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] shadow-xs p-5">
          <div className="text-xs font-semibold text-[var(--karya-text-muted)]">عائدات المنصة المؤكدة (10%)</div>
          <div className="font-mono-tabular font-bold text-2xl text-[var(--karya-action)] mt-1">
            {formatDH(totalCommission)}
          </div>
          <div className="text-[11px] text-[var(--karya-text-muted)] mt-1 font-mono-tabular">
            مستحقات الوكالات عند التسليم (90%): {formatDH(totalAgencyPayoutsVolume)}
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            if (pendingReceiptsCount > 0) {
              setTab('receipts');
              setBookingFilter('pending');
            } else if (unavailableBookingsCount > 0) {
              setTab('receipts');
              setBookingFilter('unavailable');
            } else if (pendingPayoutsCount > 0) {
              setTab('payouts');
              setPayoutFilter('pending');
            } else if (pendingAgenciesCount > 0) {
              setTab('agencies');
              setAgencyFilter('pending');
            }
          }}
          className="text-right bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] hover:border-[var(--karya-action)]/45 shadow-xs p-5 transition-colors"
        >
          <div className="text-xs font-semibold text-[var(--karya-text-muted)]">مهام تحتاج تدخلك الآن</div>
          <div className="font-mono-tabular font-bold text-2xl text-[var(--karya-primary)] mt-1">
            {urgentActionsTotal}
          </div>
          <div className="text-[11px] text-[var(--karya-action)] font-semibold mt-1">
            وصولات ({pendingReceiptsCount}) · وكالات جديدة ({pendingAgenciesCount}) · استرجاع ({pendingPayoutsCount})
          </div>
        </button>

        <button
          type="button"
          onClick={() => setTab('catalog')}
          className="text-right bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] hover:border-[var(--karya-action)]/45 shadow-xs p-5 transition-colors"
        >
          <div className="text-xs font-semibold text-[var(--karya-text-muted)]">الكتالوج والوكالات الموثقة</div>
          <div className="font-mono-tabular font-bold text-2xl text-[var(--karya-primary)] mt-1">
            {catalog.length} موديل
          </div>
          <div className="text-[11px] text-[var(--karya-text-muted)] mt-1">
            وكالات موثقة: <strong className="font-mono-tabular text-[var(--karya-primary)]">{verifiedAgenciesCount}</strong> من أصل <span className="font-mono-tabular">{agencies.length}</span>
          </div>
        </button>
      </div>

      {/* Urgent Action Queue Bar */}
      {urgentActionsTotal > 0 && (
        <div className="rounded-xl border border-[var(--karya-action)]/30 bg-[var(--karya-action-soft)] px-4 py-3 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 text-xs font-extrabold text-[var(--karya-primary)]">
            <AlertTriangle className="w-4 h-4 text-[var(--karya-accent)] shrink-0" />
            <span>صندوق المهام العاجلة:</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {pendingReceiptsCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setTab('receipts');
                  setBookingFilter('pending');
                }}
                className="rounded-lg bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] text-white px-3 py-1.5 text-xs font-bold transition-colors"
              >
                وصولات للمراجعة ({pendingReceiptsCount})
              </button>
            )}
            {unavailableBookingsCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setTab('receipts');
                  setBookingFilter('unavailable');
                }}
                className="rounded-lg bg-red-600 hover:bg-red-700 text-white px-3 py-1.5 text-xs font-bold transition-colors"
              >
                تحتاج تحويل بديل ({unavailableBookingsCount})
              </button>
            )}
            {pendingPayoutsCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setTab('payouts');
                  setPayoutFilter('pending');
                }}
                className="rounded-lg bg-amber-600 hover:bg-amber-700 text-white px-3 py-1.5 text-xs font-bold transition-colors"
              >
                استرجاعات معلقة ({pendingPayoutsCount})
              </button>
            )}
            {pendingAgenciesCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setTab('agencies');
                  setAgencyFilter('pending');
                }}
                className="rounded-lg bg-[var(--karya-primary)] hover:bg-[var(--karya-primary-hover)] text-white px-3 py-1.5 text-xs font-bold transition-colors"
              >
                وكالات بانتظار التوثيق ({pendingAgenciesCount})
              </button>
            )}
            {disputeBookingsCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  setTab('receipts');
                  setBookingFilter('disputes');
                }}
                className="rounded-lg bg-red-600 hover:bg-red-700 text-white px-3 py-1.5 text-xs font-bold transition-colors"
              >
                نزاعات وبلاغات ({disputeBookingsCount})
              </button>
            )}
            {operationalMetrics && operationalMetrics.pending_receipts_over_15m > 0 && (
              <button
                type="button"
                onClick={() => {
                  setTab('receipts');
                  setBookingFilter('pending');
                }}
                className="rounded-lg bg-red-50 border border-red-200 text-red-800 px-3 py-1.5 text-xs font-bold transition-colors"
              >
                تأخر مراجعة +15د ({operationalMetrics.pending_receipts_over_15m})
              </button>
            )}
          </div>
        </div>
      )}

      {errorMsg && (
        <div role="alert" className="rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700 flex items-center justify-between gap-3">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="text-xs font-bold text-red-700 hover:underline shrink-0"
          >
            إغلاق
          </button>
        </div>
      )}

      {successMsg && (
        <div role="status" className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-sm text-emerald-800 flex items-center justify-between gap-3">
          <span>{successMsg}</span>
          <button
            type="button"
            onClick={() => setSuccessMsg(null)}
            className="text-xs font-bold text-emerald-700 hover:underline shrink-0"
          >
            إغلاق
          </button>
        </div>
      )}

      {/* Segmented Tabs */}
      <div className="flex flex-wrap items-center gap-1 p-1 bg-[var(--karya-surface)] border border-[var(--karya-border)] rounded-xl self-start w-fit shadow-xs">
        <button
          type="button"
          onClick={() => setTab('receipts')}
          className={`min-h-[40px] px-3.5 py-2 text-xs font-bold rounded-lg transition-colors flex items-center gap-1.5 ${
            tab === 'receipts'
              ? 'bg-[var(--karya-primary)] text-white'
              : 'text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]'
          }`}
        >
          <Shield className="w-3.5 h-3.5" />
          <span>الوصولات ({pendingReceiptsCount})</span>
        </button>

        <button
          type="button"
          onClick={() => setTab('payouts')}
          className={`min-h-[40px] px-3.5 py-2 text-xs font-bold rounded-lg transition-colors flex items-center gap-1.5 ${
            tab === 'payouts'
              ? 'bg-[var(--karya-primary)] text-white'
              : 'text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]'
          }`}
        >
          <Wallet className="w-3.5 h-3.5" />
          <span>الاسترجاع ({pendingPayoutsCount})</span>
        </button>

        <button
          type="button"
          onClick={() => setTab('banks')}
          className={`min-h-[40px] px-3.5 py-2 text-xs font-bold rounded-lg transition-colors flex items-center gap-1.5 ${
            tab === 'banks'
              ? 'bg-[var(--karya-primary)] text-white'
              : 'text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]'
          }`}
        >
          <Landmark className="w-3.5 h-3.5" />
          <span>الحسابات البنكية ({platformBanks.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setTab('agencies')}
          className={`min-h-[40px] px-3.5 py-2 text-xs font-bold rounded-lg transition-colors flex items-center gap-1.5 ${
            tab === 'agencies'
              ? 'bg-[var(--karya-primary)] text-white'
              : 'text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]'
          }`}
        >
          <Building2 className="w-3.5 h-3.5" />
          <span>الوكالات ({agencies.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setTab('complaints')}
          className={`min-h-[40px] px-3.5 py-2 text-xs font-bold rounded-lg transition-colors flex items-center gap-1.5 ${
            tab === 'complaints'
              ? 'bg-[var(--karya-primary)] text-white'
              : 'text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]'
          }`}
        >
          <ShieldAlert className="w-3.5 h-3.5" />
          <span>التبليغات ({openComplaintsCount})</span>
        </button>

        <button
          type="button"
          onClick={() => setTab('catalog')}
          className={`min-h-[40px] px-3.5 py-2 text-xs font-bold rounded-lg transition-colors flex items-center gap-1.5 ${
            tab === 'catalog'
              ? 'bg-[var(--karya-primary)] text-white'
              : 'text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]'
          }`}
        >
          <CarFront className="w-3.5 h-3.5" />
          <span>الكتالوج ({catalog.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setTab('settings')}
          className={`min-h-[40px] px-3.5 py-2 text-xs font-bold rounded-lg transition-colors flex items-center gap-1.5 ${
            tab === 'settings'
              ? 'bg-[var(--karya-primary)] text-white'
              : 'text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]'
          }`}
        >
          <Settings className="w-3.5 h-3.5" />
          <span>السياسات والإعدادات</span>
        </button>

        <button
          type="button"
          onClick={() => setTab('audit')}
          className={`min-h-[40px] px-3.5 py-2 text-xs font-bold rounded-lg transition-colors flex items-center gap-1.5 ${
            tab === 'audit'
              ? 'bg-[var(--karya-primary)] text-white'
              : 'text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]'
          }`}
        >
          <History className="w-3.5 h-3.5" />
          <span>سجل العمليات</span>
        </button>
      </div>

      {tab === 'receipts' && (
        <div className="space-y-4">
          {reassignFeedback && (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-xs sm:text-sm text-emerald-800 flex items-center justify-between gap-3">
              <span>{reassignFeedback}</span>
              <button
                type="button"
                onClick={() => setReassignFeedback(null)}
                className="text-xs font-bold text-emerald-700 shrink-0"
              >
                إغلاق
              </button>
            </div>
          )}

          {bookings.length > 0 && (
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { key: 'all', label: `الكل (${bookings.length})` },
                    { key: 'pending', label: `وصولات للمراجعة (${pendingReceiptsCount})` },
                    {
                      key: 'unavailable',
                      label: `تحتاج تحويل (${unavailableBookingsCount})`,
                    },
                    {
                      key: 'disputes',
                      label: `نزاعات (${disputeBookingsCount})`,
                    },
                    {
                      key: 'verified',
                      label: `مؤكدة (${bookings.filter((b) => b.status === 'payment_verified').length})`,
                    },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setBookingFilter(f.key)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                      bookingFilter === f.key
                        ? 'bg-[var(--karya-primary)] text-white'
                        : 'bg-[var(--karya-surface)] border border-[var(--karya-border)] text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              <div className="relative w-full md:w-72">
                <Search className="w-4 h-4 text-[var(--karya-text-muted)] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  placeholder="بحث برمز الحجز، العميل، أو الوكالة..."
                  value={bookingSearch}
                  onChange={(e) => setBookingSearch(e.target.value)}
                  className="w-full min-h-[40px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-surface)] pr-9 pl-3 py-1.5 text-xs sm:text-sm text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
                />
              </div>
            </div>
          )}

          <div className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] shadow-xs overflow-hidden">
            {bookings.length === 0 ? (
              <div className="p-10 text-center text-sm text-[var(--karya-text-muted)]">
                لا توجد طلبات بانتظار المراجعة حالياً.
              </div>
            ) : (
              <div className="divide-y divide-[var(--karya-border)]">
                {bookings
                  .filter((b) => {
                    if (bookingFilter === 'pending' && b.status !== 'payment_uploaded') return false;
                    if (bookingFilter === 'unavailable' && b.agency_ack_status !== 'unavailable') return false;
                    if (bookingFilter === 'disputes' && b.status !== 'disputed' && !b.dispute_flag) {
                      return false;
                    }
                    if (bookingFilter === 'verified' && b.status !== 'payment_verified') return false;
                    const q = bookingSearch.trim().toLowerCase();
                    if (q) {
                      const hay = `${b.booking_code} ${b.customer_name} ${b.customer_phone} ${b.agency_name || ''} ${b.car_brand || ''} ${b.car_model || ''} ${b.transfer_reference || ''}`.toLowerCase();
                      if (!hay.includes(q)) return false;
                    }
                    return true;
                  })
                  .map((b) => {
                  const statusMeta = getBookingStatusMeta(b.status);
                  const waUrl = buildAgencyWhatsAppUrl(b);
                  const origDailyPrice = Number(b.daily_price ?? 0);
                  const origDeposit = Number(b.deposit_amount ?? 0);
                  const isCompatibleCandidate = (c: AdminReassignCarOption) =>
                    Number(c.daily_price ?? 0) === origDailyPrice &&
                    Number(c.deposit_amount ?? 0) <= origDeposit;

                  const candidateCars = availableCars
                    .filter((c) => c.agency_id !== b.agency_id)
                    .sort((a, c2) => {
                      const sameCityA =
                        b.car_city && a.city.toLowerCase() === b.car_city.toLowerCase() ? 0 : 1;
                      const sameCityB =
                        b.car_city && c2.city.toLowerCase() === b.car_city.toLowerCase() ? 0 : 1;
                      if (sameCityA !== sameCityB) return sameCityA - sameCityB;

                      const compatA = isCompatibleCandidate(a) ? 0 : 1;
                      const compatB = isCompatibleCandidate(c2) ? 0 : 1;
                      if (compatA !== compatB) return compatA - compatB;

                      const diffA = Math.abs(Number(a.daily_price ?? 0) - origDailyPrice);
                      const diffB = Math.abs(Number(c2.daily_price ?? 0) - origDailyPrice);
                      if (diffA !== diffB) return diffA - diffB;
                      return a.daily_price - c2.daily_price;
                    });
                  const selectedCandidate =
                    candidateCars.find((c) => c.car_id === reassignTargetCarId) ||
                    candidateCars[0] ||
                    null;
                  const canReassign =
                    b.status === 'payment_uploaded' ||
                    b.status === 'payment_verified' ||
                    b.status === 'refund_requested';
                  const isBusy = busyActionId === b.id;

                  return (
                    <div
                      key={b.id}
                      className={`p-4 space-y-3 transition-colors ${
                        b.status === 'disputed' || b.agency_ack_status === 'unavailable'
                          ? 'bg-red-50/40'
                          : 'hover:bg-[var(--karya-surface-muted)]'
                      }`}
                    >
                      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                        <div className="space-y-1.5 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono-tabular font-bold text-[var(--karya-primary)]">
                              {b.booking_code}
                            </span>
                            <span className="text-[var(--karya-border)]">·</span>
                            <span className="font-bold text-[var(--karya-text)]">
                              {b.car_brand} {b.car_model}
                            </span>
                            <span className="text-[var(--karya-border)]">·</span>
                            <span className="text-xs text-[var(--karya-text-muted)] font-medium">
                              {b.agency_name}
                              {b.agency_phone ? ` (${b.agency_phone})` : ''}
                            </span>
                            {b.reassigned_at && (
                              <span className="rounded-md bg-[var(--karya-action-soft)] text-[var(--karya-action)] px-2 py-0.5 text-[11px] font-bold">
                                تم تحويله لوكالة بديلة
                              </span>
                            )}
                          </div>

                          <div className="text-xs text-[var(--karya-text-muted)] flex flex-wrap items-center gap-x-2 gap-y-1">
                            <span>
                              العميل: <strong className="text-[var(--karya-primary)]">{b.customer_name}</strong>{' '}
                              (<span dir="ltr" className="font-mono">{b.customer_phone}</span>)
                            </span>
                            <span>·</span>
                            <span>
                              البنك: <span className="font-bold text-[var(--karya-text)]">{b.selected_bank_code || 'غير محدد'}</span>
                            </span>
                            <span>·</span>
                            <span>
                              الإجمالي: <span className="font-mono-tabular font-bold text-[var(--karya-primary)]">{formatDH(Number(b.total_amount))}</span>
                            </span>
                            <span>·</span>
                            <span>
                              العربون:{' '}
                              <span className="font-mono-tabular font-bold text-[var(--karya-action)]">
                                {formatDH(Number(b.commission_amount))}
                              </span>
                            </span>
                            <span>·</span>
                            <span>
                              مستحقات الوكالة:{' '}
                              <span className="font-mono-tabular font-bold text-[var(--karya-primary)]">
                                {formatDH(Number(b.agency_payout_amount))}
                              </span>
                            </span>
                            <span>·</span>
                            <span>
                              الضمانة المالية:{' '}
                              <span className="font-mono-tabular font-bold text-[var(--karya-primary)]">
                                {getDepositTierInfo(Number(b.deposit_amount ?? 0)).shortLabelAr}
                              </span>
                            </span>
                          </div>

                          {(b.transfer_reference || b.sender_account_name || b.transfer_channel_type) && (
                            <div className="text-xs text-[var(--karya-text-muted)] flex flex-wrap items-center gap-x-2 gap-y-1">
                              {b.transfer_reference && (
                                <span>
                                  مرجع التحويل:{' '}
                                  <span dir="ltr" className="font-mono font-bold text-[var(--karya-primary)]">
                                    {b.transfer_reference}
                                  </span>
                                </span>
                              )}
                              {b.sender_account_name && (
                                <>
                                  {b.transfer_reference && <span>·</span>}
                                  <span>
                                    صاحب الحساب المرسل: <strong className="text-[var(--karya-text)]">{b.sender_account_name}</strong>
                                  </span>
                                </>
                              )}
                              {b.transfer_channel_type && (
                                <>
                                  <span>·</span>
                                  <span>
                                    القناة: {b.transfer_channel_type === 'payment_agency' ? 'وكالة أداء' : 'تحويل بنكي'}
                                  </span>
                                </>
                              )}
                            </div>
                          )}

                          {b.payment_rejection_reason && (
                            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs text-red-800">
                              <strong>سبب رفض الوصل:</strong> {b.payment_rejection_reason}
                            </div>
                          )}

                          {b.settled_at && (
                            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs text-emerald-900 flex flex-wrap items-center gap-x-3 gap-y-1">
                              <strong>تسوية محاسبية مثبّتة:</strong>
                              <span>
                                المحتفظ به للمنصة:{' '}
                                <span className="font-mono-tabular font-bold">
                                  {formatDH(Number(b.retained_commission_amount ?? 0))}
                                </span>
                              </span>
                              <span>·</span>
                              <span>
                                المسترجع للعميل:{' '}
                                <span className="font-mono-tabular font-bold">
                                  {formatDH(Number(b.refunded_amount ?? 0))}
                                </span>
                              </span>
                            </div>
                          )}

                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span
                              className={`font-semibold px-2 py-0.5 rounded-md ${
                                b.agency_ack_status === 'available'
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : b.agency_ack_status === 'unavailable'
                                    ? 'bg-red-100 text-red-800 border border-red-200 font-bold'
                                    : 'bg-[var(--karya-bg)] text-[var(--karya-text-muted)] border border-[var(--karya-border)]'
                              }`}
                            >
                              {b.agency_ack_status === 'available'
                                ? 'الوكالة أكدت: السيارة متاحة'
                                : b.agency_ack_status === 'unavailable'
                                  ? 'الوكالة اعتذرت: غير متاحة (يُرجى التحويل!)'
                                  : 'بانتظار رد الوكالة على التوفر'}
                            </span>

                            {b.dispute_flag && (
                              <span className="bg-red-100 text-red-800 border border-red-200 px-2 py-0.5 rounded-md font-bold">
                                تبليغ الوكالة:{' '}
                                {b.dispute_flag === 'invalid_license'
                                  ? `رخصة < ${minLicenseLabel}`
                                  : 'تغيب العميل'}
                              </span>
                            )}

                            {b.status === 'disputed' && (
                              <span className="bg-red-600 text-white px-2 py-0.5 rounded-md font-bold">
                                حالة نزاع مفتوح للحسم المالي
                              </span>
                            )}

                            {b.refund_allowed_by_admin && (
                              <span className="bg-amber-100 text-amber-900 border border-amber-200 px-2 py-0.5 rounded-md font-bold">
                                الاسترجاع مفتوح للعميل
                              </span>
                            )}
                          </div>

                          {b.dispute_flag && b.status !== 'disputed' && b.status !== 'completed' && b.status !== 'refunded' && b.status !== 'refund_requested' && (
                            <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
                              ملاحظة النظام: تم تسجيل بلاغ الوكالة ({b.dispute_flag}) مع إيقاف الاسترداد الذاتي، بينما يقبل حسم النزاع المالي (`admin_resolve_dispute`) الحجوزات التي في حالة «نزاع مفتوح» (`disputed`) فقط.
                            </div>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <span className={`text-xs font-bold ${statusMeta.cls}`}>
                            {statusMeta.label}
                          </span>

                          {b.receipt_url && b.receipt_url.startsWith('receipts/') && (
                            <button
                              type="button"
                              disabled={receiptLoadingId === b.id}
                              onClick={() => openReceiptPreview(b)}
                              className="min-h-[38px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-surface)] hover:bg-[var(--karya-surface-muted)] disabled:opacity-60 text-[var(--karya-primary)] px-3 py-2 text-xs font-bold transition-colors inline-flex items-center gap-1.5"
                            >
                              {receiptLoadingId === b.id ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin text-[var(--karya-action)]" />
                              ) : (
                                <FileText className="w-3.5 h-3.5 text-[var(--karya-action)]" />
                              )}
                              <span>عرض الوصل</span>
                            </button>
                          )}

                          {b.status === 'payment_uploaded' && (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => {
                                  setErrorMsg(null);
                                  setSuccessMsg(null);
                                  setVerifyConfirmBooking(b);
                                }}
                                className="min-h-[38px] rounded-lg bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] disabled:opacity-60 text-white px-3.5 py-2 text-xs font-bold transition-colors inline-flex items-center gap-1.5"
                              >
                                {isBusy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                                <span>تأكيد الاستلام</span>
                              </button>

                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => openRejectPaymentModal(b)}
                                className="min-h-[38px] rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 disabled:opacity-60 text-red-700 px-3 py-2 text-xs font-bold transition-colors inline-flex items-center gap-1.5"
                              >
                                <XCircle className="w-3.5 h-3.5" />
                                <span>رفض الوصل</span>
                              </button>
                            </>
                          )}

                          {b.status === 'disputed' && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => openDisputeResolutionModal(b)}
                              className="min-h-[38px] rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white px-3.5 py-2 text-xs font-bold transition-colors inline-flex items-center gap-1.5"
                            >
                              <Scale className="w-3.5 h-3.5" />
                              <span>حسم النزاع المالي</span>
                            </button>
                          )}

                          {waUrl && (b.status === 'payment_verified' || b.status === 'payment_uploaded') && (
                            <a
                              href={waUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="min-h-[38px] rounded-lg bg-[var(--karya-primary)] hover:bg-[var(--karya-primary-hover)] text-white px-3 py-2 text-xs font-bold transition-colors inline-flex items-center gap-1.5"
                            >
                              <MessageCircle className="w-3.5 h-3.5 text-[var(--karya-accent)]" />
                              <span>إشعار الوكالة واتساب</span>
                            </a>
                          )}

                          {canReassign && (
                            <button
                              type="button"
                              onClick={() => {
                                setReassignConfirmed(false);
                                if (reassignBookingId === b.id) {
                                  setReassignBookingId(null);
                                  setReassignTargetCarId('');
                                } else {
                                  setReassignBookingId(b.id);
                                  setReassignTargetCarId(candidateCars[0]?.car_id || '');
                                }
                              }}
                              className={`min-h-[38px] rounded-lg px-3 py-2 text-xs font-bold border transition-colors inline-flex items-center gap-1.5 ${
                                b.agency_ack_status === 'unavailable'
                                  ? 'bg-red-600 hover:bg-red-700 border-red-600 text-white'
                                  : 'bg-[var(--karya-surface)] hover:bg-[var(--karya-surface-muted)] border-[var(--karya-border)] text-[var(--karya-text)]'
                              }`}
                            >
                              <ArrowRightLeft className="w-3.5 h-3.5" />
                              <span>تحويل لوكالة أخرى</span>
                            </button>
                          )}

                          {(b.status === 'payment_uploaded' || b.status === 'payment_verified') &&
                            !b.refund_allowed_by_admin && (
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleAllowRefund(b.id)}
                                className="min-h-[38px] rounded-lg border border-amber-200 bg-amber-50 hover:bg-amber-100 disabled:opacity-60 text-amber-900 px-3 py-2 text-xs font-bold transition-colors"
                              >
                                فتح الاسترجاع للعميل
                              </button>
                            )}
                        </div>
                      </div>

                      {reassignBookingId === b.id && (
                        <form
                          onSubmit={(e) => handleReassignBooking(e, b.id)}
                          className="rounded-xl border border-[var(--karya-border)] bg-[var(--karya-action-soft)] p-3.5 space-y-3"
                        >
                          <div className="text-xs font-bold text-[var(--karya-primary)]">
                            تحويل الطلب {b.booking_code} إلى وكالة بديلة موثقة ({getCityLabelAr(b.car_city || '')})
                          </div>
                          {candidateCars.length === 0 ? (
                            <div className="text-xs text-red-700">
                              لا توجد حالياً سيارات متاحة لدى وكالات أخرى موثقة لإتمام التحويل.
                            </div>
                          ) : (
                            <div className="space-y-3">
                              <select
                                required
                                aria-label="اختر السيارة والوكالة البديلة"
                                value={reassignTargetCarId}
                                onChange={(e) => {
                                  setReassignTargetCarId(e.target.value);
                                  setReassignConfirmed(false);
                                }}
                                className="w-full min-h-[40px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-surface)] px-3 py-2 text-xs font-semibold text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
                              >
                                {candidateCars.some(
                                  (c) =>
                                    b.car_city &&
                                    c.city.toLowerCase() === b.car_city.toLowerCase(),
                                ) && (
                                  <optgroup label={`في نفس المدينة (${getCityLabelAr(b.car_city || '')})`}>
                                    {candidateCars
                                      .filter(
                                        (c) =>
                                          b.car_city &&
                                          c.city.toLowerCase() === b.car_city.toLowerCase(),
                                      )
                                      .map((c) => {
                                        const cDeposit = Number(c.deposit_amount ?? 0);
                                        const matchLabel = isCompatibleCandidate(c)
                                          ? 'مطابقة'
                                          : 'فارق شروط';
                                        return (
                                          <option key={c.car_id} value={c.car_id}>
                                            [{matchLabel}] {c.agency_name} — {c.brand} {c.model} ({c.daily_price} DH/يوم · ضمانة {cDeposit} DH) · {c.agency_phone}
                                          </option>
                                        );
                                      })}
                                  </optgroup>
                                )}
                                {candidateCars.some(
                                  (c) =>
                                    !b.car_city ||
                                    c.city.toLowerCase() !== b.car_city.toLowerCase(),
                                ) && (
                                  <optgroup label="مدن أخرى">
                                    {candidateCars
                                      .filter(
                                        (c) =>
                                          !b.car_city ||
                                          c.city.toLowerCase() !== b.car_city.toLowerCase(),
                                      )
                                      .map((c) => {
                                        const cDeposit = Number(c.deposit_amount ?? 0);
                                        const matchLabel = isCompatibleCandidate(c)
                                          ? 'مطابقة'
                                          : 'فارق شروط';
                                        return (
                                          <option key={c.car_id} value={c.car_id}>
                                            [{matchLabel}] {c.agency_name} ({getCityLabelAr(c.city)}) — {c.brand} {c.model} ({c.daily_price} DH/يوم · ضمانة {cDeposit} DH) · {c.agency_phone}
                                          </option>
                                        );
                                      })}
                                  </optgroup>
                                )}
                              </select>

                              {selectedCandidate && (() => {
                                const targetPrice = Number(selectedCandidate.daily_price ?? 0);
                                const targetDeposit = Number(selectedCandidate.deposit_amount ?? 0);
                                const priceDelta = targetPrice - origDailyPrice;
                                const depositDelta = targetDeposit - origDeposit;
                                const hasMismatch = priceDelta !== 0 || depositDelta > 0;

                                return (
                                  <div className="space-y-2">
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                                      <div className="rounded-lg border border-[var(--karya-border)] bg-[var(--karya-surface)] p-2.5 space-y-0.5">
                                        <div className="text-[11px] font-bold text-[var(--karya-text-muted)]">
                                          شروط الحجز الأصلي المثبتة
                                        </div>
                                        <div className="font-extrabold text-[var(--karya-primary)] font-mono-tabular">
                                          {formatDH(origDailyPrice)}/يوم · ضمانة{' '}
                                          {origDeposit === 0 ? '0 DH (بدون ضمانة)' : formatDH(origDeposit)}
                                        </div>
                                      </div>
                                      <div className="rounded-lg border border-[var(--karya-border)] bg-[var(--karya-surface)] p-2.5 space-y-0.5">
                                        <div className="text-[11px] font-bold text-[var(--karya-text-muted)]">
                                          إعلان الوكالة البديلة ({selectedCandidate.agency_name})
                                        </div>
                                        <div className="font-extrabold text-[var(--karya-primary)] font-mono-tabular">
                                          {formatDH(targetPrice)}/يوم · ضمانة{' '}
                                          {targetDeposit === 0 ? '0 DH (بدون ضمانة)' : formatDH(targetDeposit)}
                                        </div>
                                      </div>
                                    </div>

                                    {hasMismatch ? (
                                      <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950 space-y-1">
                                        <div className="font-extrabold flex items-center gap-1.5">
                                          <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                                          <span>تنبيه اختلاف السعر أو الضمانة عن الحجز الأصلي</span>
                                        </div>
                                        <p className="text-[11px] leading-relaxed">
                                          تبقى أرقام الحجز الأصلي مجمّدة في النظام ({formatDH(origDailyPrice)}/يوم · ضمانة{' '}
                                          {formatDH(origDeposit)}) بينما يعرض البديل ({formatDH(targetPrice)}/يوم · ضمانة{' '}
                                          {formatDH(targetDeposit)}). تأكد من موافقة الوكالة البديلة والعميل أو افتح الاسترجاع للعميل.
                                        </p>
                                      </div>
                                    ) : (
                                      <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-900 flex items-center gap-1.5">
                                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
                                        <span>
                                          توافق كامل: السعر اليومي مطابق والضمانة مطابقة أو أيسر على العميل.
                                        </span>
                                      </div>
                                    )}
                                  </div>
                                );
                              })()}

                              <label className="flex items-start gap-2 rounded-lg border border-[var(--karya-border)] bg-[var(--karya-surface)] p-2.5 text-xs font-semibold text-[var(--karya-primary)] cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={reassignConfirmed}
                                  onChange={(e) => setReassignConfirmed(e.target.checked)}
                                  className="mt-0.5 rounded border-[var(--karya-border)] text-[var(--karya-action)] focus:ring-[var(--karya-action)]"
                                />
                                <span>
                                  أؤكد التواصل هاتفياً مع الوكالة البديلة (وقبولها بالسعر والضمانة المثبتين) ومع العميل (وموافقته على السيارة والموقع الجديدين).
                                </span>
                              </label>

                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="submit"
                                  disabled={reassigning || !reassignConfirmed}
                                  className="min-h-[40px] rounded-lg bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] disabled:opacity-50 text-white px-4 py-2 text-xs font-bold inline-flex items-center justify-center gap-1.5"
                                >
                                  {reassigning && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                                  <span>تأكيد التحويل الآن</span>
                                </button>
                                {(b.status === 'payment_uploaded' || b.status === 'payment_verified') &&
                                  !b.refund_allowed_by_admin && (
                                    <button
                                      type="button"
                                      disabled={isBusy}
                                      onClick={() => handleAllowRefund(b.id)}
                                      className="min-h-[40px] rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 disabled:opacity-60 text-amber-950 px-3 py-2 text-xs font-bold transition-colors"
                                    >
                                      تفضيل الاسترجاع للعميل
                                    </button>
                                  )}
                                <button
                                  type="button"
                                  onClick={() => {
                                    setReassignBookingId(null);
                                    setReassignTargetCarId('');
                                    setReassignConfirmed(false);
                                  }}
                                  className="min-h-[40px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-surface)] px-3 py-2 text-xs font-semibold text-[var(--karya-text-muted)]"
                                >
                                  إلغاء
                                </button>
                              </div>
                            </div>
                          )}
                        </form>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          {dashboardPagination?.bookingsHasMore && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--karya-border)] bg-[var(--karya-surface)] px-4 py-3 text-xs">
              <span className="text-[var(--karya-text-muted)]">
                يعرض حالياً {bookings.length} من أصل {dashboardPagination.bookingsTotal} حجز.
              </span>
              <button
                type="button"
                disabled={loadingMoreBookings}
                onClick={handleLoadMoreBookings}
                className="min-h-[38px] rounded-lg bg-[var(--karya-primary)] hover:bg-[var(--karya-primary-hover)] disabled:opacity-60 text-white px-4 py-2 text-xs font-bold inline-flex items-center gap-1.5"
              >
                {loadingMoreBookings && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>عرض المزيد من الحجوزات</span>
              </button>
            </div>
          )}
        </div>
      )}

      {tab === 'payouts' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 leading-relaxed">
            <strong>تنويه مالي:</strong> عمليات التحويل والاسترجاع هنا تُنفّذ يدوياً عبر البنك أو وكالة التحويل خارج المنصة. الضغط على «تسجيل التحويل اليدوي» يوثّق فقط المرجع الخارجي للعملية المنفّذة يدوياً ولا يُجري تحويلاً بنكياً آلياً.
          </div>

          {payouts.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { key: 'all', label: `الكل (${payouts.length})` },
                  { key: 'pending', label: `بانتظار التحويل اليدوي (${pendingPayoutsCount})` },
                  { key: 'sent', label: `تم التحويل (${sentPayoutsCount})` },
                  ...(otherPayoutsCount > 0
                    ? [{ key: 'other' as const, label: `قيد المعالجة / متعثر (${otherPayoutsCount})` }]
                    : []),
                ] as const
              ).map((f) => (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => setPayoutFilter(f.key)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                    payoutFilter === f.key
                      ? 'bg-[var(--karya-primary)] text-white'
                      : 'bg-[var(--karya-surface)] border border-[var(--karya-border)] text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          )}

          <div className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] shadow-xs overflow-hidden">
            {payouts.length === 0 ? (
              <div className="p-10 text-center text-sm text-[var(--karya-text-muted)]">
                لا توجد طلبات استرجاع أو تحويل مسجلة حالياً.
              </div>
            ) : (
              <div className="divide-y divide-[var(--karya-border)]">
                {payouts
                  .filter((p) => {
                    if (payoutFilter === 'pending') return p.status === 'pending';
                    if (payoutFilter === 'sent') return p.status === 'sent';
                    if (payoutFilter === 'other') return p.status !== 'pending' && p.status !== 'sent';
                    return true;
                  })
                  .map((p) => {
                    const linkedBooking = bookings.find((b) => b.id === p.booking_id);
                    const isBusy = busyActionId === p.id;
                    const transferTypeLabel =
                      p.transfer_type === 'customer_refund'
                        ? 'استرجاع مبلغ تأكيد الحجز للعميل'
                        : 'تحويل مستحقات الوكالة';
                    return (
                      <div
                        key={p.id}
                        className="p-4 flex flex-col md:flex-row md:items-center justify-between gap-4 hover:bg-[var(--karya-surface-muted)] transition-colors"
                      >
                        <div className="space-y-1.5 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-bold text-[var(--karya-primary)]">{transferTypeLabel}</span>
                            <span className="text-[var(--karya-text-muted)]">·</span>
                            <span className="text-sm font-semibold text-[var(--karya-text)]">{p.recipient_name}</span>
                            {linkedBooking && (
                              <>
                                <span className="text-[var(--karya-text-muted)]">·</span>
                                <span className="font-mono-tabular text-xs font-bold text-[var(--karya-action)]">
                                  {linkedBooking.booking_code}
                                </span>
                              </>
                            )}
                          </div>

                          <div className="text-xs text-[var(--karya-text-muted)] flex flex-wrap items-center gap-2">
                            <span>{p.recipient_bank}</span>
                            <span>·</span>
                            <span dir="ltr" className="font-mono text-[var(--karya-text)]">
                              {p.recipient_rib}
                            </span>
                            <button
                              type="button"
                              onClick={() => copyText(p.id, p.recipient_rib)}
                              className="inline-flex items-center gap-1 text-[var(--karya-action)] font-semibold hover:underline"
                            >
                              {copiedId === p.id ? (
                                <Check className="w-3 h-3" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                              <span>{copiedId === p.id ? 'نُسخ' : 'نسخ الحساب / الهاتف'}</span>
                            </button>
                          </div>

                          {p.bank_transfer_reference && (
                            <div className="text-xs text-emerald-800 flex flex-wrap items-center gap-2">
                              <span>
                                مرجع التحويل المسجل يدوياً:{' '}
                                <span dir="ltr" className="font-mono font-bold">
                                  {p.bank_transfer_reference}
                                </span>
                              </span>
                              {p.sent_at && (
                                <>
                                  <span>·</span>
                                  <span className="font-mono-tabular">
                                    بتاريخ {new Date(p.sent_at).toLocaleString('ar-MA')}
                                  </span>
                                </>
                              )}
                            </div>
                          )}

                          {p.notes && (
                            <div className="text-[11px] text-[var(--karya-text-muted)]">{p.notes}</div>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-3 shrink-0">
                          <span className="font-mono-tabular font-bold text-base text-[var(--karya-primary)]">
                            {formatDH(Number(p.amount))}
                          </span>
                          {p.status === 'pending' ? (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => openMarkPayoutSentModal(p)}
                              className="min-h-[38px] rounded-lg bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] disabled:opacity-60 text-white px-3.5 py-2 text-xs font-bold transition-colors"
                            >
                              تسجيل التحويل اليدوي
                            </button>
                          ) : p.status === 'sent' ? (
                            <span className="text-xs font-bold text-emerald-700 flex items-center gap-1">
                              <CheckCircle2 className="w-4 h-4" />
                              <span>تم التحويل يدوياً</span>
                            </span>
                          ) : p.status === 'processing' ? (
                            <span className="text-xs font-bold text-amber-700">قيد المعالجة</span>
                          ) : (
                            <span className="text-xs font-bold text-red-700">تعذر التحويل</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
              </div>
            )}
          </div>
          {dashboardPagination?.payoutsHasMore && (
            <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--karya-border)] bg-[var(--karya-surface)] px-4 py-3 text-xs">
              <span className="text-[var(--karya-text-muted)]">
                يعرض حالياً {payouts.length} من أصل {dashboardPagination.payoutsTotal} طلب تحويل.
              </span>
              <button
                type="button"
                disabled={loadingMorePayouts}
                onClick={handleLoadMorePayouts}
                className="min-h-[38px] rounded-lg bg-[var(--karya-primary)] hover:bg-[var(--karya-primary-hover)] disabled:opacity-60 text-white px-4 py-2 text-xs font-bold inline-flex items-center gap-1.5"
              >
                {loadingMorePayouts && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>عرض المزيد من طلبات التحويل</span>
              </button>
            </div>
          )}
        </div>
      )}

      {tab === 'banks' && (
        <AdminPlatformBanksManager
          banks={platformBanks}
          onRefresh={() => loadAdminData(true)}
          onSuccess={(msg) => setSuccessMsg(msg)}
          onError={(msg) => setErrorMsg(msg)}
        />
      )}

      {tab === 'agencies' && (
        <div className="space-y-4">
          <div className="rounded-xl border border-[var(--karya-border)] bg-[var(--karya-surface)] px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <div className="text-[var(--karya-primary)]">
              <strong>نسبة العمولة العامة للمنصة:</strong>{' '}
              <span className="font-mono-tabular font-extrabold text-[var(--karya-action)]">
                {(getEffectiveCommissionRate(platformSettings, null) * 100).toFixed(2).replace(/\.00$/, '')}%
              </span>
              <span className="text-[var(--karya-text-muted)] mr-2">
                · تُطبَّق تلقائياً على جميع الوكالات ما لم يُحدَّد للوكالة تخصيص عمولة مستقل.
              </span>
            </div>
            <button
              type="button"
              onClick={() => setTab('settings')}
              className="text-xs font-bold text-[var(--karya-action)] hover:underline self-start sm:self-auto"
            >
              تعديل النسبة العامة
            </button>
          </div>

          {resetFeedback && (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-3 text-xs sm:text-sm text-emerald-800 flex items-center justify-between gap-3">
              <span>{resetFeedback}</span>
              <button
                type="button"
                onClick={() => setResetFeedback(null)}
                className="text-xs font-bold text-emerald-700 hover:text-emerald-900 shrink-0"
              >
                إغلاق
              </button>
            </div>
          )}

          {agencies.length > 0 && (
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    { key: 'all', label: `الكل (${agencies.length})` },
                    { key: 'pending', label: `بانتظار التوثيق (${pendingAgenciesCount})` },
                    { key: 'verified', label: `موثقة (${verifiedAgenciesCount})` },
                    {
                      key: 'suspended',
                      label: `موقوفة (${agencies.filter((a) => a.verification_status === 'suspended').length})`,
                    },
                  ] as const
                ).map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setAgencyFilter(f.key)}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-colors ${
                      agencyFilter === f.key
                        ? 'bg-[var(--karya-primary)] text-white'
                        : 'bg-[var(--karya-surface)] border border-[var(--karya-border)] text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              <div className="relative w-full md:w-72">
                <Search className="w-4 h-4 text-[var(--karya-text-muted)] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  placeholder="بحث باسم الوكالة، المدينة، أو الهاتف..."
                  value={agencySearch}
                  onChange={(e) => setAgencySearch(e.target.value)}
                  className="w-full min-h-[40px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-surface)] pr-9 pl-3 py-1.5 text-xs sm:text-sm text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
                />
              </div>
            </div>
          )}

          <div className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] shadow-xs overflow-hidden">
            {agencies.length === 0 ? (
              <div className="p-10 text-center text-sm text-[var(--karya-text-muted)]">
                لا توجد وكالات مسجلة للمراجعة حالياً.
              </div>
            ) : (
              <div className="divide-y divide-[var(--karya-border)]">
                {[...agencies]
                  .sort((a, b) => {
                    const order = (s: AgencyProfile['verification_status']) =>
                      s === 'pending' ? 0 : s === 'verified' ? 1 : 2;
                    return order(a.verification_status) - order(b.verification_status);
                  })
                  .filter((ag) => {
                    if (agencyFilter !== 'all' && ag.verification_status !== agencyFilter) return false;
                    const q = agencySearch.trim().toLowerCase();
                    if (q) {
                      const hay = `${ag.name} ${ag.phone} ${ag.city} ${getCityLabelAr(ag.city)}`.toLowerCase();
                      if (!hay.includes(q)) return false;
                    }
                    return true;
                  })
                  .map((ag) => (
                  <div
                    key={ag.id}
                    className="p-4 space-y-3 hover:bg-[var(--karya-surface-muted)] transition-colors"
                  >
                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-extrabold text-[var(--karya-primary)]">
                            {ag.name} · {getCityLabelAr(ag.city)}
                          </span>
                          <span
                            className={`text-xs font-bold ${
                              ag.verification_status === 'verified'
                                ? 'text-emerald-700'
                                : ag.verification_status === 'suspended'
                                  ? 'text-red-600'
                                  : 'text-amber-700'
                            }`}
                          >
                            {ag.verification_status === 'verified'
                              ? 'موثقة'
                              : ag.verification_status === 'suspended'
                                ? 'موقوفة'
                                : 'قيد المراجعة'}
                          </span>
                          <span className="text-[11px] font-semibold text-[var(--karya-text-muted)] bg-[var(--karya-bg)] border border-[var(--karya-border)] px-2 py-0.5 rounded">
                            سيارات متاحة: <span className="font-mono-tabular font-bold text-[var(--karya-primary)]">{availableCarCountByAgency[ag.id] || 0}</span>
                          </span>
                          {ag.is_trusted_badge && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-extrabold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded">
                              <Award className="w-3 h-3" />
                              <span>وكالة موثوقة</span>
                            </span>
                          )}
                          <span className="text-[11px] font-mono-tabular font-bold text-[var(--karya-primary)] bg-[var(--karya-bg)] border border-[var(--karya-border)] px-2 py-0.5 rounded">
                            الثقة: {ag.trust_score ?? 80}/100
                          </span>
                        </div>
                        <div className="text-xs text-[var(--karya-text-muted)] flex flex-wrap items-center gap-2">
                          <span>
                            الهاتف: <span dir="ltr" className="font-mono text-[var(--karya-text)]">{ag.phone}</span>
                          </span>
                          <span>·</span>
                          <span className={ag.terms_accepted_at ? 'text-emerald-700 font-semibold' : 'text-amber-700'}>
                            {ag.terms_accepted_at
                              ? 'موافق على شروط المنصة والضمانة المرنة + عمولة 10%'
                              : 'إقرار قديم'}
                          </span>
                          <span>·</span>
                          <span>حجوزات مكتملة: <strong className="font-mono-tabular text-[var(--karya-primary)]">{ag.completed_bookings_count ?? 0}</strong></span>
                          {(ag.warning_count ?? 0) > 0 && (
                            <>
                              <span>·</span>
                              <span className="text-amber-700 font-bold">تنبيهات: {ag.warning_count}</span>
                            </>
                          )}
                          {ag.restriction_level && ag.restriction_level !== 'none' && (
                            <>
                              <span>·</span>
                              <span className="text-red-700 font-bold">
                                التقييد: {ag.restriction_level === 'restricted' ? 'مقيد في البحث' : ag.restriction_level === 'suspended' ? 'موقوف' : 'إنذار'}
                              </span>
                            </>
                          )}
                          {(ag.strike_count ?? 0) > 0 && (
                            <>
                              <span>·</span>
                              <span className="inline-flex items-center gap-1 text-red-700 font-bold">
                                <AlertTriangle className="w-3 h-3" />
                                <span>عدم توفر / تحويل: {ag.strike_count}</span>
                              </span>
                            </>
                          )}
                          <span>·</span>
                          {typeof ag.commission_override === 'number' && ag.commission_override > 0 ? (
                            <span className="font-bold text-[var(--karya-action)] font-mono-tabular">
                              عمولة مخصصة: {(ag.commission_override * 100).toFixed(2).replace(/\.00$/, '')}% (بدلاً من العامة {(getEffectiveCommissionRate(platformSettings, null) * 100).toFixed(2).replace(/\.00$/, '')}%)
                            </span>
                          ) : (
                            <span className="font-mono-tabular">
                              العمولة المطبقة: {(getEffectiveCommissionRate(platformSettings, null) * 100).toFixed(2).replace(/\.00$/, '')}% (النسبة العامة للمنصة)
                            </span>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          disabled={busyActionId === ag.id}
                          onClick={() =>
                            handleManageAgencyPerks(ag.id, {
                              is_trusted_badge: !ag.is_trusted_badge,
                              boost_priority: !ag.is_trusted_badge ? 10 : 0,
                            })
                          }
                          className={`min-h-[38px] rounded-lg border px-3 py-1.5 text-xs font-bold transition-colors inline-flex items-center gap-1.5 ${
                            ag.is_trusted_badge
                              ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                              : 'border-[var(--karya-border)] bg-[var(--karya-surface)] text-[var(--karya-primary)] hover:bg-[var(--karya-bg)]'
                          }`}
                        >
                          <Award className="w-3.5 h-3.5" />
                          <span>{ag.is_trusted_badge ? 'إلغاء شارة الثقة' : 'منح شارة موثوقة + أولوية'}</span>
                        </button>
                        <button
                          type="button"
                          disabled={busyActionId === ag.id}
                          onClick={() => openCommissionEditor(ag)}
                          className="min-h-[38px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-surface)] hover:bg-[var(--karya-bg)] text-[var(--karya-primary)] px-3 py-1.5 text-xs font-bold transition-colors inline-flex items-center gap-1.5"
                        >
                          <Percent className="w-3.5 h-3.5 text-[var(--karya-action)]" />
                          <span>تخصيص العمولة</span>
                        </button>
                        {(ag.restriction_level === 'restricted' || (ag.warning_count ?? 0) > 0) && (
                          <button
                            type="button"
                            disabled={busyActionId === ag.id}
                            onClick={() =>
                              handleManageAgencyPerks(ag.id, {
                                restriction_level: 'none',
                                reset_warnings: true,
                              })
                            }
                            className="min-h-[38px] rounded-lg border border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-900 px-3 py-1.5 text-xs font-bold"
                          >
                            رفع التقييد
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            if (resetAgencyId === ag.id) {
                              setResetAgencyId(null);
                              setResetPinValue('');
                              setResetError(null);
                            } else {
                              setResetAgencyId(ag.id);
                              setResetPinValue('');
                              setResetError(null);
                            }
                          }}
                          className="min-h-[38px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-surface)] hover:bg-[var(--karya-bg)] text-[var(--karya-text)] px-3 py-1.5 text-xs font-semibold transition-colors inline-flex items-center gap-1.5"
                        >
                          <KeyRound className="w-3.5 h-3.5 text-[var(--karya-action)]" />
                          <span>إعادة تعيين الرمز</span>
                        </button>
                        {ag.verification_status !== 'verified' ? (
                          <button
                            type="button"
                            onClick={() => handleVerifyAgency(ag.id, 'verified')}
                            className="min-h-[38px] rounded-lg bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] text-white px-4 py-2 text-xs font-bold transition-colors"
                          >
                            توثيق الوكالة
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleVerifyAgency(ag.id, 'suspended')}
                            className="min-h-[38px] rounded-lg border border-[var(--karya-border)] hover:bg-[var(--karya-bg)] text-[var(--karya-text-muted)] px-3 py-1.5 text-xs font-semibold transition-colors"
                          >
                            إيقاف مؤقت
                          </button>
                        )}
                      </div>
                    </div>

                    {commissionEditAgencyId === ag.id && (
                      <div className="rounded-xl border border-[var(--karya-border)] bg-[var(--karya-action-soft)] p-3.5 space-y-3">
                        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                          <div className="font-bold text-[var(--karya-primary)]">
                            تخصيص نسبة العمولة للوكالة «{ag.name}»
                          </div>
                          <div className="text-[var(--karya-text-muted)] font-mono-tabular">
                            النسبة العامة للمنصة: {(getEffectiveCommissionRate(platformSettings, null) * 100).toFixed(2).replace(/\.00$/, '')}% · الحالية للوكالة:{' '}
                            {typeof ag.commission_override === 'number' && ag.commission_override > 0
                              ? `${(ag.commission_override * 100).toFixed(2).replace(/\.00$/, '')}% (مخصصة)`
                              : 'النسبة العامة'}
                          </div>
                        </div>

                        <div className="flex flex-col sm:flex-row sm:items-end gap-2.5">
                          <div className="flex-1 max-w-xs">
                            <label
                              htmlFor={`agency-commission-input-${ag.id}`}
                              className="block text-[11px] font-bold text-[var(--karya-primary)] mb-1"
                            >
                              نسبة العمولة المخصصة (%) — من 0.5% إلى 50%
                            </label>
                            <input
                              id={`agency-commission-input-${ag.id}`}
                              type="number"
                              step="0.5"
                              min="0.5"
                              max="50"
                              dir="ltr"
                              value={commissionRatePctInput}
                              onChange={(e) => {
                                setCommissionRatePctInput(e.target.value);
                                setCommissionConfirmSave(false);
                                setCommissionError(null);
                              }}
                              className="w-full min-h-[40px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-surface)] px-3 py-2 text-sm font-mono-tabular text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
                            />
                          </div>

                          {!commissionConfirmSave ? (
                            <button
                              type="button"
                              disabled={busyActionId === ag.id}
                              onClick={() => {
                                const check = parseValidatedCommissionDecimal(commissionRatePctInput);
                                if (!check.valid) {
                                  setCommissionError(check.error || 'نسبة العمولة غير صالحة.');
                                  return;
                                }
                                setCommissionError(null);
                                setCommissionConfirmReset(false);
                                setCommissionConfirmSave(true);
                              }}
                              className="min-h-[40px] rounded-lg bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] disabled:opacity-60 text-white px-4 py-2 text-xs font-bold"
                            >
                              حفظ العمولة المخصصة
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={busyActionId === ag.id}
                              onClick={() => handleSaveAgencyCommission(ag)}
                              className="min-h-[40px] rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-60 text-white px-4 py-2 text-xs font-bold inline-flex items-center gap-1.5"
                            >
                              {busyActionId === ag.id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                              <span>تأكيد تطبيق {commissionRatePctInput}% للوكالة</span>
                            </button>
                          )}

                          {typeof ag.commission_override === 'number' && ag.commission_override > 0 && (
                            !commissionConfirmReset ? (
                              <button
                                type="button"
                                disabled={busyActionId === ag.id}
                                onClick={() => {
                                  setCommissionConfirmSave(false);
                                  setCommissionError(null);
                                  setCommissionConfirmReset(true);
                                }}
                                className="min-h-[40px] rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 px-3 py-2 text-xs font-bold"
                              >
                                إلغاء التخصيص والعودة للنسبة العامة
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={busyActionId === ag.id}
                                onClick={() => handleResetAgencyCommission(ag)}
                                className="min-h-[40px] rounded-lg bg-amber-700 hover:bg-amber-800 text-white px-3 py-2 text-xs font-bold inline-flex items-center gap-1.5"
                              >
                                {busyActionId === ag.id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                                <span>تأكيد استعادة النسبة العامة</span>
                              </button>
                            )
                          )}

                          <button
                            type="button"
                            disabled={busyActionId === ag.id}
                            onClick={() => {
                              setCommissionEditAgencyId(null);
                              setCommissionConfirmSave(false);
                              setCommissionConfirmReset(false);
                              setCommissionError(null);
                            }}
                            className="min-h-[40px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-surface)] px-3 py-2 text-xs font-semibold text-[var(--karya-text-muted)]"
                          >
                            إلغاء
                          </button>
                        </div>

                        {commissionError && (
                          <div role="alert" className="text-xs text-red-700 font-semibold">
                            {commissionError}
                          </div>
                        )}
                      </div>
                    )}

                    {resetAgencyId === ag.id && (
                      <form
                        onSubmit={(e) => handleResetAgencyPin(e, ag)}
                        className="rounded-xl border border-[var(--karya-border)] bg-[var(--karya-action-soft)] p-3 space-y-2.5"
                      >
                        <div className="text-xs font-semibold text-[var(--karya-primary)]">
                          إدخال رمز سري مؤقت جديد للوكالة ({ag.phone})
                        </div>
                        <div className="flex flex-col sm:flex-row gap-2">
                          <input
                            type="text"
                            required
                            minLength={4}
                            dir="ltr"
                            placeholder="مثال: 4820"
                            value={resetPinValue}
                            onChange={(e) => setResetPinValue(e.target.value)}
                            className="flex-1 min-h-[40px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-surface)] px-3 py-2 text-sm font-mono text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
                          />
                          <button
                            type="submit"
                            disabled={resettingPin}
                            className="min-h-[40px] rounded-lg bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] disabled:opacity-60 text-white px-4 py-2 text-xs font-bold inline-flex items-center justify-center gap-1.5"
                          >
                            {resettingPin && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                            <span>حفظ الرمز المؤقت</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setResetAgencyId(null);
                              setResetPinValue('');
                              setResetError(null);
                            }}
                            className="min-h-[40px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-surface)] px-3 py-2 text-xs font-semibold text-[var(--karya-text-muted)]"
                          >
                            إلغاء
                          </button>
                        </div>
                        {resetError && (
                          <div role="alert" className="text-xs text-red-700">{resetError}</div>
                        )}
                      </form>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {tab === 'complaints' && (
        <div className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] shadow-xs overflow-hidden">
          {complaints.length === 0 ? (
            <div className="p-10 text-center text-sm text-[var(--karya-text-muted)]">
              لا توجد شكاوى أو تبليغات مسجلة حالياً.
            </div>
          ) : (
            <div className="divide-y divide-[var(--karya-border)]">
              {complaints.map((c) => {
                const isResolved = c.status === 'resolved' || c.status === 'dismissed';
                const linkedBooking = bookings.find((b) => b.id === c.booking_id);
                return (
                  <div key={c.id} className="p-4 sm:p-5 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-extrabold text-sm text-[var(--karya-primary)]">
                            {c.complaint_type === 'off_platform_solicitation'
                              ? 'طلب حجز خارج المنصة'
                              : c.complaint_type === 'deposit_mismatch'
                                ? 'اختلاف مبلغ الضمانة المالية'
                                : c.complaint_type === 'hidden_fees'
                                  ? 'رسوم أو شروط مخفية'
                                  : c.complaint_type === 'car_condition'
                                    ? 'حالة السيارة غير مطابقة'
                                    : 'شكوى خدمة'}
                          </span>
                          {linkedBooking && (
                            <span className="font-mono-tabular text-xs font-bold bg-[var(--karya-bg)] border border-[var(--karya-border)] px-2 py-0.5 rounded">
                              {linkedBooking.booking_code}
                            </span>
                          )}
                          {c.agency_name && (
                            <span className="text-xs font-bold text-[var(--karya-text-muted)]">
                              · {c.agency_name}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-[var(--karya-text)] leading-relaxed">{c.description}</p>
                        <div className="text-[11px] text-[var(--karya-text-muted)]">
                          الحالة:{' '}
                          <strong className="text-[var(--karya-primary)]">
                            {c.status === 'open'
                              ? 'مفتوح'
                              : c.status === 'resolved'
                                ? 'تمت المعالجة'
                                : c.status === 'dismissed'
                                  ? 'مغلق بدون مخالفة'
                                  : 'قيد المراجعة'}
                          </strong>
                          {(c.admin_note || c.enforcement_action) &&
                            ` · الإجراء: ${c.admin_note || c.enforcement_action}`}
                        </div>
                      </div>
                    </div>

                    {!isResolved && (
                      <div className="space-y-2.5 pt-2 border-t border-[var(--karya-border)]">
                        <input
                          type="text"
                          placeholder="ملاحظة الإدارة على القرار (اختياري)..."
                          value={complaintNotes[c.id] || ''}
                          onChange={(e) =>
                            setComplaintNotes((prev) => ({ ...prev, [c.id]: e.target.value }))
                          }
                          className="w-full min-h-[38px] rounded-lg border border-[var(--karya-border)] px-3 py-1.5 text-xs focus:border-[var(--karya-action)] focus:outline-none"
                        />
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            disabled={busyActionId === c.id}
                            onClick={() => handleResolveComplaint(c.id, 'warning')}
                            className="min-h-[36px] rounded-lg border border-amber-200 bg-amber-50 hover:bg-amber-100 text-amber-900 px-3 py-1.5 text-xs font-bold"
                          >
                            إصدار تنبيه للوكالة
                          </button>
                          <button
                            type="button"
                            disabled={busyActionId === c.id}
                            onClick={() => handleResolveComplaint(c.id, 'restriction')}
                            className="min-h-[36px] rounded-lg border border-orange-200 bg-orange-50 hover:bg-orange-100 text-orange-900 px-3 py-1.5 text-xs font-bold"
                          >
                            تقييد مؤقت في البحث
                          </button>
                          <button
                            type="button"
                            disabled={busyActionId === c.id}
                            onClick={() => handleResolveComplaint(c.id, 'suspension')}
                            className="min-h-[36px] rounded-lg bg-red-600 hover:bg-red-700 text-white px-3 py-1.5 text-xs font-bold"
                          >
                            تعليق حساب الوكالة
                          </button>
                          <button
                            type="button"
                            disabled={busyActionId === c.id}
                            onClick={() => handleResolveComplaint(c.id, 'dismissed')}
                            className="min-h-[36px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-bg)] text-[var(--karya-text-muted)] px-3 py-1.5 text-xs font-semibold"
                          >
                            إغلاق بدون إجراء
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {tab === 'catalog' && (
        <AdminCatalogManager catalog={catalog} onRefresh={loadAdminData} />
      )}

      {tab === 'settings' && (
        <form
          onSubmit={handleSavePlatformSettings}
          className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] shadow-xs p-5 sm:p-6 space-y-5 max-w-3xl"
        >
          <div>
            <h2 className="text-lg font-extrabold text-[var(--karya-primary)]">
              إعدادات السياسة والضمانة المالية والأسعار
            </h2>
            <p className="text-xs text-[var(--karya-text-muted)] mt-0.5">
              تتحكم هذه القواعد في خيارات الضمانة المالية، شرط أقدمية رخصة السياقة، وتنبيهات الأسعار عبر المنصة.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-bold text-[var(--karya-primary)] mb-1">
                الحد الأقصى للضمانة المالية (درهم)
              </label>
              <input
                type="number"
                min={0}
                max={3000}
                step={500}
                value={settingsDraft.max_deposit_amount}
                onChange={(e) => {
                  const max = Math.min(3000, Math.max(0, Number(e.target.value)));
                  setSettingsDraft((prev) => ({
                    ...prev,
                    max_deposit_amount: max,
                    deposit_options: prev.deposit_options.filter((v) => v <= max),
                  }));
                }}
                className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] px-3 py-2 text-sm font-mono-tabular focus:border-[var(--karya-action)] focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[var(--karya-primary)] mb-1">
                الحد الأدنى لأقدمية رخصة السياقة (بالسنوات)
              </label>
              <input
                type="number"
                min={1}
                max={10}
                value={settingsDraft.min_license_years}
                onChange={(e) =>
                  setSettingsDraft((prev) => ({
                    ...prev,
                    min_license_years: Math.max(1, Number(e.target.value)),
                  }))
                }
                className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] px-3 py-2 text-sm font-mono-tabular focus:border-[var(--karya-action)] focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[var(--karya-primary)] mb-1">
                نسبة تنبيه ارتفاع السعر عن متوسط السوق (%)
              </label>
              <input
                type="number"
                min={5}
                max={100}
                value={settingsDraft.price_alert_threshold_pct}
                onChange={(e) =>
                  setSettingsDraft((prev) => ({
                    ...prev,
                    price_alert_threshold_pct: Math.max(5, Number(e.target.value)),
                  }))
                }
                className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] px-3 py-2 text-sm font-mono-tabular focus:border-[var(--karya-action)] focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[var(--karya-primary)] mb-1">
                الحد الأدنى لحجم العينة لمقارنة السوق
              </label>
              <input
                type="number"
                min={2}
                max={20}
                value={settingsDraft.price_alert_min_sample}
                onChange={(e) =>
                  setSettingsDraft((prev) => ({
                    ...prev,
                    price_alert_min_sample: Math.max(2, Number(e.target.value)),
                  }))
                }
                className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] px-3 py-2 text-sm font-mono-tabular focus:border-[var(--karya-action)] focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[var(--karya-primary)] mb-1">
                نسبة تسبيق تأكيد الحجز الافتراضية (مثال: 0.10 = 10%)
              </label>
              <input
                type="number"
                step={0.01}
                min={0.05}
                max={0.5}
                value={settingsDraft.default_commission_rate}
                onChange={(e) =>
                  setSettingsDraft((prev) => ({
                    ...prev,
                    default_commission_rate: Math.min(0.5, Math.max(0.05, Number(e.target.value))),
                  }))
                }
                className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] px-3 py-2 text-sm font-mono-tabular focus:border-[var(--karya-action)] focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-[var(--karya-primary)] mb-1">
                فلاتر الأسعار اليومية السريعة للعملاء (مفصولة بفاصلة)
              </label>
              <input
                type="text"
                dir="ltr"
                value={settingsDraft.quick_price_filters.join(', ')}
                onChange={(e) => {
                  const nums = e.target.value
                    .split(',')
                    .map((s) => Number(s.trim()))
                    .filter((n) => !Number.isNaN(n) && n > 0);
                  if (nums.length > 0) {
                    setSettingsDraft((prev) => ({ ...prev, quick_price_filters: nums }));
                  }
                }}
                className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] px-3 py-2 text-sm font-mono focus:border-[var(--karya-action)] focus:outline-none"
              />
            </div>
          </div>

          <div className="rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] p-3 text-xs leading-relaxed text-[var(--karya-text-muted)]">
            يختار الشريك بنفسه أي مبلغ من 0 إلى الحد الأقصى أعلاه. القيم 0 و1000 و2000 و3000 لم تعد قيوداً أو قائمة مغلقة؛ إنها أمثلة إرشادية فقط.
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <label className="flex items-center gap-2 rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] p-3 text-xs font-bold text-[var(--karya-primary)] cursor-pointer">
              <input
                type="checkbox"
                checked={settingsDraft.allow_check_guarantee}
                onChange={(e) =>
                  setSettingsDraft((prev) => ({ ...prev, allow_check_guarantee: e.target.checked }))
                }
                className="w-4 h-4 accent-[var(--karya-action)]"
              />
              <span>تفعيل شيك الضمان (غير معتمد حالياً)</span>
            </label>
          </div>

          <div>
            <label className="block text-xs font-bold text-[var(--karya-primary)] mb-1">
              نص سياسة شيك الضمان المعروض في المنصة
            </label>
            <input
              type="text"
              value={settingsDraft.cheque_policy_note}
              onChange={(e) =>
                setSettingsDraft((prev) => ({ ...prev, cheque_policy_note: e.target.value }))
              }
              className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] px-3 py-2 text-xs focus:border-[var(--karya-action)] focus:outline-none"
            />
          </div>

          {settingsFeedback && (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-xs text-emerald-800 font-bold">
              {settingsFeedback}
            </div>
          )}

          <div className="flex items-center justify-end pt-2 border-t border-[var(--karya-border)]">
            <button
              type="submit"
              disabled={savingSettings}
              className="min-h-[44px] rounded-xl bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] disabled:opacity-60 text-white px-5 py-2.5 text-xs sm:text-sm font-extrabold inline-flex items-center gap-2"
            >
              {savingSettings && <Loader2 className="w-4 h-4 animate-spin" />}
              <span>حفظ وتحديث إعدادات السياسة</span>
            </button>
          </div>
        </form>
      )}

      {tab === 'audit' && (
        <div className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] shadow-xs overflow-hidden">
          {auditLogs.length === 0 ? (
            <div className="p-10 text-center text-sm text-[var(--karya-text-muted)]">
              لا توجد عمليات مسجلة في سجل التدقيق بعد.
            </div>
          ) : (
            <div className="divide-y divide-[var(--karya-border)]">
              {auditLogs.map((log) => (
                <div
                  key={log.id}
                  className="p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                >
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-bold text-[var(--karya-primary)]">
                        {log.action}
                      </span>
                      <span className="rounded bg-[var(--karya-bg)] border border-[var(--karya-border)] px-2 py-0.5 text-[11px] font-bold text-[var(--karya-text-muted)]">
                        {log.actor_role} · {log.entity_type}
                      </span>
                    </div>
                    {log.details && (
                      <div className="text-[11px] text-[var(--karya-text-muted)] font-mono truncate max-w-2xl">
                        {JSON.stringify(log.details)}
                      </div>
                    )}
                  </div>
                  <div className="text-[11px] text-[var(--karya-text-muted)] font-mono-tabular shrink-0">
                    {new Date(log.created_at).toLocaleString('ar-MA')}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {receiptPreview && (
        <div
          className="fixed inset-0 z-50 bg-[#173B57]/70 backdrop-blur-xs flex items-center justify-center p-4"
          dir="rtl"
          role="dialog"
          aria-modal="true"
          aria-labelledby="receipt-preview-title"
          onClick={() => setReceiptPreview(null)}
        >
          <div
            ref={receiptDialogRef}
            className="bg-[var(--karya-surface)] rounded-xl max-w-2xl w-full overflow-hidden shadow-2xl border border-[var(--karya-border)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--karya-border)]">
              <div className="space-y-0.5 min-w-0">
                <div id="receipt-preview-title" className="font-extrabold text-sm text-[var(--karya-primary)] truncate">
                  وصل التحويل البنكي — <span className="font-mono-tabular">{receiptPreview.bookingCode}</span>
                </div>
                <div className="text-xs text-[var(--karya-text-muted)] flex flex-wrap items-center gap-2">
                  <span>{receiptPreview.customerName}</span>
                  <span>·</span>
                  <span>{receiptPreview.bankCode || 'بنك غير محدد'}</span>
                  <span>·</span>
                  <span className="font-mono-tabular font-bold text-[var(--karya-action)]">
                    المبلغ المطلوب (10%): {formatDH(receiptPreview.commissionAmount)}
                  </span>
                </div>
              </div>
              <button
                ref={receiptCloseRef}
                type="button"
                onClick={() => setReceiptPreview(null)}
                aria-label="إغلاق المعاينة"
                className="p-1.5 rounded-lg text-[var(--karya-text-muted)] hover:bg-[var(--karya-bg)] hover:text-[var(--karya-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 bg-[var(--karya-bg)] flex flex-col items-center justify-center gap-3 max-h-[68vh] overflow-auto">
              {receiptPreview.isPdf ? (
                <a
                  href={receiptPreview.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-xl bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] text-white px-5 py-2.5 text-sm font-bold inline-flex items-center gap-2"
                >
                  <FileText className="w-4 h-4" />
                  <span>فتح ملف الوصل (PDF)</span>
                </a>
              ) : (
                <img
                  src={receiptPreview.url}
                  alt={`وصل التحويل ${receiptPreview.bookingCode}`}
                  className="max-h-[58vh] w-auto rounded-xl object-contain border border-[var(--karya-border)] bg-[var(--karya-surface)]"
                />
              )}
              <a
                href={receiptPreview.url}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs font-semibold text-[var(--karya-action)] hover:underline"
              >
                فتح في نافذة مستقلة
              </a>
            </div>

            <div className="px-5 py-3.5 border-t border-[var(--karya-border)] bg-[var(--karya-surface)] flex flex-wrap items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => setReceiptPreview(null)}
                className="min-h-[40px] rounded-lg border border-[var(--karya-border)] px-4 py-2 text-xs font-bold text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]"
              >
                إغلاق
              </button>
              {receiptPreview.status === 'payment_uploaded' && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={Boolean(busyActionId)}
                    onClick={() => {
                      const target = bookings.find((b) => b.id === receiptPreview.bookingId);
                      setReceiptPreview(null);
                      if (target) openRejectPaymentModal(target);
                    }}
                    className="min-h-[40px] rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 disabled:opacity-60 text-red-700 px-4 py-2 text-xs font-bold inline-flex items-center gap-1.5 transition-colors"
                  >
                    <XCircle className="w-4 h-4" />
                    <span>رفض الوصل</span>
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(busyActionId)}
                    onClick={() => {
                      const target = bookings.find((b) => b.id === receiptPreview.bookingId);
                      setReceiptPreview(null);
                      if (target) {
                        setVerifyConfirmBooking(target);
                      } else {
                        handleVerifyPayment(receiptPreview.bookingId, receiptPreview.bookingCode);
                      }
                    }}
                    className="min-h-[40px] rounded-lg bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] disabled:opacity-60 text-white px-5 py-2 text-xs sm:text-sm font-extrabold inline-flex items-center gap-1.5 transition-colors"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>تأكيد استلام الوصل الآن</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {verifyConfirmBooking && (
        <div
          className="fixed inset-0 z-50 bg-[#173B57]/60 backdrop-blur-xs flex items-center justify-center p-4"
          dir="rtl"
          role="dialog"
          aria-modal="true"
          aria-labelledby="verify-payment-modal-title"
          onClick={() => !busyActionId && setVerifyConfirmBooking(null)}
        >
          <div
            ref={verifyModalRef}
            className="bg-[var(--karya-surface)] w-full max-w-md rounded-2xl border border-[var(--karya-border)] shadow-2xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <h3 id="verify-payment-modal-title" className="text-base font-extrabold text-[var(--karya-primary)]">
                تأكيد استلام الدفعة
              </h3>
              <button
                ref={verifyCloseRef}
                type="button"
                disabled={Boolean(busyActionId)}
                onClick={() => setVerifyConfirmBooking(null)}
                aria-label="إغلاق"
                className="p-1 rounded-lg text-[var(--karya-text-muted)] hover:bg-[var(--karya-bg)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] p-3.5 text-xs space-y-1.5">
              <div>
                رمز الحجز: <strong className="font-mono-tabular text-[var(--karya-primary)]">{verifyConfirmBooking.booking_code}</strong>
              </div>
              <div>
                العميل: <strong>{verifyConfirmBooking.customer_name}</strong>
              </div>
              <div>
                مبلغ العربون المستحق:{' '}
                <strong className="font-mono-tabular text-[var(--karya-action)]">
                  {formatDH(Number(verifyConfirmBooking.commission_amount))}
                </strong>
              </div>
              {verifyConfirmBooking.transfer_reference && (
                <div>
                  مرجع التحويل:{' '}
                  <strong dir="ltr" className="font-mono">
                    {verifyConfirmBooking.transfer_reference}
                  </strong>
                </div>
              )}
            </div>

            <p className="text-xs text-[var(--karya-text-muted)] leading-relaxed">
              سيتم نقل الحجز إلى حالة «تم تأكيد الدفع» وكشف بيانات التواصل للوكالة الشريكة لمتابعة التسليم.
            </p>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--karya-border)]">
              <button
                type="button"
                disabled={Boolean(busyActionId)}
                onClick={() => setVerifyConfirmBooking(null)}
                className="min-h-[38px] rounded-xl border border-[var(--karya-border)] px-4 py-2 text-xs font-bold text-[var(--karya-text-muted)]"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={Boolean(busyActionId)}
                onClick={() => handleVerifyPayment(verifyConfirmBooking.id, verifyConfirmBooking.booking_code)}
                className="min-h-[38px] rounded-xl bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] disabled:opacity-60 text-white px-4 py-2 text-xs font-bold inline-flex items-center gap-1.5"
              >
                {busyActionId === verifyConfirmBooking.id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>اعتماد وتأكيد الاستلام</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {rejectModalBooking && (
        <div
          className="fixed inset-0 z-50 bg-[#173B57]/60 backdrop-blur-xs flex items-center justify-center p-4"
          dir="rtl"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reject-payment-modal-title"
          onClick={() => !busyActionId && setRejectModalBooking(null)}
        >
          <div
            ref={rejectModalRef}
            className="bg-[var(--karya-surface)] w-full max-w-lg rounded-2xl border border-[var(--karya-border)] shadow-2xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <h3 id="reject-payment-modal-title" className="text-base font-extrabold text-red-700">
                رفض وصل التحويل — <span className="font-mono-tabular">{rejectModalBooking.booking_code}</span>
              </h3>
              <button
                ref={rejectCloseRef}
                type="button"
                disabled={Boolean(busyActionId)}
                onClick={() => setRejectModalBooking(null)}
                aria-label="إغلاق"
                className="p-1 rounded-lg text-[var(--karya-text-muted)] hover:bg-[var(--karya-bg)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleRejectPayment} className="space-y-4">
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                سيُعاد الحجز إلى حالة <strong>بانتظار الدفع (pending_payment)</strong> مع تمديد مهلة الرفع 24 ساعة إضافية وإظهار سبب الرفض للعميل.
              </div>

              <div>
                <label htmlFor="reject-payment-reason" className="block text-xs font-bold text-[var(--karya-primary)] mb-1.5">
                  سبب رفض الوصل *
                </label>
                <textarea
                  id="reject-payment-reason"
                  required
                  rows={3}
                  placeholder="مثال: صورة الوصل غير واضحة أو المبلغ المحول ناقص عن قيمة العربون."
                  value={rejectReason}
                  onChange={(e) => {
                    setRejectReason(e.target.value);
                    setRejectError(null);
                  }}
                  className="w-full rounded-lg border border-[var(--karya-border)] px-3 py-2 text-xs sm:text-sm text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
                />
                <div className="flex flex-wrap gap-1.5 mt-2">
                  {[
                    'صورة الوصل غير واضحة أو مقطوعة',
                    'المبلغ المحول لا يطابق مبلغ العربون',
                    'مرجع التحويل غير صحيح أو غير ظاهر',
                  ].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => {
                        setRejectReason(preset);
                        setRejectError(null);
                      }}
                      className="rounded-lg border border-[var(--karya-border)] bg-[var(--karya-bg)] hover:bg-[var(--karya-surface-muted)] px-2.5 py-1 text-[11px] font-semibold text-[var(--karya-primary)]"
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>

              {rejectError && (
                <div role="alert" className="rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700 font-semibold">
                  {rejectError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--karya-border)]">
                <button
                  type="button"
                  disabled={Boolean(busyActionId)}
                  onClick={() => setRejectModalBooking(null)}
                  className="min-h-[38px] rounded-xl border border-[var(--karya-border)] px-4 py-2 text-xs font-bold text-[var(--karya-text-muted)]"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={Boolean(busyActionId)}
                  className="min-h-[38px] rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white px-4 py-2 text-xs font-bold inline-flex items-center gap-1.5"
                >
                  {busyActionId === rejectModalBooking.id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>تأكيد رفض الوصل</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {disputeModalBooking && (
        <div
          className="fixed inset-0 z-50 bg-[#173B57]/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          dir="rtl"
          role="dialog"
          aria-modal="true"
          aria-labelledby="resolve-dispute-modal-title"
          onClick={() => !busyActionId && setDisputeModalBooking(null)}
        >
          <div
            ref={disputeModalRef}
            className="bg-[var(--karya-surface)] w-full sm:max-w-xl rounded-t-2xl sm:rounded-2xl border border-[var(--karya-border)] shadow-2xl max-h-[92vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--karya-border)]">
              <div>
                <h3 id="resolve-dispute-modal-title" className="text-base font-extrabold text-[var(--karya-primary)]">
                  حسم النزاع المالي — <span className="font-mono-tabular">{disputeModalBooking.booking_code}</span>
                </h3>
                <p className="text-xs text-[var(--karya-text-muted)] mt-0.5">
                  يدعم القرارات المعتمدة في النظام المالي فقط مع تطبيق معادلة التسوية المحاسبية.
                </p>
              </div>
              <button
                ref={disputeCloseRef}
                type="button"
                disabled={Boolean(busyActionId)}
                onClick={() => setDisputeModalBooking(null)}
                aria-label="إغلاق"
                className="p-1.5 rounded-lg text-[var(--karya-text-muted)] hover:bg-[var(--karya-bg)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleResolveDispute} className="overflow-y-auto p-5 space-y-4">
              <div className="rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] p-3.5 text-xs grid grid-cols-2 gap-2">
                <div>
                  العميل: <strong>{disputeModalBooking.customer_name}</strong>
                </div>
                <div>
                  الوكالة: <strong>{disputeModalBooking.agency_name || '—'}</strong>
                </div>
                <div>
                  إجمالي الكراء:{' '}
                  <strong className="font-mono-tabular">{formatDH(Number(disputeModalBooking.total_amount))}</strong>
                </div>
                <div>
                  عربون المنصة محل النزاع:{' '}
                  <strong className="font-mono-tabular text-[var(--karya-action)]">
                    {formatDH(Number(disputeModalBooking.commission_amount))}
                  </strong>
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-bold text-[var(--karya-primary)]">نوع قرار حسم النزاع *</div>
                {(
                  [
                    {
                      value: 'resolved_agency' as const,
                      title: 'حسم لصالح الوكالة (resolved_agency)',
                      desc: `الاحتفاظ بكامل العربون (${formatDH(Number(disputeModalBooking.commission_amount))}) وإنهاء الحجز كمكتمل.`,
                    },
                    {
                      value: 'resolved_customer' as const,
                      title: 'حسم لصالح العميل (resolved_customer)',
                      desc: `استرداد كامل العربون للعميل (${formatDH(Number(disputeModalBooking.commission_amount))}) وإنشاء أمر استرجاع معلق.`,
                    },
                    {
                      value: 'resolved_split' as const,
                      title: 'تقسيم العربون بين الطرفين (resolved_split)',
                      desc: 'تحديد جزء مسترجع للعميل (بالمبلغ أو النسبة المئوية) مع الاحتفاظ بالمتبقي.',
                    },
                  ]
                ).map((opt) => (
                  <label
                    key={opt.value}
                    className={`block rounded-xl border p-3 cursor-pointer transition-colors ${
                      disputeResolution === opt.value
                        ? 'border-[var(--karya-action)] bg-[var(--karya-action-soft)]'
                        : 'border-[var(--karya-border)] bg-[var(--karya-surface)]'
                    }`}
                  >
                    <div className="flex items-start gap-2.5">
                      <input
                        type="radio"
                        name="dispute-resolution-type"
                        value={opt.value}
                        checked={disputeResolution === opt.value}
                        onChange={() => {
                          setDisputeResolution(opt.value);
                          setDisputeError(null);
                        }}
                        className="mt-0.5 accent-[var(--karya-action)]"
                      />
                      <div className="space-y-0.5">
                        <div className="text-xs font-bold text-[var(--karya-primary)]">{opt.title}</div>
                        <div className="text-[11px] text-[var(--karya-text-muted)]">{opt.desc}</div>
                      </div>
                    </div>
                  </label>
                ))}
              </div>

              {disputeResolution === 'resolved_split' && (() => {
                const commTotal = Number(disputeModalBooking.commission_amount || 0);
                const previewRefund =
                  disputeSplitMode === 'percent'
                    ? Math.round(((commTotal * Number(disputePercentInput || 0)) / 100) * 100) / 100
                    : Math.round(Number(disputeRefundInput || 0) * 100) / 100;
                const previewRetained = Math.max(0, Math.round((commTotal - previewRefund) * 100) / 100);
                return (
                  <div className="rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] p-3.5 space-y-3">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setDisputeSplitMode('amount')}
                        className={`px-3 py-1 rounded-lg text-xs font-bold ${
                          disputeSplitMode === 'amount'
                            ? 'bg-[var(--karya-primary)] text-white'
                            : 'bg-[var(--karya-surface)] border border-[var(--karya-border)] text-[var(--karya-text-muted)]'
                        }`}
                      >
                        تحديد بالمبلغ (درهم)
                      </button>
                      <button
                        type="button"
                        onClick={() => setDisputeSplitMode('percent')}
                        className={`px-3 py-1 rounded-lg text-xs font-bold ${
                          disputeSplitMode === 'percent'
                            ? 'bg-[var(--karya-primary)] text-white'
                            : 'bg-[var(--karya-surface)] border border-[var(--karya-border)] text-[var(--karya-text-muted)]'
                        }`}
                      >
                        تحديد بالنسبة المئوية (%)
                      </button>
                    </div>

                    {disputeSplitMode === 'amount' ? (
                      <div>
                        <label htmlFor="dispute-refund-amount" className="block text-xs font-bold text-[var(--karya-primary)] mb-1">
                          مبلغ الاسترداد للعميل (درهم) — يجب أن يكون أقل من {formatDH(commTotal)}
                        </label>
                        <input
                          id="dispute-refund-amount"
                          type="number"
                          step="0.01"
                          min="0.01"
                          max={Math.max(0.01, commTotal - 0.01)}
                          dir="ltr"
                          value={disputeRefundInput}
                          onChange={(e) => {
                            setDisputeRefundInput(e.target.value);
                            setDisputeError(null);
                          }}
                          className="w-full min-h-[40px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-surface)] px-3 py-2 text-sm font-mono-tabular"
                        />
                      </div>
                    ) : (
                      <div>
                        <label htmlFor="dispute-refund-percent" className="block text-xs font-bold text-[var(--karya-primary)] mb-1">
                          نسبة الاسترداد للعميل من العربون (%) — من 1% إلى 99%
                        </label>
                        <input
                          id="dispute-refund-percent"
                          type="number"
                          step="1"
                          min="1"
                          max="99"
                          dir="ltr"
                          value={disputePercentInput}
                          onChange={(e) => {
                            setDisputePercentInput(e.target.value);
                            setDisputeError(null);
                          }}
                          className="w-full min-h-[40px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-surface)] px-3 py-2 text-sm font-mono-tabular"
                        />
                      </div>
                    )}

                    <div className="text-xs text-[var(--karya-text-muted)] flex flex-wrap items-center gap-3 font-mono-tabular">
                      <span>
                        حصة الاسترداد للعميل: <strong className="text-[var(--karya-action)]">{formatDH(Number.isFinite(previewRefund) ? previewRefund : 0)}</strong>
                      </span>
                      <span>·</span>
                      <span>
                        المتبقي للمنصة: <strong className="text-[var(--karya-primary)]">{formatDH(Number.isFinite(previewRetained) ? previewRetained : 0)}</strong>
                      </span>
                    </div>
                  </div>
                );
              })()}

              <div>
                <label htmlFor="dispute-resolution-notes" className="block text-xs font-bold text-[var(--karya-primary)] mb-1">
                  ملاحظات وقرار الإدارة (إلزامي للتوثيق) *
                </label>
                <textarea
                  id="dispute-resolution-notes"
                  required
                  rows={3}
                  placeholder="اذكر ملخص التحقق والمبرر المالي للقرار..."
                  value={disputeReason}
                  onChange={(e) => {
                    setDisputeReason(e.target.value);
                    setDisputeError(null);
                  }}
                  className="w-full rounded-lg border border-[var(--karya-border)] px-3 py-2 text-xs sm:text-sm text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
                />
              </div>

              <label className="flex items-start gap-2 rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] p-3 text-xs font-semibold text-[var(--karya-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={disputeConfirmed}
                  onChange={(e) => {
                    setDisputeConfirmed(e.target.checked);
                    setDisputeError(null);
                  }}
                  className="mt-0.5 w-4 h-4 accent-[var(--karya-action)]"
                />
                <span>أؤكد اعتماد قرار حسم النزاع وتطبيق الأثر المالي المترتب عليه نهائياً.</span>
              </label>

              {disputeError && (
                <div role="alert" className="rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700 font-semibold">
                  {disputeError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--karya-border)]">
                <button
                  type="button"
                  disabled={Boolean(busyActionId)}
                  onClick={() => setDisputeModalBooking(null)}
                  className="min-h-[40px] rounded-xl border border-[var(--karya-border)] px-4 py-2 text-xs font-bold text-[var(--karya-text-muted)]"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={Boolean(busyActionId)}
                  className="min-h-[40px] rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white px-5 py-2 text-xs font-bold inline-flex items-center gap-1.5"
                >
                  {busyActionId === disputeModalBooking.id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>اعتماد حسم النزاع</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {payoutModalTarget && (
        <div
          className="fixed inset-0 z-50 bg-[#173B57]/60 backdrop-blur-xs flex items-center justify-center p-4"
          dir="rtl"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mark-payout-modal-title"
          onClick={() => !busyActionId && setPayoutModalTarget(null)}
        >
          <div
            ref={payoutModalRef}
            className="bg-[var(--karya-surface)] w-full max-w-lg rounded-2xl border border-[var(--karya-border)] shadow-2xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <h3 id="mark-payout-modal-title" className="text-base font-extrabold text-[var(--karya-primary)]">
                توثيق إرسال تحويل استرجاع يدوياً
              </h3>
              <button
                ref={payoutCloseRef}
                type="button"
                disabled={Boolean(busyActionId)}
                onClick={() => setPayoutModalTarget(null)}
                aria-label="إغلاق"
                className="p-1 rounded-lg text-[var(--karya-text-muted)] hover:bg-[var(--karya-bg)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleMarkPayoutSent} className="space-y-4">
              <div className="rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] p-3.5 text-xs space-y-1.5">
                <div>
                  المستفيد: <strong>{payoutModalTarget.recipient_name}</strong>
                </div>
                <div>
                  البنك / القناة: <strong>{payoutModalTarget.recipient_bank}</strong>
                </div>
                <div>
                  رقم الحساب:{' '}
                  <strong dir="ltr" className="font-mono">
                    {payoutModalTarget.recipient_rib}
                  </strong>
                </div>
                <div>
                  المبلغ الواجب تحويله:{' '}
                  <strong className="font-mono-tabular text-[var(--karya-action)]">
                    {formatDH(Number(payoutModalTarget.amount))}
                  </strong>
                </div>
              </div>

              <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900">
                هذا الإجراء يسجّل رقم المرجع البنكي لتحويل يدوي نفذته بالفعل خارج المنصة، ولا يقوم بأي تحويل مالي آلي.
              </div>

              <div>
                <label htmlFor="payout-bank-ref-input" className="block text-xs font-bold text-[var(--karya-primary)] mb-1">
                  مرجع التحويل البنكي الفعلي (External Reference) *
                </label>
                <input
                  id="payout-bank-ref-input"
                  type="text"
                  required
                  dir="ltr"
                  placeholder="مثال: VIR-CIH-20261202-9914"
                  value={payoutTransferRef}
                  onChange={(e) => {
                    setPayoutTransferRef(e.target.value);
                    setPayoutActionError(null);
                  }}
                  className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] px-3 py-2 text-sm font-mono text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
                />
              </div>

              <label className="flex items-start gap-2 rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] p-3 text-xs font-semibold text-[var(--karya-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={payoutManualAck}
                  onChange={(e) => {
                    setPayoutManualAck(e.target.checked);
                    setPayoutActionError(null);
                  }}
                  className="mt-0.5 w-4 h-4 accent-[var(--karya-action)]"
                />
                <span>أؤكد أنني نفذت التحويل يدوياً عبر البنك/وكالة التحويل وأن المرجع المدخل يطابق وصل التحويل الفعلي.</span>
              </label>

              {payoutActionError && (
                <div role="alert" className="rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700 font-semibold">
                  {payoutActionError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--karya-border)]">
                <button
                  type="button"
                  disabled={Boolean(busyActionId)}
                  onClick={() => setPayoutModalTarget(null)}
                  className="min-h-[40px] rounded-xl border border-[var(--karya-border)] px-4 py-2 text-xs font-bold text-[var(--karya-text-muted)]"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={Boolean(busyActionId)}
                  className="min-h-[40px] rounded-xl bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] disabled:opacity-60 text-white px-5 py-2 text-xs font-bold inline-flex items-center gap-1.5"
                >
                  {busyActionId === payoutModalTarget.id && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>تأكيد تسجيل التحويل اليدوي</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
};

/* ============================================================================
   CENTRAL ECONOMIC CAR CATALOG MANAGER (ADMIN ONLY)
   ============================================================================ */
const AdminCatalogManager: React.FC<{
  catalog: CatalogCar[];
  onRefresh: () => void;
}> = ({ catalog, onRefresh }) => {
  const [showAddModal, setShowAddModal] = useState(false);
  const [brandFilter, setBrandFilter] = useState<string>('all');
  const [catalogSearch, setCatalogSearch] = useState('');
  const [brand, setBrand] = useState('Dacia');
  const [model, setModel] = useState('');
  const [category, setCategory] = useState('Économique');
  const [seats, setSeats] = useState(5);
  const [defaultFuel, setDefaultFuel] = useState<FuelType>('diesel');
  const [defaultTransmission, setDefaultTransmission] =
    useState<TransmissionType>('manual');
  const [imageUrlInput, setImageUrlInput] = useState('');
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [compressing, setCompressing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const catalogModalRef = useRef<HTMLDivElement | null>(null);
  const catalogCloseRef = useRef<HTMLButtonElement | null>(null);

  const brands = useMemo(
    () => Array.from(new Set(catalog.map((c) => c.brand))).sort(),
    [catalog],
  );

  const filtered = useMemo(() => {
    const q = catalogSearch.trim().toLowerCase();
    return catalog.filter((c) => {
      if (brandFilter !== 'all' && c.brand !== brandFilter) return false;
      if (q) {
        const hay = `${c.brand} ${c.model} ${c.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [catalog, brandFilter, catalogSearch]);

  const handlePhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const rawFile = e.target.files?.[0];
    if (!rawFile) return;

    setCompressing(true);
    setErrorMsg(null);

    try {
      const result = await compressImageFile(rawFile, {
        maxWidth: 1280,
        maxHeight: 960,
        quality: 0.8,
      });
      setImageFile(result.file);
      setImagePreview(URL.createObjectURL(result.file));
      setFeedback(`تم تجهيز الصورة (${formatFileSize(result.compressedBytes)})`);
    } finally {
      setCompressing(false);
    }
  };

  const openAddModal = () => {
    setErrorMsg(null);
    setFeedback(null);
    setShowAddModal(true);
  };

  const closeAddModal = () => {
    if (saving) return;
    setShowAddModal(false);
    setErrorMsg(null);
  };

  const handleAddModel = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setFeedback(null);

    if (!brand.trim() || !model.trim()) {
      setErrorMsg('يرجى تحديد الماركة واسم الموديل.');
      return;
    }

    setSaving(true);
    try {
      let imageBase64: string | undefined;
      let imageMime: string | undefined;

      if (imageFile) {
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || ''));
          reader.onerror = () => reject(new Error('تعذر قراءة ملف الصورة.'));
          reader.readAsDataURL(imageFile);
        });
        const commaIdx = dataUrl.indexOf(',');
        imageBase64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
        imageMime = imageFile.type || 'image/jpeg';
      }

      await adminFetchJson('/api/admin/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'upsert_catalog_car',
          payload: {
            brand: brand.trim(),
            model: model.trim(),
            category,
            seats,
            defaultFuel,
            defaultTransmission,
            imageUrl: imageUrlInput.trim() || undefined,
            imageBase64,
            imageMime,
          },
        }),
      });

      setModel('');
      setImageFile(null);
      setImagePreview(null);
      setImageUrlInput('');
      setShowAddModal(false);
      setFeedback('تمت إضافة الموديل إلى الكتالوج المركزي بنجاح.');
      onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر حفظ الموديل في الكتالوج.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteModel = async (item: CatalogCar) => {
    setErrorMsg(null);
    setFeedback(null);
    try {
      await adminFetchJson('/api/admin/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'delete_catalog_car',
          payload: { catalogId: item.id },
        }),
      });
      setFeedback(`تم حذف ${item.brand} ${item.model} من الكتالوج.`);
      onRefresh();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'تعذر حذف الموديل.');
    }
  };

  useModalAccessibility({
    isOpen: showAddModal,
    onClose: () => {
      if (!saving) {
        setShowAddModal(false);
        setErrorMsg(null);
      }
    },
    containerRef: catalogModalRef,
    initialFocusRef: catalogCloseRef,
    canClose: !saving,
  });

  const previewImageSrc = imagePreview || imageUrlInput.trim() || null;

  return (
    <div className="space-y-5">
      {/* Clean Header Bar */}
      <div className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] shadow-xs p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <h2 className="text-base sm:text-lg font-extrabold text-[var(--karya-primary)]">
              الكتالوج المركزي للسيارات
            </h2>
            <span className="font-mono-tabular text-xs font-bold rounded-lg bg-[var(--karya-bg)] border border-[var(--karya-border)] text-[var(--karya-action)] px-2.5 py-0.5">
              {catalog.length} موديل
            </span>
          </div>
          <p className="text-xs text-[var(--karya-text-muted)] mt-0.5">
            مكتبة صور موحدة عالية الجودة تختار منها الوكالات سياراتها مباشرة
          </p>
        </div>

        <button
          type="button"
          onClick={openAddModal}
          className="min-h-[42px] rounded-xl bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] disabled:opacity-60 text-white px-4 py-2 text-xs sm:text-sm font-bold inline-flex items-center gap-1.5 transition-colors"
        >
          <Plus className="w-4 h-4" />
          <span>إضافة موديل للكتالوج</span>
        </button>
      </div>

      {/* Feedback / Error Banner outside modal */}
      {!showAddModal && errorMsg && (
        <div role="alert" className="rounded-xl bg-red-50 border border-red-200 px-4 py-2.5 text-xs text-red-700 flex items-center justify-between gap-2">
          <span>{errorMsg}</span>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            aria-label="إخفاء التنبيه"
            className="text-red-500 hover:text-red-700 p-1"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
      {!showAddModal && feedback && (
        <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-4 py-2.5 text-xs text-emerald-800 flex items-center justify-between gap-2">
          <span>{feedback}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="إخفاء التنبيه"
            className="text-emerald-600 hover:text-emerald-800 p-1"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Search & Brand Filter Bar */}
      <div className="space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center gap-3">
          <div className="relative flex-1 max-w-md">
            <Search className="w-4 h-4 text-[var(--karya-text-muted)] absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={catalogSearch}
              onChange={(e) => setCatalogSearch(e.target.value)}
              placeholder="ابحث بالماركة أو الموديل (مثال: Clio, Sandero...)"
              className="w-full min-h-[40px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-surface)] pr-9 pl-3 py-2 text-xs text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
            />
          </div>
          <div className="text-xs text-[var(--karya-text-muted)] font-mono-tabular">
            عرض {filtered.length} من {catalog.length} موديل
          </div>
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          <button
            type="button"
            onClick={() => setBrandFilter('all')}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-colors ${
              brandFilter === 'all'
                ? 'bg-[var(--karya-primary)] text-white'
                : 'bg-[var(--karya-surface)] border border-[var(--karya-border)] text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]'
            }`}
          >
            كل الشركات ({catalog.length})
          </button>
          {brands.map((b) => (
            <button
              key={b}
              type="button"
              onClick={() => setBrandFilter(b)}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold whitespace-nowrap transition-colors ${
                brandFilter === b
                  ? 'bg-[var(--karya-primary)] text-white'
                  : 'bg-[var(--karya-surface)] border border-[var(--karya-border)] text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]'
              }`}
            >
              {b}
            </button>
          ))}
        </div>

        {filtered.length === 0 ? (
          <div className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] p-10 text-center text-sm text-[var(--karya-text-muted)]">
            لا توجد موديلات مطابقة للبحث الحالي في الكتالوج.
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
            {filtered.map((item) => (
              <div
                key={item.id}
                className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] shadow-xs overflow-hidden flex flex-col"
              >
                <div className="aspect-[16/10] bg-[var(--karya-surface-muted)]">
                  <img
                    src={item.image_url}
                    alt={`${item.brand} ${item.model}`}
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="p-3.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-bold text-[var(--karya-primary)] truncate">
                      {item.brand} {item.model}
                    </div>
                    <div className="text-[11px] text-[var(--karya-text-muted)] truncate">
                      {item.category} · {item.seats} مقاعد
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteModel(item)}
                    aria-label={`حذف ${item.brand} ${item.model}`}
                    className="p-1.5 rounded-lg text-[var(--karya-text-muted)] hover:text-red-600 hover:bg-red-50 transition-colors shrink-0"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Add Catalog Model Modal / Bottom-Sheet */}
      {showAddModal && (
        <div
          className="fixed inset-0 z-50 bg-[#173B57]/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          dir="rtl"
          role="dialog"
          aria-modal="true"
          aria-labelledby="admin-catalog-modal-title"
          onClick={closeAddModal}
        >
          <div
            ref={catalogModalRef}
            className="bg-[var(--karya-surface)] w-full sm:max-w-2xl rounded-t-2xl sm:rounded-2xl border border-[var(--karya-border)] shadow-2xl max-h-[92vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--karya-border)]">
              <div>
                <h3 id="admin-catalog-modal-title" className="text-base font-extrabold text-[var(--karya-primary)]">
                  إضافة سيارة اقتصادية للكتالوج المركزي
                </h3>
                <p className="text-xs text-[var(--karya-text-muted)] mt-0.5">
                  أضف موديلات الكتالوج المركزي دون حد عددي ثابت
                </p>
              </div>
              <button
                ref={catalogCloseRef}
                type="button"
                disabled={saving}
                onClick={closeAddModal}
                aria-label="إغلاق النافذة"
                className="p-1.5 rounded-lg text-[var(--karya-text-muted)] hover:bg-[var(--karya-bg)] hover:text-[var(--karya-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleAddModel} className="overflow-y-auto p-5 space-y-4">
              {/* Live Image Preview */}
              <div className="rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] p-3 flex flex-col sm:flex-row items-center gap-3">
                <div className="w-full sm:w-44 aspect-[16/10] rounded-lg overflow-hidden bg-[var(--karya-surface-muted)] border border-[var(--karya-border)] flex items-center justify-center shrink-0">
                  {previewImageSrc ? (
                    <img
                      src={previewImageSrc}
                      alt="معاينة صورة الموديل"
                      className="w-full h-full object-cover"
                    />
                  ) : (
                    <span className="text-[11px] text-[var(--karya-text-muted)] px-2 text-center">
                      معاينة الصورة ستظهر هنا
                    </span>
                  )}
                </div>
                <div className="flex-1 w-full space-y-2">
                  <label className="block text-xs font-semibold text-[var(--karya-text)]">
                    صورة الموديل (رفع صورة أو رابط URL)
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="url"
                      dir="ltr"
                      placeholder="https://... (اختياري إذا تم رفع ملف)"
                      value={imageUrlInput}
                      onChange={(e) => setImageUrlInput(e.target.value)}
                      className="flex-1 min-h-[42px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-surface)] px-3 py-2 text-xs font-mono text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
                    />
                    <input
                      ref={fileRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={handlePhotoSelect}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={compressing}
                      onClick={() => fileRef.current?.click()}
                      className="min-h-[42px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-surface)] hover:bg-[var(--karya-surface-muted)] px-3 py-2 text-xs font-bold text-[var(--karya-text)] flex items-center gap-1.5 shrink-0 transition-colors"
                    >
                      <Upload className="w-3.5 h-3.5 text-[var(--karya-text-muted)]" />
                      <span>{imagePreview ? 'تغيير الصورة' : 'رفع صورة'}</span>
                    </button>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[var(--karya-text)] mb-1">الشركة (Brand)</label>
                  <input
                    required
                    list="known-economic-brands"
                    value={brand}
                    onChange={(e) => setBrand(e.target.value)}
                    placeholder="Dacia, Renault, Peugeot..."
                    className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] px-3 py-2 text-sm text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
                  />
                  <datalist id="known-economic-brands">
                    {KNOWN_ECONOMIC_BRANDS.map((b) => (
                      <option key={b} value={b} />
                    ))}
                  </datalist>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[var(--karya-text)] mb-1">الموديل (Model)</label>
                  <input
                    required
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    placeholder="Sandero Stepway, Clio 5..."
                    className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] px-3 py-2 text-sm text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[var(--karya-text)] mb-1">الفئة</label>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] px-3 py-2 text-sm text-[var(--karya-text)] bg-[var(--karya-surface)] focus:border-[var(--karya-action)] focus:outline-none"
                  >
                    <option value="Économique">اقتصادية (Économique)</option>
                    <option value="Citadine">مدينية صغيرة (Citadine)</option>
                    <option value="SUV Économique">SUV اقتصادية</option>
                    <option value="Berline Économique">سيدان اقتصادية</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[var(--karya-text)] mb-1">المقاعد</label>
                  <input
                    type="number"
                    min={2}
                    max={9}
                    value={seats}
                    onChange={(e) => setSeats(Number(e.target.value))}
                    className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] px-3 py-2 text-sm font-mono-tabular text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[var(--karya-text)] mb-1">الوقود الافتراضي</label>
                  <select
                    value={defaultFuel}
                    onChange={(e) => setDefaultFuel(e.target.value as FuelType)}
                    className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] px-3 py-2 text-sm text-[var(--karya-text)] bg-[var(--karya-surface)] focus:border-[var(--karya-action)] focus:outline-none"
                  >
                    <option value="diesel">ديزل</option>
                    <option value="essence">بنزين</option>
                    <option value="hybrid">هجين</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-[var(--karya-text)] mb-1">ناقل الحركة</label>
                  <select
                    value={defaultTransmission}
                    onChange={(e) => setDefaultTransmission(e.target.value as TransmissionType)}
                    className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] px-3 py-2 text-sm text-[var(--karya-text)] bg-[var(--karya-surface)] focus:border-[var(--karya-action)] focus:outline-none"
                  >
                    <option value="manual">يدوي</option>
                    <option value="automatic">أوتوماتيك</option>
                  </select>
                </div>
              </div>

              {errorMsg && (
                <div role="alert" className="rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">
                  {errorMsg}
                </div>
              )}
              {feedback && (
                <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs text-emerald-800">
                  {feedback}
                </div>
              )}

              <div className="pt-2 border-t border-[var(--karya-border)] flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={closeAddModal}
                  disabled={saving}
                  className="min-h-[42px] rounded-xl border border-[var(--karya-border)] px-4 py-2 text-xs font-bold text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={saving || compressing}
                  className="min-h-[42px] rounded-xl bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] disabled:opacity-60 text-white px-5 py-2 text-xs font-bold flex items-center gap-1.5 transition-colors"
                >
                  {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Plus className="w-4 h-4" />}
                  <span>إضافة للكتالوج</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};

