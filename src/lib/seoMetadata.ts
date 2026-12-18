export type SeoAppRoute = 'discover' | 'bookings' | 'agency' | 'admin';

export interface RouteSeoConfig {
  title: string;
  description: string;
  robots: 'index, follow' | 'noindex, nofollow';
  canonicalUrl: string | null;
  structuredDataJsonLd?: string | null;
}

const DISCOVER_DESCRIPTION =
  'منصة مغربية لكراء السيارات من وكالات موثّقة في 12 مدينة بأسعار واضحة، ضمانة مالية مرنة دون شيك، وتأكيد الحجز بالتحويل البنكي الآمن.';

export function buildLandingStructuredDataJsonLd(canonicalUrl: string | null): string {
  const autoRentalEntity: Record<string, unknown> = {
    '@type': 'AutoRental',
    name: 'Karya',
    description: DISCOVER_DESCRIPTION,
    areaServed: {
      '@type': 'Country',
      name: 'Morocco',
    },
    inLanguage: 'ar',
    priceRange: '$$',
  };

  if (canonicalUrl) {
    autoRentalEntity.url = canonicalUrl;
  }

  const faqEntity = {
    '@type': 'FAQPage',
    mainEntity: [
      {
        '@type': 'Question',
        name: 'كيف تعمل الضمانة المالية في Karya؟ وهل تتوفر جميع السيارات بدون ضمانة؟',
        acceptedAnswer: {
          '@type': 'Answer',
          text: 'لا تتوفر جميع السيارات بدون ضمانة؛ إذ تُحدَّد الضمانة المالية حسب السيارة والوكالة بمرونة من 0 درهم (بدون ضمانة مالية) إلى 3000 درهم كحد أقصى دون شيك ضمان، وتظهر واضحة قبل الحجز.',
        },
      },
      {
        '@type': 'Question',
        name: 'ما هو عربون تأكيد الحجز، ومتى أدفع المبلغ المتبقي؟',
        acceptedAnswer: {
          '@type': 'Answer',
          text: 'تؤدي نسبة عربون التأكيد (10% افتراضياً أو حسب إعداد الوكالة) بالتحويل البنكي عبر المنصة مع إرفاق الوصل خلال ساعتين، بينما يُؤدّى المبلغ المتبقي مباشرة للوكالة عند استلام السيارة.',
        },
      },
      {
        '@type': 'Question',
        name: 'ماذا لو تعذّر التسليم أو اعتذرت الوكالة عن الحجز؟',
        acceptedAnswer: {
          '@type': 'Answer',
          text: 'يمكنك طلب استرجاع عربون تأكيد الحجز كاملاً من صفحة «حجوزاتي»، أو اعتماد تحويل محمي لسيارة بديلة من فريق Karya ضمن نفس الشروط السعرية والضمانة المتفق عليها دون زيادة مخفية.',
        },
      },
      {
        '@type': 'Question',
        name: 'ما هي شروط الأهلية والعقد الرسمي عند الاستلام؟',
        acceptedAnswer: {
          '@type': 'Answer',
          text: 'يشترط إحضار البطاقة الوطنية السارية ورخصة سياقة أقدميتها سنتان على الأقل، لمدة كراء من 3 إلى 90 يوماً، مع توقيع العقد الرسمي ومحضر الحالة لدى الوكالة.',
        },
      },
    ],
  };

  return JSON.stringify({
    '@context': 'https://schema.org',
    '@graph': [autoRentalEntity, faqEntity],
  });
}

export interface CanonicalResolutionContext {
  runtimeOrigin?: string | null;
  vercelEnv?: string | null;
}

const PLACEHOLDER_HOST_MARKERS = [
  'your-domain',
  'your-project',
  'yourdomain',
  'yourproject',
  'unconfigured',
  'placeholder',
  'change-me',
  'changeme',
  'example.com',
  'example.org',
  'example.net',
  'example.invalid',
];

const RESERVED_HOST_SUFFIXES = [
  '.localhost',
  '.local',
  '.internal',
  '.invalid',
  '.example',
  '.test',
];

const PREVIEW_HOST_SUFFIXES = [
  '.vercel.app',
  '.vercel.dev',
  '.now.sh',
  '.run.app',
  '.netlify.app',
  '.netlify.com',
  '.pages.dev',
  '.web.app',
  '.firebaseapp.com',
  '.herokuapp.com',
  '.onrender.com',
  '.railway.app',
  '.fly.dev',
  '.workers.dev',
  '.ngrok.io',
  '.ngrok-free.app',
  '.trycloudflare.com',
  '.loca.lt',
  '.github.io',
];

