# Karya — منصة كراء السيارات بالمغرب

Karya منصة رقمية لربط العملاء بوكالات كراء السيارات في المغرب، مع إدارة الأسطول والحجوزات والمدفوعات اليدوية من خلال بوابات العميل والوكالة والإدارة.

> **حالة المشروع:** يحتوي المستودع حالياً على الترحيلات `0001–0023`، بينما تسجل قاعدة البيانات الإنتاجية التي فُحصت الترحيلات `0001–0020` (ولا تزال `0021–0023` غير مطبقة/غير متحققة حياً). كما تم التحقق حياً من مجموعة مختارة من كائنات `0012–0020`، ومن فهرس منع تكرار مرجع التحويل، دون اكتمال تدقيق جميع الدوال والصلاحيات والمشغلات أو إثبات ربط Vercel والنشر الحي.

## التقنيات

- **Frontend:** React 19، TypeScript، Vite 8، Tailwind CSS 4.
- **Backend:** Express عبر `server.ts`، مع Vercel Serverless API routes داخل `api/`.
- **Database & Storage:** PostgreSQL وSupabase Auth/Storage/RPC.
- **Quality:** Vitest، TypeScript checks، GitHub Actions.

## التشغيل المحلي

المتطلبات: Node.js وnpm.

```bash
npm install
npm run dev
```

أوامر التحقق والبناء:

```bash
npm test          # اختبارات Vitest
npm run lint      # TypeScript type-check
npm run build     # إنتاج ملفات الواجهة داخل dist/
npm run preview   # معاينة بناء Vite
```

يبدأ خادم التطوير عبر `tsx server.ts`. راجع `package.json` لأي تغييرات على الأوامر.

## إعداد البيئة

ابدأ بنسخ `.env.example` إلى ملف بيئة محلي، ثم أضف القيم من مشروع Supabase المعتمد. المتغيرات الأساسية تشمل:

- `VITE_SUPABASE_URL` و`VITE_SUPABASE_ANON_KEY`: اتصال الواجهة بـ Supabase.
- `SUPABASE_URL` و`SUPABASE_SERVICE_ROLE_KEY`: اتصال الخادم؛ مفتاح Service Role سري ولا يجوز كشفه للمتصفح.
- `ADMIN_SESSION_SECRET` و`RATE_LIMIT_SECRET`: أسرار خادمية تتطلب قيماً قوية، وبطول لا يقل عن 32 محرفاً في بيئة الإنتاج.
- `CRON_SECRET`: مصادقة نقطة Cron.
- `VITE_SITE_URL`: عنوان الموقع للإنتاج وفق ضوابط Canonical في مرجع SEO.
- `ADMIN_PIN` و`VITE_SUPPORT_WHATSAPP`: وفق الاستخدام الموضح في `.env.example`.

لا تضع الأسرار في Git أو في كود الواجهة أو في المحادثات. أضف متغيرات الخادم إلى إعدادات بيئة الاستضافة كـ Server-only، ولا تستخدم مفتاح Service Role كمتغير `VITE_*`.

## قاعدة البيانات والسياسة المالية

- ملفات الترحيل المعتمدة في المستودع: `supabase/migrations/0001–0023`. ملف `seed.sql` منفصل وليس ترحيلاً.
- اختبارات PostgreSQL موجودة في `supabase/test/`.
- سجل Supabase Production الذي تمت مراجعته يسجل الإصدارات `0001–0020` (أما `0021–0023` فموثقة في المصدر ولم تُثبت حياً بعد).
- الفهرس `uniq_booking_bank_transfer_ref` في Production فريد وصالح وجاهز، ويطبّع مرجع التحويل باستخدام `UPPER(TRIM(...))` ويستثني الحجوزات الملغاة والمرفوضة.
- تم التحقق من وجود كائنات مختارة من الترحيلات الأخيرة؛ ولا يزال تدقيق تعريفات الدوال وصلاحياتها ومشغلات الضمانة مطلوباً قبل اعتبار التحقق الحي شاملاً.

**السياسة المالية:** العمولة الافتراضية 10% وقابلة للتخصيص لكل وكالة، وتُحسب على مبلغ الكراء دون الضمانة. الضمانة منفصلة عن العمولة. التحويل البنكي ومراجعة الإيصالات والتسوية عمليات يدوية؛ إرسال الوصل لا يعني اعتماد الدفع تلقائياً.

> لا تُعد تشغيل ملفات Migration أو `seed.sql` على Production كجزء من النشر. افحص حالة قاعدة البيانات أولاً، واتبع دليل Supabase التشغيلي.

## الاختبارات والنشر

نجح GitHub Actions بعد دمج الإصلاحات الأخيرة، بما في ذلك البناء والاختبارات وتطبيق سلسلة الترحيلات واختبارات PostgreSQL في بيئة CI معزولة. هذا لا يثبت وحده إعداد خدمات Production أو تشغيلها.

- [آخر تشغيل CI بعد الدمج](https://github.com/oumali365/KARYA.V3/actions/runs/48511255953)
- [Commit الإصلاحات المدمجة](https://github.com/oumali365/KARYA.V3/commit/824c8879b175d4e4ba3e85fe72b786ec0c2f26cc)

**Vercel:** لم يُوثق بعد اكتمال ربط المستودع بمشروع Vercel أو نجاح نشر Production. ابدأ بربط GitHub وإنشاء Preview، ثم اضبط متغيرات البيئة واختبر التطبيق قبل تفعيل Production أو ربط نطاق مخصص.

## المراجع

- [فهرس المراجع الهندسية](docs/karya-technical-references/00_INDEX.md)
- [القواعد الهندسية الأساسية](docs/karya-technical-references/01_ENGINEERING_GOLDEN_RULES.md)
- [معمارية النظام وخارطة الطريق](docs/karya-technical-references/03_SYSTEM_ARCHITECTURE_AND_ROADMAP.md)
- [قاعدة البيانات والترحيلات](docs/karya-technical-references/05_DATABASE_AND_MIGRATIONS.md)
- [الأمن وثوابت النظام](docs/karya-technical-references/06_SECURITY_AND_INVARIANTS.md)
- [السياسة المالية](docs/karya-technical-references/07_FINANCIAL_POLICY.md)
- [مراحل البناء والجاهزية](docs/karya-technical-references/08_BUILD_PHASES_AND_READINESS.md)
- [التكاملات الخارجية](docs/karya-technical-references/14_THIRD_PARTY_INTEGRATIONS.md)
- [عمليات DevOps والاستجابة للحوادث](docs/karya-technical-references/15_DEVOPS_AND_INCIDENT_RESPONSE.md)
- [جمع الأدلة الهندسية والتحقق](docs/karya-technical-references/20_ENGINEERING_EVIDENCE_COLLECTION.md)
- [دليل تشغيل Supabase وربطه مع Vercel](supabase/README.md)
- [دليل تأسيس أول مسؤول منصة](docs/ADMIN_BOOTSTRAP_RUNBOOK.md)

تُعد المراجع الهندسية داخل `docs/karya-technical-references/` المصدر التفصيلي المعتمد؛ هذا الملف مدخل مختصر للمشروع والتشغيل.
