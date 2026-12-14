import React from 'react';
import {
  Building2,
  CarFront,
  SlidersHorizontal,
  ClipboardCheck,
  Award,
  ArrowLeft,
} from 'lucide-react';
import { formatLicenseYearsLabelAr } from '../lib/bookingPolicy';

interface PartnerAgenciesSectionProps {
  maxDepositAmount: number;
  allowZeroDeposit: boolean;
  minLicenseYears: number;
  commissionPercent: number;
  agencyPayoutPercent: number;
  onGoToAgency: () => void;
  onBackToSearch?: () => void;
}

export const PartnerAgenciesSection: React.FC<PartnerAgenciesSectionProps> = ({
  maxDepositAmount,
  allowZeroDeposit,
  minLicenseYears,
  commissionPercent,
  agencyPayoutPercent,
  onGoToAgency,
  onBackToSearch,
}) => {
  const minLicenseLabel = formatLicenseYearsLabelAr(minLicenseYears);

  const capabilities = [
    {
      number: '01',
      title: 'تسجيل برقم الهاتف وإدارة الأسطول',
      description:
        'أنشئ حساب وكالتك برقم الهاتف والرمز السري فقط مع تحديد اختياري للموقع الجغرافي، وأضف سياراتك في خطوتين من الكتالوج المركزي مع تعديل الإتاحة في أي وقت.',
      icon: CarFront,
    },
    {
      number: '02',
      title: 'حرية التسعير والضمانة ومؤشر السوق',
      description: (
        <>
          حدّد السعر اليومي بحرية مع تنبيهات ذكية تقارنه بمتوسط العروض المشابهة، واختر مستوى الضمانة المالية (
          {allowZeroDeposit ? (
            <>
              <span className="font-mono-tabular">0</span> إلى{' '}
            </>
          ) : (
            'حتى '
          )}
          <span className="font-mono-tabular">{maxDepositAmount}</span> درهم دون شيك ضمان) مع إبراز خيار «بدون ضمانة مالية» تلقائياً.
        </>
      ),
      icon: SlidersHorizontal,
    },
    {
      number: '03',
      title: 'إدارة الطلبات ومحاضر التسليم والإرجاع',
      description:
        'أكّد توفر السيارة أو اعتذر قبل اعتماد الحجز، مع حجب بيانات الزبون إلى حين التحقق من الدفع، وتوثيق محاضر التسليم والإرجاع الرقمية لقراءة العداد والوقود والحالة.',
      icon: ClipboardCheck,
    },
    {
      number: '04',
      title: (
        <>
          مستحقات <span className="font-mono-tabular">{agencyPayoutPercent}%</span> وتقييمات موثوقة
        </>
      ),
      description: (
        <>
          استلم وتابع مستحقات وكالتك البالغة{' '}
          <span className="font-mono-tabular">{agencyPayoutPercent}%</span> مباشرة من الزبون عند التسليم، وعزّز رصيد الثقة وشارة «وكالة موثوقة» عبر تقييمات الحجوزات المكتملة مع إدارة الإعدادات والرمز السري.
        </>
      ),
      icon: Award,
    },
  ];

  return (
    <section
      id="partner-agencies"
      aria-labelledby="partner-agencies-heading"
      className="max-w-6xl mx-auto px-4 sm:px-6 py-7 sm:py-10 border-t border-[var(--karya-border)]/75 scroll-mt-16 karya-reveal"
      dir="rtl"
    >
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-6 sm:mb-8">
        <div className="space-y-2">
          <p className="text-xs sm:text-[13px] font-extrabold text-[var(--karya-action)]">
            خاص بوكالات كراء السيارات · انضم كشريك
          </p>
          <h2
            id="partner-agencies-heading"
            className="text-xl sm:text-2xl lg:text-[28px] font-extrabold text-[var(--karya-primary)] leading-tight [text-wrap:balance]"
          >
            هل تملك وكالة لكراء السيارات؟ أدر أسطولك وحجوزاتك من لوحة واحدة
          </h2>
          <p className="text-xs sm:text-sm lg:text-[15px] text-[var(--karya-text-muted)] max-w-2xl leading-relaxed">
            مسار مخصّص لشركاء التأجير لإدارة الأسطول واستقبال طلبات الحجز الموثّقة في مدن المغرب ضمن قواعد واضحة تحفظ حقوق الوكالة والزبون.
          </p>
        </div>

        {onBackToSearch && (
          <div className="shrink-0 text-xs text-[var(--karya-text-muted)]">
            <span>تبحث عن سيارة للكراء؟ </span>
            <button
              type="button"
              onClick={onBackToSearch}
              className="font-extrabold text-[var(--karya-action)] hover:text-[var(--karya-primary)] hover:underline underline-offset-4 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] rounded px-0.5"
            >
              العودة إلى البحث
            </button>
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Verified Agency Portal Capabilities Grid (7 cols) */}
        <div className="lg:col-span-7 grid grid-cols-1 sm:grid-cols-2 gap-4">
          {capabilities.map((item) => {
            const IconComponent = item.icon;
            return (
              <article
                key={item.number}
                className="bg-[var(--karya-surface)] rounded-2xl border border-[var(--karya-border)] p-5 flex flex-col justify-between gap-3 shadow-[0_2px_10px_-6px_rgba(23,59,87,0.06)] hover:border-[var(--karya-action)]/40 karya-card-lift"
              >
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <span
                      className="w-9 h-9 rounded-lg bg-[var(--karya-action-soft)] text-[var(--karya-action)] flex items-center justify-center shrink-0"
                      aria-hidden="true"
                    >
                      <IconComponent className="w-4.5 h-4.5" />
                    </span>
                    <span className="font-mono-tabular text-xs font-bold text-[var(--karya-text-muted)]">
                      {item.number}
                    </span>
                  </div>

                  <h3 className="text-base font-extrabold text-[var(--karya-primary)] leading-snug">
                    {item.title}
                  </h3>
                  <p className="text-[13px] sm:text-sm text-[var(--karya-text)]/90 leading-relaxed">
                    {item.description}
                  </p>
                </div>
              </article>
            );
          })}
        </div>

        {/* Partnership Rules & Registration Conversion Card (5 cols) */}
        <aside className="lg:col-span-5 bg-[var(--karya-surface)] rounded-2xl border border-[var(--karya-border)] p-5 sm:p-6 flex flex-col justify-between gap-6 shadow-[0_8px_24px_-12px_rgba(23,59,87,0.14)]">
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <span
                className="w-10 h-10 rounded-xl bg-[var(--karya-primary)] text-[var(--karya-accent)] flex items-center justify-center shrink-0"
                aria-hidden="true"
              >
                <Building2 className="w-5 h-5" />
              </span>
              <div>
                <h3 className="text-base sm:text-lg font-extrabold text-[var(--karya-primary)] leading-snug">
                  شروط وتوزيع الشراكة المعتمد
                </h3>
                <p className="text-xs text-[var(--karya-text-muted)] mt-0.5">
                  قواعد واضحة تُعتمد عند تسجيل الوكالة
                </p>
              </div>
            </div>

            <dl className="divide-y divide-[var(--karya-border)] border-y border-[var(--karya-border)] text-xs sm:text-[13px]">
              <div className="py-3 flex items-center justify-between gap-3">
                <dt className="text-[var(--karya-text-muted)]">طريقة التسجيل</dt>
                <dd className="font-bold text-[var(--karya-primary)] text-left">
                  رقم الهاتف والرمز السري (دون بريد أو حساب بنكي)
                </dd>
              </div>
              <div className="py-3 flex items-center justify-between gap-3">
                <dt className="text-[var(--karya-text-muted)]">مستحقات الوكالة</dt>
                <dd className="font-extrabold text-[var(--karya-primary)] text-left">
                  <span className="font-mono-tabular">{agencyPayoutPercent}%</span> المتبقية مباشرة عند التسليم
                </dd>
              </div>
              <div className="py-3 flex items-center justify-between gap-3">
                <dt className="text-[var(--karya-text-muted)]">عربون تأكيد الحجز</dt>
                <dd className="font-extrabold text-[var(--karya-action)] text-left">
                  <span className="font-mono-tabular">{commissionPercent}%</span> يؤديها الزبون عبر المنصة لتأكيد الحجز
                </dd>
              </div>
              <div className="py-3 flex items-center justify-between gap-3">
                <dt className="text-[var(--karya-text-muted)]">الضمانة المالية للسيارة</dt>
                <dd className="font-bold text-[var(--karya-primary)] text-left">
                  {allowZeroDeposit ? (
                    <>
                      <span className="font-mono-tabular">0</span> —{' '}
                    </>
                  ) : (
                    'حتى '
                  )}
                  <span className="font-mono-tabular">{maxDepositAmount}</span> درهم حسب السيارة · بدون شيك
                </dd>
              </div>
              <div className="py-3 flex items-center justify-between gap-3">
                <dt className="text-[var(--karya-text-muted)]">معايير الكراء والاعتماد</dt>
                <dd className="font-bold text-[var(--karya-primary)] text-left">
                  توثيق إداري · <span className="font-mono-tabular">3</span> أيام+ · رخصة {minLicenseLabel}+
                </dd>
              </div>
            </dl>
          </div>

          <div className="space-y-2.5">
            <p className="text-xs text-[var(--karya-text-muted)] leading-relaxed">
              تنتقل مباشرة إلى بوابة الوكالات لتسجيل وكالتك أو تسجيل الدخول ومتابعة أسطولك وطلبات الحجز.
            </p>
            <a
              href="/agency"
              onClick={(e) => {
                e.preventDefault();
                onGoToAgency();
              }}
              className="w-full min-h-[46px] rounded-xl bg-[var(--karya-primary)] hover:bg-[var(--karya-primary-hover)] text-white px-5 py-3 text-sm font-extrabold flex items-center justify-center gap-2 karya-section-transition transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] focus-visible:ring-offset-2"
            >
              <span>انضم كشريك الآن</span>
              <ArrowLeft className="w-4 h-4 shrink-0" aria-hidden="true" />
            </a>
          </div>
        </aside>
      </div>
    </section>
  );
};
