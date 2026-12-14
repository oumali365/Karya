import { useEffect } from 'react';

/**
 * Hook to manage smooth, non-blocking scroll entrance animations across Karya sections.
 * Guarantees content visibility by default: elements are NEVER permanently or default-hidden.
 * Only below-the-fold elements are progressively transitioned when scrolled into view.
 */
export function useKaryaScrollReveal(deps: unknown[] = []) {
  useEffect(() => {
    if (typeof window === 'undefined') return;

    const prefersReduced =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const hasObserver = 'IntersectionObserver' in window;

    const elements = document.querySelectorAll<HTMLElement>('.karya-reveal');
    if (!elements.length) return;

    // Fallback: If reduced motion is requested or IntersectionObserver is unsupported, reveal all immediately
    if (prefersReduced || !hasObserver) {
      elements.forEach((el) => {
        el.classList.add('active');
        el.setAttribute('data-reveal-state', 'revealed');
      });
      return;
    }

    const windowHeight = window.innerHeight || document.documentElement.clientHeight || 800;

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            const target = entry.target as HTMLElement;
            target.classList.add('active');
            target.setAttribute('data-reveal-state', 'revealed');
            observer.unobserve(target);
          }
        });
      },
      {
        threshold: 0.02,
        rootMargin: '0px 0px 80px 0px',
      }
    );

    elements.forEach((el) => {
      // If already active or revealed, maintain state
      if (el.classList.contains('active') || el.getAttribute('data-reveal-state') === 'revealed') {
        return;
      }

      const rect = el.getBoundingClientRect();
      // If already inside or above viewport fold, reveal immediately without pending state
      if (rect.top < windowHeight - 40) {
        el.classList.add('active');
        el.setAttribute('data-reveal-state', 'revealed');
      } else {
        // Element is below the viewport; set pending state and observe safely
        el.setAttribute('data-reveal-state', 'pending');
        observer.observe(el);
      }
    });

    // Safety fallback: Guarantee all elements are fully visible even if observer fails to trigger
    const fallbackTimer = window.setTimeout(() => {
      document.querySelectorAll<HTMLElement>('.karya-reveal[data-reveal-state="pending"]').forEach((el) => {
        el.classList.add('active');
        el.setAttribute('data-reveal-state', 'revealed');
      });
    }, 850);

    return () => {
      window.clearTimeout(fallbackTimer);
      observer.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

