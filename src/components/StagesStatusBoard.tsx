import React, { useState } from 'react';
import {
  CheckCircle2,
  Clock,
  CircleDashed,
  Lightbulb,
  ShieldCheck,
  ShieldAlert,
  Database,
  Server,
  Layers,
  Sparkles,
  HelpCircle,
  FileCheck2,
  ChevronRight,
  Filter,
  AlertTriangle,
  Activity,
} from 'lucide-react';

export interface StageItem {
  id: 'P0' | 'P1' | 'P2' | 'P3' | 'P4' | 'P5';
  title: string;
  progressPct: number;
  status: 'closed' | 'completed' | 'active' | 'future';
  statusLabelAr: string;
  statusColorCls: string;
  techSummary: string;
  deliverables: string[];
}

export interface InfraAuditItem {
  id: string;
  name: string;
  category: string;
  status: 'IMPLEMENTED' | 'TESTED (LOCAL)' | 'CONFIGURED' | 'UNVERIFIED' | 'MISSING' | 'PLANNED' | 'UNRESOLVED';
  statusLabelAr: string;
  badgeCls: string;
  details: string;
}

const STAGES_DATA: StageItem[] = [
  {
    id: 'P0',
    title: 'التحصين الأمني، RLS، وتسريبات الجلسات',
    progressPct: 100,
    status: 'closed',
    statusLabelAr: 'مغلقة كودياً (100% برمجياً)',
    statusColorCls: 'text-emerald-700 bg-emerald-50 border-emerald-200',
    techSummary:
      'تفعيل أمان الصفوف RLS على 15 جدولاً بالإضافة لجدول rate_limit_buckets، حجب بيانات PII الحساسة وأعمدة الاسترداد عن الأدوار غير المصرح لها، إقفال الصلاحيات وحصر الدوال في service_role (0010 — المسار A)، وتأمين الجلسات بتشفير HMAC-SHA256 والسرين الخادميين (>= 32 محرفاً).',
    deliverables: [
      'سياسات RLS الـ 29+ على الجداول الـ 15 وجدول rate_limit_buckets',
      'حجب أرقام الهواتف وPIN وبيانات الحسابات البنكية عن anon وauthenticated',
      'تشفير جلسات الإدارة والوكالات (HMAC-SHA256) وكوكيز HttpOnly الآمنة',
      'إقفال الصلاحيات وحصر 47 دالة حساسة في service_role (الترحيل 0010 — المسار A)',
    ],
  },
  {
    id: 'P1',
    title: 'محرك الحالات، قاعدة البيانات، والتزامن',
    progressPct: 100,
    status: 'completed',
    statusLabelAr: 'مكتملة كودياً (الحي: UNVERIFIED)',
    statusColorCls: 'text-emerald-700 bg-emerald-50 border-emerald-200',
    techSummary:
      '11 ملف ترحيل فعلياً (0001–0010 المعتمد + 0011 الموائم في SEC-001 للحد من الطلبات) مع احتساب seed.sql بشكل منفصل، محرك الحالات الذري transition_booking_status لـ 14 حالة حجز، قفل ذري FOR UPDATE of c، قيد GiST لمنع الحجز المزدوج، وفرض الكتالوج (0009). التشغيل الحي UNVERIFIED وبقاء 0012+ مقترحات مؤجلة.',
    deliverables: [
      '11 ملف ترحيل فعلياً (0001–0010 + 0011) مع احتساب seed.sql بشكل منفصل',
      'قيد GiST لمنع الحجز المزدوج على نطاق التواريخ وقفل FOR UPDATE of c',
      'آلة حالات موحدة (14 حالة) مع سجل تدقيق booking_status_history',
      'فرض catalog_id إلزامي مع ON DELETE RESTRICT وحماية الحذف (الترحيل 0009)',
      'مواءمة 0011 في المصدر (SEC-001): SET search_path = pg_catalog, public دون pg_temp لاستيفاء T4.a وT4.b',
    ],
  },
  {
    id: 'P2',
    title: 'طبقة الخادم الموحدة وAPI Vercel',
    progressPct: 100,
    status: 'completed',
    statusLabelAr: 'مكتملة كودياً (100% برمجياً)',
    statusColorCls: 'text-emerald-700 bg-emerald-50 border-emerald-200',
    techSummary:
      '14 نقطة API عبر 8 وحدات معالجة مشتركة في src/server/ متوافقة مع Express محلياً (منفذ ديناميكي PORT=3000 افتراضياً) ودوال Vercel Serverless سحابياً، مع حماية CSRF، حد الطلبات الموزع بمفاتيح HMAC-SHA-256 وFailover محلي، ومهمة Cron بعزل أخطاء ثنائي وسجلات مهيكلة. (الجدولة الحية تتطلب Pro والنشر الحي UNVERIFIED).',
    deliverables: [
      '14 نقطة API عبر 8 وحدات خادمية تغطي الإدارة والوكالة والعميل والصحة والـ Cron',
      'خادم Express موحد على منفذ ديناميكي (PORT=3000 افتراضياً) متوافق مع Vercel Functions',
      'فحص CSRF وتقييد المحاولات الموزع بمفاتيح HMAC-SHA-256 وFailover محلي',
      'مهمة Cron خادمة (/api/cron/expire-bookings) بعزل أخطاء ثنائي وسجلات مهيكلة',
    ],
  },
  {
    id: 'P3',
    title: 'واجهات المتصفح، التزامن اللحظي، والاختبارات',
    progressPct: 100,
    status: 'completed',
    statusLabelAr: 'مكتملة كودياً (100% برمجياً)',
    statusColorCls: 'text-emerald-700 bg-emerald-50 border-emerald-200',
    techSummary:
      '20 مكوّناً متجاوباً وفق نظام التصميم المعتمد (Cairo + IBM Plex Mono + أزرق أطلسي)، مزامنة لحظية Realtime مع استطلاع احتياطي (25 ثانية)، أساس SEO تقني آمن، و110 اختبارات محلية ناجحة بنسبة 100% عبر 10 ملفات Vitest (اختبارات محلية لا تثبت الجاهزية الحية).',
    deliverables: [
      '20 مكوّناً متجاوباً في src/components/ تغطي بوابات العميل والوكالة والإدارة',
      'مزامنة Realtime على أحداث karya:booking-events دون تسريب PII واستطلاع كل 25 ثانية',
      '110 اختبارات محلية ناجحة بنسبة 100% عبر 10 ملفات Vitest (اختبارات محلية)',
      'أساس SEO تقني آمن (عناوين، ترويسات X-Robots-Tag، وCanonical آمن في الإنتاج فقط)',
    ],
  },
  {
    id: 'P4',
    title: 'الإنتاج والربط الحي (Live E2E & Env)',
    progressPct: 50,
    status: 'active',
    statusLabelAr: 'قيد التفعيل (50% — UNVERIFIED)',
    statusColorCls: 'text-amber-800 bg-amber-50 border-amber-200',
    techSummary:
      'بانتظار تهيئة متغيرات البيئة الـ 11 في .env.example (4 متصفح VITE_* + 6 أسرار خادمية فعّالة + SUPABASE_ANON_KEY غير المستهلك)، موافقة المالك لتطبيق الترحيلات الـ 11 (بما فيها 0011 الموائم في SEC-001) على Supabase الحي، وتفعيل حساب بنكي حقيقي للمنصة. بنية Supabase وVercel الحية غير متحققة (UNVERIFIED).',
    deliverables: [
      'ضبط متغيرات البيئة الـ 11 في .env.example مع التمييز بين المتصفح والأسرار الخادمية',
      'تطبيق الترحيلات الـ 11 (0001–0010 + 0011) متبوعة بـ seed.sql على Supabase الحي',
      'التحقق الميداني من استيفاء الترحيل 0011 (SEC-001) لفحصي T4.a وT4.b بعد موافقة المالك',
      'التحقق الميداني من استضافة Vercel وجدولة Cron والنسخ الاحتياطي/PITR/DR (UNVERIFIED / MISSING)',
    ],
  },
  {
    id: 'P5',
    title: 'العقود الرقمية، OCR، وتتبع الأسطول',
    progressPct: 0,
    status: 'future',
    statusLabelAr: 'مستقبلية اختيارية (0% — PLANNED)',
    statusColorCls: 'text-blue-800 bg-blue-50 border-blue-200',
    techSummary:
      'توصيات هندسية معتمدة مدرجة في خارطة الطريق المستقبلية (توليد العقود الإلكترونية، التحقق من الوصولات بـ OCR، وتتبع أجهزة GPS للأسطول). لا تأثير لها على الجاهزية الحالية. وتكامل Google Gemini معلن في metadata.json لكنه غير منفذ برمجياً (MISSING في الكود).',
    deliverables: [
      'عقود كراء إلكترونية رقمية مطابقة لمعايير وزارة النقل (مستقبلية — PLANNED)',
      'التحقق الذكي من وصولات التحويل البنكي بـ OCR وPerceptual Hash',
      'ربط أجهزة تتبع الأسطول بنظام GPS وتحديد السياج الجغرافي',
      'تفعيل تكامل Google Gemini برمجياً مستقبلاً (معلن في metadata.json وغير منفذ حالياً)',
    ],
  },
];