const NON_PRODUCTION_SUBDOMAIN_LABELS = new Set([
  'preview',
  'staging',
  'stage',
  'preprod',
  'uat',
  'qa',
  'dev',
  'local',
  'test',
  'canary',
  'sandbox',
  'demo',
  'beta',
  'alpha',
]);

function normalizeHostname(rawHostname: string): string {
  return rawHostname.replace(/\.+$/, '').toLowerCase();
}

function isIpLiteral(hostname: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.includes(':') || hostname.startsWith('[');
}

function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '127.0.0.1' ||
    hostname === '0.0.0.0' ||
    hostname === '[::1]' ||
    hostname === '::1'
  );
}

export function isPreviewOrUntrustedHost(rawHostname: string): boolean {
  const hostname = normalizeHostname(rawHostname);
  if (!hostname || !hostname.includes('.') || isIpLiteral(hostname) || isLoopbackHost(hostname)) {
    return true;
  }

  if (PLACEHOLDER_HOST_MARKERS.some((marker) => hostname.includes(marker))) {
    return true;
  }

  if (RESERVED_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))) {
    return true;
  }

  if (
    PREVIEW_HOST_SUFFIXES.some(
      (suffix) => hostname === suffix.slice(1) || hostname.endsWith(suffix),
    )
  ) {
    return true;
  }

  const labels = hostname.split('.');
  if (labels.length >= 3) {
    const subdomainLabels = labels.slice(0, -2);
    if (
      subdomainLabels.some(
        (label) =>
          NON_PRODUCTION_SUBDOMAIN_LABELS.has(label) ||
          label.startsWith('preview-') ||
          label.endsWith('-preview') ||
          label.startsWith('staging-') ||
          label.endsWith('-staging'),
      )
    ) {
      return true;
    }
  }

  return false;
}

export function isUsableCanonicalOrigin(rawUrl: string | undefined | null): boolean {
  if (!rawUrl) return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (parsed.port) return false;

  const hostname = normalizeHostname(parsed.hostname);
  if (isPreviewOrUntrustedHost(hostname)) {
    return false;
  }

  return true;
}

function stripWwwPrefix(hostname: string): string {
  return normalizeHostname(hostname).replace(/^www\./, '');
}

export function resolveCanonicalOrigin(
  configuredSiteUrl?: string | null,
  contextOrRuntimeOrigin?: string | null | CanonicalResolutionContext,
): string | null {
  const context: CanonicalResolutionContext =
    typeof contextOrRuntimeOrigin === 'string' || contextOrRuntimeOrigin == null
      ? { runtimeOrigin: contextOrRuntimeOrigin }
      : contextOrRuntimeOrigin;

  const normalizedVercelEnv = context.vercelEnv?.trim().toLowerCase();
  if (normalizedVercelEnv && normalizedVercelEnv !== 'production') {
    return null;
  }

  if (!isUsableCanonicalOrigin(configuredSiteUrl)) {
    return null;
  }

  const configuredUrl = new URL(configuredSiteUrl!.trim());
  const configuredHostname = normalizeHostname(configuredUrl.hostname);

  if (context.runtimeOrigin) {
    try {
      const runtimeUrl = new URL(context.runtimeOrigin.trim());
      const runtimeHostname = normalizeHostname(runtimeUrl.hostname);
      if (runtimeHostname && !isLoopbackHost(runtimeHostname)) {
        if (isPreviewOrUntrustedHost(runtimeHostname)) {
          return null;
        }
        if (stripWwwPrefix(runtimeHostname) !== stripWwwPrefix(configuredHostname)) {
          return null;
        }
      }
    } catch {
      // Ignore opaque/invalid runtimeOrigin (e.g. about:blank "null"); never fall back to it.
    }
  }

  return configuredUrl.origin;
}

export function hasTrackingQueryParam(search: string | undefined | null): boolean {
  if (!search) return false;
  const clean = search.startsWith('?') ? search.slice(1) : search;
  if (!clean) return false;
  return new URLSearchParams(clean).has('track');
}

