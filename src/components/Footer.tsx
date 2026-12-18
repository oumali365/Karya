import React from 'react';
import {
  Lock,
  MessageCircle,
  ArrowUpLeft,
  CheckCircle2,
  ShieldCheck,
} from 'lucide-react';
import {
  CONFIGURED_WHATSAPP,
  DEFAULT_SUPPORT_MESSAGE,
  PLATFORM_WHATSAPP_DISPLAY,
} from './FloatingWhatsAppButton';

export type FooterRoute = 'discover' | 'bookings' | 'agency' | 'admin';

interface FooterProps {
  route: FooterRoute;
  isAdmin: boolean;
  onNavigate: (nextRoute: FooterRoute) => void;
  onNavigateToSection: (sectionId: string) => void;
  onCopyrightClick: () => void;
  onOpenAdminEntry: () => void;
}

export const Footer: React.FC<FooterProps> = ({
  route,
  isAdmin,
  onNavigate,
  onNavigateToSection,
  onCopyrightClick,
  onOpenAdminEntry,
}) => {
  const hasWhatsApp = CONFIGURED_WHATSAPP.length >= 9;
  const whatsappHref = `https://wa.me/${CONFIGURED_WHATSAPP || '212772865632'}?text=${DEFAULT_SUPPORT_MESSAGE}`;

  return (
    <footer
      className="bg-[#102B40] text-slate-200 border-t border-[#173B57] mt-auto karya-reveal"
      dir="rtl"
    >
      <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 py-10 sm:py-12">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-8 lg:gap-8">
          {/* Column 1: Brand & Compact Trust Badges (4 cols on desktop) */}
          <div className="sm:col-span-2 lg:col-span-4 space-y-4">
            <a
              href="/"
              onClick={(e) => {
                e.preventDefault();
                onNavigate('discover');
              }}
              dir="ltr"
              aria-label="Karya الصفحة الرئيسية"
              className="font-['Plus_Jakarta_Sans',sans-serif] text-2xl font-bold tracking-[-0.025em] leading-tight text-white inline-flex items-baseline whitespace-nowrap hover:opacity-90 karya-section-transition transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 rounded"
            >
              <span>Karya</span>
              <span className="text-[var(--karya-accent)] font-bold ms-[1.5px]" aria-hidden="true">
                .
              </span>
            </a>

            <p className="text-xs sm:text-[13px] text-slate-200/90 leading-relaxed max-w-sm">
              منصة مغربية تربط المسافرين والزبائن بوكالات كراء السيارات الموثّقة بأسعار شفافة وتأكيد موثوق لكل حجز.
            </p>

            {/* Compact Trust Badges */}
            <div className="flex flex-col gap-2 pt-1 max-w-sm">
              <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white/[0.04] border border-white/10 text-[11px] sm:text-xs text-slate-200">
                <CheckCircle2 className="w-3.5 h-3.5 text-[var(--karya-accent)] shrink-0" aria-hidden="true" />
                <span>
                  عربون تأكيد <strong className="text-white font-mono-tabular">10%</strong> عبر المنصة
                </span>
              </div>

              <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white/[0.04] border border-white/10 text-[11px] sm:text-xs text-slate-200">
                <CheckCircle2 className="w-3.5 h-3.5 text-[var(--karya-accent)] shrink-0" aria-hidden="true" />
                <span>
                  الباقي <strong className="text-white font-mono-tabular">90%</strong> للوكالة عند الاستلام
                </span>
              </div>

              <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white/[0.04] border border-white/10 text-[11px] sm:text-xs text-slate-200">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
                <span>ضمانة محددة مسبقاً لكل سيارة (بدون شيك)</span>
              </div>
            </div>
          </div>

          {/* Column 2: Platform Links (2 cols on desktop) */}
          <nav aria-label="روابط المنصة" className="lg:col-span-2 space-y-3">
            <h2 className="text-xs font-extrabold uppercase tracking-wider text-white/95">
              المنصة
            </h2>
            <ul className="space-y-1.5 text-xs sm:text-[13px]">
              <li>
                <a
                  href="/#fleet-offers"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigateToSection('fleet-offers');
                  }}
                  className="inline-flex items-center min-h-[32px] text-slate-300 hover:text-white hover:underline underline-offset-4 decoration-[var(--karya-accent)] karya-section-transition transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 rounded"
                >
                  تصفح عروض السيارات
                </a>
              </li>
              <li>
                <a
                  href="/#how-it-works"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigateToSection('how-it-works');
                  }}
                  className="inline-flex items-center min-h-[32px] text-slate-300 hover:text-white hover:underline underline-offset-4 decoration-[var(--karya-accent)] karya-section-transition transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 rounded"
                >
                  كيف تعمل Karya
                </a>
              </li>
              <li>
                <a
                  href="/#trust-safety"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigateToSection('trust-safety');
                  }}
                  className="inline-flex items-center min-h-[32px] text-slate-300 hover:text-white hover:underline underline-offset-4 decoration-[var(--karya-accent)] karya-section-transition transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 rounded"
                >
                  الثقة والأمان
                </a>
              </li>
            </ul>
          </nav>

          {/* Column 3: Account & Partners (3 cols on desktop) */}
          <nav aria-label="الحساب والشركاء" className="lg:col-span-3 space-y-3">
            <h2 className="text-xs font-extrabold uppercase tracking-wider text-white/95">
              الحساب والشركاء
            </h2>
            <ul className="space-y-1.5 text-xs sm:text-[13px]">
              <li>
                <a
                  href="/my-bookings"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate('bookings');
                  }}
                  aria-current={route === 'bookings' ? 'page' : undefined}
                  className={`inline-flex items-center min-h-[32px] hover:text-white hover:underline underline-offset-4 decoration-[var(--karya-accent)] karya-section-transition transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 rounded ${
                    route === 'bookings' ? 'text-white font-bold' : 'text-slate-300'
                  }`}
                >
                  حجوزاتي وتتبع الطلب
                </a>
              </li>
              <li>
                <a
                  href="/#partner-agencies"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigateToSection('partner-agencies');
                  }}
                  className="inline-flex items-center min-h-[32px] text-slate-300 hover:text-white hover:underline underline-offset-4 decoration-[var(--karya-accent)] karya-section-transition transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 rounded"
                >
                  الوكالات الشريكة
                </a>
              </li>
              <li>
                <a
                  href="/agency"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate('agency');
                  }}
                  aria-current={route === 'agency' ? 'page' : undefined}
                  className={`inline-flex items-center min-h-[32px] hover:text-white hover:underline underline-offset-4 decoration-[var(--karya-accent)] karya-section-transition transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 rounded ${
                    route === 'agency' ? 'text-white font-bold' : 'text-slate-300'
                  }`}
                >
                  للوكالات · انضم كشريك
                </a>
              </li>
              {isAdmin && (
                <li>
                  <a
                    href="/admin-portal"
                    onClick={(e) => {
                      e.preventDefault();
                      onNavigate('admin');
                    }}
                    aria-current={route === 'admin' ? 'page' : undefined}
                    className={`inline-flex items-center min-h-[32px] hover:text-white hover:underline underline-offset-4 decoration-[var(--karya-accent)] karya-section-transition transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 rounded ${
                      route === 'admin' ? 'text-white font-bold' : 'text-slate-300'
                    }`}
                  >
                    لوحة الإدارة
                  </a>
                </li>
              )}
            </ul>
          </nav>

          {/* Column 4: Help & WhatsApp Support (3 cols on desktop) */}
          <div className="lg:col-span-3 space-y-4">
            <div className="space-y-3">
              <h2 className="text-xs font-extrabold uppercase tracking-wider text-white/95">
                المساعدة والدعم
              </h2>
              <ul className="space-y-1.5 text-xs sm:text-[13px]">
                <li>
                  <a
                    href="/#faq"
                    onClick={(e) => {
                      e.preventDefault();
                      onNavigateToSection('faq');
                    }}
                    className="inline-flex items-center min-h-[32px] text-slate-300 hover:text-white hover:underline underline-offset-4 decoration-[var(--karya-accent)] karya-section-transition transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 rounded"
                  >
                    الأسئلة الشائعة
                  </a>
                </li>
              </ul>

              {/* Static, Non-Collapsible Micro Note */}
              <p className="text-[11px] leading-relaxed text-slate-300/80 bg-white/[0.03] border border-white/[0.07] rounded-lg px-3 py-2">
                <strong className="text-slate-200 font-semibold">شروط أساسية:</strong> رخصة سياقة سنتان فأكثر · مدة الكراء من 3 إلى 90 يوماً.
              </p>
            </div>

            {/* High-Visibility WhatsApp Support Card */}
            {hasWhatsApp && (
              <a
                href={whatsappHref}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`تواصل مع دعم Karya عبر واتساب (${PLATFORM_WHATSAPP_DISPLAY})`}
                className="group flex flex-col gap-2 p-3.5 rounded-xl bg-gradient-to-br from-emerald-950/50 to-[#173B57] hover:from-emerald-900/50 hover:to-[var(--karya-action)] border border-emerald-500/30 hover:border-emerald-400/60 text-white karya-section-transition transition-all shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="w-7 h-7 rounded-lg bg-emerald-500/20 flex items-center justify-center shrink-0 text-emerald-400 group-hover:scale-105 transition-transform">
                      <MessageCircle className="w-4 h-4" aria-hidden="true" />
                    </span>
                    <span className="text-xs font-bold text-white">مساعدة فورية عبر واتساب</span>
                  </div>
                  <ArrowUpLeft
                    className="w-4 h-4 shrink-0 text-slate-300 group-hover:-translate-x-0.5 group-hover:-translate-y-0.5 transition-transform"
                    aria-hidden="true"
                  />
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-300 pt-2 border-t border-white/10">
                  <span>استفسر عن حجزك أو سيارتك</span>
                  <span dir="ltr" className="font-mono-tabular font-semibold text-emerald-300">
                    {PLATFORM_WHATSAPP_DISPLAY}
                  </span>
                </div>
              </a>
            )}
          </div>
        </div>
      </div>

      {/* Bottom Copyright Strip + Trust Badge & Admin Entry */}
      <div className="bg-[#0B1F30]/90 border-t border-white/10">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:pr-8 md:pl-44 lg:pl-44 py-4 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-300">
          <div
            onClick={onCopyrightClick}
            className="select-none cursor-default text-center sm:text-right flex flex-wrap items-center justify-center sm:justify-start gap-x-2 gap-y-1"
          >
            <span>© Karya — كراء السيارات في المغرب بشروط واضحة وثقة متبادلة</span>
            <span className="text-slate-500 hidden sm:inline" aria-hidden="true">·</span>
            <span className="text-slate-400">المملكة المغربية</span>
          </div>

          <div className="flex items-center">
            {route === 'discover' && (
              <button
                type="button"
                onClick={onOpenAdminEntry}
                aria-label="حجز آمن ومعلومات مؤكدة"
                className="inline-flex items-center gap-1.5 text-slate-300/80 hover:text-white karya-section-transition transition-colors py-1 px-2 rounded-md hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
              >
                <Lock className="w-3.5 h-3.5 text-emerald-400" aria-hidden="true" />
                <span className="text-[11px] font-medium">حجز آمن ومعلومات مؤكدة</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </footer>
  );
};