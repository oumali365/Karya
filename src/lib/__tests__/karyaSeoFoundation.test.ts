// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applySeoResponseHeaders,
  normalizePathname,
  shouldApplyNoIndexHeader,
} from '../../server/seoHeaders';
import {
  getRouteSeoConfig,
  hasTrackingQueryParam,
  isUsableCanonicalOrigin,
  resolveCanonicalOrigin,
  syncDocumentSeoMetadata,
} from '../seoMetadata';

const ROOT_DIR = path.resolve(__dirname, '../../..');

describe('Karya Batch 2.1 — SEO Technical Foundation', () => {
  it('1. Configures public/robots.txt to allow public pages, disallow /api/, and leave private routes readable for X-Robots-Tag', () => {
    const robotsTxt = fs.readFileSync(path.join(ROOT_DIR, 'public/robots.txt'), 'utf-8');
    expect(robotsTxt).toContain('User-agent: *');
    expect(robotsTxt).toContain('Allow: /');
    expect(robotsTxt).toContain('Disallow: /api/');

    // Must NOT block private HTML routes in robots.txt so crawlers can read X-Robots-Tag / meta robots
    expect(robotsTxt).not.toContain('Disallow: /admin-portal');
    expect(robotsTxt).not.toContain('Disallow: /my-bookings');
    expect(robotsTxt).not.toContain('Disallow: /track');
    expect(robotsTxt).not.toContain('Disallow: /agency');

    // Must NOT invent a fake Sitemap domain when production domain is not configured
    expect(robotsTxt).not.toMatch(/^Sitemap:/im);
  });

  it('2. Fails closed on public/sitemap.xml while production domain is unverified (no fake domain published)', () => {
    const sitemapExists = fs.existsSync(path.join(ROOT_DIR, 'public/sitemap.xml'));
    expect(sitemapExists).toBe(false);

    const serverTs = fs.readFileSync(path.join(ROOT_DIR, 'server.ts'), 'utf-8');
    expect(serverTs).toContain("app.get('/sitemap.xml'");
    expect(serverTs).toContain('status(404)');
  });

  it('3. Enforces X-Robots-Tag: noindex, nofollow on private paths, /api/*, and ?track= in server helper and vercel.json', () => {
    expect(normalizePathname('/agency/')).toBe('/agency');

    const privatePaths = [
      '/admin-portal',
      '/admin-portal/',
      '/admin-portal/disputes',
      '/my-bookings',
      '/my-bookings/',
      '/track',
      '/track/KRY-1001',
      '/agency',
      '/agency/',
      '/api/health',
      '/api/admin/session',
      '/api/cron/expire-bookings',
    ];

    for (const p of privatePaths) {
      expect(shouldApplyNoIndexHeader(p)).toBe(true);
      const headers: Record<string, string> = {};
      applySeoResponseHeaders(p, undefined, (k, v) => {
        headers[k] = v;
      });
      expect(headers['X-Robots-Tag']).toBe('noindex, nofollow');
    }

    // ?track= query on root path must also receive noindex, nofollow
    expect(shouldApplyNoIndexHeader('/', { track: 'KRY-9001' })).toBe(true);
    expect(shouldApplyNoIndexHeader('/', '?track=')).toBe(true);

    // Public paths and static assets must NOT receive noindex
    const publicPaths = ['/', '/robots.txt', '/favicon.ico', '/assets/index.js'];
    for (const p of publicPaths) {
      expect(shouldApplyNoIndexHeader(p)).toBe(false);
    }

    // Verify vercel.json rules match without breaking SPA rewrites and without Vercel Hobby-incompatible crons
    const vercelConfig = JSON.parse(
      fs.readFileSync(path.join(ROOT_DIR, 'vercel.json'), 'utf-8'),
    ) as {
      headers?: Array<{ source: string; has?: unknown[]; headers: Array<{ key: string; value: string }> }>;
      rewrites?: Array<{ source: string; destination: string }>;
      crons?: Array<{ path: string; schedule: string }>;
    };

    expect(vercelConfig.rewrites?.[0]?.destination).toBe('/index.html');
    expect(vercelConfig.crons).toBeUndefined();

    const headerSources = (vercelConfig.headers ?? []).map((h) => h.source);
    expect(headerSources).toContain('/admin-portal');
    expect(headerSources).toContain('/my-bookings');
    expect(headerSources).toContain('/track');
    expect(headerSources).toContain('/agency');
    expect(headerSources).toContain('/api/(.*)');
    expect(
      (vercelConfig.headers ?? []).every((rule) =>
        rule.headers.some((h) => h.key === 'X-Robots-Tag' && h.value === 'noindex, nofollow'),
      ),
    ).toBe(true);

    // Verify external GitHub Actions cron scheduler exists and preserves endpoint/handler files
    const cronWorkflowPath = path.join(ROOT_DIR, '.github/workflows/expire-bookings-cron.yml');
    expect(fs.existsSync(cronWorkflowPath)).toBe(true);
    const cronWorkflow = fs.readFileSync(cronWorkflowPath, 'utf-8');
    expect(cronWorkflow).toContain('schedule:');
    expect(cronWorkflow).toContain("cron: '*/10 * * * *'");
    expect(cronWorkflow).toContain('workflow_dispatch:');
    expect(cronWorkflow).toContain('concurrency:');
    expect(cronWorkflow).toContain('timeout-minutes:');
    expect(cronWorkflow).toContain('secrets.KARYA_CRON_URL');
    expect(cronWorkflow).toContain('secrets.KARYA_CRON_SECRET');
    expect(cronWorkflow).toContain('http_code');
    expect(fs.existsSync(path.join(ROOT_DIR, 'api/cron/expire-bookings.ts'))).toBe(true);
    expect(fs.existsSync(path.join(ROOT_DIR, 'src/server/cronHandlers.ts'))).toBe(true);
  });

  it('4. Fails safely with null canonical when VITE_SITE_URL is absent (never falls back to window.location.origin)', () => {
    for (const missingValue of [undefined, null, '', '   ']) {
      expect(resolveCanonicalOrigin(missingValue, 'https://karya.ma')).toBeNull();
      expect(resolveCanonicalOrigin(missingValue, 'https://karya-git-main.vercel.app')).toBeNull();
      expect(resolveCanonicalOrigin(missingValue, 'http://localhost:3000')).toBeNull();

      const config = getRouteSeoConfig('discover', {
        configuredSiteUrl: missingValue,
        runtimeOrigin: 'https://karya.ma',
        search: '?city=Casablanca',
      });
      expect(config.robots).toBe('index, follow');
      expect(config.canonicalUrl).toBeNull();
    }

    document.head.innerHTML = `
      <link rel="canonical" href="https://stale-preview.vercel.app/" />
      <meta property="og:url" content="https://stale-preview.vercel.app/" />
    `;
    syncDocumentSeoMetadata(
      getRouteSeoConfig('discover', {
        configuredSiteUrl: undefined,
        runtimeOrigin: 'https://karya-git-feat.vercel.app',
      }),
      document,
    );
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('index, follow');
    expect(document.head.querySelectorAll('link[rel="canonical"]').length).toBe(0);
    expect(document.head.querySelectorAll('meta[property="og:url"]').length).toBe(0);
  });

  it('5. Rejects Preview, local, placeholder, HTTP, and unapproved domains as canonical origins', () => {
    const untrustedSiteUrls = [
      'https://your-domain.vercel.app',
      'https://karya.vercel.app',
      'https://karya-git-feat-seo-team.vercel.app',
      'https://ais-pre-ecvrqk5epu2acrlf6lsklv-695431122940.europe-west2.run.app',
      'https://karya.netlify.app',
      'https://karya.pages.dev',
      'https://preview.karya.ma',
      'https://staging.karya.ma',
      'https://dev.karya.ma',
      'http://localhost:3000',
      'https://localhost',
      'https://127.0.0.1',
      'http://karya.ma',
      'https://karya.ma:8443',
      'https://example.com',
      'https://karya-prod.example.org',
      'https://app.karya.test',
    ];

    for (const candidate of untrustedSiteUrls) {
      expect(isUsableCanonicalOrigin(candidate)).toBe(false);
      expect(resolveCanonicalOrigin(candidate, 'https://karya.ma')).toBeNull();
      const cfg = getRouteSeoConfig('discover', {
        configuredSiteUrl: candidate,
        runtimeOrigin: candidate,
      });
      expect(cfg.canonicalUrl).toBeNull();
    }

    // Even when VITE_SITE_URL is an approved production domain, Vercel Preview / Dev builds must NOT emit canonical
    expect(
      resolveCanonicalOrigin('https://karya.ma', {
        runtimeOrigin: 'https://karya.ma',
        vercelEnv: 'preview',
      }),
    ).toBeNull();
    expect(
      resolveCanonicalOrigin('https://karya.ma', {
        runtimeOrigin: 'https://karya.ma',
        vercelEnv: 'development',
      }),
    ).toBeNull();

    // Even if VITE_SITE_URL leaked into a Preview runtime host, preview runtimeOrigin must suppress canonical
    expect(
      resolveCanonicalOrigin('https://karya.ma', {
        runtimeOrigin: 'https://karya-git-feat.vercel.app',
        vercelEnv: 'production',
      }),
    ).toBeNull();
    expect(
      resolveCanonicalOrigin('https://karya.ma', {
        runtimeOrigin: 'https://ais-pre-ecvrqk5epu2acrlf6lsklv-695431122940.europe-west2.run.app',
      }),
    ).toBeNull();
    expect(
      resolveCanonicalOrigin('https://karya.ma', {
        runtimeOrigin: 'https://unapproved-mirror.com',
      }),
    ).toBeNull();
  });

  it('6. Emits clean canonical URL only for an approved HTTPS production domain and strips query parameters', () => {
    expect(isUsableCanonicalOrigin('https://karya.ma')).toBe(true);
    expect(isUsableCanonicalOrigin('https://www.karya.ma')).toBe(true);

    expect(
      resolveCanonicalOrigin('https://karya.ma/some-path?x=1', {
        runtimeOrigin: 'https://karya.ma',
        vercelEnv: 'production',
      }),
    ).toBe('https://karya.ma');

    // www -> apex canonical normalization on approved production domain
    expect(
      resolveCanonicalOrigin('https://karya.ma', {
        runtimeOrigin: 'https://www.karya.ma',
        vercelEnv: 'production',
      }),
    ).toBe('https://karya.ma');

    const discoverConfig = getRouteSeoConfig('discover', {
      configuredSiteUrl: 'https://karya.ma',
      runtimeOrigin: 'https://karya.ma',
      vercelEnv: 'production',
      search: '?utm_source=google&city=Casablanca',
    });

    expect(discoverConfig.robots).toBe('index, follow');
    expect(discoverConfig.canonicalUrl).toBe('https://karya.ma/');
    expect(discoverConfig.canonicalUrl).not.toContain('?');

    // ?track= must force noindex and remove canonical even on production
    expect(hasTrackingQueryParam('?track=KRY-101')).toBe(true);
    const trackingConfig = getRouteSeoConfig('discover', {
      configuredSiteUrl: 'https://karya.ma',
      runtimeOrigin: 'https://karya.ma',
      vercelEnv: 'production',
      search: '?track=KRY-101',
    });
    expect(trackingConfig.robots).toBe('noindex, nofollow');
    expect(trackingConfig.canonicalUrl).toBeNull();
  });

  it('7. Updates DOM meta robots & canonical across SPA navigation with zero duplicate tags and preserves private routes', () => {
    document.head.innerHTML = `
      <meta name="robots" content="index, follow" />
      <meta name="robots" content="index, follow" />
      <link rel="canonical" href="https://stale.vercel.app/?stale=1" />
      <link rel="canonical" href="https://stale.vercel.app/?dup=2" />
      <meta property="og:url" content="https://stale.vercel.app/?stale=1" />
    `;

    // 1. Navigate to homepage with approved production domain
    syncDocumentSeoMetadata(
      getRouteSeoConfig('discover', {
        configuredSiteUrl: 'https://karya.ma',
        runtimeOrigin: 'https://karya.ma',
        vercelEnv: 'production',
        search: '?city=Rabat',
      }),
      document,
    );

    expect(document.head.querySelectorAll('meta[name="robots"]').length).toBe(1);
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('index, follow');
    expect(document.head.querySelectorAll('link[rel="canonical"]').length).toBe(1);
    expect(document.head.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(
      'https://karya.ma/',
    );
    expect(document.head.querySelectorAll('meta[property="og:url"]').length).toBe(1);
    expect(document.head.querySelector('meta[property="og:url"]')?.getAttribute('content')).toBe(
      'https://karya.ma/',
    );

    // 2. Navigate to private routes (/agency, /my-bookings, /admin-portal)
    for (const privateRoute of ['agency', 'bookings', 'admin'] as const) {
      syncDocumentSeoMetadata(
        getRouteSeoConfig(privateRoute, {
          configuredSiteUrl: 'https://karya.ma',
          runtimeOrigin: 'https://karya.ma',
          vercelEnv: 'production',
          search: privateRoute === 'bookings' ? '?track=KRY-777' : '',
        }),
        document,
      );

      expect(document.head.querySelectorAll('meta[name="robots"]').length).toBe(1);
      expect(document.head.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe(
        'noindex, nofollow',
      );
      expect(document.head.querySelectorAll('link[rel="canonical"]').length).toBe(0);
      expect(document.head.querySelectorAll('meta[property="og:url"]').length).toBe(0);
    }

    // 3. Navigate back to homepage
    syncDocumentSeoMetadata(
      getRouteSeoConfig('discover', {
        configuredSiteUrl: 'https://karya.ma',
        runtimeOrigin: 'https://karya.ma',
        vercelEnv: 'production',
        search: '',
      }),
      document,
    );
    expect(document.head.querySelectorAll('meta[name="robots"]').length).toBe(1);
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('index, follow');
    expect(document.head.querySelectorAll('link[rel="canonical"]').length).toBe(1);
    expect(document.head.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(
      'https://karya.ma/',
    );
  });

  it('8. Wires VITE_SITE_URL and VITE_VERCEL_ENV in App.tsx without inventing a fallback domain, and commits no GSC secrets', () => {
    const appTsx = fs.readFileSync(path.join(ROOT_DIR, 'src/App.tsx'), 'utf-8');
    expect(appTsx).toContain('configuredSiteUrl: import.meta.env.VITE_SITE_URL');
    expect(appTsx).toContain('vercelEnv: import.meta.env.VITE_VERCEL_ENV');

    const envExample = fs.readFileSync(path.join(ROOT_DIR, '.env.example'), 'utf-8');
    expect(envExample).toMatch(/^VITE_SITE_URL=\s*$/m);

    const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf-8');
    expect(indexHtml).not.toContain('google-site-verification');
    expect(indexHtml).not.toContain('rel="canonical"');
    const publicFiles = fs.readdirSync(path.join(ROOT_DIR, 'public'));
    expect(publicFiles.some((f) => /^google[a-z0-9]+\.html$/i.test(f))).toBe(false);
  });
});
