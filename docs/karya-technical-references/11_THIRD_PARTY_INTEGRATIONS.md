---
project: Karya
reference_id: "11"
document_status: approved_with_reconciliation_notes
version: 3.2
last_verified: 2026-12-17
source_of_truth: actual_code_and_verified_runtime_evidence
runtime_status: PARTIAL
---

# المرجع 11 — التكاملات الخارجية وواجهات الربط

> **الملكية (SSOT):** جرد المزودين والخدمات السحابية الخارجية المعتمدة، مفاتيح الربط وضوابط الأمان، والفصل الصارم بين الخدمات المفعلة والقدرات المفقودة أو المخططة مستقبلاً (`MISSING` / `PLANNED`).
>
> **الحدود:** المرجع [01](./01_ENGINEERING_GOLDEN_RULES.md) حاكم. تُدار متغيرات البيئة في [02](./02_SYSTEM_ARCHITECTURE.md)، والترحيلات في [04](./04_DATABASE_AND_MIGRATIONS.md)، والأمن في [05](./05_SECURITY_AND_INVARIANTS.md)، و`SEO` في [09](./09_SEO_AND_LAUNCH.md)، و`CI/Cron` في [12](./12_DEVOPS_AND_INCIDENT_RESPONSE.md)، وسجل الأدلة في [14](./14_ENGINEERING_EVIDENCE_COLLECTION.md).

---

## 1. مصفوفة التكاملات الخارجية ومستويات الجاهزية

| المزود / الخدمة | الوظيفة في النظام | مفاتيح الربط المستهلكة | الحالة في المصدر | الحالة على الإنتاج |
|---|---|---|:---:|:---:|
| **Supabase Database** | قاعدة البيانات العلائقية وتنفيذ دوال RPC والمعاملات | `VITE_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | `SOURCE VERIFIED` | `LIVE VERIFIED` (تطبيق 0001–0008) |
| **Supabase Storage** | تخزين وصولات الدفع وصور السيارات وشعارات الوكالات | `SUPABASE_SERVICE_ROLE_KEY` (روابط موقّعة) | `SOURCE VERIFIED` | `LIVE VERIFIED` (الحاويات الثلاث جاهزة) |
| **Supabase Realtime** | بث أحداث تحديث الحجوزات عبر `karya:booking-events` | `VITE_SUPABASE_ANON_KEY` | `SOURCE VERIFIED` | `SOURCE VERIFIED` |
| **Vercel Hosting** | استضافة واجهة Vite وتشغيل وظائف Serverless | مدير أسرار Vercel | `SOURCE VERIFIED` | `UNVERIFIED` / `PENDING OWNER ACTION` |
| **GitHub Actions** | خط التكامل المستمر وفحص الاختبارات في بيئة معزولة | أسرار مستودع GitHub | `CI TESTED` | فحص معزول (لا يثبت الإنتاج) |
| **WhatsApp (`wa.me`)** | روابط تواصل سريعة مع الدعم والوكالات بدون أتمتة | `VITE_SUPPORT_WHATSAPP` | `IMPLEMENTED` جزئياً | روابط يدوية فقط (لا يوجد Cloud API) |
| **Google Fonts** | تحميل الخطوط العربية والإنجليزية من CDN خارجي | اتصال المتصفح العام | `IMPLEMENTED` | يعمل عبر متصفح العميل |
| **Google Search Console** | إثبات ملكية النطاق ومتابعة أداء محركات البحث | سجل DNS TXT خارجي | `IMPLEMENTED` جزئياً | `UNVERIFIED` حياً |
| **Google Gemini** | مصرح بالقدرة في `metadata.json` دون استدعاء بالكود | لا يوجد | `MISSING` | `PLANNED` مستقبلاً فقط |
| **بوابات الدفع الإلكتروني** | معالجة البطاقات البنكية اللحظية | لا يوجد (الاعتماد على التحويل اليدوي) | `MISSING` | `PLANNED` مستقبلاً فقط |
| **خرائط Google Maps** | البحث الجغرافي وتحديد المواقع | لا يوجد (حساب مسافات محلي بالمتصفح) | `IMPLEMENTED` جزئياً | لا توجد حزمة خرائط مدفوعة |
| **خدمات البريد / Sentry / GA4** | الإشعارات البريدية وتتبع الأخطاء والتحليلات | مصادقة البريد عبر Supabase Auth فقط | `MISSING` خارجياً | لا توجد حسابات خارجية مربوطة |

---

## 2. ضوابط الأمان وحوكمة المزودين

| المزود / المكوّن | ضابط الأمان والتشغيل المعتمد | المرجع المالك للتفاصيل |
|---|---|---|
| **Supabase (Auth, RPC, Storage)** | قصر `VITE_SUPABASE_ANON_KEY` على الكتالوج العام و`Realtime`؛ عزل `SUPABASE_SERVICE_ROLE_KEY` خادمياً؛ وحماية حاويات التخزين والروابط الموقعة ومنع `SVG`. | [04](./04_DATABASE_AND_MIGRATIONS.md) و[05](./05_SECURITY_AND_INVARIANTS.md) |
| **Vercel & Cron** | عزل متغيرات التطوير عن الإنتاج، وحماية `/api/cron/expire-bookings` بمصادقة `CRON_SECRET` بتوقيت ثابت مع مجدول بديل خفيف في `server.ts`. | [05](./05_SECURITY_AND_INVARIANTS.md) و[12](./12_DEVOPS_AND_INCIDENT_RESPONSE.md) |
| **توليد QR محلياً (`qrcode`)** | توليد رموز الاستجابة السريعة داخل التطبيق بالكامل دون استدعاء أي خدمة خارجية، حفاظاً على الخصوصية وسرعة الاستجابة. | [08](./08_FRONTEND_ARCHITECTURE.md) |

---

## المراجع المرتبطة

- [01 — القواعد الهندسية الأساسية](./01_ENGINEERING_GOLDEN_RULES.md)
- [02 — المعمارية وبنية النظام](./02_SYSTEM_ARCHITECTURE.md)
- [04 — قاعدة البيانات والترحيلات](./04_DATABASE_AND_MIGRATIONS.md)
- [05 — الأمن وثوابت النظام](./05_SECURITY_AND_INVARIANTS.md)
- [09 — SEO وربط النطاق](./09_SEO_AND_LAUNCH.md)
- [12 — DevOps والعمليات التشغيلية](./12_DEVOPS_AND_INCIDENT_RESPONSE.md)
- [14 — جمع الأدلة والتحقق الهندسي](./14_ENGINEERING_EVIDENCE_COLLECTION.md)

---

## سجل التغييرات

| الإصدار | التاريخ | التغيير |
|---|---|---|
| `3.2` | `2026-12-17` | إزالة تكرار مواصفات `Storage` و`Cron` المملوكة لـ `04` و`05` وتنظيم القسم `2` في جدول أمان مزودين مختصر. |
| `3.1` | `2026-12-16` | إعادة هيكلة مصفوفة التكاملات وضوابط الأمان السحابي، وتوضيح استقلالية توليد رموز QR محلياً. |
| `3.0` | `2026-12-16` | إعادة ترقيم المرجع ومواءمة الروابط المرجعية. |
