import React from 'react';
import { Lock, MessageCircle, ArrowUpLeft } from 'lucide-react';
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

const LANDING_SECTION_LINKS = [
  { id: 'fleet-offers', label: 'عروض السيارات' },
  { id: 'how-it-works', label: 'كيف تعمل Karya' },
  { id: 'trust-safety', label: 'الثقة والأمان' },
  { id: 'partner-agencies', label: 'الوكالات الشريكة' },
  { id: 'faq', label: 'الأسئلة الشائعة' },
] as const;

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
          {/* Column 1: About Karya */}
          <div className="space-y-3.5">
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
              منصة مغربية تربط المسافرين والزبائن بوكالات كراء السيارات الموثّقة بأسعار شفافة وتأكيد واضح لكل حجز.
            </p>

            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-300 font-semibold">
              <span>
                <span className="font-mono-tabular text-[var(--karya-accent)]">10%</span> (افتراضياً) عربون تأكيد
              </span>
              <span aria-hidden="true">·</span>
              <span>
                <span className="font-mono-tabular text-[var(--karya-accent)]">90%</span> للوكالة عند الاستلام
              </span>
              <span aria-hidden="true">·</span>
              <span>
                ضمانة <span className="font-mono-tabular">0–3000</span> درهم
              </span>
            </div>
          </div>

          {/* Column 2: Landing Page Sections */}
          <nav aria-label="أقسام الصفحة الرئيسية" className="space-y-3">
            <h2 className="text-sm font-extrabold text-white">أقسام المنصة</h2>
            <ul className="space-y-2 text-xs sm:text-[13px]">
              {LANDING_SECTION_LINKS.map((item) => (
                <li key={item.id}>
                  <a
                    href={`/#${item.id}`}
                    onClick={(e) => {
                      e.preventDefault();
                      onNavigateToSection(item.id);
                    }}
                    className="inline-flex items-center min-h-[32px] text-slate-200 hover:text-white hover:underline underline-offset-4 decoration-[var(--karya-accent)] karya-section-transition transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 rounded"
                  >
                    {item.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>

          {/* Column 3: Actual Platform Routes */}
          <nav aria-label="بوابات المنصة" className="space-y-3">
            <h2 className="text-sm font-extrabold text-white">البوابات والمسارات</h2>
            <ul className="space-y-2 text-xs sm:text-[13px]">
              <li>
                <a
                  href="/"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate('discover');
                  }}
                  aria-current={route === 'discover' ? 'page' : undefined}
                  className={`inline-flex items-center min-h-[32px] hover:text-white hover:underline underline-offset-4 decoration-[var(--karya-accent)] karya-section-transition transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 rounded ${
                    route === 'discover' ? 'text-white font-bold' : 'text-slate-200'
                  }`}
                >
                  تصفح السيارات المتاحة
                </a>
              </li>
              <li>
                <a
                  href="/my-bookings"
                  onClick={(e) => {
                    e.preventDefault();
                    onNavigate('bookings');
                  }}
                  aria-current={route === 'bookings' ? 'page' : undefined}
                  className={`inline-flex items-center min-h-[32px] hover:text-white hover:underline underline-offset-4 decoration-[var(--karya-accent)] karya-section-transition transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60 rounded ${
                    route === 'bookings' ? 'text-white font-bold' : 'text-slate-200'
                  }`}
                >
                  حجوزاتي وتتبع الطلب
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
                    route === 'agency' ? 'text-white font-bold' : 'text-slate-200'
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
                      route === 'admin' ? 'text-white font-bold' : 'text-slate-200'
                    }`}
                  >
                    لوحة الإدارة
                  </a>
                </li>
              )}
            </ul>
          </nav>

          {/* Column 4: Official Support & Verified Rules Summary */}
          <div className="space-y-3.5">
            <h2 className="text-sm font-extrabold text-white">الدعم وقواعد الحجز</h2>
            <p className="text-xs text-slate-300 leading-relaxed">
              رخصة سياقة منذ سنتين على الأقل، مدة كراء من{' '}
              <span className="font-mono-tabular">3</span> إلى{' '}
              <span className="font-mono-tabular">90</span> يوماً،{' '}
              <span className="font-mono-tabular">10%</span> (افتراضياً) عربون تأكيد بالتحويل البنكي عبر المنصة و
              <span className="font-mono-tabular">90%</span> مباشرة للوكالة عند الاستلام، وضمانة مستقلة من{' '}
              <span className="font-mono-tabular">0</span> إلى{' '}
              <span className="font-mono-tabular">3000</span> درهم حسب السيارة والوكالة دون شيك ضمان.
            </p>

            {hasWhatsApp && (
              <a
                href={whatsappHref}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={`تواصل مع دعم Karya عبر واتساب (${PLATFORM_WHATSAPP_DISPLAY})`}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl bg-[#173B57] hover:bg-[var(--karya-action)] border border-white/15 text-white px-4 py-2.5 min-h-[44px] text-xs font-extrabold whitespace-nowrap karya-section-transition transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
              >
                <MessageCircle className="w-4 h-4 shrink-0 text-[var(--karya-accent)]" aria-hidden="true" />
                <span>دعم واتساب</span>
                <span dir="ltr" className="font-mono-tabular text-slate-200">
                  {PLATFORM_WHATSAPP_DISPLAY}
                </span>
                <ArrowUpLeft className="w-3.5 h-3.5 shrink-0 text-slate-300" aria-hidden="true" />
              </a>
            )}
          </div>
        </div>
      </div>

      {/* Bottom Copyright Strip + Preserved Hidden Admin Entry */}
      <div className="bg-[#0B1F30]/85 border-t border-white/10">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:pr-8 md:pl-44 lg:pl-44 py-4 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-slate-300">
          <div onClick={onCopyrightClick} className="select-none cursor-default text-center sm:text-right">
            © Karya — كراء السيارات في المغرب بشروط واضحة وثقة متبادلة
          </div>
          {route === 'discover' && (
            <div className="flex items-center">
              <button
                type="button"
                onClick={onOpenAdminEntry}
                aria-label="دخول الإدارة"
                title=""
                className="text-slate-400/45 hover:text-slate-200 karya-section-transition transition-colors p-1.5 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
              >
                <Lock className="w-3 h-3" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </div>
    </footer>
  );
};
