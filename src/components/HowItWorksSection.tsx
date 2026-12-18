import React from 'react';
import {
  Search,
  FileCheck2,
  ShieldCheck,
  KeyRound,
  ArrowUpLeft,
  Info,
} from 'lucide-react';
import { formatLicenseYearsLabelAr } from '../lib/bookingPolicy';

interface HowItWorksSectionProps {
  minLicenseYears: number;
  maxDepositAmount: number;
  allowZeroDeposit: boolean;
  commissionPercent?: number;
  agencyPayoutPercent?: number;
  onScrollToOffers: () => void;
}

export const HowItWorksSection: React.FC<HowItWorksSectionProps> = ({
  minLicenseYears,
  maxDepositAmount,
  allowZeroDeposit,
  commissionPercent = 10,
  agencyPayoutPercent = 90,
  onScrollToOffers,
}) => {
  const minLicenseLabel = formatLicenseYearsLabelAr(minLicenseYears);
  const depositRangeLabel = allowZeroDeposit
    ? `من 0 إلى ${maxDepositAmount} درهم`
    : `حتى ${maxDepositAmount} درهم`;

  const steps = [
    {
      number: '01',
      title: 'البحث ومقارنة الضمانة',
      description: `حدّد المدينة وتاريخ الاستلام والمدة (3 أيام فأكثر)، وقارن السعر اليومي والضمانة المالية المعلنة لكل سيارة (${depositRangeLabel}).`,
      detail: 'عرض حسب الوكالات أو كل السيارات · بدون شيك ضمان',
      icon: Search,
    },
    {
      number: '02',
      title: `تأكيد الحجز بعربون\u00A0(${commissionPercent}% افتراضياً)`,
      description: `أدخل بيانات السائق وعنوان الاستلام (رخصة منذ ${minLicenseLabel} فأكثر)، وأدِّ عربون التأكيد (بنسبة ${commissionPercent}% افتراضياً من مبلغ الكراء أو حسب إعداد الوكالة) عبر الحساب البنكي مع إرفاق الوصل.`,
      detail: `عربون التأكيد هو جزء من مبلغ الكراء الإجمالي وليس رسماً إضافياً`,
      icon: FileCheck2,
    },
    {
      number: '03',
      title: 'مراجعة الإدارة وتأكيد الوكالة',
      description: `تتحقق إدارة Karya من وصل عربون التأكيد، ثم تؤكد الوكالة جاهزية السيارة، مع حجب بيانات اتصالك الشخصية حتى التحقق من الدفع.`,
      detail: 'متابعة مباشرة برمز الحجز والهاتف من صفحة «حجوزاتي»',
      icon: ShieldCheck,
    },
    {
      number: '04',
      title: 'الاستلام وأداء المبلغ المتبقي للوكالة',
      description: `عاين السيارة وقدّم البطاقة الوطنية ورخصة السياقة لتوقيع العقد الرسمي، ثم أدِّ المبلغ المتبقي (مستحق الوكالة بناءً على إعداد كل وكالة) مباشرة للوكالة مع الضمانة المعلنة (إن وُجدت).`,
      detail: `لا تتسلم Karya المبلغ المتبقي ولا الضمانة المالية للسيارة`,
      icon: KeyRound,
    },
  ];

  return (
    <section
      id="how-it-works"
      aria-labelledby="how-it-works-heading"
      className="max-w-6xl mx-auto px-4 sm:px-6 py-7 sm:py-10 border-t border-[var(--karya-border)]/75 scroll-mt-16 karya-reveal"
      dir="rtl"
    >
      <div className="space-y-2 mb-6 sm:mb-8">
        <p className="text-xs sm:text-[13px] font-extrabold text-[var(--karya-action)]">
          مسار الحجز المعتمد في Karya
        </p>
        <h2
          id="how-it-works-heading"
          className="text-xl sm:text-2xl lg:text-[28px] font-extrabold text-[var(--karya-primary)] leading-tight [text-wrap:balance]"
        >
          كيف تتم رحلة الحجز في أربع مراحل واضحة؟
        </h2>
        <p className="text-xs sm:text-sm lg:text-[15px] text-[var(--karya-text-muted)] max-w-2xl leading-relaxed">
          من اختيار السيارة المناسبة في مدينتك إلى استلامها بعقد رسمي لدى الوكالة — بتكلفة والتزامات واضحة من البداية.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        {steps.map((step) => {
          const IconComponent = step.icon;
          return (
            <article
              key={step.number}
              className="bg-[var(--karya-surface)] rounded-2xl border border-[var(--karya-border)] p-5 flex flex-col justify-between gap-4 shadow-[0_2px_12px_-6px_rgba(23,59,87,0.06)] hover:border-[var(--karya-action)]/40 karya-card-lift"
            >
              <div className="space-y-3.5">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-mono-tabular text-xs font-bold text-[var(--karya-action)] bg-[var(--karya-action-soft)] border border-[var(--karya-action)]/15 rounded-lg px-2.5 py-1">
                    {step.number}
                  </span>
                  <span
                    className="w-10 h-10 rounded-xl bg-[var(--karya-primary-soft)] text-[var(--karya-primary)] flex items-center justify-center shrink-0"
                    aria-hidden="true"
                  >
                    <IconComponent className="w-5 h-5" />
                  </span>
                </div>

                <div className="space-y-1.5">
                  <h3 className="text-base font-extrabold text-[var(--karya-primary)] leading-snug">
                    {step.title}
                  </h3>
                  <p className="text-[13px] sm:text-sm text-[var(--karya-text)]/90 leading-relaxed">
                    {step.description}
                  </p>
                </div>
              </div>

              <div className="pt-3 border-t border-[var(--karya-border)]/75 text-xs font-semibold text-[var(--karya-text-muted)] leading-relaxed">
                {step.detail}
              </div>
            </article>
          );
        })}
      </div>

      {/* Clear 3-Part Financial Obligations Breakdown */}
      <div
        aria-label="ملخص الالتزامات المالية للحجز"
        className="mt-4 rounded-2xl border border-[var(--karya-border)] bg-[var(--karya-surface)] shadow-[0_2px_10px_-6px_rgba(23,59,87,0.06)] overflow-hidden"
      >
        <div className="grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x md:divide-x-reverse divide-[var(--karya-border)]">
          <div className="p-4 sm:p-5 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-[var(--karya-action)]">
                <FileCheck2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>عربون تأكيد الحجز</span>
              </span>
              <span className="font-mono-tabular text-xs sm:text-sm font-extrabold text-[var(--karya-action)]">
                {commissionPercent}% <span className="font-normal text-[var(--karya-text-muted)]">(افتراضي)</span>
              </span>
            </div>
            <p className="text-xs text-[var(--karya-text)]/90 leading-relaxed">
              يُؤدّى بالتحويل البنكي عبر المنصة لتأكيد الحجز، وهو جزء من السعر الإجمالي للكراء وليس رسماً إضافياً.
            </p>
          </div>

          <div className="p-4 sm:p-5 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-[var(--karya-primary)]">
                <KeyRound className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>المبلغ المتبقي</span>
              </span>
              <span className="text-xs sm:text-sm font-extrabold text-[var(--karya-primary)]">
                {agencyPayoutPercent}% (أو حسب الوكالة)
              </span>
            </div>
            <p className="text-xs text-[var(--karya-text)]/90 leading-relaxed">
              يُؤدّى مباشرة للوكالة عند استلام السيارة بعد المعاينة وتوقيع العقد، ولا تتسلمه Karya.
            </p>
          </div>

          <div className="p-4 sm:p-5 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-[var(--karya-primary)]">
                <ShieldCheck className="w-4 h-4 shrink-0 text-[var(--karya-accent)]" aria-hidden="true" />
                <span>الضمانة المالية للسيارة</span>
              </span>
              <span className="font-mono-tabular text-xs sm:text-sm font-extrabold text-[var(--karya-primary)]">
                {allowZeroDeposit ? `0 — ${maxDepositAmount}` : `حتى ${maxDepositAmount}`} درهم
              </span>
            </div>
            <p className="text-xs text-[var(--karya-text)]/90 leading-relaxed">
              مستقلة عن عربون الحجز وتختلف حسب السيارة والوكالة دون شيك ضمان، ولا تتوفر جميع السيارات بدون ضمانة.
            </p>
          </div>
        </div>

        <div className="border-t border-[var(--karya-border)]/80 bg-[var(--karya-bg)]/55 px-4 py-3 sm:px-5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-start sm:items-center gap-2 text-xs sm:text-[13px] text-[var(--karya-text)] leading-relaxed">
            <Info
              className="w-4 h-4 text-[var(--karya-action)] shrink-0 mt-0.5 sm:mt-0"
              aria-hidden="true"
            />
            <span>
              عند اعتذار الوكالة أو تعذّر التسليم: يمكنك استرجاع عربون تأكيد الحجز ({commissionPercent}% افتراضياً) كاملاً من «حجوزاتي» أو اعتماد بديل محمي بنفس الشروط المتفق عليها.
            </span>
          </div>

          <button
            type="button"
            onClick={onScrollToOffers}
            className="self-start sm:self-auto shrink-0 inline-flex items-center gap-1 text-xs font-extrabold text-[var(--karya-action)] hover:text-[var(--karya-primary)] hover:underline underline-offset-4 py-1 whitespace-nowrap cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] rounded"
          >
            <span>مراجعة العروض</span>
            <ArrowUpLeft className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
        </div>
      </div>
    </section>
  );
};
