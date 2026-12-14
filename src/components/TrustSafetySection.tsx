import React from 'react';
import {
  ShieldCheck,
  BadgeCheck,
  FileCheck2,
  Lock,
  Banknote,
  RotateCcw,
  ArrowUpLeft,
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
      title: 'مراجعة الوكالات',
      description:
        'تخضع الوكالات لتوثيق الإدارة قبل عرض سياراتها، مع تقييمات مرتبطة حصراً بالحجوزات المكتملة والمُرجعة، وإجراءات إنذار وتقييد أو إيقاف متدرجة عند ثبوت أي مخالفة.',
      icon: BadgeCheck,
      spanFull: false,
    },
    {
      title: 'مراجعة وصولات عربون الحجز',
      description: `يُفحص كل وصل لعربون تأكيد الحجز (بنسبة ${commissionPercent}% افتراضياً أو حسب تخصيص الوكالة) من طرف إدارة Karya قبل تثبيت الحجز، ويُحفظ في حاوية تخزين خاصة عبر روابط مؤقتة ومقيدة للمراجعة الإدارية، مع منع تكرار مرجع التحويل لنفس القناة.`,
      icon: FileCheck2,
      spanFull: false,
    },
    {
      title: 'حماية بيانات العملاء',
      description:
        'تُحجب بيانات الاتصال والبطاقة الوطنية ورخصة السياقة وعنوان الاستلام عن الوكالة قبل التحقق من الدفع وبعد إغلاق الحجز، ولا تُتاح إلا للوكالة المعنية بالحجز المؤكد لغرض التسليم.',
      icon: Lock,
      spanFull: false,
    },
    {
      title: 'فصل العربون عن المتبقي والضمانة',
      description: `تُثبّت الشروط قبل التأكيد: عربون تأكيد الحجز (${commissionPercent}% كنسبة افتراضية)، والمبلغ المتبقي لمستحق الوكالة يُدفع مباشرة للوكالة عند الاستلام، مع ضمانة مالية مستقلة (${allowZeroDeposit ? '0 إلى ' : 'حتى '}${maxDepositAmount} درهم دون شيك) وقفل ذري يمنع الحجز المزدوج.`,
      icon: Banknote,
      spanFull: false,
    },
    {
      title: 'آلية الشكاوى وطلبات الاسترجاع',
      description: `توفر «حجوزاتي» قناة سرية للإبلاغ عن أي مخالفة أو طلب خارج المنصة، ومساراً رسمياً لطلب استرجاع عربون التأكيد (${commissionPercent}% افتراضياً) عبر الهاتف أو رقم الحساب البنكي عند تعذّر التسليم للمراجعة والصرف الموثّق.`,
      icon: RotateCcw,
      spanFull: true,
    },
  ];

  return (
    <section
      id="trust-safety"
      aria-labelledby="trust-safety-heading"
      className="max-w-6xl mx-auto px-4 sm:px-6 py-7 sm:py-10 border-t border-[var(--karya-border)]/75 scroll-mt-16 karya-reveal"
      dir="rtl"
    >
      <div className="space-y-2 mb-6 sm:mb-8">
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
          ضوابط فعلية مدمجة في مسار الحجز وقاعدة البيانات لحفظ حقوق الزبون والوكالة بوضوح.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Verified Policy Summary Panel */}
        <aside className="lg:col-span-4 bg-[var(--karya-primary)] text-white rounded-2xl p-5 sm:p-6 flex flex-col justify-between gap-6 shadow-[0_12px_28px_-12px_rgba(23,59,87,0.32)]">
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <span
                className="w-10 h-10 rounded-xl bg-white/10 border border-white/15 text-[var(--karya-accent)] flex items-center justify-center shrink-0"
                aria-hidden="true"
              >
                <ShieldCheck className="w-5 h-5" />
              </span>
              <div>
                <h3 className="text-base sm:text-lg font-extrabold text-white leading-snug">
                  ثوابت الحماية في المنصة
                </h3>
                <p className="text-xs text-slate-200/90 mt-0.5">
                  شروط معتمدة ومثبتة في كل حجز
                </p>
              </div>
            </div>

            <dl className="divide-y divide-white/12 border-y border-white/12 text-xs sm:text-[13px]">
              <div className="py-3 flex items-center justify-between gap-3">
                <dt className="text-slate-200">عربون تأكيد الحجز</dt>
                <dd className="font-extrabold text-white text-left">
                  <span className="font-mono-tabular text-[var(--karya-accent)]">{commissionPercent}%</span> افتراضياً
                </dd>
              </div>
              <div className="py-3 flex items-center justify-between gap-3">
                <dt className="text-slate-200">المبلغ المتبقي</dt>
                <dd className="font-extrabold text-white text-left">
                  <span>مستحق الوكالة (حسب إعداد كل وكالة)</span>
                </dd>
              </div>
              <div className="py-3 flex items-center justify-between gap-3">
                <dt className="text-slate-200">الضمانة المالية للسيارة</dt>
                <dd className="font-extrabold text-[var(--karya-accent)] text-left">
                  {allowZeroDeposit ? (
                    <>
                      <span className="font-mono-tabular">0</span> —{' '}
                      <span className="font-mono-tabular">{maxDepositAmount}</span> درهم · مستقلة
                    </>
                  ) : (
                    <>
                      حتى <span className="font-mono-tabular">{maxDepositAmount}</span> درهم · مستقلة
                    </>
                  )}
                </dd>
              </div>
              <div className="py-3 flex items-center justify-between gap-3">
                <dt className="text-slate-200">شيك الضمان</dt>
                <dd className="font-extrabold text-white">غير معتمد في المنصة</dd>
              </div>
              <div className="py-3 flex items-center justify-between gap-3">
                <dt className="text-slate-200">شروط الأهلية</dt>
                <dd className="font-bold text-white">
                  رخصة {minLicenseLabel}+ · <span className="tabular-nums">3</span> إلى{' '}
                  <span className="tabular-nums">90</span> يوماً
                </dd>
              </div>
              <div className="py-3 flex items-center justify-between gap-3">
                <dt className="text-slate-200">منع التداخل</dt>
                <dd className="font-bold text-white">قفل ذري ضد الحجز المزدوج</dd>
              </div>
            </dl>
          </div>

          <button
            type="button"
            onClick={onScrollToOffers}
            className="w-full min-h-[44px] rounded-xl bg-white hover:bg-slate-100 text-[var(--karya-primary)] px-4 py-2.5 text-xs sm:text-sm font-extrabold flex items-center justify-center gap-2 karya-section-transition transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-[#173B57]"
          >
            <span>اختيار سيارة بشروط واضحة</span>
            <ArrowUpLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
          </button>
        </aside>

        {/* 5 Verified Guarantees Grid (2x2 + full-width 5th for symmetric balance) */}
        <div className="lg:col-span-8 grid grid-cols-1 sm:grid-cols-2 gap-4">
          {guarantees.map((item) => {
            const IconComponent = item.icon;
            return (
              <article
                key={item.title}
                className={`bg-[var(--karya-surface)] rounded-2xl border border-[var(--karya-border)] p-5 space-y-2.5 shadow-[0_2px_10px_-6px_rgba(23,59,87,0.06)] hover:border-[var(--karya-action)]/40 karya-card-lift ${
                  item.spanFull ? 'sm:col-span-2' : ''
                }`}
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
      </div>
    </section>
  );
};
