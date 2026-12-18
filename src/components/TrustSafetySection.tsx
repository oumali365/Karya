import React from 'react';
import {
  BadgeCheck,
  FileCheck2,
  Lock,
  Banknote,
  RotateCcw,
  ArrowUpLeft,
  ShieldCheck,
} from 'lucide-react';
import { formatLicenseYearsLabelAr } from '../lib/bookingPolicy';

interface TrustSafetySectionProps {
  minLicenseYears: number;
  maxDepositAmount: number;
  allowZeroDeposit: boolean;
  commissionPercent?: number;
  agencyPayoutPercent?: number;
  onScrollToOffers: () => void;
}

export const TrustSafetySection: React.FC<TrustSafetySectionProps> = ({
  minLicenseYears,
  maxDepositAmount,
  allowZeroDeposit,
  commissionPercent = 10,
  agencyPayoutPercent = 90,
  onScrollToOffers,
}) => {
  const minLicenseLabel = formatLicenseYearsLabelAr(minLicenseYears);

  const guarantees = [
    {
      title: 'مراجعة الوكالات والتوثيق',
      description:
        'تخضع الوكالات لتوثيق الإدارة قبل عرض سياراتها، مع تقييمات مرتبطة حصراً بالحجوزات المكتملة، وإجراءات إنذار وتقييد متدرجة عند ثبوت أي مخالفة.',
      icon: BadgeCheck,
    },
    {
      title: 'فحص وصولات عربون التأكيد',
      description: `يُراجع كل وصل لعربون التأكيد (${commissionPercent}% افتراضياً أو حسب إعداد الوكالة) قبل تثبيت الحجز، ويُحفظ في حاوية خاصة مع منع تكرار مرجع التحويل.`,
      icon: FileCheck2,
    },
    {
      title: 'حماية بيانات العميل',
      description:
        'تُحجب بيانات الاتصال والبطاقة الوطنية ورخصة السياقة وعنوان الاستلام عن الوكالة قبل التحقق من الدفع وبعد إغلاق الحجز، ولا تُكشف إلا للوكالة المعنية عند التسليم.',
      icon: Lock,
    },
    {
      title: 'فصل العربون عن المتبقي والضمانة',
      description: `تُثبّت الشروط عند إنشاء الحجز: العربون عبر المنصة، والمتبقي (${agencyPayoutPercent}% افتراضياً) مباشرة للوكالة عند الاستلام، مع ضمانة مالية مستقلة (${allowZeroDeposit ? '0 إلى ' : 'حتى '}${maxDepositAmount} درهم دون شيك) وقفل ذري يمنع الحجز المزدوج.`,
      icon: Banknote,
    },
    {
      title: 'البديل المحمي أو استرجاع العربون',
      description: `إذا تعذّر توفير السيارة أو تأخّر تأكيد الوكالة، يتدخل فريق Karya لاقتراح بديل محمي دون زيادة مخفية في السعر أو الضمانة، أو استرجاع عربون التأكيد (${commissionPercent}% افتراضياً) كاملاً من «حجوزاتي».`,
      icon: RotateCcw,
    },
  ];

  return (
    <section
      id="trust-safety"
      aria-labelledby="trust-safety-heading"
      className="max-w-6xl mx-auto px-4 sm:px-6 py-7 sm:py-10 border-t border-[var(--karya-border)]/75 scroll-mt-16 karya-reveal"
      dir="rtl"
    >
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-6 sm:mb-7">
        <div className="space-y-2">
          <p className="text-xs sm:text-[13px] font-extrabold text-[var(--karya-action)]">
            الضمانات التشغيلية والأمنية المثبتة
          </p>
          <h2
            id="trust-safety-heading"
            className="text-xl sm:text-2xl lg:text-[28px] font-extrabold text-[var(--karya-primary)] leading-tight [text-wrap:balance]"
          >
            الثقة والأمان في منظومة Karya
          </h2>
          <p className="text-xs sm:text-sm lg:text-[15px] text-[var(--karya-text-muted)] max-w-2xl leading-relaxed">
            ضوابط مدمجة في مسار الحجز وقاعدة البيانات لحفظ حقوق الزبون والوكالة من أول خطوة إلى الإرجاع (رخصة {minLicenseLabel}+ · 3 إلى 90 يوماً).
          </p>
        </div>

        <button
          type="button"
          onClick={onScrollToOffers}
          className="self-start md:self-auto shrink-0 min-h-[42px] rounded-xl bg-[var(--karya-primary)] hover:bg-[var(--karya-primary-hover)] text-white px-4 py-2 text-xs sm:text-sm font-extrabold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)]"
        >
          <span>اختيار سيارة بشروط واضحة</span>
          <ArrowUpLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
        </button>
      </div>

      {/* 5 Verified Guarantees Grid (2 cols on tablet, 6-col rhythmic bento on desktop) */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-6 gap-4">
        {guarantees.map((item, idx) => {
          const IconComponent = item.icon;
          const spanClass =
            idx < 3
              ? 'lg:col-span-2'
              : idx === 3
                ? 'lg:col-span-3'
                : 'md:col-span-2 lg:col-span-3';
          return (
            <article
              key={item.title}
              className={`bg-[var(--karya-surface)] rounded-2xl border border-[var(--karya-border)] p-5 space-y-2.5 shadow-[0_2px_10px_-6px_rgba(23,59,87,0.06)] hover:border-[var(--karya-action)]/40 karya-card-lift ${spanClass}`}
            >
              <div className="flex items-center gap-3">
                <span
                  className="w-9 h-9 rounded-lg bg-[var(--karya-action-soft)] text-[var(--karya-action)] flex items-center justify-center shrink-0"
                  aria-hidden="true"
                >
                  <IconComponent className="w-4.5 h-4.5" />
                </span>
                <h3 className="text-base font-extrabold text-[var(--karya-primary)] leading-snug">
                  {item.title}
                </h3>
              </div>
              <p className="text-[13px] sm:text-sm text-[var(--karya-text)]/90 leading-relaxed">
                {item.description}
              </p>
            </article>
          );
        })}
      </div>

      <p className="mt-4 flex items-center gap-2 text-xs font-semibold text-[var(--karya-text-muted)]">
        <ShieldCheck className="w-4 h-4 text-[var(--karya-action)] shrink-0" aria-hidden="true" />
        <span>
          توثيق رقمي لمحضر التسليم والإرجاع (العداد، مستوى الوقود، والحالة) وتذكرة QR للتحقق الآمن عند التسليم.
        </span>
      </p>
    </section>
  );
};
