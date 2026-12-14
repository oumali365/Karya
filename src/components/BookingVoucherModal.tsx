import React, { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  Award,
  BadgeCheck,
  CalendarClock,
  Check,
  CheckCircle2,
  Copy,
  FileCheck2,
  Fuel,
  Gauge,
  Info,
  MapPin,
  Printer,
  QrCode,
  ShieldCheck,
  X,
} from 'lucide-react';
import { AgencyLogoBadge } from './AgencyLogoBadge';
import { formatDH, getCityLabelAr } from '../lib/supabase';
import {
  formatDaysAr,
  formatLicenseYearsLabelAr,
  getBookingStatusLabelAr,
  getDepositTierInfo,
} from '../lib/bookingPolicy';
import {
  calculateHandoverMileage,
  compareHandoverFuel,
  formatFuelLevelAr,
  HANDOVER_INSPECTION_ITEMS,
} from '../lib/handoverProtocol';
import { useModalAccessibility } from '../lib/useModalAccessibility';
import type { BookingVoucherData } from '../types/karya';

interface BookingVoucherModalProps {
  voucher: BookingVoucherData | null;
  allowZeroDeposit: boolean;
  onClose: () => void;
}

export const BookingVoucherModal: React.FC<BookingVoucherModalProps> = ({
  voucher,
  allowZeroDeposit,
  onClose,
}) => {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);

  useModalAccessibility({
    isOpen: Boolean(voucher),
    onClose,
    containerRef: panelRef,
    initialFocusRef: closeBtnRef,
  });

  useEffect(() => {
    let active = true;
    setQrDataUrl(null);
    setCopiedToken(false);

    if (!voucher?.qr_token) return;

    QRCode.toDataURL(voucher.qr_token, {
      width: 184,
      margin: 1,
      errorCorrectionLevel: 'M',
      color: {
        dark: '#173B57',
        light: '#FFFFFF',
      },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl(null);
      });

    return () => {
      active = false;
    };
  }, [voucher?.qr_token]);

  if (!voucher) return null;

  const depositInfo = getDepositTierInfo(Number(voucher.deposit_amount ?? 0));
  const isZeroDeposit = depositInfo.isZeroDeposit && allowZeroDeposit;
  const formattedDelivery = (() => {
    const dt = new Date(voucher.delivery_at);
    return Number.isNaN(dt.getTime())
      ? voucher.delivery_at
      : dt.toLocaleDateString('ar-MA', {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        });
  })();

  const formattedVerifiedAt = (() => {
    const dt = new Date(voucher.payment_verified_at);
    return Number.isNaN(dt.getTime())
      ? voucher.payment_verified_at
      : dt.toLocaleDateString('ar-MA', {
          year: 'numeric',
          month: 'short',
          day: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        });
  })();

  const handleCopyToken = async () => {
    try {
      await navigator.clipboard.writeText(voucher.qr_token);
      setCopiedToken(true);
      window.setTimeout(() => setCopiedToken(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-[2px] flex items-end sm:items-center justify-center p-0 sm:p-4 overflow-y-auto"
      dir="rtl"
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="booking-voucher-modal-title"
        className="karya-voucher-print-area bg-[var(--karya-surface)] w-full sm:max-w-2xl rounded-t-2xl sm:rounded-2xl shadow-2xl border border-[var(--karya-border)] overflow-hidden my-auto max-h-[94vh] flex flex-col"
      >
        {/* Official Atlantic Header */}
        <div className="bg-[var(--karya-primary)] text-white px-5 py-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-9 h-9 rounded-xl bg-white/10 border border-white/15 flex items-center justify-center shrink-0">
              <QrCode className="w-5 h-5 text-[var(--karya-accent)]" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h2 id="booking-voucher-modal-title" className="text-base sm:text-lg font-extrabold truncate">
                بطاقة الحجز الموثّقة
              </h2>
              <p className="text-[11px] text-slate-200 flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-300 shrink-0" aria-hidden="true" />
                <span>حجز مؤكد مالياً · مرجع رسمي عند الاستلام</span>
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <span className="font-mono-tabular text-xs font-bold bg-white/15 border border-white/20 px-2.5 py-1 rounded-lg">
              {voucher.booking_code}
            </span>
            <button
              ref={closeBtnRef}
              type="button"
              onClick={onClose}
              aria-label="إغلاق بطاقة الحجز الموثّقة"
              className="karya-voucher-no-print w-8 h-8 rounded-lg flex items-center justify-center text-slate-200 hover:bg-white/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Scrollable Voucher Body */}
        <div className="p-5 sm:p-6 space-y-5 overflow-y-auto">
          {/* Agency Identity */}
          <div className="rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <AgencyLogoBadge
                logoUrl={voucher.agency_logo_url}
                agencyName={voucher.agency_name}
                size="md"
                isActive
              />
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-sm sm:text-base font-extrabold text-[var(--karya-primary)] truncate">
                    {voucher.agency_name}
                  </span>
                  {voucher.agency_verified && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-white border border-[var(--karya-action)]/25 text-[var(--karya-primary)] px-2 py-0.5 text-[10.5px] font-bold">
                      <BadgeCheck className="w-3 h-3 text-[var(--karya-action)]" aria-hidden="true" />
                      <span>وكالة موثقة</span>
                    </span>
                  )}
                  {voucher.agency_trusted_badge && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-amber-50 border border-amber-200 text-amber-800 px-2 py-0.5 text-[10.5px] font-bold">
                      <Award className="w-3 h-3 text-amber-600" aria-hidden="true" />
                      <span>موثوقية عالية</span>
                    </span>
                  )}
                </div>
                <div className="text-xs text-[var(--karya-text-muted)] flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>{getCityLabelAr(voucher.agency_city)}</span>
                  <span aria-hidden="true">·</span>
                  <span>الحالة: {getBookingStatusLabelAr(voucher.status)}</span>
                </div>
              </div>
            </div>

            <div className="text-[11px] text-[var(--karya-text-muted)]">
              تم التحقق المالي: <strong className="text-[var(--karya-primary)]">{formattedVerifiedAt}</strong>
            </div>
          </div>

          {/* Car & Schedule Details */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs sm:text-sm">
            <div className="rounded-xl border border-[var(--karya-border)] bg-white p-3.5 space-y-1">
              <div className="text-[11px] font-semibold text-[var(--karya-text-muted)]">السيارة المحجوزة</div>
              <div className="font-extrabold text-[var(--karya-primary)]">
                {voucher.car_label}
                {voucher.car_model_year ? ` (${voucher.car_model_year})` : ''}
              </div>
              <div className="text-xs text-[var(--karya-text-muted)]">
                المدة: <strong className="text-[var(--karya-text)]">{formatDaysAr(voucher.days)}</strong>
              </div>
            </div>

            <div className="rounded-xl border border-[var(--karya-border)] bg-white p-3.5 space-y-1">
              <div className="text-[11px] font-semibold text-[var(--karya-text-muted)] flex items-center gap-1">
                <CalendarClock className="w-3.5 h-3.5" aria-hidden="true" />
                <span>موعد ومكان الاستلام</span>
              </div>
              <div className="font-bold text-[var(--karya-primary)]">{formattedDelivery}</div>
              {voucher.pickup_location && (
                <div className="text-xs text-[var(--karya-text-muted)] truncate">
                  {voucher.pickup_location}
                </div>
              )}
            </div>
          </div>

          {/* Authoritative Financial Separation (Rule 4) */}
          <div className="rounded-xl border border-[var(--karya-action)]/25 bg-[var(--karya-action-soft)]/50 p-4 space-y-3">
            <div className="text-xs font-extrabold text-[var(--karya-primary)]">
              الملخص المالي المثبت في النظام
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <div className="text-[11px] text-[var(--karya-text-muted)]">إجمالي الكراء</div>
                <div className="font-mono-tabular text-sm font-extrabold text-[var(--karya-primary)] mt-0.5">
                  {formatDH(voucher.total_amount)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[var(--karya-text-muted)]">العربون المؤكد</div>
                <div className="font-mono-tabular text-sm font-extrabold text-emerald-700 mt-0.5">
                  {formatDH(voucher.commission_amount)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[var(--karya-text-muted)]">المتبقي عند الاستلام</div>
                <div className="font-mono-tabular text-sm font-extrabold text-[var(--karya-action)] mt-0.5">
                  {formatDH(voucher.agency_payout_amount)}
                </div>
              </div>
              <div>
                <div className="text-[11px] text-[var(--karya-text-muted)]">الضمانة المالية</div>
                <div className="text-xs font-extrabold text-[var(--karya-primary)] mt-1 flex items-center gap-1">
                  <ShieldCheck className="w-3.5 h-3.5 text-[var(--karya-action)] shrink-0" aria-hidden="true" />
                  <span>{isZeroDeposit ? 'بدون ضمانة' : formatDH(voucher.deposit_amount)}</span>
                </div>
              </div>
            </div>
            <div className="text-[11px] text-[var(--karya-text-muted)] border-t border-[var(--karya-border)]/80 pt-2">
              الحد الأدنى لرخصة السياقة المطلوبة: <strong>{formatLicenseYearsLabelAr(voucher.min_license_years_required)}</strong>
              {voucher.rental_terms_snapshot ? ` · شروط الوكالة: ${voucher.rental_terms_snapshot}` : ''}
            </div>
          </div>

          {/* Mutual Digital Vehicle Handover & Return Protocol (محضر المعاينة الرقمي المعتمد) */}
          {voucher.delivery_checklist || voucher.return_checklist ? (
            <div className="rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] p-4 space-y-3.5">
              <div className="flex items-center justify-between gap-2 border-b border-[var(--karya-border)] pb-2.5">
                <div className="flex items-center gap-2">
                  <FileCheck2 className="w-4 h-4 text-[var(--karya-action)] shrink-0" aria-hidden="true" />
                  <span className="text-xs sm:text-sm font-extrabold text-[var(--karya-primary)]">
                    محضر فحص وتسليم السيارة الرقمي المعتمد
                  </span>
                </div>
                <span className="text-[10.5px] font-bold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-md">
                  مسجل بقاعدة بيانات المنصة
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                {/* Delivery Snapshot */}
                <div className="rounded-lg border border-[var(--karya-border)] bg-white p-3 space-y-2">
                  <div className="flex items-center justify-between gap-1 text-[11px] font-bold text-[var(--karya-primary)] border-b border-slate-100 pb-1.5">
                    <span>حالة السيارة عند الاستلام (التسليم)</span>
                    <span className="text-slate-400 font-normal">
                      {voucher.delivery_checklist?.recordedAt
                        ? new Date(voucher.delivery_checklist.recordedAt).toLocaleDateString('ar-MA')
                        : ''}
                    </span>
                  </div>

                  {voucher.delivery_checklist ? (
                    <div className="space-y-1.5 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="text-[var(--karya-text-muted)] flex items-center gap-1">
                          <Gauge className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                          <span>عداد الكيلومتر:</span>
                        </span>
                        <strong className="font-mono-tabular text-[var(--karya-primary)]">
                          {voucher.delivery_checklist.odometerKm
                            ? `${Number(voucher.delivery_checklist.odometerKm).toLocaleString('ar-MA')} كم`
                            : 'غير مسجل'}
                        </strong>
                      </div>

                      <div className="flex items-center justify-between">
                        <span className="text-[var(--karya-text-muted)] flex items-center gap-1">
                          <Fuel className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                          <span>مستوى الوقود:</span>
                        </span>
                        <strong className="text-[var(--karya-text)]">
                          {formatFuelLevelAr(voucher.delivery_checklist.fuelLevel)}
                        </strong>
                      </div>

                      <div className="flex items-center justify-between">
                        <span className="text-[var(--karya-text-muted)]">نقاط الفحص المؤكدة:</span>
                        <span className="font-mono-tabular text-[11px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded">
                          {voucher.delivery_checklist.checkedIds?.length ?? 0} من {HANDOVER_INSPECTION_ITEMS.length}
                        </span>
                      </div>

                      {voucher.delivery_checklist.notes && (
                        <div className="text-[11px] text-[var(--karya-text-muted)] bg-slate-50 border border-slate-100 rounded p-1.5 mt-1">
                          <strong className="text-[var(--karya-text)]">ملاحظات: </strong>
                          {voucher.delivery_checklist.notes}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="text-[11px] text-[var(--karya-text-muted)] py-2 text-center">
                      لم يتم تسجيل محضر التسليم في النظام بعد
                    </div>
                  )}
                </div>

                {/* Return Snapshot */}
                <div className="rounded-lg border border-[var(--karya-border)] bg-white p-3 space-y-2">
                  <div className="flex items-center justify-between gap-1 text-[11px] font-bold text-[var(--karya-primary)] border-b border-slate-100 pb-1.5">
                    <span>حالة السيارة عند الإرجاع</span>
                    <span className="text-slate-400 font-normal">
                      {voucher.return_checklist?.recordedAt
                        ? new Date(voucher.return_checklist.recordedAt).toLocaleDateString('ar-MA')
                        : ''}
                    </span>
                  </div>

                  {voucher.return_checklist ? (
                    <div className="space-y-1.5 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="text-[var(--karya-text-muted)] flex items-center gap-1">
                          <Gauge className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                          <span>عداد الكيلومتر:</span>
                        </span>
                        <strong className="font-mono-tabular text-[var(--karya-primary)]">
                          {voucher.return_checklist.odometerKm
                            ? `${Number(voucher.return_checklist.odometerKm).toLocaleString('ar-MA')} كم`
                            : 'غير مسجل'}
                        </strong>
                      </div>

                      <div className="flex items-center justify-between">
                        <span className="text-[var(--karya-text-muted)] flex items-center gap-1">
                          <Fuel className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
                          <span>مستوى الوقود:</span>
                        </span>
                        <strong className="text-[var(--karya-text)]">
                          {formatFuelLevelAr(voucher.return_checklist.fuelLevel)}
                        </strong>
                      </div>

                      <div className="flex items-center justify-between">
                        <span className="text-[var(--karya-text-muted)]">نقاط الفحص المؤكدة:</span>
                        <span className="font-mono-tabular text-[11px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded">
                          {voucher.return_checklist.checkedIds?.length ?? 0} من {HANDOVER_INSPECTION_ITEMS.length}
                        </span>
                      </div>

                      {voucher.return_checklist.notes && (
                        <div className="text-[11px] text-[var(--karya-text-muted)] bg-slate-50 border border-slate-100 rounded p-1.5 mt-1">
                          <strong className="text-[var(--karya-text)]">ملاحظات: </strong>
                          {voucher.return_checklist.notes}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="text-[11px] text-[var(--karya-text-muted)] py-2 text-center">
                      في انتظار إرجاع السيارة وتسجيل محضر الإغلاق
                    </div>
                  )}
                </div>
              </div>

              {/* Calculated Summary when both exist */}
              {voucher.delivery_checklist && voucher.return_checklist && (() => {
                const mileage = calculateHandoverMileage(
                  voucher.delivery_checklist?.odometerKm,
                  voucher.return_checklist?.odometerKm,
                );
                const fuelComp = compareHandoverFuel(
                  voucher.delivery_checklist?.fuelLevel,
                  voucher.return_checklist?.fuelLevel,
                );
                return (
                  <div className="rounded-lg bg-emerald-50/80 border border-emerald-200 p-2.5 text-xs flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
                      <span className="font-bold text-emerald-950">
                        خلاصة المطابقة:{' '}
                        {mileage.distanceKm !== null ? (
                          <span>المسافة المقطوعة: <strong className="font-mono-tabular">{mileage.distanceKm.toLocaleString('ar-MA')} كم</strong> · </span>
                        ) : null}
                        <span>{fuelComp.labelAr}</span>
                      </span>
                    </div>
                    <span className="text-[10.5px] font-extrabold text-emerald-800">
                      تمت مطابقة المحضر رقمياً
                    </span>
                  </div>
                );
              })()}
            </div>
          ) : (
            <div className="rounded-xl border border-dashed border-[var(--karya-border)] bg-[var(--karya-bg)]/60 p-3.5 flex items-center gap-2.5 text-xs text-[var(--karya-text-muted)]">
              <Info className="w-4 h-4 text-[var(--karya-action)] shrink-0" aria-hidden="true" />
              <span>
                <strong>محضر الفحص والتسليم المشترك:</strong> يتم تسجيل قراءة العداد ومستوى الوقود و7 نقاط فحص إلكترونياً عند استلام السيارة وإرجاعها لحماية حقوق الطرفين.
              </span>
            </div>
          )}

          {/* QR Code & Server Verification Token */}
          <div className="rounded-xl border border-[var(--karya-border)] bg-white p-4 flex flex-col sm:flex-row items-center gap-4">
            <div className="w-40 h-40 rounded-xl border border-[var(--karya-border)] bg-white p-2 flex items-center justify-center shrink-0">
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt={`رمز التحقق QR للحجز ${voucher.booking_code}`}
                  className="w-full h-full object-contain"
                />
              ) : (
                <div className="text-center space-y-1 text-[11px] text-[var(--karya-text-muted)]">
                  <QrCode className="w-8 h-8 mx-auto text-[var(--karya-primary)]/40" aria-hidden="true" />
                  <span>جاري تجهيز رمز QR...</span>
                </div>
              )}
            </div>

            <div className="flex-1 min-w-0 space-y-2 text-center sm:text-right">
              <div className="text-xs sm:text-sm font-extrabold text-[var(--karya-primary)]">
                التحقق الفوري لدى الوكالة
              </div>
              <p className="text-xs text-[var(--karya-text-muted)] leading-relaxed">
                اعرض هذا الرمز لموظف الوكالة عند الاستلام لمسحه عبر بوابة الوكالات والتحقق الفوري من أن الحجز أصلي ومطابق للشروط المالية أعلاه.
              </p>

              <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleCopyToken}
                  className="karya-voucher-no-print inline-flex items-center gap-1.5 rounded-lg border border-[var(--karya-border)] bg-[var(--karya-bg)] hover:bg-[var(--karya-surface-muted)] text-[var(--karya-primary)] px-3 py-1.5 text-xs font-bold transition-colors"
                >
                  {copiedToken ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" />
                      <span>تم نسخ رمز التحقق</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>نسخ رمز التحقق النصي</span>
                    </>
                  )}
                </button>

                {voucher.voucher_verified_count > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 px-2.5 py-1 text-[11px] font-bold">
                    <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>تم التحقق منها لدى الوكالة ({voucher.voucher_verified_count})</span>
                  </span>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* Footer Actions */}
        <div className="karya-voucher-no-print px-5 py-3.5 bg-[var(--karya-surface-muted)] border-t border-[var(--karya-border)] flex items-center justify-end gap-2.5">
          <button
            type="button"
            onClick={() => window.print()}
            className="min-h-[42px] rounded-xl bg-[var(--karya-primary)] hover:bg-[var(--karya-primary-hover)] text-white px-4 py-2 text-xs sm:text-sm font-extrabold inline-flex items-center gap-2 transition-colors"
          >
            <Printer className="w-4 h-4" aria-hidden="true" />
            <span>طباعة / حفظ PDF</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[42px] rounded-xl border border-[var(--karya-border)] bg-white hover:bg-slate-50 text-[var(--karya-text)] px-4 py-2 text-xs sm:text-sm font-bold transition-colors"
          >
            إغلاق
          </button>
        </div>
      </div>
    </div>
  );
};
