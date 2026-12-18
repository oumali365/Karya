import React from 'react';
import {
  Lock,
  MessageCircle,
  ArrowUpLeft,
  CheckCircle2,
  ShieldCheck,
  ChevronDown,
  FileText,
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
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-8 lg:gap-10">
          {/* Column 1: Brand & Trust Badges */}
          <div className="space-y-4">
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

            <p className="text-xs sm:text-[13px] text-slate-200/90 leading-relaxed">
              منصة مغربية تربط المسافرين والزبائن بوكالات كراء السيارات الموثّقة بأسعار شفافة وتأكيد موثوق لكل حجز.
            </p>

            {/* 3 Trust Pills: Simplified, direct, transparent */}
            <div className="space-y-2 pt-1">
              <div className="flex flex-col gap-1.5 text-xs">
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/5 border border-white/10 text-slate-200 font-semibold">
                  <CheckCircle2 className="w-3.5 h-3.5 text-[var(--karya-accent)] shrink-0" aria-hidden="true" />
                  <span>عربون تأكيد <strong className="text-white font-mono-tabular">10%</strong> عبر المنصة</span>
                </span>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/5 border border-white/10 text-slate-200 font-semibold">
                  <CheckCircle2 className="w-3.5 h-3.5 text-[var(--karya-accent)] shrink-0" aria-hidden="true" />
                  <span>الباقي <strong className="text-white font-mono-tabular">90%</strong> للوكالة عند الاستلام</span>
                </span>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/5 border border-white/10 text-slate-200 font-semibold">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
                  <span>ضمانة محددة مسبقاً لكل سيارة (بدون شيك)</span>
                </span>
              </div>
            </div>
          </div>

          {/* Column 2: Platform Links */}
          <nav aria-label="روابط المنصة" className="space-y-3">
            <h2 className="text-sm font-extrabold text-white">المنصة</h2>
            <ul className="space-y-2 text-xs sm:text-[13px]">
              <li>
                <a
                  href="/#fleet-offers"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigateToSection('fleet-offers');
                  }}
                  className="inline-flex items-center min-h-[30px] text-slate-300 hover:text-white hover:underline underline-offset-4 decoration-[var(--karya-accent)] karya-section-transition transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 rounded"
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
                  className="inline-flex items-center min-h-[30px] text-slate-300 hover:text-white hover:underline underline-offset-4 decoration-[var(--karya-accent)] karya-section-transition transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 rounded"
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
                  className="inline-flex items-center min-h-[30px] text-slate-300 hover:text-white hover:underline underline-offset-4 decoration-[var(--karya-accent)] karya-section-transition transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 rounded"
                >
                  الثقة والأمان
                </a>
              </li>
            </ul>
          </nav>

          {/* Column 3: Account & Partners */}
          <nav aria-label="الحساب والشركاء" className="space-y-3">
            <h2 className="text-sm font-extrabold text-white">الحساب والشركاء</h2>
            <ul className="space-y-2 text-xs sm:text-[13px]">
              <li>
                <a
                  href="/my-bookings"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate('bookings');
                  }}
                  aria-current={route === 'bookings' ? 'page' : undefined}
                  className={`inline-flex items-center min-h-[30px] hover:text-white hover:underline underline-offset-4 decoration-[var(--karya-accent)] karya-section-transition transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 rounded ${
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
                  className="inline-flex items-center min-h-[30px] text-slate-300 hover:text-white hover:underline underline-offset-4 decoration-[var(--karya-accent)] karya-section-transition transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 rounded"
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
                  className={`inline-flex items-center min-h-[30px] hover:text-white hover:underline underline-offset-4 decoration-[var(--karya-accent)] karya-section-transition transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 rounded ${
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
                    className={`inline-flex items-center min-h-[30px] hover:text-white hover:underline underline-offset-4 decoration-[var(--karya-accent)] karya-section-transition transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 rounded ${
                      route === 'admin' ? 'text-white font-bold' : 'text-slate-300'
                    }`}
                  >
                    لوحة الإدارة
                  </a>
                </li>
              )}
            </ul>
          </nav>

          {/* Column 4: Help, Rules Summary & WhatsApp Support */}
          <div className="space-y-3.5">
            <h2 className="text-sm font-extrabold text-white">المساعدة والدعم</h2>
            <ul className="space-y-2 text-xs sm:text-[13px]">
              <li>
                <a
                  href="/#faq"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigateToSection('faq');
                  }}
                  className="inline-flex items-center min-h-[30px] text-slate-300 hover:text-white hover:underline underline-offset-4 decoration-[var(--karya-accent)] karya-section-transition transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 rounded"
                >
                  الأسئلة الشائعة
                </a>
              </li>
            </ul>

            {/* Accordion: ملخص شروط الحجز والضمان */}
            <details className="group rounded-xl bg-white/5 border border-white/10 overflow-hidden text-xs text-slate-300">
              <summary className="flex items-center justify-between p-2.5 cursor-pointer font-semibold text-slate-200 hover:text-white select-none list-none transition-colors">
                <span className="flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-[var(--karya-accent)] shrink-0" aria-hidden="true" />
                  ملخص شروط الحجز والضمان
                </span>
                <ChevronDown className="w-3.5 h-3.5 transition-transform group-open:rotate-180 text-slate-400" aria-hidden="true" />
              </summary>
              <div className="p-3 pt-1 border-t border-white/5 space-y-1.5 text-[11px] leading-relaxed text-slate-300 bg-black/10">
                <p className="flex items-start gap-1.5">
                  <span className="text-[var(--karya-accent)] font-bold">·</span>
                  <span><strong>رخصة سياقة:</strong> سنتان فأكثر لحجز وقيادة السيارات.</span>
                </p>
                <p className="flex items-start gap-1.5">
                  <span className="text-[var(--karya-accent)] font-bold">·</span>
                  <span><strong>مدة الكراء:</strong> من 3 إلى 90 يوماً.</span>
                </p>
                <p className="flex items-start gap-1.5">
                  <span className="text-[var(--karya-accent)] font-bold">·</span>
                  <span><strong>الالتزام المالي:</strong> عربون تأكيد 10% عبر المنصة، و90% مباشرة للوكالة عند الاستلام، وضمانة مستقلة محددة مسبقاً لكل سيارة دون شيك ضمان.</span>
                </p>
              </div>
            </details>

            {/* High-Visibility WhatsApp Support Card */}
            {hasWhatsApp && (
              <a
                href={whatsappHref}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`تواصل مع دعم Karya عبر واتساب (${PLATFORM_WHATSAPP_DISPLAY})`}
                className="group flex flex-col gap-1.5 p-3 rounded-xl bg-gradient-to-r from-emerald-950/40 to-[#173B57] hover:from-emerald-900/50 hover:to-[var(--karya-action)] border border-emerald-500/25 hover:border-emerald-400/50 text-white karya-section-transition transition-all shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400/60"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <div className="w-7 h-7 rounded-lg bg-emerald-500/20 flex items-center justify-center shrink-0 text-emerald-400 group-hover:scale-105 transition-transform">
                      <MessageCircle className="w-4 h-4" aria-hidden="true" />
                    </div>
                    <span className="text-xs font-bold text-white">مساعدة فورية عبر واتساب</span>
                  </div>
                  <ArrowUpLeft className="w-3.5 h-3.5 shrink-0 text-slate-300 group-hover:-translate-x-0.5 group-hover:-translate-y-0.5 transition-transform" aria-hidden="true" />
                </div>
                <div className="flex items-center justify-between gap-2 text-[11px] text-slate-300 pt-0.5 border-t border-white/5">
                  <span>استفسر عن حجزك أو سيارتك</span>
                  <span dir="ltr" className="font-mono-tabular font-medium text-emerald-300">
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
                aria-label="دخول الإدارة"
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