export function getRouteSeoConfig(
  route: SeoAppRoute,
  options: {
    configuredSiteUrl?: string | null;
    runtimeOrigin?: string | null;
    vercelEnv?: string | null;
    search?: string | null;
  } = {},
): RouteSeoConfig {
  const isTrackingUrl = hasTrackingQueryParam(options.search);

  if (route === 'discover' && !isTrackingUrl) {
    const origin = resolveCanonicalOrigin(options.configuredSiteUrl, {
      runtimeOrigin: options.runtimeOrigin,
      vercelEnv: options.vercelEnv,
    });
    const canonicalUrl = origin ? `${origin}/` : null;
    return {
      title: 'Karya — كراء السيارات بالمغرب',
      description: DISCOVER_DESCRIPTION,
      robots: 'index, follow',
      canonicalUrl,
      structuredDataJsonLd: buildLandingStructuredDataJsonLd(canonicalUrl),
    };
  }

  switch (route) {
    case 'bookings':
      return {
        title: 'حجوزاتي وتتبع الطلب — Karya',
        description: 'متابعة حالة حجزك، إرفاق وصل التحويل البنكي، وتنزيل بطاقة الاستلام الموثقة في Karya.',
        robots: 'noindex, nofollow',
        canonicalUrl: null,
        structuredDataJsonLd: null,
      };
    case 'agency':
      return {
        title: 'بوابة الوكالات الشريكة — Karya',
        description: 'بوابة وكالات كراء السيارات لإدارة الأسطول، تأكيد الحجوزات، ومحاضر التسليم الرقمية.',
        robots: 'noindex, nofollow',
        canonicalUrl: null,
        structuredDataJsonLd: null,
      };
    case 'admin':
      return {
        title: 'لوحة الإدارة — Karya',
        description: 'لوحة العمليات الإدارية لمنصة Karya.',
        robots: 'noindex, nofollow',
        canonicalUrl: null,
        structuredDataJsonLd: null,
      };
    case 'discover':
    default:
      return {
        title: 'حجوزاتي وتتبع الطلب — Karya',
        description: 'متابعة حالة حجزك، إرفاق وصل التحويل البنكي، وتنزيل بطاقة الاستلام الموثقة في Karya.',
        robots: 'noindex, nofollow',
        canonicalUrl: null,
        structuredDataJsonLd: null,
      };
  }
}

function upsertSingleHeadElement(
  head: HTMLHeadElement,
  selector: string,
  createElement: () => HTMLElement,
  updateElement: (el: HTMLElement) => void,
): void {
  const existing = Array.from(head.querySelectorAll<HTMLElement>(selector));
  const primary = existing[0] ?? createElement();
  for (let i = 1; i < existing.length; i += 1) {
    existing[i].remove();
  }
  updateElement(primary);
  if (!primary.parentNode) {
    head.appendChild(primary);
  }
}

function removeHeadElements(head: HTMLHeadElement, selector: string): void {
  for (const el of Array.from(head.querySelectorAll(selector))) {
    el.remove();
  }
}

export function syncDocumentSeoMetadata(
  config: RouteSeoConfig,
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined,
): void {
  if (!doc || !doc.head) return;

  doc.title = config.title;

  upsertSingleHeadElement(
    doc.head,
    'meta[name="description"]',
    () => {
      const meta = doc.createElement('meta');
      meta.setAttribute('name', 'description');
      return meta;
    },
    (el) => {
      el.setAttribute('content', config.description);
    },
  );

  upsertSingleHeadElement(
    doc.head,
    'meta[property="og:title"]',
    () => {
      const meta = doc.createElement('meta');
      meta.setAttribute('property', 'og:title');
      return meta;
    },
    (el) => {
      el.setAttribute('content', config.title);
    },
  );

  upsertSingleHeadElement(
    doc.head,
    'meta[property="og:description"]',
    () => {
      const meta = doc.createElement('meta');
      meta.setAttribute('property', 'og:description');
      return meta;
    },
    (el) => {
      el.setAttribute('content', config.description);
    },
  );

  upsertSingleHeadElement(
    doc.head,
    'meta[name="robots"]',
    () => {
      const meta = doc.createElement('meta');
      meta.setAttribute('name', 'robots');
      return meta;
    },
    (el) => {
      el.setAttribute('content', config.robots);
    },
  );

  if (config.canonicalUrl) {
    upsertSingleHeadElement(
      doc.head,
      'link[rel="canonical"]',
      () => {
        const link = doc.createElement('link');
        link.setAttribute('rel', 'canonical');
        return link;
      },
      (el) => {
        el.setAttribute('href', config.canonicalUrl!);
      },
    );

    upsertSingleHeadElement(
      doc.head,
      'meta[property="og:url"]',
      () => {
        const meta = doc.createElement('meta');
        meta.setAttribute('property', 'og:url');
        return meta;
      },
      (el) => {
        el.setAttribute('content', config.canonicalUrl!);
      },
    );
  } else {
    removeHeadElements(doc.head, 'link[rel="canonical"]');
    removeHeadElements(doc.head, 'meta[property="og:url"]');
  }

  if (config.structuredDataJsonLd) {
    upsertSingleHeadElement(
      doc.head,
      'script[data-karya-seo="structured-data"]',
      () => {
        const script = doc.createElement('script');
        script.setAttribute('type', 'application/ld+json');
        script.setAttribute('data-karya-seo', 'structured-data');
        return script;
      },
      (el) => {
        el.textContent = config.structuredDataJsonLd!;
      },
    );
  } else {
    removeHeadElements(doc.head, 'script[data-karya-seo="structured-data"]');
  }
}
