---
project: Karya
reference_id: "14"
document_status: approved_with_reconciliation_notes
version: 1.9
last_verified: 2026-12-13
source_of_truth: actual_code_and_verified_runtime_evidence
runtime_status: PARTIAL
---

# المرجع 14 — التكاملات الخارجية وواجهات الربط

> **الدور:** جرد التكاملات والاعتماديات، مع فصل التنفيذ المصدري عن اختبار CI والتحقق الحي. وجود إعداد أو مسار لا يثبت تشغيل الخدمة في Production.

**المراجع المالكة:** [03](./03_SYSTEM_ARCHITECTURE_AND_ROADMAP.md) للبنية، [05](./05_DATABASE_AND_MIGRATIONS.md) لقاعدة البيانات، [06](./06_SECURITY_AND_INVARIANTS.md) للأمن، [07](./07_FINANCIAL_POLICY.md) للمال، [10](./10_PHASE2_SEO_OPERATIONS_AND_CLOSURE.md) لـSEO، [15](./15_DEVOPS_AND_INCIDENT_RESPONSE.md) للتشغيل.

## خريطة التنقل

| القسم | المحتوى |
|---|---|
| [1. حالة التكاملات](#1-حالة-التكاملات) | المزودون وحالة التنفيذ |
| [2. Supabase](#2-supabase) | العملاء وقاعدة البيانات وStorage وRealtime |
| [3. Vercel وCI](#3-vercel-والتشغيل-والاختبارات) | الاستضافة وAPI وCron والاختبارات |
| [4. خدمات Google وSEO](#4-خدمات-google-وseo) | Gemini والخطوط والفهرسة |
| [5. التواصل والدفع والموقع](#5-التواصل-والدفع-والموقع) | WhatsApp والتحويل والموقع |
| [6. بقية الاعتماديات ومتغيرات البيئة](#6-بقية-الاعتماديات-ومتغيرات-البيئة) | البريد والتحليلات والحزم والأسرار |
| [7. الحدود والمخاطر المفتوحة](#7-الحدود-والمخاطر-المفتوحة) | الفجوات والإجراءات المطلوبة |

---

## 1. حالة التكاملات

| التكامل | حالة المصدر | ما هو موجود | حالة Production |
|---|---|---|---|
| Supabase DB / Auth | IMPLEMENTED | عملاء المتصفح والخادم وRPC والترحيلات | PARTIAL: سجل 20/20 وبعض الكائنات متحققة؛ التدقيق الشامل غير مكتمل |
| Supabase Storage | IMPLEMENTED | حاويات `payment-receipts` و`car-photos` و`agency-logos` في المصدر | UNVERIFIED: الحاويات والسياسات الحية |
| Supabase Realtime | IMPLEMENTED | بث أحداث تحديث الحجز | UNVERIFIED: التشغيل والصلاحيات الحية |
| Vercel / Serverless / Cron | SOURCE VERIFIED | إعدادات `vercel.json` ومسارات API وCron | UNVERIFIED: الربط والنشر والتفعيل |
| GitHub Actions | CI TESTED | بناء واختبارات التطبيق وقاعدة Supabase معزولة | Run 48511255953 ناجح؛ لا ينشر إلى Production |
| WhatsApp | IMPLEMENTED جزئياً | روابط `wa.me` ورسالة يدوية | لا Cloud API أو إرسال آلي مثبت |
| Google Fonts | IMPLEMENTED | تحميل الخطوط من Google CDN | يعتمد على اتصال المتصفح |
| SEO / Search Console | IMPLEMENTED جزئياً | robots وMetadata وCanonical | ملكية DNS وGSC والفهرسة UNVERIFIED |
| Google Gemini | MISSING | تصريح قدرة في `metadata.json` دون SDK أو استدعاء | PLANNED فقط |
| الدفع الإلكتروني | MISSING | تحويل بنكي يدوي وإدارة حسابات واستردادات | لا بوابة أو مطابقة مصرفية آلية مثبتة |
| Geolocation | IMPLEMENTED جزئياً | إحداثيات المتصفح وحساب مسافة محلي | لا مزود خرائط أو Geocoding خارجي |
| Email / Analytics / APM | MISSING خارجياً | مصادقة بريدية وسجلات داخلية | لا مزود إرسال أو تحليلات أو مراقبة خارجية مثبت |

**تصنيفات الحالة:** `SOURCE VERIFIED` للمصدر، `CI TESTED` لاختبار معزول، `TEST REPORTED` لتقرير منقول، `LIVE VERIFIED` لدليل Production محدد، `UNVERIFIED` لما لم يثبت حياً، و`PLANNED/MISSING` لما لم ينفذ. لا تعمم تحقق عنصر على بقية التكامل.

## 2. Supabase

### 2.1 العملاء وحدود الثقة

- عميل المتصفح في `src/lib/supabase.ts` يستخدم `VITE_SUPABASE_URL` و`VITE_SUPABASE_ANON_KEY`؛ غياب الإعداد لا يؤدي إلى بيانات وهمية.
- العميل الخادمي في `src/server/supabaseAdmin.ts` يستخدم `SUPABASE_URL` و`SUPABASE_SERVICE_ROLE_KEY`. مفتاح Service Role يتجاوز RLS ويظل خادمياً.
- `SUPABASE_ANON_KEY` في `.env.example` غير مستهلك وفق الجرد المصدري؛ المتغير المستخدم للمتصفح هو `VITE_SUPABASE_ANON_KEY`.

### 2.2 قاعدة البيانات وRealtime وStorage

- يحتوي المصدر على 23 Migration (`0001–0023`)، وملف `seed.sql` منفصل، و15 اختبار SQL مرقّماً (`01–14` مع تكرار `03_`) + `phase_receipt_atomic_contract.sql` في `supabase/test/`.
- Production: سجل الترحيلات 20/20 (`0001–0020`) متحقق؛ الكائنات المختارة من 0012–0020 متحققة من حيث الوجود؛ وفهرس `uniq_booking_bank_transfer_ref` فريد وصالح وجاهز. الترحيلات `0021–0023` وحاوية `agency-logos` غير مثبتة على Production بعد (`UNVERIFIED`).
- `payment-receipts` خاصة للوصولات، بينما `car-photos` و`agency-logos` عامة القراءة للصور والشعارات وفق المصدر (الرفع إلى `agency-logos` خادمي حصراً عبر `service_role`). وجود تعريفات SQL لا يثبت إعداد Storage الحي.
- يبث `trg_bookings_broadcast_event` تحديثات الحجز عبر `karya:booking-events`. Realtime ليس بديلاً عن التحقق من سياسات الوصول أو تحليلات المنتج.

### 2.3 Rate Limiting والفشل الآمن

- يستخدم الخادم HMAC-SHA-256 مع `RATE_LIMIT_SECRET` ثم RPC في Supabase.
- في Production، غياب العميل أو فشل RPC أو الاستجابة غير الصالحة يؤدي إلى Fail-Closed، عادةً 503؛ لا رجوع إلى مخزن الذاكرة المحلي.
- `rateLimitStore` محصور بالتطوير والاختبارات غير الإنتاجية.
- عنوان IP غير الموثوق أو `unknown` لا يعامل كعنوان موثوق. التفاصيل في [06](./06_SECURITY_AND_INVARIANTS.md).

## 3. Vercel والتشغيل والاختبارات

### 3.1 الاستضافة ومسارات API

- يضم المصدر 16 مسار API، ويقدم `server.ts` مسار Express مستقلاً.
- يحدد `vercel.json` الترويسات وإعادة كتابة SPA وجدولة `/api/cron/expire-bookings` كل عشر دقائق.
- فحص `CRON_SECRET` يتم عند الطلب؛ وجود الجدولة في Git لا يثبت تفعيلها في حساب Vercel.
- يجب التحقق من خطة Vercel الفعلية قبل اعتماد تردد Cron؛ المجدول الخارجي يحتاج مصادقة Bearer.

### 3.2 CI والاختبارات

- Workflow `.github/workflows/ci.yml` يشغل فحص TypeScript والبناء وVitest، ثم Supabase محلية معزولة لتطبيق الترحيلات واختبارات PostgreSQL.
- Run [48511255953](https://github.com/oumali365/KARYA.V3/actions/runs/48511255953) اجتاز `build-and-test` و`database-integration`، وطبق 0001–0020 على قاعدة نظيفة معزولة وشغل اختبارات PostgreSQL.
- هذا CI لا يتصل بقاعدة Production ولا ينشر التطبيق. لا تخلط تشغيله مع فحص Production المستقل.

### 3.3 متطلبات الأسرار

- `ADMIN_SESSION_SECRET` و`RATE_LIMIT_SECRET` يتطلبان قيماً صالحة بطول 32 محرفاً على الأقل وفق المرجع الأمني.
- `CRON_SECRET` يحمي مهمة Cron عبر Bearer.
- لا تضع أسرار الخادم في `VITE_*`؛ إعدادات Vercel الفعلية والنطاق والخطة ما تزال UNVERIFIED.

## 4. خدمات Google وSEO

### 4.1 Gemini

يعلن `metadata.json` قدرة Gemini، لكن لا توجد SDK أو استدعاءات Gemini/OCR في `package.json` أو `src/` أو `api/`، ولا `GEMINI_API_KEY` في القالب. التكامل MISSING برمجياً وPLANNED فقط؛ لا تعرضه كقدرة متاحة.

### 4.2 الخطوط وSEO وSearch Console

- يحمل `index.html` خطوط Cairo وIBM Plex Mono وPlus Jakarta Sans من Google Fonts.
- `public/robots.txt` يتيح فهرسة الصفحات العامة ويحجب API؛ توجد Metadata وCanonical وترويسات Robots وفق المصدر.
- `/sitemap.xml` غير منفذ وفق المصدر ويعيد 404 مع noindex.
- لا يوجد دليل ربط Google Search Console أو Analytics. التحقق من النطاق عبر DNS وإعداد GSC إجراء مالك معلق.

## 5. التواصل والدفع والموقع

### 5.1 WhatsApp

- الموجود روابط `wa.me` ورسائل حجز يفتحها المشرف ويرسلها يدوياً؛ لا Cloud API أو Webhooks أو OTP أو إرسال آلي مثبت.
- توجد تسمية قديمة `90%` في رسالة الإدارة، رغم أن القيمة الرقمية مصدرها `agency_payout_amount`. لا تمثل نسبة مالية ثابتة.
- قلل البيانات الشخصية في الروابط الخارجية؛ فتح الرابط لا يثبت الإرسال أو التسليم.

### 5.2 التحويل البنكي والمدفوعات

- يعتمد الأداء على التحويل البنكي اليدوي وحسابات `platform_banks`، مع اعتماد الوصولات والاستردادات يدوياً.
- بيانات البنوك في `seed.sql` تجريبية ولا تستخدم لاستقبال أموال حقيقية.
- واجهة `BookingModal.tsx` عبر `BankTransferCheckout.tsx` تجمع مرجع التحويل واسم المرسل ونوع القناة، وتمرر المعاملات الثمانية إلى `submit_payment_receipt`. Migration 0020 تفرض المرجع والاسم خادمياً في المصدر.
- Migration 0020 مسجلة في Production ضمن سجل 20/20، لكن مراجعة تعريف الدالة وصلاحياتها وسلوكها الحي لم تكتمل؛ لا تستنتج من السجل وحده تحقق الدفع.
- العمولة الافتراضية 10% قابلة للتخصيص لكل وكالة وتحسب على الكراء دون الضمانة. المرجع المالي [07](./07_FINANCIAL_POLICY.md).

### 5.3 الموقع والخرائط

يستخدم المتصفح `navigator.geolocation` وقائمة المدن ودالة Haversine. لا توجد SDK خرائط أو Geocoding أو PostGIS أو تتبع مركبات. ومع أن `get_nearby_cars` تقبل نصف قطر، فإن المطابقة الموثقة تعتمد المدينة نصياً؛ لا توصف كبحث جغرافي دقيق.

## 6. بقية الاعتماديات ومتغيرات البيئة

### 6.1 البريد والتحليلات والمراقبة

- لا توجد مكتبة إرسال بريد أو SMTP؛ البريد مستخدم لمصادقة المشرف عبر Supabase Auth.
- توجد أدوات داخلية مثل `/api/health` و`X-Correlation-Id` و`audit_logs` و`get_operational_metrics` وسجلات Cron.
- Health يثبت استجابة المسار فقط، ولا يثبت اتصال Supabase أو جاهزية كل الخدمات.
- لا تكامل مثبت مع GA4 أو PostHog أو Plausible أو Sentry أو Datadog أو Uptime خارجي.

### 6.2 متغيرات `.env.example`

يحتوي القالب على 12 إدخالاً وفق الجرد:

| الفئة | المتغيرات |
|---|---|
| عامة للمتصفح | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_SUPPORT_WHATSAPP`, `VITE_SITE_URL` |
| خادمية | `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `ADMIN_PIN`, `ADMIN_SESSION_SECRET`, `CRON_SECRET`, `RATE_LIMIT_SECRET`, `ALLOWED_ORIGINS` |
| غير مستهلك وفق المصدر | `SUPABASE_ANON_KEY` |

لا تضع أسرار الخادم في المتصفح. مفاتيح Gemini وWhatsApp Cloud API وSMTP وSentry غير موجودة حالياً.

### 6.3 حزم التطبيق الأساسية

تعتمد المنظومة على React 19 وVite وTypeScript وExpress وSupabase JS وTailwind و`qrcode` (لتوليد رمز QR محلياً دون اتصال خارجي) وVitest وTesting Library. راجع `package.json` للإصدارات؛ تثبيت حزمة لا يثبت تفعيل خدمة خارجية.

## 7. الحدود والمخاطر المفتوحة

1. **Production:** سجل migrations 20/20 متحقق، والكائنات المختارة والفهرس ضمن نطاق محدد؛ تعريفات الدوال وصلاحياتها ومشغلات الضمانة وStorage وRealtime ما تزال بحاجة إلى استكمال الفحص.
2. **Vercel وCron:** الربط والنشر والخطة والتفعيل الحي غير مثبتة.
3. **Rate Limiting:** يجب الحفاظ على Fail-Closed؛ لا رجوع إلى الذاكرة في Production.
4. **Gemini:** تصريح metadata لا يقابله تنفيذ.
5. **WhatsApp:** إرسال يدوي، مع بيانات شخصية وتسمية مالية قديمة تحتاج معالجة مصدرية.
6. **الدفع:** لا بوابة دفع أو مطابقة مصرفية فورية أو صرف آلي مثبت.
7. **SEO والتحليلات:** ملكية النطاق وGSC وأدوات التحليلات الخارجية غير مثبتة.
8. **الاستعادة والمراقبة:** النسخ الاحتياطي وPITR واختبارات الاستعادة والتنبيهات الخارجية غير مثبتة؛ راجع [15](./15_DEVOPS_AND_INCIDENT_RESPONSE.md).

**حالة المرجع:** `approved_with_reconciliation_notes` — `v1.9` (`2026-12-13`). يعكس التحديث أدلة المصدر (بما فيها `0021–0023` وحاوية `agency-logos` و`16` مسار API وحزمة `qrcode` المحلية) والتحقق الحي المحدود عند `0001–0020`؛ ولا يعلن اكتمال تكاملات Production.