const ACCEPTANCE_CRITERIA = [
  {
    id: 1,
    title: 'تطبيق الترحيلات الـ 11 (0001–0010 + 0011) وseed.sql',
    description: 'تنفيذ الترحيلات الـ 11 الفعلية (بما فيها 0011 الموائم في SEC-001 لاستيفاء T4.a/T4.b) متبوعة بـ seed.sql بالترتيب الإلزامي على Supabase الإنتاجي بعد موافقة المالك (موائمة مصدرياً ولم تطبق حياً).',
    done: false,
    tag: 'موجود مصدرياً · حي: UNVERIFIED',
  },
  {
    id: 2,
    title: 'تهيئة متغيرات البيئة الـ 11 في .env.example',
    description: 'ضبط 4 متغيرات متصفح (VITE_*) و6 أسرار خادمية فعّالة على الاستضافة السحابية مع التمييز عن SUPABASE_ANON_KEY غير المستهلك (ليست كلها أسراراً إلزامية).',
    done: false,
    tag: 'قيد الضبط السحابي (UNVERIFIED)',
  },
  {
    id: 3,
    title: 'اجتياز الفحوصات المحلية الصارمة (Lint + 110 اختبارات Vitest)',
    description: 'خلو الكود من أخطاء TypeScript (npm run lint: tsc --noEmit) ونجاح حزمة الاختبارات المحلية الـ 110 عبر 10 ملفات Vitest (اختبارات محلية لا تثبت الجاهزية الحية).',
    done: true,
    tag: 'ناجح محلياً (TESTED LOCAL)',
  },
  {
    id: 4,
    title: 'تفعيل حساب بنكي حقيقي واحد على الأقل',
    description: 'ضمان وجود حساب بنكي نشط في لوحة الإدارة لاستقبال 10% عربون وفق مبدأ الرفض الآمن Fail-Closed (مدعوم برمجياً في اللوحة، ويتطلب تفعيلاً تشغيلياً حياً).',
    done: true,
    tag: 'مدعوم برمجياً في اللوحة',
  },
];

