import React, { useRef, useState } from 'react';
import {
  Check,
  Copy,
  Landmark,
  ShieldCheck,
  Upload,
  FileText,
  AlertCircle,
  RefreshCw,
} from 'lucide-react';
import { formatDH } from '../lib/supabase';
import { getDepositTierInfo } from '../lib/bookingPolicy';
import { BankLogo } from './BankLogo';
import type { PlatformBank } from '../types/karya';

export const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;
export const ALLOWED_RECEIPT_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'application/pdf',
]);
export const ALLOWED_RECEIPT_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'pdf']);

interface BankTransferCheckoutProps {
  dailyPrice: number;
  days: number;
  totalAmount: number;
  commissionAmount: number;
  agencyPayoutAmount: number;
  depositAmount?: number;
  banks: PlatformBank[];
  selectedBank: PlatformBank | null;
  banksLoading?: boolean;
  banksError?: string | null;
  onRetryLoadBanks?: () => void;
  onSelectBank: (bank: PlatformBank) => void;
  receiptFile: File | null;
  receiptPreviewUrl: string | null;
  fileError: string | null;
  onReceiptSelected: (file: File | null, previewUrl: string | null) => void;
  onFileError: (msg: string | null) => void;
  transferReference: string;
  onTransferReferenceChange: (val: string) => void;
  senderAccountName: string;
  onSenderAccountNameChange: (val: string) => void;
  transferChannelType: string;
  onTransferChannelTypeChange: (val: string) => void;
  transferReferenceError?: string | null;
  senderAccountNameError?: string | null;
}

