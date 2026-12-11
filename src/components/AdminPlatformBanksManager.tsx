import React, { useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Edit3,
  Landmark,
  Loader2,
  Plus,
  Power,
  X,
} from 'lucide-react';
import { adminFetchJson } from '../lib/adminAuth';
import { useModalAccessibility } from '../lib/useModalAccessibility';
import { BankLogo } from './BankLogo';
import type { PlatformBank } from '../types/karya';

interface AdminPlatformBanksManagerProps {
  banks: PlatformBank[];
  onRefresh: () => Promise<void> | void;
  onSuccess: (message: string | null) => void;
  onError: (message: string | null) => void;
}

interface BankFormState {
  id: string | null;
  code: string;
  shortName: string;
  displayNameAr: string;
  accountHolderName: string;
  rib: string;
  logoUrl: string;
  channelType: string;
  sortOrder: string;
  isActive: boolean;
}

const EMPTY_FORM: BankFormState = {
  id: null,
  code: '',
  shortName: '',
  displayNameAr: '',
  accountHolderName: '',
  rib: '',
  logoUrl: '',
  channelType: 'bank',
  sortOrder: '0',
  isActive: true,
};

function getChannelTypeLabelAr(channelType?: string | null): string {
  switch (channelType) {
    case 'payment_agency':
      return 'وكالة أداء / تحويل نقدي';
    case 'bank':
    default:
      return 'حساب بنكي';
  }
}