const INFRASTRUCTURE_AUDIT: InfraAuditItem[] = [
  {
    id: 'supabase',
    name: 'Supabase (قاعدة البيانات والتخزين)',
    category: 'البيانات والسحاب',
    status: 'UNVERIFIED',
    statusLabelAr: 'غير متحقق حياً (UNVERIFIED)',
    badgeCls: 'text-amber-800 bg-amber-50 border-amber-200',
    details: '11 ملف ترحيل (0001–0010 + 0011) وseed.sql في الكود؛ التطبيق الحي واختبارات SQL غير متحققة.',
  },
  {
    id: 'vercel',
    name: 'Vercel (الاستضافة والدوال وCron)',
    category: 'الاستضافة والحوسبة',
    status: 'UNVERIFIED',
    statusLabelAr: 'غير متحقق حياً (UNVERIFIED)',
    badgeCls: 'text-amber-800 bg-amber-50 border-amber-200',
    details: 'vercel.json و14 نقطة API وخادم Express متوافق؛ النشر الحي وضبط المتغيرات وجدولة Cron غير متحققة.',
  },
  {
    id: 'dr_pitr',
    name: 'النسخ الاحتياطي واستعادة الكوارث (DR/PITR)',
    category: 'الموثوقية والتشغيل',
    status: 'MISSING',
    statusLabelAr: 'مفقود / غير متحقق (MISSING)',
    badgeCls: 'text-rose-800 bg-rose-50 border-rose-200',
    details: 'لا توجد أهداف RTO/RPO معتمدة أو سكربتات استعادة مختبرة، وحالة PITR على Supabase غير متحققة.',
  },
  {
    id: 'sec_conflict',
    name: 'مواءمة الترحيل 0011 مع فحصي T4.a وT4.b (SEC-001)',
    category: 'الأمن وقواعد البيانات',
    status: 'IMPLEMENTED',
    statusLabelAr: 'موائم مصدرياً (حي: UNVERIFIED)',
    badgeCls: 'text-emerald-800 bg-emerald-50 border-emerald-200',
    details: 'تمت إزالة pg_temp وضبط SET search_path = pg_catalog, public في دوال 0011 الثلاث مع تأهيل pg_catalog والمواءمة غير الهدامة للجدول لاستيفاء T4.a وT4.b؛ التطبيق الحي ما زال UNVERIFIED.',
  },
  {
    id: 'gemini_ai',
    name: 'تكامل الذكاء الاصطناعي (Google Gemini)',
    category: 'التكاملات الخارجية',
    status: 'MISSING',
    statusLabelAr: 'معلن بلا كود (MISSING / PLANNED)',
    badgeCls: 'text-slate-800 bg-slate-100 border-slate-300',
    details: 'معلن في metadata.json كبيان وصفي؛ صفر حزم SDK وصفر استدعاءات وصفر مفاتيح في الكود المصدري.',
  },
  {
    id: 'vitest_tests',
    name: 'الاختبارات الآلية وفحص الأنواع',
    category: 'الجودة والتحقق',
    status: 'TESTED (LOCAL)',
    statusLabelAr: 'ناجح محلياً (TESTED LOCAL)',
    badgeCls: 'text-emerald-800 bg-emerald-50 border-emerald-200',
    details: '110 اختبارات محلية ناجحة 100% عبر 10 ملفات Vitest مع فحص tsc --noEmit بصفر أخطاء (لا تثبت الجاهزية الحية).',
  },
  {
    id: 'components_count',
    name: 'مكونات الواجهة (src/components/)',
    category: 'الواجهة والتجربة',
    status: 'IMPLEMENTED',
    statusLabelAr: 'منفذ بالكامل (20 مكوّناً)',
    badgeCls: 'text-emerald-800 bg-emerald-50 border-emerald-200',
    details: '20 مكوّناً متجاوباً بجرد فعلي دقيق لملفات .tsx داخل src/components/ وفق نظام التصميم الأطلسي.',
  },
  {
    id: 'env_vars',
    name: 'متغيرات البيئة (.env.example)',
    category: 'التهيئة والأمان',
    status: 'CONFIGURED',
    statusLabelAr: 'مُعد مصدرياً (11 إدخالاً)',
    badgeCls: 'text-blue-800 bg-blue-50 border-blue-200',
    details: '11 إدخالاً: 4 متصفح (VITE_*) + 6 أسرار خادمية فعّالة + 1 غير مستهلك (SUPABASE_ANON_KEY).',
  },
];

