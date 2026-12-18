import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import {
  Loader2,
  Home,
  CalendarCheck2,
  Building2,
  HelpCircle,
  ShieldCheck,
  X,
  MessageCircle,
  CheckCircle2,
  Search,
} from 'lucide-react';
import { supabase } from './lib/supabase';
import { verifyAdminAccess } from './lib/adminAuth';
import { useModalAccessibility } from './lib/useModalAccessibility';
import { useKaryaScrollReveal } from './lib/useKaryaScrollReveal';
import { getRouteSeoConfig, syncDocumentSeoMetadata } from './lib/seoMetadata';
import { CustomerPortal } from './components/CustomerPortal';
import { MyBookingsView } from './components/MyBookingsView';
const AgencyPortal = lazy(() =>
  import('./components/AgencyPortal').then((mod) => ({ default: mod.AgencyPortal })),
);
const AdminConsole = lazy(() =>
  import('./components/AdminConsole').then((mod) => ({ default: mod.AdminConsole })),
);
import { AdminPinModal } from './components/AdminPinModal';
import { Footer } from './components/Footer';
import {
  FloatingWhatsAppButton,
  CONFIGURED_WHATSAPP,
  DEFAULT_SUPPORT_MESSAGE,
} from './components/FloatingWhatsAppButton';
import type { BookingStatus, CreatedBooking } from './types/karya';

type AppRoute = 'discover' | 'bookings' | 'agency' | 'admin';

const BOOKINGS_STORAGE_KEY = 'karya_recent_bookings_v1';