export const AdminPlatformBanksManager: React.FC<AdminPlatformBanksManagerProps> = ({
  banks,
  onRefresh,
  onSuccess,
  onError,
}) => {
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<BankFormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmToggleBank, setConfirmToggleBank] = useState<PlatformBank | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [copiedBankId, setCopiedBankId] = useState<string | null>(null);

  const formModalRef = useRef<HTMLDivElement | null>(null);
  const formCloseRef = useRef<HTMLButtonElement | null>(null);
  const toggleModalRef = useRef<HTMLDivElement | null>(null);
  const toggleCloseRef = useRef<HTMLButtonElement | null>(null);

  useModalAccessibility({
    isOpen: formOpen,
    onClose: () => {
      if (!saving) {
        setFormOpen(false);
        setFormError(null);
      }
    },
    containerRef: formModalRef,
    initialFocusRef: formCloseRef,
    canClose: !saving,
  });

  useModalAccessibility({
    isOpen: Boolean(confirmToggleBank),
    onClose: () => {
      if (!togglingId) {
        setConfirmToggleBank(null);
      }
    },
    containerRef: toggleModalRef,
    initialFocusRef: toggleCloseRef,
    canClose: !togglingId,
  });

  const sortedBanks = useMemo(
    () =>
      [...banks].sort((a, b) => {
        if ((a.sort_order ?? 0) !== (b.sort_order ?? 0)) {
          return (a.sort_order ?? 0) - (b.sort_order ?? 0);
        }
        return (a.display_name_ar || '').localeCompare(b.display_name_ar || '');
      }),
    [banks],
  );

  const activeCount = useMemo(() => banks.filter((b) => b.is_active).length, [banks]);

  const openCreateForm = () => {
    setForm({
      ...EMPTY_FORM,
      sortOrder: String(banks.length + 1),
    });
    setFormError(null);
    onError(null);
    onSuccess(null);
    setFormOpen(true);
  };

  const openEditForm = (bank: PlatformBank) => {
    setForm({
      id: bank.id,
      code: bank.code || '',
      shortName: bank.short_name || '',
      displayNameAr: bank.display_name_ar || '',
      accountHolderName: bank.account_holder_name || '',
      rib: bank.rib || '',
      logoUrl: bank.logo_url || '',
      channelType: bank.channel_type || 'bank',
      sortOrder: String(bank.sort_order ?? 0),
      isActive: Boolean(bank.is_active),
    });
    setFormError(null);
    onError(null);
    onSuccess(null);
    setFormOpen(true);
  };

  const handleSaveBank = async (e: React.FormEvent) => {
    e.preventDefault();
    if (saving) return;

    setFormError(null);
    onError(null);
    onSuccess(null);

    const code = form.code.trim().toUpperCase();
    const shortName = form.shortName.trim();
    const displayNameAr = form.displayNameAr.trim();
    const accountHolderName = form.accountHolderName.trim();
    const rib = form.rib.trim();
    const logoUrl = form.logoUrl.trim();
    const sortOrder = form.sortOrder.trim() === '' ? 0 : Number(form.sortOrder);

    if (!code || !shortName || !displayNameAr || !accountHolderName || !rib) {
      setFormError('يرجى تعبئة جميع الحقول الإلزامية (الرمز، الاسم المختصر، الاسم العربي، صاحب الحساب، ورقم الحساب).');
      return;
    }

    if (!/^[A-Z0-9_-]{2,32}$/.test(code)) {
      setFormError('رمز القناة البنكية يجب أن يتكون من أحرف إنجليزية كبيرة أو أرقام فقط (مثال: CIH أو CASHPLUS).');
      return;
    }

    if (!Number.isInteger(sortOrder) || sortOrder < 0) {
      setFormError('ترتيب العرض يجب أن يكون عدداً صحيحاً غير سالب.');
      return;
    }

    if (logoUrl && !/^https?:\/\//i.test(logoUrl) && !logoUrl.startsWith('/')) {
      setFormError('رابط الشعار يجب أن يبدأ بـ https:// أو / أو يُترك فارغاً.');
      return;
    }

    setSaving(true);
    try {
      await adminFetchJson('/api/admin/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'upsert_platform_bank',
          payload: {
            id: form.id || null,
            code,
            shortName,
            displayNameAr,
            accountHolderName,
            rib,
            logoUrl: logoUrl || null,
            channelType: form.channelType || 'bank',
            sortOrder,
            isActive: form.isActive,
          },
        }),
      });

      setFormOpen(false);
      await onRefresh();
      onSuccess(
        form.id
          ? `تم تحديث بيانات الحساب البنكي "${displayNameAr}" (${code}) بنجاح.`
          : `تمت إضافة الحساب البنكي "${displayNameAr}" (${code}) بنجاح.`,
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'تعذر حفظ بيانات البنك.';
      setFormError(msg);
      onError(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmToggle = async () => {
    if (!confirmToggleBank || togglingId) return;

    const target = confirmToggleBank;
    const nextActive = !target.is_active;
    setTogglingId(target.id);
    onError(null);
    onSuccess(null);

    try {
      await adminFetchJson('/api/admin/action', {
        method: 'POST',
        body: JSON.stringify({
          action: 'toggle_platform_bank',
          payload: {
            bankId: target.id,
            isActive: nextActive,
          },
        }),
      });
      setConfirmToggleBank(null);
      await onRefresh();
      onSuccess(
        nextActive
          ? `تم تفعيل قناة الأداء "${target.display_name_ar}" وإظهارها للعملاء.`
          : `تم تعطيل قناة الأداء "${target.display_name_ar}" وإخفاؤها من شاشة الدفع الجديدة.`,
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : 'تعذر تحديث حالة تفعيل الحساب البنكي.');
      setConfirmToggleBank(null);
    } finally {
      setTogglingId(null);
    }
  };

  const copyRib = async (bank: PlatformBank) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(bank.rib.replace(/\s+/g, ''));
      }
      setCopiedBankId(bank.id);
      window.setTimeout(() => setCopiedBankId(null), 1800);
    } catch {
      // Ignore clipboard failure
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] shadow-xs p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base sm:text-lg font-extrabold text-[var(--karya-primary)]">
              الحسابات البنكية وقنوات الأداء للمنصة
            </h2>
            <span className="font-mono-tabular text-xs font-bold text-[var(--karya-action)]">
              {activeCount} مفعّلة / {banks.length} إجمالاً
            </span>
          </div>
          <p className="text-xs text-[var(--karya-text-muted)] mt-0.5">
            تظهر الحسابات المفعّلة فقط للعملاء لتحويل تسبيق تأكيد الحجز (10%). أرقام الحسابات تدعم الصيغ البنكية أو وكالات الأداء المرنة.
          </p>
        </div>

        <button
          type="button"
          onClick={openCreateForm}
          className="min-h-[42px] rounded-xl bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] text-white px-4 py-2 text-xs sm:text-sm font-bold inline-flex items-center justify-center gap-1.5 transition-colors shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>إضافة بنك أو قناة أداء</span>
        </button>
      </div>

      <div className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] shadow-xs overflow-hidden">
        {sortedBanks.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <Landmark className="w-8 h-8 text-[var(--karya-text-muted)] mx-auto" />
            <div className="text-sm font-bold text-[var(--karya-primary)]">
              لا توجد حسابات بنكية مسجلة بعد.
            </div>
            <p className="text-xs text-[var(--karya-text-muted)]">
              أضف حساباً بنكياً مفعلاً على الأقل ليتمكن العملاء من إتمام التحويل البنكي.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[var(--karya-border)]">
            {sortedBanks.map((bank) => {
              const isBusy = togglingId === bank.id;
              return (
                <div
                  key={bank.id}
                  className={`p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 transition-colors ${
                    bank.is_active
                      ? 'hover:bg-[var(--karya-surface-muted)]'
                      : 'bg-[var(--karya-bg)]/60 opacity-85'
                  }`}
                >
                  <div className="flex items-start gap-3 min-w-0">
                    <div className="shrink-0 mt-0.5">
                      {bank.logo_url ? (
                        <img
                          src={bank.logo_url}
                          alt={bank.short_name}
                          className="w-10 h-10 rounded-lg object-contain border border-[var(--karya-border)] bg-white p-1"
                        />
                      ) : (
                        <BankLogo code={bank.code} className="w-10 h-10" />
                      )}
                    </div>

                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-extrabold text-sm text-[var(--karya-primary)]">
                          {bank.display_name_ar}
                        </span>
                        <span className="text-xs text-[var(--karya-text-muted)] font-semibold">
                          ({bank.short_name})
                        </span>
                        <span className="font-mono text-[11px] font-bold text-[var(--karya-primary)] bg-[var(--karya-bg)] border border-[var(--karya-border)] px-2 py-0.5 rounded">
                          {bank.code}
                        </span>
                        <span
                          className={`text-[11px] font-bold px-2 py-0.5 rounded ${
                            bank.is_active
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : 'bg-red-50 text-red-700 border border-red-200'
                          }`}
                        >
                          {bank.is_active ? 'مفعّل' : 'معطّل'}
                        </span>
                      </div>

                      <div className="text-xs text-[var(--karya-text-muted)] flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span>{getChannelTypeLabelAr(bank.channel_type)}</span>
                        <span>·</span>
                        <span>
                          صاحب الحساب: <strong className="text-[var(--karya-text)]">{bank.account_holder_name}</strong>
                        </span>
                        <span>·</span>
                        <span className="font-mono-tabular">ترتيب العرض: {bank.sort_order}</span>
                      </div>

                      <div className="text-xs flex flex-wrap items-center gap-2">
                        <span className="text-[var(--karya-text-muted)]">رقم الحساب:</span>
                        <span dir="ltr" className="font-mono font-bold text-[var(--karya-primary)] select-all">
                          {bank.rib}
                        </span>
                        <button
                          type="button"
                          onClick={() => copyRib(bank)}
                          className="inline-flex items-center gap-1 text-[var(--karya-action)] font-semibold hover:underline"
                        >
                          {copiedBankId === bank.id ? (
                            <Check className="w-3 h-3" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          <span>{copiedBankId === bank.id ? 'نُسخ' : 'نسخ'}</span>
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => openEditForm(bank)}
                      className="min-h-[38px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-surface)] hover:bg-[var(--karya-surface-muted)] disabled:opacity-50 text-[var(--karya-primary)] px-3 py-1.5 text-xs font-bold inline-flex items-center gap-1.5 transition-colors"
                    >
                      <Edit3 className="w-3.5 h-3.5 text-[var(--karya-action)]" />
                      <span>تعديل البيانات</span>
                    </button>

                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => setConfirmToggleBank(bank)}
                      className={`min-h-[38px] rounded-lg border px-3 py-1.5 text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50 transition-colors ${
                        bank.is_active
                          ? 'border-red-200 bg-red-50 hover:bg-red-100 text-red-700'
                          : 'border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-700'
                      }`}
                    >
                      {isBusy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Power className="w-3.5 h-3.5" />
                      )}
                      <span>{bank.is_active ? 'تعطيل' : 'تفعيل'}</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {formOpen && (
        <div
          className="fixed inset-0 z-50 bg-[#173B57]/60 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4"
          dir="rtl"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bank-upsert-modal-title"
          onClick={() => !saving && setFormOpen(false)}
        >
          <div
            ref={formModalRef}
            className="bg-[var(--karya-surface)] w-full sm:max-w-xl rounded-t-2xl sm:rounded-2xl border border-[var(--karya-border)] shadow-2xl max-h-[92vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 py-4 border-b border-[var(--karya-border)]">
              <div>
                <h3 id="bank-upsert-modal-title" className="text-base font-extrabold text-[var(--karya-primary)]">
                  {form.id ? 'تعديل حساب بنكي / قناة أداء' : 'إضافة حساب بنكي / قناة أداء جديدة'}
                </h3>
                <p className="text-xs text-[var(--karya-text-muted)] mt-0.5">
                  يُحفظ الحساب مباشرة عبر خادم الإدارة في جدول platform_banks.
                </p>
              </div>
              <button
                ref={formCloseRef}
                type="button"
                disabled={saving}
                onClick={() => setFormOpen(false)}
                aria-label="إغلاق نافذة البنك"
                className="p-1.5 rounded-lg text-[var(--karya-text-muted)] hover:bg-[var(--karya-bg)] hover:text-[var(--karya-primary)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveBank} className="overflow-y-auto p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="bank-code-input" className="block text-xs font-bold text-[var(--karya-primary)] mb-1">
                    الرمز الفريد (Code) *
                  </label>
                  <input
                    id="bank-code-input"
                    type="text"
                    required
                    dir="ltr"
                    placeholder="CIH"
                    value={form.code}
                    onChange={(e) => setForm((prev) => ({ ...prev, code: e.target.value.toUpperCase() }))}
                    className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] px-3 py-2 text-sm font-mono text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="bank-short-name-input" className="block text-xs font-bold text-[var(--karya-primary)] mb-1">
                    الاسم المختصر (Short Name) *
                  </label>
                  <input
                    id="bank-short-name-input"
                    type="text"
                    required
                    dir="ltr"
                    placeholder="CIH Bank"
                    value={form.shortName}
                    onChange={(e) => setForm((prev) => ({ ...prev, shortName: e.target.value }))}
                    className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] px-3 py-2 text-sm text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="bank-display-ar-input" className="block text-xs font-bold text-[var(--karya-primary)] mb-1">
                    الاسم الظاهر للعميل بالعربية *
                  </label>
                  <input
                    id="bank-display-ar-input"
                    type="text"
                    required
                    placeholder="بنك CIH"
                    value={form.displayNameAr}
                    onChange={(e) => setForm((prev) => ({ ...prev, displayNameAr: e.target.value }))}
                    className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] px-3 py-2 text-sm text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="bank-holder-input" className="block text-xs font-bold text-[var(--karya-primary)] mb-1">
                    اسم صاحب الحساب المستفيد *
                  </label>
                  <input
                    id="bank-holder-input"
                    type="text"
                    required
                    placeholder="شركة كارية للوساطة"
                    value={form.accountHolderName}
                    onChange={(e) => setForm((prev) => ({ ...prev, accountHolderName: e.target.value }))}
                    className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] px-3 py-2 text-sm text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="bank-rib-input" className="block text-xs font-bold text-[var(--karya-primary)] mb-1">
                    رقم الحساب البنكي أو قناة التحويل (رقم الحساب / الهاتف) *
                  </label>
                  <input
                    id="bank-rib-input"
                    type="text"
                    required
                    dir="ltr"
                    placeholder="230 780 0000000000000012 34"
                    value={form.rib}
                    onChange={(e) => setForm((prev) => ({ ...prev, rib: e.target.value }))}
                    className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] px-3 py-2 text-sm font-mono text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
                  />
                </div>

                <div>
                  <label htmlFor="bank-channel-type-select" className="block text-xs font-bold text-[var(--karya-primary)] mb-1">
                    نوع القناة
                  </label>
                  <select
                    id="bank-channel-type-select"
                    value={form.channelType}
                    onChange={(e) => setForm((prev) => ({ ...prev, channelType: e.target.value }))}
                    className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] bg-[var(--karya-surface)] px-3 py-2 text-sm text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
                  >
                    <option value="bank">حساب بنكي</option>
                    <option value="payment_agency">وكالة أداء / تحويل نقدي</option>
                  </select>
                </div>

                <div>
                  <label htmlFor="bank-sort-order-input" className="block text-xs font-bold text-[var(--karya-primary)] mb-1">
                    ترتيب العرض
                  </label>
                  <input
                    id="bank-sort-order-input"
                    type="number"
                    min={0}
                    step={1}
                    value={form.sortOrder}
                    onChange={(e) => setForm((prev) => ({ ...prev, sortOrder: e.target.value }))}
                    className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] px-3 py-2 text-sm font-mono-tabular text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
                  />
                </div>

                <div className="sm:col-span-2">
                  <label htmlFor="bank-logo-url-input" className="block text-xs font-bold text-[var(--karya-primary)] mb-1">
                    رابط الشعار (اختياري)
                  </label>
                  <input
                    id="bank-logo-url-input"
                    type="text"
                    dir="ltr"
                    placeholder="https://... (يُترك فارغاً لاستخدام الشعار المدمج)"
                    value={form.logoUrl}
                    onChange={(e) => setForm((prev) => ({ ...prev, logoUrl: e.target.value }))}
                    className="w-full min-h-[42px] rounded-lg border border-[var(--karya-border)] px-3 py-2 text-xs font-mono text-[var(--karya-text)] focus:border-[var(--karya-action)] focus:outline-none"
                  />
                </div>
              </div>

              <label className="flex items-center gap-2 rounded-xl border border-[var(--karya-border)] bg-[var(--karya-bg)] p-3 text-xs font-bold text-[var(--karya-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.isActive}
                  onChange={(e) => setForm((prev) => ({ ...prev, isActive: e.target.checked }))}
                  className="w-4 h-4 accent-[var(--karya-action)]"
                />
                <span>الحساب مفعّل ويظهر للعملاء عند التحويل البنكي</span>
              </label>

              {formError && (
                <div role="alert" className="rounded-xl bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700 font-semibold">
                  {formError}
                </div>
              )}

              <div className="pt-2 border-t border-[var(--karya-border)] flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setFormOpen(false)}
                  className="min-h-[40px] rounded-xl border border-[var(--karya-border)] px-4 py-2 text-xs font-bold text-[var(--karya-text-muted)]"
                >
                  إلغاء
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="min-h-[40px] rounded-xl bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] disabled:opacity-60 text-white px-5 py-2 text-xs font-bold inline-flex items-center gap-1.5"
                >
                  {saving && <Loader2 className="w-4 h-4 animate-spin" />}
                  <span>{form.id ? 'حفظ تعديلات البنك' : 'إضافة الحساب البنكي'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {confirmToggleBank && (
        <div
          className="fixed inset-0 z-50 bg-[#173B57]/60 backdrop-blur-xs flex items-center justify-center p-4"
          dir="rtl"
          role="dialog"
          aria-modal="true"
          aria-labelledby="bank-toggle-confirm-title"
          onClick={() => !togglingId && setConfirmToggleBank(null)}
        >
          <div
            ref={toggleModalRef}
            className="bg-[var(--karya-surface)] w-full max-w-md rounded-2xl border border-[var(--karya-border)] shadow-2xl p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <h3 id="bank-toggle-confirm-title" className="text-base font-extrabold text-[var(--karya-primary)]">
                {confirmToggleBank.is_active ? 'تأكيد تعطيل الحساب البنكي' : 'تأكيد تفعيل الحساب البنكي'}
              </h3>
              <button
                ref={toggleCloseRef}
                type="button"
                disabled={Boolean(togglingId)}
                onClick={() => setConfirmToggleBank(null)}
                aria-label="إغلاق"
                className="p-1 rounded-lg text-[var(--karya-text-muted)] hover:bg-[var(--karya-bg)]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-xs text-[var(--karya-text)] leading-relaxed">
              {confirmToggleBank.is_active
                ? `هل أنت متأكد من تعطيل "${confirmToggleBank.display_name_ar}" (${confirmToggleBank.code})؟ لن يظهر هذا الحساب للعملاء في الحجوزات الجديدة.`
                : `هل تريد إعادة تفعيل "${confirmToggleBank.display_name_ar}" (${confirmToggleBank.code}) وإظهاره للعملاء عند الدفع؟`}
            </p>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--karya-border)]">
              <button
                type="button"
                disabled={Boolean(togglingId)}
                onClick={() => setConfirmToggleBank(null)}
                className="min-h-[38px] rounded-xl border border-[var(--karya-border)] px-4 py-2 text-xs font-bold text-[var(--karya-text-muted)]"
              >
                إلغاء
              </button>
              <button
                type="button"
                disabled={Boolean(togglingId)}
                onClick={handleConfirmToggle}
                className={`min-h-[38px] rounded-xl px-4 py-2 text-xs font-bold text-white inline-flex items-center gap-1.5 disabled:opacity-60 ${
                  confirmToggleBank.is_active
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)]'
                }`}
              >
                {togglingId && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>{confirmToggleBank.is_active ? 'تأكيد التعطيل' : 'تأكيد التفعيل'}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