const QUICK_REFERENCE = [
  { q: 'كم مرحلة جاهزية تشغيلية إجمالاً؟', a: '6 مراحل (P0 إلى P5) — 4 مكتملة كودياً بنسبة ~75%' },
  { q: 'كم مرحلة مكتملة في الكود المصدري؟', a: '4 مراحل (P0 · P1 · P2 · P3 بنسبة 100% برمجياً)' },
  { q: 'كم مرحلة قيد التفعيل والربط الحي؟', a: 'مرحلة واحدة (P4 بنسبة 50% — UNVERIFIED حياً)' },
  { q: 'كم مرحلة مستقبلية اختيارية؟', a: 'مرحلة واحدة (P5 بنسبة 0% — PLANNED لا تعيق الإطلاق)' },
  { q: 'ما هي نسبة الجاهزية البرمجية العامة؟', a: '~75% كودياً (مع بقاء البنية الحية UNVERIFIED)' },
  { q: 'ما هو العائق الفعلي أمام إغلاق P4 بالكامل؟', a: 'ضبط متغيرات البيئة الـ 11، تطبيق الترحيلات الـ 11 (بما فيها 0011 الموائم في SEC-001) على Supabase، والتحقق من Vercel' },
  { q: 'كم عدد ترحيلات قاعدة البيانات الفعلية؟', a: '11 ملف ترحيل (0001–0010 + 0011) + seed.sql منفصلاً (0012+ مقترحات مؤجلة)' },
  { q: 'كم عدد الاختبارات الآلية ومستواها؟', a: '110 اختبارات محلية ناجحة عبر 10 ملفات Vitest (اختبارات محلية لا تثبت النشر الحي)' },
  { q: 'كم عدد مكونات الواجهة الأمامية وطريقة عدها؟', a: '20 مكوّناً متجاوباً في src/components/ (جرد شامل لملفات .tsx بالدليل)' },
  { q: 'كم عدد متغيرات البيئة وتصنيفها؟', a: '11 في .env.example (4 متصفح VITE_* + 6 خادمية فعّالة + 1 غير مستهلك SUPABASE_ANON_KEY)' },
  { q: 'ما هو وضع مواءمة 0011 مقابل T4.a وT4.b (SEC-001)؟', a: 'موائم مصدرياً (SET search_path = pg_catalog, public دون pg_temp) — التطبيق الحي ما زال UNVERIFIED' },
  { q: 'ما هي حالة البنية التحتية الحية (Supabase وVercel)؟', a: 'غير متحققة (UNVERIFIED) — لم يثبت تشغيل سحابي حي مع غياب DR/PITR' },
  { q: 'ما هي حالة تكامل الذكاء الاصطناعي (Google Gemini)؟', a: 'معلن في metadata.json لكنه غير منفذ برمجياً في الكود (MISSING)' },
  { q: 'هل تعيق المرحلة P5 إطلاق المنصة للإنتاج؟', a: 'لا، إنها تحسينات مستقبلية اختيارية بالكامل (PLANNED)' },
];