function loadStoredBookings(): CreatedBooking[] {
  try {
    const raw = window.localStorage.getItem(BOOKINGS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? (parsed as (CreatedBooking & { is_demo?: boolean })[]).filter(
          (b) =>
            !b?.is_demo &&
            !(typeof b?.receipt_url === 'string' && b.receipt_url.startsWith('local://')),
        )
      : [];
  } catch {
    return [];
  }
}

function saveStoredBookings(bookings: CreatedBooking[]) {
  try {
    window.localStorage.setItem(BOOKINGS_STORAGE_KEY, JSON.stringify(bookings.slice(0, 30)));
  } catch {
    // Ignore storage quota errors
  }
}

function pathToRoute(pathname: string, search = ''): AppRoute {
  const normalized = pathname.replace(/\/+$/, '') || '/';
  if (normalized === '/admin-portal') return 'admin';
  if (normalized === '/agency') return 'agency';
  if (normalized === '/my-bookings' || normalized === '/track') return 'bookings';
  if (search && new URLSearchParams(search).get('track')?.trim()) return 'bookings';
  return 'discover';
}

function routeToPath(route: AppRoute): string {
  switch (route) {
    case 'admin':
      return '/admin-portal';
    case 'agency':
      return '/agency';
    case 'bookings':
      return '/my-bookings';
    case 'discover':
    default:
      return '/';
  }
}

function PortalLoadingFallback() {
  return (
    <div
      role="status"
      aria-live="polite"
      dir="rtl"
      className="min-h-[60vh] flex flex-col items-center justify-center gap-3 px-4 py-12 bg-[var(--karya-bg)] text-[var(--karya-text)]"
    >
      <div className="flex items-center justify-center w-12 h-12 rounded-xl bg-[var(--karya-surface)] border border-[var(--karya-border)] shadow-xs">
        <Loader2 className="w-6 h-6 animate-spin text-[var(--karya-action)]" aria-hidden="true" />
      </div>
      <p className="text-sm font-semibold text-[var(--karya-text-muted)]">
        جاري تحميل البوابة...
      </p>
    </div>
  );
}

export function App() {
  const [route, setRoute] = useState<AppRoute>(() =>
    pathToRoute(window.location.pathname, window.location.search),
  );
  const [locationSearch, setLocationSearch] = useState(() => window.location.search);
  useKaryaScrollReveal([route]);
  const [recentBookings, setRecentBookings] = useState<CreatedBooking[]>(() => loadStoredBookings());
  const [isAdmin, setIsAdmin] = useState(false);
  const [adminChecked, setAdminChecked] = useState(false);
  const [showAdminPinModal, setShowAdminPinModal] = useState(false);
  const [showMobileHelpSheet, setShowMobileHelpSheet] = useState(false);
  const copyrightClickTimestamps = useRef<number[]>([]);
  const pendingSectionRef = useRef<string | null>(null);
  const adminCheckSeqRef = useRef(0);
  const helpSheetPanelRef = useRef<HTMLDivElement | null>(null);
  const helpSheetCloseRef = useRef<HTMLButtonElement | null>(null);

  useModalAccessibility({
    isOpen: showMobileHelpSheet,
    onClose: () => setShowMobileHelpSheet(false),
    containerRef: helpSheetPanelRef,
    initialFocusRef: helpSheetCloseRef,
  });

  const getScrollBehavior = (): ScrollBehavior =>
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
      ? 'auto'
      : 'smooth';

  const scrollToSectionElement = (sectionId: string) => {
    const target = document.getElementById(sectionId);
    if (target) {
      target.scrollIntoView({ behavior: getScrollBehavior(), block: 'start' });
    }
  };

  const navigate = (nextRoute: AppRoute, replace = false) => {
    setShowMobileHelpSheet(false);
    pendingSectionRef.current = null;
    const targetPath = routeToPath(nextRoute);
    if (window.location.pathname !== targetPath || window.location.hash) {
      if (replace) {
        window.history.replaceState(null, '', targetPath);
      } else {
        window.history.pushState(null, '', targetPath);
      }
    }
    setRoute(nextRoute);
    setLocationSearch(window.location.search);
    window.scrollTo({ top: 0, behavior: getScrollBehavior() });
  };

  const navigateToSection = (sectionId: string) => {
    setShowMobileHelpSheet(false);
    const targetHash = `#${sectionId}`;
    const targetUrl = `/${targetHash}`;

    if (route === 'discover') {
      if (window.location.pathname !== '/' || window.location.hash !== targetHash) {
        window.history.pushState(null, '', targetUrl);
      }
      setLocationSearch(window.location.search);
      scrollToSectionElement(sectionId);
      return;
    }

    pendingSectionRef.current = sectionId;
    window.history.pushState(null, '', targetUrl);
    setLocationSearch(window.location.search);
    setRoute('discover');
  };

  const refreshAdminStatus = async () => {
    const seq = ++adminCheckSeqRef.current;
    const { isAdmin: verified } = await verifyAdminAccess();
    if (seq !== adminCheckSeqRef.current) {
      return verified;
    }
    setIsAdmin(verified);
    setAdminChecked(true);
    return verified;
  };

  useEffect(() => {
    refreshAdminStatus();

    const { data: listener } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') {
        // Re-check server session (in case PIN cookie is active or already cleared)
        refreshAdminStatus();
        return;
      }
      refreshAdminStatus();
    });

    const handlePopState = () => {
      const nextRoute = pathToRoute(window.location.pathname, window.location.search);
      const hashId = window.location.hash.replace(/^#/, '').trim();
      if (nextRoute === 'discover' && hashId) {
        pendingSectionRef.current = hashId;
      }
      setRoute(nextRoute);
      setLocationSearch(window.location.search);
    };
    window.addEventListener('popstate', handlePopState);

    const initialHash = window.location.hash.replace(/^#/, '').trim();
    if (
      initialHash &&
      pathToRoute(window.location.pathname, window.location.search) === 'discover'
    ) {
      pendingSectionRef.current = initialHash;
    }

    return () => {
      listener.subscription.unsubscribe();
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  useEffect(() => {
    const seoConfig = getRouteSeoConfig(route, {
      configuredSiteUrl: import.meta.env.VITE_SITE_URL,
      runtimeOrigin: window.location.origin,
      vercelEnv: import.meta.env.VITE_VERCEL_ENV,
      search: locationSearch,
    });
    syncDocumentSeoMetadata(seoConfig);
  }, [route, locationSearch]);

  useEffect(() => {
    if (route === 'admin' && adminChecked && !isAdmin) {
      navigate('discover', true);
    }
  }, [route, adminChecked, isAdmin]);

  useEffect(() => {
    if (route !== 'discover' || !pendingSectionRef.current) return;
    const sectionId = pendingSectionRef.current;
    let settleTimer: number | undefined;

    const alignTarget = () => {
      const target = document.getElementById(sectionId);
      if (target) {
        target.scrollIntoView({ behavior: getScrollBehavior(), block: 'start' });
      }
    };

    const rafId = window.requestAnimationFrame(() => {
      pendingSectionRef.current = null;
      alignTarget();
      settleTimer = window.setTimeout(() => {
        const target = document.getElementById(sectionId);
        if (target && Math.abs(target.getBoundingClientRect().top - 64) > 24) {
          target.scrollIntoView({ behavior: 'auto', block: 'start' });
        }
      }, 460);
    });

    return () => {
      window.cancelAnimationFrame(rafId);
      if (settleTimer !== undefined) {
        window.clearTimeout(settleTimer);
      }
    };
  }, [route]);

  const handleOpenAdminEntry = () => {
    if (isAdmin) {
      navigate('admin');
      return;
    }
    setShowAdminPinModal(true);
  };

  const handleCopyrightClick = () => {
    const now = Date.now();
    const recent = copyrightClickTimestamps.current.filter((ts) => now - ts < 700);
    recent.push(now);
    copyrightClickTimestamps.current = recent;

    if (recent.length >= 3) {
      copyrightClickTimestamps.current = [];
      handleOpenAdminEntry();
    }
  };

  const handleAdminUnlockSuccess = async () => {
    adminCheckSeqRef.current += 1;
    setShowAdminPinModal(false);
    setIsAdmin(true);
    setAdminChecked(true);
    await refreshAdminStatus();
    navigate('admin');
  };

  const handleAdminLogout = () => {
    adminCheckSeqRef.current += 1;
    setIsAdmin(false);
    setAdminChecked(true);
    navigate('discover', true);
  };

  const handleBookingCreated = (booking: CreatedBooking) => {
    setRecentBookings((prev) => {
      const next = [booking, ...prev.filter((b) => b.booking_code !== booking.booking_code)];
      saveStoredBookings(next);
      return next;
    });
  };

  const handleUpdateBookingStatus = (bookingCode: string, nextStatus: BookingStatus) => {
    setRecentBookings((prev) => {
      const next = prev.map((b) =>
        b.booking_code === bookingCode ? { ...b, status: nextStatus } : b,
      );
      saveStoredBookings(next);
      return next;
    });
  };

  return (
    <div
      className="min-h-screen flex flex-col bg-[var(--karya-bg)] text-[var(--karya-text)] pb-[calc(76px+env(safe-area-inset-bottom,0px))] md:pb-0"
      dir="rtl"
    >
      {/* Enhanced 3-Zone Top Bar - Karya Design System */}
      <header className="bg-[var(--karya-surface)]/95 backdrop-blur-md border-b border-[var(--karya-border)] sticky top-0 z-30 shadow-[0_2px_12px_rgba(23,59,87,0.04)]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 lg:px-8 h-14 md:h-16 flex items-center justify-between gap-6 md:gap-8">
          {/* Zone 1: Single-line Brand Wordmark */}
          <a
            href="/"
            onClick={(e) => {
              e.preventDefault();
              navigate('discover');
            }}
            dir="ltr"
            aria-label="Karya الصفحة الرئيسية"
            className="font-['Plus_Jakarta_Sans',sans-serif] text-[22px] md:text-[24px] font-bold tracking-[-0.025em] leading-tight text-[var(--karya-primary)] whitespace-nowrap shrink-0 inline-flex items-baseline transition-opacity hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] rounded-lg px-1.5 py-1 -mx-1.5"
          >
            <span>Karya</span>
            <span className="text-[var(--karya-accent)] font-bold ms-[1.5px]" aria-hidden="true">.</span>
          </a>

          {/* Zone 2: Concise single-line desktop navigation links */}
          <nav aria-label="التنقل الرئيسي" className="hidden md:flex items-center gap-5 lg:gap-6 text-sm font-semibold text-[var(--karya-text-muted)]">
            <button
              type="button"
              onClick={() => navigate('discover')}
              aria-current={route === 'discover' ? 'page' : undefined}
              className={`whitespace-nowrap shrink-0 transition-colors duration-200 hover:text-[var(--karya-primary)] py-1 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] ${
                route === 'discover'
                  ? 'text-[var(--karya-primary)] font-bold underline underline-offset-8 decoration-2 decoration-[var(--karya-action)]'
                  : ''
              }`}
            >
              الرئيسية
            </button>
            <button
              type="button"
              onClick={() => navigate('bookings')}
              aria-current={route === 'bookings' ? 'page' : undefined}
              className={`whitespace-nowrap shrink-0 transition-colors duration-200 hover:text-[var(--karya-primary)] py-1 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] ${
                route === 'bookings'
                  ? 'text-[var(--karya-primary)] font-bold underline underline-offset-8 decoration-2 decoration-[var(--karya-action)]'
                  : ''
              }`}
            >
              حجوزاتي
            </button>
            <button
              type="button"
              onClick={() => navigateToSection('how-it-works')}
              className="hidden lg:inline-flex whitespace-nowrap shrink-0 transition-colors duration-200 hover:text-[var(--karya-primary)] py-1 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)]"
            >
              كيف تعمل
            </button>
            <button
              type="button"
              onClick={() => navigateToSection('trust-safety')}
              className="hidden lg:inline-flex whitespace-nowrap shrink-0 transition-colors duration-200 hover:text-[var(--karya-primary)] py-1 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)]"
            >
              الثقة والأمان
            </button>
            <button
              type="button"
              onClick={() => navigateToSection('faq')}
              className="hidden lg:inline-flex whitespace-nowrap shrink-0 transition-colors duration-200 hover:text-[var(--karya-primary)] py-1 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)]"
            >
              الأسئلة الشائعة
            </button>
            {isAdmin && (
              <button
                type="button"
                onClick={() => navigate('admin')}
                aria-current={route === 'admin' ? 'page' : undefined}
                className={`whitespace-nowrap shrink-0 transition-colors duration-200 hover:text-[var(--karya-primary)] py-1 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] ${
                  route === 'admin'
                    ? 'text-[var(--karya-primary)] font-bold underline underline-offset-8 decoration-2 decoration-[var(--karya-action)]'
                    : ''
                }`}
              >
                الإدارة
              </button>
            )}
          </nav>

          {/* Zone 3: Independent B2B Agency Path (or return to B2C search when on /agency) */}
          <div className="flex items-center gap-2 shrink-0">
            <a
              href={route === 'agency' ? '/' : '/agency'}
              onClick={(e) => {
                e.preventDefault();
                navigate(route === 'agency' ? 'discover' : 'agency');
              }}
              aria-current={route === 'agency' ? 'page' : undefined}
              aria-label={
                route === 'agency'
                  ? 'العودة إلى البحث وتصفح السيارات للعملاء'
                  : 'للوكالات: انضم كشريك أو ادخل إلى بوابة الوكالات'
              }
              className={
                route === 'agency'
                  ? 'inline-flex items-center gap-1.5 rounded-lg bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] text-white px-3.5 sm:px-4 py-2 text-xs sm:text-sm font-bold transition-all duration-200 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] focus-visible:ring-offset-2 shadow-xs'
                  : 'inline-flex items-center gap-1.5 rounded-lg border border-[var(--karya-primary)]/25 bg-[var(--karya-primary-soft)] hover:bg-[var(--karya-primary)] text-[var(--karya-primary)] hover:text-white px-3 sm:px-3.5 py-2 text-xs sm:text-sm font-bold transition-all duration-200 whitespace-nowrap shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)] focus-visible:ring-offset-2'
              }
            >
              {route === 'agency' ? (
                <>
                  <Search className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>تصفح السيارات</span>
                </>
              ) : (
                <>
                  <Building2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    للوكالات<span className="hidden sm:inline"> · انضم كشريك</span>
                  </span>
                </>
              )}
            </a>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1">
        {route === 'discover' && (
          <CustomerPortal
            recentBookings={recentBookings}
            onBookingCreated={handleBookingCreated}
            onOpenMyBookings={() => navigate('bookings')}
            onGoToAgency={() => navigate('agency')}
          />
        )}

        {route === 'bookings' && (
          <MyBookingsView
            recentBookings={recentBookings}
            onUpdateBookingStatus={handleUpdateBookingStatus}
            onBrowseCars={() => navigate('discover')}
          />
        )}

        {route === 'agency' && (
          <Suspense fallback={<PortalLoadingFallback />}>
            <AgencyPortal onGoToCustomer={() => navigate('discover')} />
          </Suspense>
        )}

        {route === 'admin' && !adminChecked && (
          <div className="min-h-[60vh] flex items-center justify-center">
            <Loader2 className="w-8 h-8 animate-spin text-[var(--karya-action)]" />
          </div>
        )}

        {route === 'admin' && adminChecked && isAdmin && (
          <Suspense fallback={<PortalLoadingFallback />}>
            <AdminConsole
              onUnauthorized={handleAdminLogout}
              onLogout={handleAdminLogout}
            />
          </Suspense>
        )}
      </main>

      {/* Integrated Multi-Column Footer */}
      <Footer
        route={route}
        isAdmin={isAdmin}
        onNavigate={navigate}
        onNavigateToSection={navigateToSection}
        onCopyrightClick={handleCopyrightClick}
        onOpenAdminEntry={handleOpenAdminEntry}
      />

      {/* Clean Mobile Bottom Navigation Bar (Home, My Bookings, Agency, Help) */}
      <nav
        aria-label="التنقل السفلي"
        className="md:hidden fixed bottom-0 inset-x-0 z-40 h-[62px] pb-safe bg-[var(--karya-surface)]/95 backdrop-blur-md border-t border-[var(--karya-border)] shadow-[0_-4px_16px_rgba(23,59,87,0.06)] grid grid-cols-4 items-center"
      >
        <button
          type="button"
          onClick={() => navigate('discover')}
          className={`relative h-full flex flex-col items-center justify-center gap-0.5 transition-colors ${
            route === 'discover' && !showMobileHelpSheet
              ? 'text-[var(--karya-primary)] font-extrabold'
              : 'text-[var(--karya-text-muted)] font-medium'
          }`}
        >
          {route === 'discover' && !showMobileHelpSheet && (
            <span
              className="absolute top-0 inset-x-auto w-8 h-0.5 rounded-b-full bg-[var(--karya-action)]"
              aria-hidden="true"
            />
          )}
          <Home
            className="w-5 h-5"
            strokeWidth={route === 'discover' && !showMobileHelpSheet ? 2.25 : 1.75}
          />
          <span className="text-[11px] whitespace-nowrap">الرئيسية</span>
        </button>

        <button
          type="button"
          onClick={() => navigate('bookings')}
          className={`relative h-full flex flex-col items-center justify-center gap-0.5 transition-colors ${
            route === 'bookings' && !showMobileHelpSheet
              ? 'text-[var(--karya-primary)] font-extrabold'
              : 'text-[var(--karya-text-muted)] font-medium'
          }`}
        >
          {route === 'bookings' && !showMobileHelpSheet && (
            <span
              className="absolute top-0 inset-x-auto w-8 h-0.5 rounded-b-full bg-[var(--karya-action)]"
              aria-hidden="true"
            />
          )}
          <CalendarCheck2
            className="w-5 h-5"
            strokeWidth={route === 'bookings' && !showMobileHelpSheet ? 2.25 : 1.75}
          />
          <span className="text-[11px] whitespace-nowrap">حجوزاتي</span>
        </button>

        <button
          type="button"
          onClick={() => navigate('agency')}
          aria-label="للوكالات — بوابة الوكالات الشريكة"
          className={`relative h-full flex flex-col items-center justify-center gap-0.5 transition-colors ${
            route === 'agency' && !showMobileHelpSheet
              ? 'text-[var(--karya-primary)] font-extrabold'
              : 'text-[var(--karya-text-muted)] font-medium'
          }`}
        >
          {route === 'agency' && !showMobileHelpSheet && (
            <span
              className="absolute top-0 inset-x-auto w-8 h-0.5 rounded-b-full bg-[var(--karya-action)]"
              aria-hidden="true"
            />
          )}
          <Building2
            className="w-5 h-5"
            aria-hidden="true"
            strokeWidth={route === 'agency' && !showMobileHelpSheet ? 2.25 : 1.75}
          />
          <span className="text-[11px] whitespace-nowrap">للوكالات</span>
        </button>

        <button
          type="button"
          aria-expanded={showMobileHelpSheet}
          aria-controls="mobile-help-sheet"
          onClick={() => setShowMobileHelpSheet((v) => !v)}
          className={`relative h-full flex flex-col items-center justify-center gap-0.5 transition-colors ${
            showMobileHelpSheet
              ? 'text-[var(--karya-primary)] font-extrabold'
              : 'text-[var(--karya-text-muted)] font-medium'
          }`}
        >
          {showMobileHelpSheet && (
            <span
              className="absolute top-0 inset-x-auto w-8 h-0.5 rounded-b-full bg-[var(--karya-action)]"
              aria-hidden="true"
            />
          )}
          <HelpCircle
            className="w-5 h-5"
            aria-hidden="true"
            strokeWidth={showMobileHelpSheet ? 2.25 : 1.75}
          />
          <span className="text-[11px] whitespace-nowrap">مساعدة</span>
        </button>
      </nav>

      {/* Mobile Help Bottom Sheet */}
      {showMobileHelpSheet && (
        <div
          id="mobile-help-sheet"
          role="dialog"
          aria-modal="true"
          aria-labelledby="mobile-help-sheet-title"
          className="md:hidden fixed inset-0 z-50 bg-[#173B57]/55 backdrop-blur-xs flex items-end justify-center"
          onClick={() => setShowMobileHelpSheet(false)}
          dir="rtl"
        >
          <div
            ref={helpSheetPanelRef}
            className="w-full rounded-t-2xl bg-[var(--karya-surface)] p-5 pb-8 space-y-4 shadow-xl border-t border-[var(--karya-border)]"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-10 h-1 rounded-full bg-slate-300 mx-auto" aria-hidden="true" />
            <div className="flex items-center justify-between">
              <h2
                id="mobile-help-sheet-title"
                className="flex items-center gap-2 font-extrabold text-base text-[var(--karya-primary)]"
              >
                <ShieldCheck className="w-5 h-5 text-[var(--karya-action)]" aria-hidden="true" />
                <span>المساعدة وقواعد Karya</span>
              </h2>
              <button
                ref={helpSheetCloseRef}
                type="button"
                onClick={() => setShowMobileHelpSheet(false)}
                aria-label="إغلاق نافذة المساعدة"
                className="min-h-[44px] min-w-[44px] rounded-lg flex items-center justify-center text-[var(--karya-text-muted)] hover:bg-[var(--karya-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--karya-action)]"
              >
                <X className="w-5 h-5" aria-hidden="true" />
              </button>
            </div>

            <ul className="space-y-2.5 text-xs text-[var(--karya-text)] leading-relaxed">
              <li className="flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 text-[var(--karya-action)] shrink-0 mt-0.5" />
                <span>
                  <strong>الضمانة المالية للسيارة:</strong> تختلف حسب السيارة والوكالة من 0 إلى 3000 درهم كحد أقصى دون شيك ضمان، ولا تتوفر جميع السيارات بدون ضمانة، وهي مستقلة تماماً عن عربون الحجز.
                </span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 text-[var(--karya-action)] shrink-0 mt-0.5" />
                <span>
                  <strong>رخصة السياقة والعقد:</strong> يجب أن تكون لديك رخصة سياقة منذ سنتين على الأقل مع تقديم البطاقة الوطنية ومدة كراء لا تقل عن 3 أيام وتوقيع عقد الكراء الرسمي عند الاستلام.
                </span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 text-[var(--karya-action)] shrink-0 mt-0.5" />
                <span>
                  <strong>عربون الحجز والمبلغ المتبقي:</strong> تؤدي 10% (افتراضياً) عبر المنصة بالتحويل البنكي كعربون لتأكيد الحجز (جزء من الإجمالي، مع مهلة ساعتين لإرفاق الوصل)، وتؤدي الـ 90% المتبقية مباشرة للوكالة عند استلام السيارة.
                </span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 text-[var(--karya-action)] shrink-0 mt-0.5" />
                <span>
                  <strong>استرجاع عربون الحجز:</strong> إذا لم تتمكن الوكالة من تسليم السيارة، يمكنك طلب استرجاع عربون التأكيد (10%) من صفحة «حجوزاتي» وفق الإجراءات المعتمدة.
                </span>
              </li>
            </ul>

            {CONFIGURED_WHATSAPP.length >= 9 && (
              <a
                href={`https://wa.me/${CONFIGURED_WHATSAPP}?text=${DEFAULT_SUPPORT_MESSAGE}`}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full min-h-[48px] rounded-lg bg-[var(--karya-action)] hover:bg-[var(--karya-action-hover)] text-white font-bold text-sm flex items-center justify-center gap-2 transition-colors"
              >
                <MessageCircle className="w-4 h-4" />
                <span>تواصل عبر واتساب</span>
              </a>
            )}
          </div>
        </div>
      )}

      {showAdminPinModal && (
        <AdminPinModal
          onClose={() => setShowAdminPinModal(false)}
          onSuccess={handleAdminUnlockSuccess}
        />
      )}

      <FloatingWhatsAppButton />
    </div>
  );
}

export default App;