export const BankTransferCheckout: React.FC<BankTransferCheckoutProps> = ({
  dailyPrice,
  days,
  totalAmount,
  commissionAmount,
  agencyPayoutAmount,
  depositAmount = 0,
  banks,
  selectedBank,
  banksLoading = false,
  banksError = null,
  onRetryLoadBanks,
  onSelectBank,
  receiptFile,
  receiptPreviewUrl,
  fileError,
  onReceiptSelected,
  onFileError,
  transferReference,
  onTransferReferenceChange,
  senderAccountName,
  onSenderAccountNameChange,
  transferChannelType,
  onTransferChannelTypeChange,
  transferReferenceError,
  senderAccountNameError,
}) => {
  const depositTier = getDepositTierInfo(depositAmount);
  const [copiedRib, setCopiedRib] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleSelectBank = (bank: PlatformBank) => {
    onSelectBank(bank);
    setCopiedRib(false);
  };

  const handleCopyRib = async () => {
    if (!selectedBank?.rib) return;
    const cleanRib = selectedBank.rib.replace(/\s+/g, '');
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(cleanRib);
      } else {
        const textarea = document.createElement('textarea');
        textarea.value = cleanRib;
        textarea.style.position = 'fixed';
        textarea.style.opacity = '0';
        document.body.appendChild(textarea);
        textarea.select();
        document.execCommand('copy');
        document.body.removeChild(textarea);
      }
      setCopiedRib(true);
      window.setTimeout(() => setCopiedRib(false), 2500);
    } catch {
      setCopiedRib(false);
    }
  };

  const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    onFileError(null);

    const file = event.target.files?.[0];
    if (!file) return;

    const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
    const hasValidMime = file.type
      ? ALLOWED_RECEIPT_MIME_TYPES.has(file.type.toLowerCase())
      : false;
    const hasValidExt = ALLOWED_RECEIPT_EXTENSIONS.has(ext);

    if (!hasValidMime && !hasValidExt) {
      onReceiptSelected(null, null);
      event.target.value = '';
      onFileError(
        'صيغة الملف غير مدعومة. يرجى اختيار صورة JPG أو PNG أو ملف PDF فقط.',
      );
      return;
    }

    if (file.type && !ALLOWED_RECEIPT_MIME_TYPES.has(file.type.toLowerCase())) {
      onReceiptSelected(null, null);
      event.target.value = '';
      onFileError(
        'صيغة الملف غير مدعومة. يرجى اختيار صورة JPG أو PNG أو ملف PDF فقط.',
      );
      return;
    }

    if (file.size > MAX_RECEIPT_BYTES) {
      const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
      onReceiptSelected(null, null);
      event.target.value = '';
      onFileError(
        `حجم الملف (${sizeMb} MB) يتجاوز الحد الأقصى المسموح به وهو 5MB.`,
      );
      return;
    }

    const isImg =
      file.type.startsWith('image/') ||
      ext === 'jpg' ||
      ext === 'jpeg' ||
      ext === 'png';

    let nextPreview: string | null = null;
    if (isImg) {
      try {
        nextPreview = URL.createObjectURL(file);
      } catch {
        nextPreview = null;
      }
    }
    onReceiptSelected(file, nextPreview);
  };

  return (
    <div className="space-y-5" dir="rtl">
      {/* Dynamic 5-line Financial Summary */}
      <div className="rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] p-4 space-y-2 text-xs sm:text-sm">
        <div className="flex items-center justify-between text-[var(--karya-text-muted)]">
          <span>السعر اليومي</span>
          <span className="font-mono-tabular font-bold text-[var(--karya-text)]">
            {formatDH(dailyPrice)}
          </span>
        </div>
        <div className="flex items-center justify-between text-[var(--karya-text-muted)]">
          <span>مدة الكراء</span>
          <span className="font-mono-tabular font-bold text-[var(--karya-text)]">
            {days} {days <= 10 ? 'أيام' : 'يوماً'}
          </span>
        </div>
        <div className="flex items-center justify-between text-[var(--karya-text-muted)] pb-2 border-b border-[var(--karya-border)]">
          <span>قيمة الكراء الإجمالية</span>
          <span className="font-mono-tabular font-bold text-[var(--karya-text)]">
            {formatDH(totalAmount)}
          </span>
        </div>
        <div className="flex items-center justify-between pt-0.5">
          <span className="font-extrabold text-[var(--karya-primary)]">
            مبلغ عمولة المنصة المستحق عبر Karya
          </span>
          <span className="font-mono-tabular text-base sm:text-lg font-bold text-[var(--karya-action)]">
            {formatDH(commissionAmount)}
          </span>
        </div>
        <div className="flex items-center justify-between text-xs text-[var(--karya-text-muted)]">
          <span>مستحق الوكالة عند الاستلام</span>
          <span className="font-mono-tabular font-bold text-[var(--karya-primary)]">
            {formatDH(agencyPayoutAmount)}
          </span>
        </div>
        <div className="flex items-center justify-between gap-2 pt-2 border-t border-[var(--karya-border)] text-xs">
          <span className="text-[var(--karya-text-muted)] font-semibold">
            الضمانة المالية
          </span>
          <span
            className={`font-bold ${
              depositTier.isZeroDeposit ? 'text-emerald-700' : 'text-[var(--karya-primary)]'
            }`}
          >
            {depositTier.isZeroDeposit
              ? 'الكراء بدون ضمانة مالية (0 درهم)'
              : `${formatDH(depositTier.amount)} — تُودع عند الاستلام فقط`}
          </span>
        </div>
      </div>

      {/* Bank Selection */}
      <div className="space-y-2.5">
        <div className="flex items-center gap-2">
          <Landmark className="w-4 h-4 text-[var(--karya-primary)] shrink-0" />
          <h4 className="font-extrabold text-[var(--karya-primary)] text-sm">
            اختر الحساب البنكي للتحويل
          </h4>
        </div>

        {banksLoading ? (
          <div className="rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] p-4 text-center text-xs font-bold text-[var(--karya-text-muted)]">
            جاري تحميل الحسابات البنكية المعتمدة للمنصة...
          </div>
        ) : banksError || banks.length === 0 || !selectedBank ? (
          <div className="rounded-xl border border-red-200 bg-red-50 p-4 space-y-2 text-xs text-red-700">
            <div className="flex items-start gap-2 font-bold">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                {banksError ||
                  'تعذر تحميل الحسابات البنكية المعتمدة للمنصة حالياً. يرجى إعادة المحاولة.'}
              </span>
            </div>
            {onRetryLoadBanks && (
              <button
                type="button"
                onClick={onRetryLoadBanks}
                className="inline-flex items-center gap-1.5 rounded-lg bg-red-700 hover:bg-red-800 text-white px-3 py-1.5 font-bold transition-colors"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>إعادة تحميل الحسابات البنكية</span>
              </button>
            )}
          </div>
        ) : (
          <>
            <div
              role="radiogroup"
              aria-label="اختر البنك لتحويل مبلغ تأكيد الحجز"
              className="grid grid-cols-2 sm:grid-cols-3 gap-2"
            >
              {banks.map((bank) => {
                const isSelected = selectedBank.id === bank.id;
                return (
                  <button
                    key={bank.id}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    onClick={() => handleSelectBank(bank)}
                    className={`relative flex items-center gap-2 rounded-lg p-2.5 border text-right transition-all min-h-[56px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] ${
                      isSelected
                        ? 'border-[var(--karya-action)] bg-[var(--karya-action-soft)] ring-1 ring-[var(--karya-action)]/25'
                        : 'border-[var(--karya-border)] bg-white hover:border-[var(--karya-action)]/45'
                    }`}
                  >
                    <span
                      className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 transition-colors ${
                        isSelected
                          ? 'border-[var(--karya-action)] bg-[var(--karya-action)] text-white'
                          : 'border-slate-300 bg-white'
                      }`}
                      aria-hidden="true"
                    >
                      {isSelected && <Check className="w-2.5 h-2.5 stroke-[3]" />}
                    </span>

                    <BankLogo code={bank.code} className="w-7 h-7 shrink-0" />

                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-bold tracking-tight text-[var(--karya-primary)] truncate">
                        {bank.short_name}
                      </div>
                      <div className="text-[11px] text-[var(--karya-text-muted)] truncate">
                        {bank.display_name_ar}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Selected Bank Account Card */}
            <div className="rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] p-3.5 sm:p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="text-[var(--karya-text-muted)]">اسم المستفيد</span>
                <span className="font-bold text-[var(--karya-primary)]">
                  {selectedBank.account_holder_name}
                </span>
              </div>

              <div className="flex items-center justify-between gap-3 pt-0.5">
                <span className="text-xs text-[var(--karya-text-muted)]">رقم الحساب</span>
                <button
                  type="button"
                  onClick={handleCopyRib}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition-colors whitespace-nowrap shrink-0 min-h-[36px] ${
                    copiedRib
                      ? 'bg-emerald-600 text-white'
                      : 'bg-[var(--karya-primary)] hover:bg-[var(--karya-primary-hover)] text-white'
                  }`}
                >
                  {copiedRib ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedRib ? 'تم النسخ' : 'نسخ رقم الحساب'}</span>
                </button>
              </div>

              <div
                dir="ltr"
                className={`rounded-lg border px-3 py-2.5 text-center font-mono-tabular text-xs sm:text-sm font-bold tracking-wider select-all transition-colors ${
                  copiedRib
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                    : 'border-[var(--karya-border)] bg-white text-[var(--karya-primary)]'
                }`}
              >
                {selectedBank.rib}
              </div>

              {copiedRib && (
                <p className="text-[11px] font-bold text-emerald-700 text-center">
                  تم نسخ رقم الحساب بنجاح
                </p>
              )}
            </div>
          </>
        )}
      </div>

      {/* Bank Transfer Details Form Fields */}
      <div className="space-y-3 pt-1 border-t border-[var(--karya-border)]">
        <div className="flex items-center gap-2">
          <FileText className="w-4 h-4 text-[var(--karya-primary)] shrink-0" />
          <h4 className="font-extrabold text-[var(--karya-primary)] text-sm">
            بيانات التحويل البنكي
          </h4>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label
              htmlFor="transfer-reference-input"
              className="block text-xs font-bold text-[var(--karya-primary)] mb-1"
            >
              مرجع التحويل البنكي (رقم العملية / Ref) <span className="text-red-500">*</span>
            </label>
            <input
              id="transfer-reference-input"
              type="text"
              required
              dir="ltr"
              placeholder="مثال: TRF-2026-98124"
              value={transferReference}
              onChange={(e) => onTransferReferenceChange(e.target.value)}
              className={`w-full min-h-[46px] rounded-lg border bg-white px-3 py-2 text-xs sm:text-sm font-mono font-semibold text-[var(--karya-text)] uppercase transition-colors focus:outline-none focus:ring-2 ${
                transferReferenceError
                  ? 'border-red-400 focus:ring-red-200'
                  : 'border-[var(--karya-border)] focus:border-[var(--karya-action)] focus:ring-[var(--karya-action)]/15'
              }`}
            />
            {transferReferenceError && (
              <p className="text-[11px] font-bold text-red-600 mt-1">
                {transferReferenceError}
              </p>
            )}
          </div>

          <div>
            <label
              htmlFor="sender-account-name-input"
              className="block text-xs font-bold text-[var(--karya-primary)] mb-1"
            >
              اسم صاحب الحساب أو المرسل <span className="text-red-500">*</span>
            </label>
            <input
              id="sender-account-name-input"
              type="text"
              required
              placeholder="الاسم الكامل كما يظهر في الحساب البنكي"
              value={senderAccountName}
              onChange={(e) => onSenderAccountNameChange(e.target.value)}
              className={`w-full min-h-[46px] rounded-lg border bg-white px-3 py-2 text-xs sm:text-sm font-semibold text-[var(--karya-text)] transition-colors focus:outline-none focus:ring-2 ${
                senderAccountNameError
                  ? 'border-red-400 focus:ring-red-200'
                  : 'border-[var(--karya-border)] focus:border-[var(--karya-action)] focus:ring-[var(--karya-action)]/15'
              }`}
            />
            {senderAccountNameError && (
              <p className="text-[11px] font-bold text-red-600 mt-1">
                {senderAccountNameError}
              </p>
            )}
          </div>

          <div className="sm:col-span-2">
            <label
              htmlFor="transfer-channel-type-select"
              className="block text-xs font-bold text-[var(--karya-primary)] mb-1"
            >
              نوع قناة التحويل
            </label>
            <select
              id="transfer-channel-type-select"
              value={transferChannelType}
              onChange={(e) => onTransferChannelTypeChange(e.target.value)}
              className="w-full min-h-[46px] rounded-lg border border-[var(--karya-border)] bg-white px-3 py-2 text-xs sm:text-sm font-semibold text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none focus:ring-2 focus:ring-[var(--karya-action)]/15"
            >
              <option value="bank">تحويل بنكي تقليدي / مباشر (Bank Transfer)</option>
              <option value="payment_agency">وكالة أداء نقدي / وسيط (Payment Agency)</option>
              <option value="virement_instantane">تحويل فوري (Instant Transfer)</option>
            </select>
          </div>
        </div>
      </div>

      {/* Receipt Upload */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Upload className="w-4 h-4 text-[var(--karya-primary)] shrink-0" />
            <h4 className="font-extrabold text-[var(--karya-primary)] text-sm">
              إرفاق وصل التحويل
            </h4>
          </div>
          {receiptFile && (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1 text-xs font-bold text-[var(--karya-action)] hover:underline"
            >
              <RefreshCw className="w-3 h-3" />
              <span>استبدال الملف</span>
            </button>
          )}
        </div>

        <input
          ref={fileInputRef}
          type="file"
          accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf"
          onChange={handleFileChange}
          className="hidden"
        />

        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          className={`w-full min-h-[108px] rounded-xl border-2 border-dashed transition-colors p-4 flex flex-col items-center justify-center gap-1.5 text-center ${
            fileError
              ? 'border-red-400 bg-red-50/40'
              : receiptFile
                ? 'border-emerald-400 bg-emerald-50/40 hover:bg-emerald-50/70'
                : 'border-slate-300 bg-[var(--karya-bg)] hover:bg-[var(--karya-action-soft)] hover:border-[var(--karya-action)]'
          }`}
        >
          {receiptFile ? (
            <div className="flex flex-col items-center gap-1.5">
              {receiptPreviewUrl ? (
                <img
                  src={receiptPreviewUrl}
                  alt="معاينة وصل التحويل"
                  className="h-20 w-auto rounded-lg object-cover border border-[var(--karya-border)] bg-white"
                />
              ) : (
                <FileText className="w-7 h-7 text-[var(--karya-primary)]" />
              )}
              <span className="text-xs font-extrabold text-[var(--karya-primary)] break-all">
                {receiptFile.name}
              </span>
              <span className="text-[11px] text-emerald-700 font-bold font-mono-tabular">
                {(receiptFile.size / (1024 * 1024)).toFixed(2)} MB · جاهز للإرفاق (انقر للاستبدال)
              </span>
            </div>
          ) : (
            <>
              <Upload className="w-5 h-5 text-[var(--karya-action)]" />
              <span className="text-xs sm:text-sm font-bold text-[var(--karya-primary)]">
                اختر صورة أو ملف PDF للوصل
              </span>
              <span className="text-[11px] text-[var(--karya-text-muted)]">
                JPG أو PNG أو PDF — الحد الأقصى 5MB
              </span>
            </>
          )}
        </button>

        {fileError && (
          <div
            role="alert"
            className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs font-semibold text-red-700 flex items-center gap-2"
          >
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{fileError}</span>
          </div>
        )}
      </div>

      <div className="rounded-xl border border-[var(--karya-action)]/20 bg-[var(--karya-action-soft)]/50 px-3.5 py-2.5 flex items-start gap-2 text-[11px] sm:text-xs text-[var(--karya-primary)] leading-relaxed">
        <ShieldCheck className="w-4 h-4 text-[var(--karya-action)] shrink-0 mt-0.5" aria-hidden="true" />
        <div className="space-y-0.5">
          <p className="font-bold">
            بعد رفع الوصل تتحقق الإدارة والوكالة من جاهزية السيارة؛ وفي حال تعذّر التوفر لأي طارئ نضمن نقلك لسيارة مماثلة بموافقتك أو استرداد العربون كاملاً.
          </p>
          <p className="text-[11px] text-[var(--karya-text-muted)]">
            استرجاع مبلغ تأكيد الحجز متاح إذا تعذّر تسليم السيارة
          </p>
        </div>
      </div>
    </div>
  );
};