export const StagesStatusBoard: React.FC = () => {
  const [activeFilter, setActiveFilter] = useState<'all' | 'completed' | 'active' | 'future'>('all');
  const [expandedStageId, setExpandedStageId] = useState<string | null>(null);

  const completedCount = STAGES_DATA.filter(
    (s) => s.status === 'closed' || s.status === 'completed',
  ).length;
  const activeCount = STAGES_DATA.filter((s) => s.status === 'active').length;
  const futureCount = STAGES_DATA.filter((s) => s.status === 'future').length;

  const filteredStages = STAGES_DATA.filter((stage) => {
    if (activeFilter === 'completed') return stage.status === 'closed' || stage.status === 'completed';
    if (activeFilter === 'active') return stage.status === 'active';
    if (activeFilter === 'future') return stage.status === 'future';
    return true;
  });

  return (
    <div className="space-y-6" dir="rtl">
      {/* Title & Quick Metadata */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="text-xs font-semibold text-[var(--karya-text-muted)] mb-0.5">
            مؤشرات المشروع / الجاهزية التشغيلية
          </div>
          <h2 className="text-xl sm:text-2xl font-extrabold text-[var(--karya-primary)] flex items-center gap-2">
            <Layers className="w-6 h-6 text-[var(--karya-action)]" aria-hidden="true" />
            <span>لوحة حالة المراحل والجاهزية (P0–P5)</span>
          </h2>
          <p className="text-xs sm:text-sm text-[var(--karya-text-muted)] mt-1">
            متابعة حالة مراحل البناء الست استناداً إلى الكود المصدري الفعلي، الترحيلات الـ 11 الفعلية (0001–0010 + 0011)، واختبارات Vitest المحلية الـ 110.
          </p>
        </div>

        <div className="flex items-center gap-2 self-start sm:self-auto text-xs text-[var(--karya-text-muted)] font-mono-tabular">
          <span>الإصدار المعتمد:</span>
          <span className="font-bold text-[var(--karya-primary)] bg-[var(--karya-surface-muted)] border border-[var(--karya-border)] px-2 py-1 rounded-md">
            v2.2 (خط الأساس 2026-12-07)
          </span>
        </div>
      </div>

      {/* 💡 لوحة حالة المراحل TIP Callout */}
      <div
        role="region"
        aria-label="تنبيه حالة المراحل"
        className="rounded-xl border border-[var(--karya-action)]/30 bg-[var(--karya-action-soft)] p-4 sm:p-5 shadow-xs transition-colors"
      >
        <div className="flex items-start gap-3">
          <div className="flex items-center justify-center w-8 h-8 rounded-lg bg-[var(--karya-action)]/10 text-[var(--karya-accent)] shrink-0 mt-0.5">
            <Lightbulb className="w-5 h-5" aria-hidden="true" />
          </div>
          <div className="space-y-1.5 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-bold uppercase tracking-wider text-[var(--karya-action)]">
                تنبيه هندسي معتمد (TIP)
              </span>
              <span className="text-slate-400 text-xs hidden sm:inline" aria-hidden="true">·</span>
              <span className="text-xs font-extrabold text-[var(--karya-primary)]">
                4 مراحل مكتملة كودياً (100% برمجياً) · مرحلة قيد التفعيل (50% — UNVERIFIED) · مرحلة مستقبلية (0% — PLANNED)
              </span>
            </div>
            <p className="text-xs sm:text-sm text-[var(--karya-text)] leading-relaxed">
              <strong>خلاصة الجاهزية الهندسية:</strong> النواة الأمنية (P0)، محرك الحالات وقاعدة البيانات (P1)، طبقة الخادم الموحدة وAPI Vercel (P2)، والواجهات المتجاوبة (P3) مكتملة كودياً ومثبتة بـ <strong>110 اختبارات محلية ناجحة</strong> عبر 10 ملفات Vitest و<strong>20 مكوّناً</strong> متجاوباً في <code>src/components/</code>. هذا الإنجاز يثبت الجاهزية البرمجية المحلية (<code>TESTED LOCAL</code>) فقط ولا يثبت النشر الحي؛ حيث تبقى استضافة <strong>Vercel</strong> و<strong>Supabase</strong> في حالة <strong><code>UNVERIFIED</code></strong> بانتظار تهيئة متغيرات البيئة الـ 11 في <code>.env.example</code> (4 متصفح + 6 خادمية + 1 غير مستهلك)، وموافقة المالك لتطبيق الترحيلات الـ 11 (بما فيها <code>0011</code> الموائم في <code>SEC-001</code>) وseed.sql على Supabase الإنتاجي.
            </p>
          </div>
        </div>
      </div>

      {/* 🎯 ملخص بصري (Visual Summary) */}
      <div className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] p-5 space-y-5 shadow-xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[var(--karya-border)] pb-4">
          <div>
            <h3 className="text-sm sm:text-base font-extrabold text-[var(--karya-primary)] flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[var(--karya-accent)]" aria-hidden="true" />
              <span>الملخص البصري للجاهزية التشغيلية</span>
            </h3>
            <p className="text-xs text-[var(--karya-text-muted)] mt-0.5">
              توزيع نسب الإنجاز وحالة المراحل في النظام (جاهزية برمجية محلية مقابل التشغيل الحي)
            </p>
          </div>

          <div className="flex items-center gap-3">
            <div className="text-right">
              <div className="text-[11px] text-[var(--karya-text-muted)]">نسبة الجاهزية البرمجية العامة</div>
              <div className="text-xl font-bold font-mono-tabular text-[var(--karya-primary)]">
                ~75% <span className="text-[11px] font-normal text-amber-700">(كودياً · الحي: UNVERIFIED)</span>
              </div>
            </div>
            <div className="w-24 h-2.5 rounded-full bg-[var(--karya-bg)] overflow-hidden border border-[var(--karya-border)]">
              <div
                className="h-full rounded-full bg-gradient-to-l from-[var(--karya-action)] to-emerald-600 transition-all duration-500"
                style={{ width: '75%' }}
              />
            </div>
          </div>
        </div>

        {/* 3 Metric Cards for Visual Breakdown */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="p-4 rounded-xl border border-emerald-200 bg-emerald-50/70 text-right">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-emerald-800">مكتملة كودياً (100% برمجياً)</span>
              <span className="w-2 h-2 rounded-full bg-emerald-600" aria-hidden="true" />
            </div>
            <div className="font-mono-tabular font-bold text-2xl text-emerald-900 mt-1">
              {completedCount} <span className="text-xs font-normal text-emerald-700">مراحل</span>
            </div>
            <div className="text-[11px] text-emerald-700 font-mono-tabular mt-1">
              P0 · P1 · P2 · P3 (مغلقة وموثقة كودياً)
            </div>
          </div>

          <div className="p-4 rounded-xl border border-amber-200 bg-amber-50/70 text-right">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-amber-800">قيد التفعيل (50% — UNVERIFIED)</span>
              <span className="w-2 h-2 rounded-full bg-amber-500" aria-hidden="true" />
            </div>
            <div className="font-mono-tabular font-bold text-2xl text-amber-900 mt-1">
              {activeCount} <span className="text-xs font-normal text-amber-700">مرحلة</span>
            </div>
            <div className="text-[11px] text-amber-700 font-mono-tabular mt-1">
              P4 (الربط الحي والمتغيرات الـ 11 غير متحققة)
            </div>
          </div>

          <div className="p-4 rounded-xl border border-blue-200 bg-blue-50/70 text-right">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-blue-800">مستقبلية (0% — PLANNED)</span>
              <span className="w-2 h-2 rounded-full bg-blue-500" aria-hidden="true" />
            </div>
            <div className="font-mono-tabular font-bold text-2xl text-blue-900 mt-1">
              {futureCount} <span className="text-xs font-normal text-blue-700">مرحلة</span>
            </div>
            <div className="text-[11px] text-blue-700 font-mono-tabular mt-1">
              P5 (عقود، OCR، تتبع أسطول، وGemini)
            </div>
          </div>
        </div>

        {/* Multi-Segment Visual Progress Bar */}
        <div className="space-y-1.5 pt-1">
          <div className="flex items-center justify-between text-xs text-[var(--karya-text-muted)] font-mono-tabular">
            <span>مسار المراحل:</span>
            <span>4 من أصل 6 مراحل مكتملة برمجياً (الحي: UNVERIFIED)</span>
          </div>
          <div className="grid grid-cols-6 gap-1.5 h-3">
            <div className="rounded-md bg-emerald-600" title="P0: مكتملة كودياً 100%" />
            <div className="rounded-md bg-emerald-600" title="P1: مكتملة كودياً 100%" />
            <div className="rounded-md bg-emerald-600" title="P2: مكتملة كودياً 100%" />
            <div className="rounded-md bg-emerald-600" title="P3: مكتملة كودياً 100%" />
            <div className="rounded-md bg-amber-400 relative overflow-hidden" title="P4: قيد التفعيل 50% (الحي: UNVERIFIED)">
              <div className="absolute inset-y-0 right-0 w-1/2 bg-amber-500" />
            </div>
            <div className="rounded-md bg-slate-200" title="P5: مستقبلية 0% (PLANNED)" />
          </div>
          <div className="grid grid-cols-6 text-[10px] text-center text-[var(--karya-text-muted)] font-mono-tabular">
            <span>P0 (100%)</span>
            <span>P1 (100%)</span>
            <span>P2 (100%)</span>
            <span>P3 (100%)</span>
            <span>P4 (50%)</span>
            <span>P5 (0%)</span>
          </div>
        </div>
      </div>

      {/* Filter Tabs for Stages */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
        <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--karya-primary)]">
          <Filter className="w-3.5 h-3.5 text-[var(--karya-action)]" />
          <span>تصفية المراحل:</span>
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 bg-[var(--karya-surface)] border border-[var(--karya-border)] rounded-xl">
          <button
            type="button"
            onClick={() => setActiveFilter('all')}
            className={`min-h-[34px] px-3 py-1.5 text-xs font-bold rounded-lg transition-colors ${
              activeFilter === 'all'
                ? 'bg-[var(--karya-primary)] text-white shadow-xs'
                : 'text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)]'
            }`}
          >
            الكل ({STAGES_DATA.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveFilter('completed')}
            className={`min-h-[34px] px-3 py-1.5 text-xs font-bold rounded-lg transition-colors ${
              activeFilter === 'completed'
                ? 'bg-emerald-700 text-white shadow-xs'
                : 'text-[var(--karya-text-muted)] hover:text-emerald-800'
            }`}
          >
            المكتملة كودياً ({completedCount})
          </button>
          <button
            type="button"
            onClick={() => setActiveFilter('active')}
            className={`min-h-[34px] px-3 py-1.5 text-xs font-bold rounded-lg transition-colors ${
              activeFilter === 'active'
                ? 'bg-amber-600 text-white shadow-xs'
                : 'text-[var(--karya-text-muted)] hover:text-amber-800'
            }`}
          >
            قيد التفعيل ({activeCount})
          </button>
          <button
            type="button"
            onClick={() => setActiveFilter('future')}
            className={`min-h-[34px] px-3 py-1.5 text-xs font-bold rounded-lg transition-colors ${
              activeFilter === 'future'
                ? 'bg-blue-600 text-white shadow-xs'
                : 'text-[var(--karya-text-muted)] hover:text-blue-800'
            }`}
          >
            المستقبلية ({futureCount})
          </button>
        </div>
      </div>

      {/* Detailed Stage Cards */}
      <div className="space-y-3">
        {filteredStages.map((stage) => {
          const isExpanded = expandedStageId === stage.id;
          return (
            <div
              key={stage.id}
              className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] shadow-xs transition-colors overflow-hidden"
            >
              <div
                className="p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 cursor-pointer select-none hover:bg-[var(--karya-surface-muted)]/50 transition-colors"
                onClick={() => setExpandedStageId(isExpanded ? null : stage.id)}
              >
                <div className="flex items-start sm:items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-[var(--karya-surface-muted)] border border-[var(--karya-border)] flex items-center justify-center font-mono-tabular font-extrabold text-sm text-[var(--karya-primary)] shrink-0">
                    {stage.id}
                  </div>

                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h4 className="text-sm sm:text-base font-extrabold text-[var(--karya-primary)]">
                        {stage.title}
                      </h4>
                      <span
                        className={`text-[11px] font-bold px-2 py-0.5 rounded-md border ${stage.statusColorCls} font-mono-tabular`}
                      >
                        {stage.statusLabelAr}
                      </span>
                    </div>
                    <p className="text-xs text-[var(--karya-text-muted)] mt-1 line-clamp-1 sm:line-clamp-none">
                      {stage.techSummary}
                    </p>
                  </div>
                </div>

                <div className="flex items-center justify-between sm:justify-end gap-4 shrink-0 pt-2 sm:pt-0 border-t sm:border-0 border-[var(--karya-border)]">
                  <div className="text-left sm:text-right font-mono-tabular">
                    <div className="text-xs text-[var(--karya-text-muted)]">الإنجاز الكودي</div>
                    <div className="text-sm font-bold text-[var(--karya-primary)]">{stage.progressPct}%</div>
                  </div>

                  <div className="w-20 h-2 rounded-full bg-[var(--karya-bg)] overflow-hidden border border-[var(--karya-border)]">
                    <div
                      className={`h-full rounded-full ${
                        stage.progressPct === 100
                          ? 'bg-emerald-600'
                          : stage.progressPct > 0
                            ? 'bg-amber-500'
                            : 'bg-slate-300'
                      }`}
                      style={{ width: `${stage.progressPct}%` }}
                    />
                  </div>

                  <button
                    type="button"
                    aria-label={`عرض تفاصيل مرحلة ${stage.id}`}
                    aria-expanded={isExpanded}
                    className="p-1 rounded-lg text-[var(--karya-text-muted)] hover:text-[var(--karya-primary)] transition-transform duration-200"
                  >
                    <ChevronRight
                      className={`w-5 h-5 transition-transform duration-200 ${
                        isExpanded ? 'rotate-90' : 'rotate-180'
                      }`}
                    />
                  </button>
                </div>
              </div>

              {/* Collapsible Details */}
              {isExpanded && (
                <div className="px-4 sm:px-5 pb-5 pt-2 border-t border-[var(--karya-border)] bg-[var(--karya-surface-muted)]/30 space-y-3">
                  <div className="text-xs leading-relaxed text-[var(--karya-text)]">
                    <strong>البيان التقني المعماري:</strong> {stage.techSummary}
                  </div>

                  <div className="space-y-1.5">
                    <div className="text-xs font-bold text-[var(--karya-primary)]">المخرجات والتسليمات المنجزة:</div>
                    <ul className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs text-[var(--karya-text-muted)]">
                      {stage.deliverables.map((item, idx) => (
                        <li key={idx} className="flex items-start gap-2 bg-[var(--karya-surface)] p-2 rounded-lg border border-[var(--karya-border)]">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0 mt-0.5" />
                          <span>{item}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Production Acceptance Criteria (معايير القبول للإنتاج) */}
      <div className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] p-5 space-y-4 shadow-xs">
        <div className="border-b border-[var(--karya-border)] pb-3">
          <h3 className="text-sm sm:text-base font-extrabold text-[var(--karya-primary)] flex items-center gap-2">
            <FileCheck2 className="w-4 h-4 text-[var(--karya-action)]" aria-hidden="true" />
            <span>معايير القبول الأربعة للانتقال الكامل للإنتاج الحي</span>
          </h3>
          <p className="text-xs text-[var(--karya-text-muted)] mt-0.5">
            يشترط الانتقال الكامل للإنتاج التشغيلي استيفاء هذه الشروط الإلزامية الأربعة.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {ACCEPTANCE_CRITERIA.map((criterion) => (
            <div
              key={criterion.id}
              className={`p-4 rounded-xl border ${
                criterion.done
                  ? 'border-emerald-200 bg-emerald-50/40'
                  : 'border-amber-200 bg-amber-50/40'
              } flex items-start gap-3`}
            >
              <div
                className={`w-6 h-6 rounded-full flex items-center justify-center shrink-0 mt-0.5 text-xs font-bold font-mono-tabular ${
                  criterion.done
                    ? 'bg-emerald-600 text-white'
                    : 'bg-amber-500 text-white'
                }`}
              >
                {criterion.id}
              </div>
              <div className="space-y-1 flex-1">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-xs sm:text-sm font-extrabold text-[var(--karya-primary)]">
                    {criterion.title}
                  </h4>
                  <span
                    className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                      criterion.done
                        ? 'text-emerald-800 bg-emerald-100'
                        : 'text-amber-800 bg-amber-100'
                    }`}
                  >
                    {criterion.tag}
                  </span>
                </div>
                <p className="text-xs text-[var(--karya-text-muted)] leading-relaxed">
                  {criterion.description}
                </p>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* 🛡️ لوحة تدقيق البنية التحتية والاعتماديات الخارجية (Infrastructure & Invariants Audit) */}
      <div className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] p-5 space-y-4 shadow-xs">
        <div className="border-b border-[var(--karya-border)] pb-3 flex items-center justify-between">
          <div>
            <h3 className="text-sm sm:text-base font-extrabold text-[var(--karya-primary)] flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-[var(--karya-action)]" aria-hidden="true" />
              <span>مصفوفة التحقق من البنية التحتية والاعتماديات الحية</span>
            </h3>
            <p className="text-xs text-[var(--karya-text-muted)] mt-0.5">
              تدقيق الحالة التشغيلية الفعلية وفق التصنيف الهندسي المعتمد (المستودع مقابل التشغيل السحابي الحي)
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {INFRASTRUCTURE_AUDIT.map((item) => (
            <div
              key={item.id}
              className="p-3.5 rounded-xl border border-[var(--karya-border)] bg-[var(--karya-surface-muted)]/50 space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-[var(--karya-primary)] flex items-center gap-1.5">
                  {item.status === 'UNRESOLVED' ? (
                    <ShieldAlert className="w-3.5 h-3.5 text-purple-600 shrink-0" />
                  ) : item.status === 'UNVERIFIED' ? (
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                  ) : item.status === 'MISSING' ? (
                    <Clock className="w-3.5 h-3.5 text-rose-600 shrink-0" />
                  ) : item.status === 'TESTED (LOCAL)' ? (
                    <Activity className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  )}
                  <span>{item.name}</span>
                </span>
                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-md border ${item.badgeCls} font-mono-tabular shrink-0`}>
                  {item.statusLabelAr}
                </span>
              </div>
              <p className="text-[11px] text-[var(--karya-text-muted)] leading-relaxed">
                {item.details}
              </p>
            </div>
          ))}
        </div>
      </div>

      {/* Quick Reference Card (بطاقة المرجع السريع) */}
      <div className="bg-[var(--karya-surface)] rounded-xl border border-[var(--karya-border)] p-5 space-y-4 shadow-xs">
        <div className="border-b border-[var(--karya-border)] pb-3 flex items-center justify-between">
          <div>
            <h3 className="text-sm sm:text-base font-extrabold text-[var(--karya-primary)] flex items-center gap-2">
              <HelpCircle className="w-4 h-4 text-[var(--karya-accent)]" aria-hidden="true" />
              <span>بطاقة المرجع السريع (Quick Reference)</span>
            </h3>
            <p className="text-xs text-[var(--karya-text-muted)] mt-0.5">
              أهم 14 معلومة إحصائية وتشغيلية حول بنية وجاهزية النظام وفق خط الأساس المعتمد
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
          {QUICK_REFERENCE.map((item, idx) => (
            <div
              key={idx}
              className="flex items-start justify-between gap-3 p-3 rounded-lg bg-[var(--karya-surface-muted)]/70 border border-[var(--karya-border)]"
            >
              <span className="font-semibold text-[var(--karya-text)]">{item.q}</span>
              <span className="font-extrabold text-[var(--karya-primary)] text-left shrink-0 font-mono-tabular">
                {item.a}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export default StagesStatusBoard;
