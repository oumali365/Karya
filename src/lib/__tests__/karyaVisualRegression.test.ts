import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT_DIR = path.resolve(__dirname, '../../..');

describe('Karya Visual Identity & Regression Verification (Phase 07.4)', () => {
  const indexCss = fs.readFileSync(path.join(ROOT_DIR, 'src/index.css'), 'utf-8');
  const indexHtml = fs.readFileSync(path.join(ROOT_DIR, 'index.html'), 'utf-8');
  const carOfferCard = fs.readFileSync(path.join(ROOT_DIR, 'src/components/CarOfferCard.tsx'), 'utf-8');
  const customerPortal = fs.readFileSync(path.join(ROOT_DIR, 'src/components/CustomerPortal.tsx'), 'utf-8');
  const starterData = fs.readFileSync(path.join(ROOT_DIR, 'src/data/starterData.ts'), 'utf-8');
  const scrollRevealHook = fs.readFileSync(path.join(ROOT_DIR, 'src/lib/useKaryaScrollReveal.ts'), 'utf-8');

  it('1. Guarantees content visibility by default without relying on JS Scroll Reveal', () => {
    // In CSS, .karya-reveal MUST be opacity: 1 by default (never opacity: 0)
    expect(indexCss).toMatch(/\.karya-reveal\s*\{[^}]*opacity:\s*1/);
    expect(indexCss).toMatch(/\.karya-reveal\s*\{[^}]*transform:\s*translateY\(0\)/);

    // In index.html noscript, opacity: 1 is enforced unconditionally
    expect(indexHtml).toContain('.karya-reveal {');
    expect(indexHtml).toContain('opacity: 1 !important;');
  });

  it('2. Calibrates Scroll Reveal with safe pending activation and smooth 10-15% eased transitions', () => {
    // Reveal duration increased to 0.85s with natural cubic-bezier
    expect(indexCss).toContain('0.85s cubic-bezier(0.16, 1, 0.3, 1)');

    // Only elements explicitly marked with pending state have opacity: 0
    expect(indexCss).toContain('.karya-reveal[data-reveal-state="pending"]');
    expect(indexCss).toMatch(/\.karya-reveal\[data-reveal-state="pending"\]\s*\{[^}]*opacity:\s*0/);

    // Hook does NOT set pending state on elements already above or in the viewport
    expect(scrollRevealHook).toContain('if (rect.top < windowHeight - 40)');
    expect(scrollRevealHook).toContain('observer.unobserve(target)');
    expect(scrollRevealHook).toContain('fallbackTimer');
  });

  it('3. Protects CarOfferCard from scroll reveal interference while preserving card lift micro-interaction', () => {
    // CarOfferCard must NOT have karya-reveal on the article tag
    expect(carOfferCard).not.toMatch(/className=\{`[^`]*karya-reveal[^`]*`\}/);

    // Must preserve karya-card-lift micro-interaction
    expect(carOfferCard).toContain('karya-card-lift');

    // Card lift duration is 0.35s with natural cubic-bezier and subtle Atlantic shadow
    expect(indexCss).toContain('0.35s cubic-bezier(0.16, 1, 0.3, 1)');
    expect(indexCss).toContain('rgba(23, 59, 87, 0.16)');
  });

  it('4. Enforces Cairo font inheritance across HTML, body, buttons, and form inputs', () => {
    // index.html imports Cairo font
    expect(indexHtml).toContain('family=Cairo:wght@400;500;600;700;800');

    // index.css @theme defines Cairo as the primary font
    expect(indexCss).toContain("--font-sans: 'Cairo'");

    // All form controls explicitly inherit font-sans
    expect(indexCss).toMatch(/body,\s*button,\s*input,\s*select,\s*textarea\s*\{[^}]*font-family:\s*var\(--font-sans\)/);
  });

  it('5. Enforces fail-closed live database listings with zero demo vehicles or starter fallbacks', () => {
    expect(starterData).not.toContain('STARTER_CARS');
    expect(starterData).not.toContain('STARTER_CATALOG');
    expect(customerPortal).not.toContain('STARTER_CARS');
    expect(customerPortal).not.toContain('is_demo');
    expect(customerPortal).toContain('get_nearby_cars');
    expect(customerPortal).toContain('setCars([])');
    expect(customerPortal).toContain('setDbConnected(false)');
    expect(customerPortal).toContain('setLoadError(');
  });

  it('6. Preserves Atlantic brand palette tokens (#173B57, #256A9A, #D49A42)', () => {
    expect(indexCss).toContain('--karya-primary: #173B57');
    expect(indexCss).toContain('--karya-primary-hover: #102B40');
    expect(indexCss).toContain('--karya-action: #256A9A');
    expect(indexCss).toContain('--karya-accent: #D49A42');
    expect(indexCss).toContain('--karya-bg: #F4F6F9');
    expect(indexCss).toContain('--karya-surface: #FFFFFF');
  });

  it('7. Guarantees full accessibility for prefers-reduced-motion', () => {
    // index.css reduces motion to 0.01ms and keeps reveal opacity at 1
    expect(indexCss).toContain('@media (prefers-reduced-motion: reduce)');
    expect(indexCss).toContain('.karya-reveal,\n  .karya-reveal[data-reveal-state="pending"] {\n    opacity: 1 !important;');

    // Hook immediately reveals elements if prefersReduced is active
    expect(scrollRevealHook).toContain('prefers-reduced-motion: reduce');
  });

  it('8. Enforces B2C search priority and clear B2B /agency separation without mixing audiences', () => {
    const appTsx = fs.readFileSync(path.join(ROOT_DIR, 'src/App.tsx'), 'utf-8');
    const partnerSection = fs.readFileSync(
      path.join(ROOT_DIR, 'src/components/PartnerAgenciesSection.tsx'),
      'utf-8',
    );
    const footer = fs.readFileSync(path.join(ROOT_DIR, 'src/components/Footer.tsx'), 'utf-8');

    // Header separates B2B agency gateway via direct wording and semantic href="/agency"
    expect(appTsx).toContain("href={route === 'agency' ? '/' : '/agency'}");
    expect(appTsx).toContain('للوكالات');
    expect(appTsx).toContain('انضم كشريك');

    // Hero search anchor and B2C primary CTA remain intact
    expect(customerPortal).toContain('id="hero-search"');
    expect(customerPortal).toContain('ابحث عن سيارة');

    // Empty-city state prioritizes B2C search adjustment instead of pushing agency signup as primary CTA
    expect(customerPortal).toContain('تعديل البحث واختيار مدينة أخرى');
    expect(customerPortal).toContain('href="/agency"');

    // PartnerAgenciesSection clarifies B2B audience and links directly to /agency
    expect(partnerSection).toContain('خاص بوكالات كراء السيارات · انضم كشريك');
    expect(partnerSection).toContain('href="/agency"');
    expect(partnerSection).toContain('انضم كشريك الآن');

    // Footer preserves /agency route with clear B2B label
    expect(footer).toContain('href="/agency"');
    expect(footer).toContain('للوكالات · انضم كشريك');
  });

  it('9. Enforces clear financial transparency separating 10% booking deposit, 90% agency balance, and vehicle security deposit', () => {
    const appTsx = fs.readFileSync(path.join(ROOT_DIR, 'src/App.tsx'), 'utf-8');
    const howItWorks = fs.readFileSync(
      path.join(ROOT_DIR, 'src/components/HowItWorksSection.tsx'),
      'utf-8',
    );
    const trustSafety = fs.readFileSync(
      path.join(ROOT_DIR, 'src/components/TrustSafetySection.tsx'),
      'utf-8',
    );
    const partnerSection = fs.readFileSync(
      path.join(ROOT_DIR, 'src/components/PartnerAgenciesSection.tsx'),
      'utf-8',
    );
    const footer = fs.readFileSync(path.join(ROOT_DIR, 'src/components/Footer.tsx'), 'utf-8');

    // Homepage customer/partner sections must not label the customer's 10% confirmation deposit as a commission
    for (const content of [customerPortal, howItWorks, trustSafety, partnerSection, footer, appTsx]) {
      expect(content).not.toContain('عمولة');
    }

    // HowItWorksSection includes explicit 3-part breakdown
    expect(howItWorks).toContain('ملخص الالتزامات المالية للحجز');
    expect(howItWorks).toContain('عربون تأكيد الحجز');
    expect(howItWorks).toContain('المبلغ المتبقي');
    expect(howItWorks).toContain('الضمانة المالية للسيارة');
    expect(howItWorks).toContain('لا تتوفر جميع السيارات بدون ضمانة');
    expect(howItWorks).toContain('مستقلة عن عربون الحجز');

    // TrustSafetySection separates deposit, remaining balance, and security deposit
    expect(trustSafety).toContain('فصل العربون عن المتبقي والضمانة');
    expect(trustSafety).toContain('مباشرة للوكالة عند الاستلام');
    expect(trustSafety).toContain('ضمانة مالية مستقلة');

    // PartnerAgenciesSection labels 10% as booking confirmation deposit rather than commission
    expect(partnerSection).not.toContain('عمولة تأكيد المنصة');
    expect(partnerSection).toContain('عربون تأكيد الحجز');
    expect(partnerSection).toContain('مستحقات الوكالة');
    expect(partnerSection).toContain('الضمانة المالية للسيارة');

    // CustomerPortal FAQs & Search Strip clearly differentiate the three financial obligations
    expect(customerPortal).toContain('لا تتوفر جميع السيارات بدون ضمانة');
    expect(customerPortal).toContain('ولا تتسلم Karya هذا المبلغ');
    expect(customerPortal).toContain('من 0 درهم (بدون ضمانة مالية) إلى 3000 درهم كحد أقصى');
    expect(customerPortal).toContain('من 0 إلى ${platformSettings.max_deposit_amount} درهم');

    // Mobile Help Sheet & Footer reinforce consistent rules
    expect(appTsx).toContain('ولا تتوفر جميع السيارات بدون ضمانة');
    expect(appTsx).toContain('عربون الحجز والمبلغ المتبقي');
    expect(footer).toContain('عربون تأكيد');
    expect(footer).toContain('للوكالة عند الاستلام');
    expect(footer).toContain('مباشرة للوكالة عند الاستلام، وضمانة مستقلة');
  });

  it('10. Preserves the 8-section homepage content flow order with cohesive spacing and non-duplicative CTAs', () => {
    const appTsx = fs.readFileSync(path.join(ROOT_DIR, 'src/App.tsx'), 'utf-8');
    const howItWorks = fs.readFileSync(
      path.join(ROOT_DIR, 'src/components/HowItWorksSection.tsx'),
      'utf-8',
    );
    const trustSafety = fs.readFileSync(
      path.join(ROOT_DIR, 'src/components/TrustSafetySection.tsx'),
      'utf-8',
    );
    const partnerSection = fs.readFileSync(
      path.join(ROOT_DIR, 'src/components/PartnerAgenciesSection.tsx'),
      'utf-8',
    );

    // 1. Header -> 2..7 CustomerPortal -> 8. Footer order in App.tsx
    const headerIdx = appTsx.indexOf('<header');
    const mainIdx = appTsx.indexOf('<CustomerPortal');
    const footerIdx = appTsx.indexOf('<Footer');
    expect(headerIdx).toBeGreaterThan(-1);
    expect(mainIdx).toBeGreaterThan(headerIdx);
    expect(footerIdx).toBeGreaterThan(mainIdx);

    // Inside CustomerPortal.tsx: Hero -> Search -> CitySelector -> Fleet -> HowItWorks -> TrustSafety -> PartnerAgencies -> FaqSection
    const heroIdx = customerPortal.indexOf('SCREEN 1: HERO');
    const searchIdx = customerPortal.indexOf('id="hero-search"');
    const cityIdx = customerPortal.indexOf('<CitySelector');
    const fleetIdx = customerPortal.indexOf('id="fleet-offers"');
    const howIdx = customerPortal.indexOf('<HowItWorksSection');
    const trustIdx = customerPortal.indexOf('<TrustSafetySection');
    const partnerIdx = customerPortal.indexOf('<PartnerAgenciesSection');
    const faqIdx = customerPortal.indexOf('<FaqSection');

    expect(heroIdx).toBeGreaterThan(-1);
    expect(searchIdx).toBeGreaterThan(heroIdx);
    expect(cityIdx).toBeGreaterThan(searchIdx);
    expect(fleetIdx).toBeGreaterThan(cityIdx);
    expect(howIdx).toBeGreaterThan(fleetIdx);
    expect(trustIdx).toBeGreaterThan(howIdx);
    expect(partnerIdx).toBeGreaterThan(trustIdx);
    expect(faqIdx).toBeGreaterThan(partnerIdx);

    // Cohesive hairline dividers between landing sections
    expect(howItWorks).toContain('border-t border-[var(--karya-border)]/75');
    expect(trustSafety).toContain('border-t border-[var(--karya-border)]/75');
    expect(partnerSection).toContain('border-t border-[var(--karya-border)]/75');

    // Deduplicated CTAs: HowItWorks uses a light text link while TrustSafety keeps the primary return-to-offers CTA,
    // and PartnerAgencies consolidates into a single /agency primary button
    expect(howItWorks).toContain('مراجعة العروض');
    expect(trustSafety).toContain('اختيار سيارة بشروط واضحة');
    expect(partnerSection.match(/href="\/agency"/g)?.length).toBe(1);
  });

  it('11. Enforces Batch 2 structural deduplication, unified agency trust badge, and protected reassignment clarity', () => {
    const citySelector = fs.readFileSync(
      path.join(ROOT_DIR, 'src/components/CitySelector.tsx'),
      'utf-8',
    );
    const agencyGroupList = fs.readFileSync(
      path.join(ROOT_DIR, 'src/components/AgencyGroupList.tsx'),
      'utf-8',
    );
    const trustSafety = fs.readFileSync(
      path.join(ROOT_DIR, 'src/components/TrustSafetySection.tsx'),
      'utf-8',
    );

    // CitySelector uses compact switcher without repetitive per-card subtitle
    expect(citySelector).not.toContain('استلام في المدينة');

    // AgencyGroupList unifies verified+trusted into single 'التزام وتأكيد موثوق' badge
    expect(agencyGroupList).toContain('التزام وتأكيد موثوق');
    expect(agencyGroupList).not.toContain('موثوقية عالية');

    // TrustSafetySection drops redundant aside summary table and highlights protected reassignment
    expect(trustSafety).not.toContain('ثوابت الحماية في المنصة');
    expect(trustSafety).toContain('البديل المحمي');

    // CustomerPortal surfaces protected reassignment in FAQs
    expect(customerPortal).toContain('تحويل محمي');
  });
});
