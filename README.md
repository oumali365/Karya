# Karya — منصة كراء السيارات بالمغرب

Karya منصة رقمية لربط العملاء بوكالات كراء السيارات في المغرب، مع إدارة الأسطول والحجوزات والمدفوعات اليدوية من خلال بوابات العميل والوكالة والإدارة.

> **حالة المشروع:** قاعدة بيانات `Supabase` المستهدفة مطبّقة حياً بالسلسلة المُجمَّعة **`0001–0008`** مع تفعيل `RLS` وحاويات التخزين الثلاث (`LIVE VERIFIED`) وعزل `supabase/seed.sql` المرجعي الآمن عن `supabase/seed.dev.sql`؛ وتبقى الجاهزية الشاملة للإطلاق الإنتاجي معلّقةً على استيفاء بوابات الإطلاق (تهيئة أول مسؤول منصة، البنوك الفاعلة، إعدادات النطاق وأسرار Vercel، واختبار E2E). للحصول على التفاصيل وسجل الأدلة المحدّث، راجع [الفهرس الهندسي المركزي](./docs/karya-technical-references/00_INDEX.md).

## التقنيات

- **Frontend:** React 19، TypeScript، Vite 8، Tailwind CSS 4.
- **Backend:** Express عبر `server.ts`، مع Vercel Serverless API routes داخل `api/`.
- **Database & Storage:** PostgreSQL وSupabase Auth/Storage/RPC.
- **Quality & Testing:** Vitest، TypeScript checks، GitHub Actions.

## هيكل المستودع

```text
├── api/                  # مسارات Vercel Serverless API (22 مساراً)
├── src/                  # واجهة المستخدم (React 19) ومنطق التطبيق (13 وحدة lib/ و22 مكوناً و10 وحدات خادم و32 ملف اختبار)
├── server.ts             # خادم Express المستقل لتطوير وبناء وتشغيل Node.js + جدولة صيانة بديلة
├── supabase/             # ترحيلات PostgreSQL المُجمَّعة (0001–0008)، seed.sql النظيف، seed.dev.sql للتطوير، وحزم اختبارات SQL (01–06 + التزامن)
├── docs/                 # المراجع الهندسية المركزية (00 إلى 14) وأدلة التشغيل
└── vercel.json           # إعدادات الترويسات، مسارات SPA، وجدولة Cron
```

## التشغيل المحلي

**المتطلبات:** Node.js 22.x وnpm.

```bash
git clone https://github.com/oumali365/Karya.git
cd Karya
npm install
npm run dev
```

### أوامر الفحص والبناء

| الأمر | الوظيفة |
|---|---|
| `npm test` | تشغيل اختبارات Vitest (`32` ملفاً) |
| `npm run lint` | فحص TypeScript عبر `tsc --noEmit` |
| `npm run build` | إنتاج ملفات الواجهة في `dist/` |
| `npm start` | تشغيل الخادم الإنتاجي عبر Node (`server.ts`) |
| `npm run preview` | معاينة بناء Vite محلياً |

## إعداد البيئة

انسخ ملف `.env.example` إلى ملف محلي (مثل `.env` أو ضبطه في بيئة الاستضافة)، واملأ القيم المعتمدة لمشروع Supabase. 

- **متطلبات أساسية:** تتطلب أسرار الخادم (`ADMIN_SESSION_SECRET` و`RATE_LIMIT_SECRET` و`VOUCHER_SIGNING_SECRET`) قيماً قوية ومستقلة بطول لا يقل عن 32 محرفاً في الإنتاج، بالإضافة إلى `CRON_SECRET`.
- **ضابط الأسرار:** لا توضع مفاتيح الخدمة أو أسرار الخادم في متغيرات تبدأ بـ `VITE_*` أو في المستودع أو المحادثات.

راجع المرجع التقني ([02](./docs/karya-technical-references/02_SYSTEM_ARCHITECTURE.md)) لجرد المتغيرات الكامل، والمرجع الأمني ([05](./docs/karya-technical-references/05_SECURITY_AND_INVARIANTS.md)) لضوابط الجلسات والأسرار.

## المراجع الهندسية وأدلة التشغيل

تُعد الوثائق الموجودة في مجلد `docs/karya-technical-references/` المصدر الموثق لجميع تفاصيل المنصة:

- **[الفهرس المركزي ومصادر الحقيقة](./docs/karya-technical-references/00_INDEX.md)**
- **[القواعد الهندسية الأساسية (SSOT)](./docs/karya-technical-references/01_ENGINEERING_GOLDEN_RULES.md)**
- **[معمارية النظام وبنية المستودع وخارطة الطريق](./docs/karya-technical-references/02_SYSTEM_ARCHITECTURE.md)**
- **[مرجع واجهات API](./docs/karya-technical-references/03_API_REFERENCE.md)**
- **[قاعدة البيانات والترحيلات](./docs/karya-technical-references/04_DATABASE_AND_MIGRATIONS.md)**
- **[الأمن وثوابت النظام](./docs/karya-technical-references/05_SECURITY_AND_INVARIANTS.md)**
- **[السياسة المالية والمحاسبية](./docs/karya-technical-references/06_FINANCIAL_POLICY.md)**
- **[مراحل البناء والجاهزية وبوابات الإطلاق](./docs/karya-technical-references/07_BUILD_PHASES_AND_READINESS.md)**
- **[الواجهة ونظام التصميم وتجربة المستخدم](./docs/karya-technical-references/08_FRONTEND_ARCHITECTURE.md)**
- **[SEO وربط النطاق وإغلاق المرحلة](./docs/karya-technical-references/09_SEO_AND_LAUNCH.md)**
- **[دليل تشغيل الإدارة والوكالات](./docs/karya-technical-references/10_ADMIN_AND_AGENCY_PLAYBOOK.md)**
- **[التكاملات الخارجية](./docs/karya-technical-references/11_THIRD_PARTY_INTEGRATIONS.md)**
- **[DevOps والاستجابة للحوادث](./docs/karya-technical-references/12_DEVOPS_AND_INCIDENT_RESPONSE.md)**
- **[الدليل التنفيذي للمشغل ومؤشرات الأداء](./docs/karya-technical-references/13_OPERATOR_PLAYBOOK.md)**
- **[منهجية الإثبات وسجل التحقق الهندسي](./docs/karya-technical-references/14_ENGINEERING_EVIDENCE_COLLECTION.md)**
- **[دليل تشغيل Supabase وربطه مع Vercel](./supabase/README.md)**
- **[دليل تهيئة أول مسؤول منصة](./docs/ADMIN_BOOTSTRAP_RUNBOOK.md)**
- **[دليل الشريك والتشغيل للوكالات](./docs/AGENCY_PARTNER_GUIDE.md)**
