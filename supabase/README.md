# دليل تشغيل Supabase وربطه مع Vercel — Karya

> **الملكية (SSOT التشغيلي):** هذا الدليل يوضح بنية مجلد `supabase/`، كيفية تنفيذ الترحيلات واختبارات `SQL` محلياً، إعدادات `Supabase` (التخزين والبث وRLS)، قائمة الفحص السابقة للنشر (`Read-Only Preflight`)، ربط `Vercel` ومتغيرات البيئة، وضوابط التشغيل الآمن. التفاصيل الهندسية الكاملة محفوظة في `docs/karya-technical-references/`.

---

## 1. المراجع الأساسية المرتبطة

- [معمارية النظام والبيئة](../docs/karya-technical-references/03_SYSTEM_ARCHITECTURE_AND_ROADMAP.md)
- [قاعدة البيانات والترحيلات](../docs/karya-technical-references/05_DATABASE_AND_MIGRATIONS.md)
- [الأمن وثوابت النظام](../docs/karya-technical-references/06_SECURITY_AND_INVARIANTS.md)
- [مراحل البناء والجاهزية](../docs/karya-technical-references/08_BUILD_PHASES_AND_READINESS.md)
- [SEO وCanonical](../docs/karya-technical-references/10_PHASE2_SEO_OPERATIONS_AND_CLOSURE.md)
- [التكاملات الخارجية](../docs/karya-technical-references/14_THIRD_PARTY_INTEGRATIONS.md)
- [DevOps والاستجابة للحوادث](../docs/karya-technical-references/15_DEVOPS_AND_INCIDENT_RESPONSE.md)
- [منهجية الإثبات وسجل التحقق الهندسي](../docs/karya-technical-references/20_ENGINEERING_EVIDENCE_COLLECTION.md)
- [دليل تهيئة أول مسؤول منصة](../docs/ADMIN_BOOTSTRAP_RUNBOOK.md)

---

## 2. بنية مجلد `supabase/`

```text
supabase/
├── migrations/         # سجل تغييرات PostgreSQL الأساسي المُجمَّع (8 ملفات: 0001–0008)
├── seed.sql            # بيانات مرجعية آمنة للإنتاج فقط (cities, platform_settings, car_catalog) دون أي بنوك وهمية
├── seed.dev.sql        # بيانات بنوك تجريبية للتطوير المحلي فقط (ممنوع تشغيله على الإنتاج)
└── test/               # ملفات اختبارات SQL المجمّعة (6 حزم: 01–06) + سكربت التزامن run_receipt_concurrency.sh
```

### تنفيذ الترحيلات واختبارات `SQL` محلياً (على بيئة معزولة)

للتأكد من سلامة المخطط واختبارات `SQL` محلياً باستخدام `PostgreSQL` معزولة و`psql`:

1. أنشئ قاعدة بيانات نظيفة محلياً.
2. طبّق الترحيلات الثمانية الأساسية بالترتيب المتسلسل من `0001` إلى `0008`:
   ```bash
   for f in supabase/migrations/*.sql; do psql "postgresql://..." -f "$f"; done
   ```
3. لتجربة الحسابات البنكية الوهمية محلياً فقط، يمكن تشغيل `supabase/seed.dev.sql` (ممنوع في الإنتاج).
4. شغّل اختبارات `SQL` في مجلد `supabase/test/` تباعاً لاجتياز قيود `RLS` ودورة الحياة والمال:
   ```bash
   for f in supabase/test/*.sql; do psql "postgresql://..." -f "$f"; done
   ```
5. لتشغيل اختبارات التزامن للإرسال الذري:
   ```bash
   bash supabase/test/run_receipt_concurrency.sh
   ```

> **تحذير صارم:** لا تشغّل `seed.dev.sql` أو اختبارات `test/` على قاعدة بيانات `Production` الحية. أما `seed.sql` فتقتصر على البيانات المرجعية الآمنة فقط (`cities`، `platform_settings`، `car_catalog`).

---

## 3. إعداد Supabase (التخزين والحاويات والبث)

### 3.1 حاويات `Storage` وحمايتها

| الحاوية (`Bucket`) | نوع الوصول | الضوابط الأمنية وسياسات RLS |
|---|---|---|
| `payment-receipts` | خاصة (`Private`) | الوصول حصري للروابط الموقعة المؤقتة الصادرة من الخادم؛ لا توجد قراءة عامة. |
| `car-photos` | عامة القراءة (`Public`) | مخصصة لعرض صور سيارات الأسطول المعتمدة. |
| `agency-logos` (`0022`) | عامة القراءة للشعارات | قيود الحماية: حصر الرفع والتعديل والحذف خادمياً عبر `service_role` ومسار مرتبط بهوية الوكالة، حظر صيغة `SVG` منعاً لـ `XSS`، وحد أقصى للحجم `2 MB` وصيغ `PNG/WebP/JPG`. |

### 3.2 قناة البث اللحظي (`Realtime`)

يستخدم النظام قناة `karya:booking-events` (`broadcast`, الحدث `booking_updated`) لبث تحديثات الحجز (عبر مشغل قاعدة البيانات `trg_bookings_broadcast_event`) دون تمرير بيانات شخصية (`PII`). تُدار القناة في الواجهة عبر موزع مرجعي موحد في `src/lib/useKaryaRealtimeSync.ts` (`config: { broadcast: { self: false, ack: false } }`) مع تنظيف تلقائي عند `CHANNEL_ERROR`/`TIMED_OUT` ومنع تداخل الطلبات، وتبقى Realtime إشعاراً بالتحديث لا مصدراً للحقيقة.

---

## 4. قائمة فحص القراءة فقط قبل أي ترقية إنتاجية (`Read-Only Preflight`)

قبل اعتماد أي تحديث على `Production` أو بعد تهيئة قاعدة جديدة بالترحيلات الثمانية المُجمَّعة (`0001–0008`)، يُشترط إجراء فحص **قراءة فقط** للتأكد من حالة البيئة الحية:
1. استعلام `supabase_migrations.schema_migrations` للتحقق من الإصدارات المسجلة.
2. التحقق من تعريفات الدوال الحية و`search_path` وامتيازات التنفيذ (`pg_proc` و`pg_namespace`).
3. فحص حالة تفعيل مشغلات سياسة الضمانة والكتالوج (`trg_enforce_car_deposit_policy` و`trg_enforce_agency_car_catalog_integrity`).
4. التحقق من تكوين حاويات `Storage` وفهرس منع تكرار التحويل `uniq_booking_bank_transfer_ref`.

---

## 5. إعداد Vercel وربط GitHub

المستودع: `oumali365/Karya` | الفرع الرئيسي: `main`.

1. افتح [Vercel New Project](https://vercel.com/new) واستورد المستودع.
2. اضبط الإعدادات التالية قبل أول نشر:
   - **Framework Preset:** Vite
   - **Root Directory:** `./`
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
   - **Install Command:** `npm ci`
   - **Node.js Version:** `22.x`

ملف `vercel.json` في جذر المستودع يضبط ترويسات حجب الفهرسة (`X-Robots-Tag: noindex, nofollow` لمسارات الإدارة والوكالات وAPI)، وإعادة توجيه مسارات SPA، وجدولة `Cron`.

> **توصية تشغيلية:** ابدأ بإنشاء `Preview` أولاً، ولا تفعّل الإنتاج أو تربط النطاق المخصص قبل نجاح الفحوص الأولية.

---

## 6. متغيرات البيئة (`.env.example`)

تُضبط من لوحة تحكم Vercel (Project → Settings → Environment Variables):

### أ. متغيرات الواجهة (مكشوفة للمتصفح — تبدأ بـ `VITE_*`)
- `VITE_SUPABASE_URL`: رابط مشروع Supabase.
- `VITE_SUPABASE_ANON_KEY`: مفتاح Supabase العام / Publishable Key الخاضع لسياسات RLS.
- `VITE_SUPPORT_WHATSAPP`: رقم دعم الواتساب الاختياري.
- `VITE_SITE_URL`: عنوان الموقع الأساسي للإنتاج (لـ Canonical SEO).

### ب. متغيرات الخادم (سرية حصراً — لا تُكشف للمتصفح)
- `SUPABASE_URL`: رابط Supabase للخادم.
- `SUPABASE_SERVICE_ROLE_KEY`: مفتاح الخادم السري الحساس الذي يتجاوز RLS.
- `ADMIN_PIN`: رمز PIN الإداري (اختياري عند الاقتصار على Supabase Auth).
- `ADMIN_SESSION_SECRET`: سر توقيع جلسات الإدارة والوكالات (32 محرفاً على الأقل).
- `RATE_LIMIT_SECRET`: سر مستقل لـ HMAC Rate Limiting (32 محرفاً على الأقل).
- `VOUCHER_SIGNING_SECRET`: سر مستقل لتوقيع رموز QR لبطاقات الحجز وعزلها عن سر الجلسات (32 محرفاً على الأقل).
- `CRON_SECRET`: مصادقة استدعاء نقطة Cron.
- `ALLOWED_ORIGINS` و`SITE_URL`: النطاقات المسموح لها بالربط والطلبات عبر `CSRF/Origin`.
- *(اختيارياً للتشغيل: `DISABLE_INTERNAL_CRON=true` لتعطيل مجدول `server.ts`، و`VITE_VERCEL_ENV`/`APP_URL` التلقائيين في منصات الاستضافة.)*

*(ملاحظة: مفتاح `SUPABASE_ANON_KEY` في القالب غير مستهلك برمجياً والاعتماد على `VITE_SUPABASE_ANON_KEY`.)*

يمكن توليد الأسرار القوية محلياً عبر:
```bash
openssl rand -hex 32
```

---

## 7. نقاط API وجدولة `Cron`

- مسارات الخادم في `api/` تشمل الفحص الصحي والجاهزية غير الحساسة (`/api/health` و`/api/health?check=db`)، إدارة الوصولات والإرسال الذري، إنشاء وتتبع الحجز خادمياً، بطاقة الحجز الموثّقة (`/api/bookings/voucher`)، وأدوات الإدارة والوكالات.
- مسار الجدولة في `vercel.json`:
  ```text
  Path: /api/cron/expire-bookings
  Schedule: */10 * * * *
  ```
- **الجدولة البديلة في الخادم المستقل (`server.ts`):** عند التشغيل خارج Vercel (`VERCEL !== '1'` وما لم يُضبط `DISABLE_INTERNAL_CRON=true`)، يفعّل `server.ts` مجدولاً خفيفاً عبر `startInternalMaintenanceScheduler()` كل `10` دقائق مع قفل منع التداخل و`.unref()` لتشغيل `expire_stale_pending_bookings` و`auto_complete_returned_bookings`.

---

## 7.1 عقود مراجعة الترحيلات المثبتة وتجميعها (المرحلة 4)

تم تجميع سلسلة الترحيلات التاريخية (`0001–0026`) في **8 ملفات أساسية متسلسلة (`0001–0008`)** دون تغيير السلوك التشغيلي أو الثوابت الأمنية، مع الحفاظ الكامل على عقود المراجعة التاريخية التالية:

1. **`0020_enforce_payment_transfer_data.sql` -> (`0004` + `0008`):** تغليفها بـ `BEGIN;`/`COMMIT;`، ضبط `SET search_path = pg_catalog, public`، وإزالة منح `anon` الواسع بعد نقل إرسال الوصل للخادم.
2. **`0021_atomic_payment_receipt_submission.sql` -> (`0001` + `0004` + `0008`):** إسقاط التوقيع المهجور `public.submit_payment_receipt` نهائياً مع الاعتماد الحصري على `submit_payment_receipt_atomic`.
3. **`0024_handover_protocol_support.sql` -> (`0004` + `0005`):** إضافة `BEGIN;`/`COMMIT;`، تصحيح الخطأ `a.is_verified` ليصبح `(a.verification_status = 'verified')`، وضبط `SET search_path = pg_catalog, public`.
4. **`0023` + `0024` + `0025` (`get_booking_voucher_for_customer_v1` -> `0004`):** استعادة شرط الحماية المسبق المفقود في `0024` و`0025`:
   `IF v_clean_hash = '' AND LENGTH(v_clean_phone) < 8 THEN RAISE EXCEPTION ... END IF;`.
5. **إغلاق صلاحيات `anon` المباشرة لدوال العملاء المنقولة للخادم (`0026` -> `0008`):** سحب `EXECUTE` من `PUBLIC, anon, authenticated` وحصره في `service_role` لكل من:
   - `public.create_booking(UUID, TEXT, TEXT, TEXT, INTEGER, TIMESTAMPTZ, UUID, TEXT, TEXT, TEXT, DATE, TEXT, TEXT)`
   - `public.cancel_pending_booking(UUID, TEXT)`
   - `public.get_customer_booking_by_phone(TEXT, TEXT)`
   - `public.get_customer_bookings_by_token(TEXT)`
   - `public.request_full_refund(UUID, TEXT, TEXT, TEXT, TEXT, TEXT)`
   - `public.submit_booking_review(UUID, TEXT, TEXT, INTEGER, TEXT)`
   - `public.submit_booking_complaint(UUID, TEXT, TEXT, TEXT, TEXT, TEXT)`
   *(مع الإبقاء على `get_platform_settings()` و`get_nearby_cars(...)` فقط متاحةً للقراءة العامة وفق المسموح).*

---

## 8. فحوص ما بعد النشر (بدون أثر كتابي)

بعد النشر، نفّذ الفحوص التالية للتأكد من سلامة الاستجابة:
1. فتح الصفحة الرئيسية `/` والتأكد من تحميل الواجهة.
2. التحقق من استجابة `GET /api/health` و`GET /api/health?check=db` (الرمز 200، واكتمال مؤشرات `readiness` غير الحساسة).
3. فحص ترويسات `X-Robots-Tag` لمسارات `/admin-portal` و`/agency` و`/api/`.
4. مراجعة سجلات وظائف Vercel Serverless Functions بحثاً عن أخطاء في الاتصال أو الإعدادات.

---

## 9. سجل التحديث

| الإصدار | التاريخ | التغيير |
|---|---|---|
| `v2.8` | `2026-12-16` | تجميع السلسلة (`0001–0026`) إلى **8 ملفات ترحيل أساسية (`0001–0008`)** مع الحفاظ على جميع الجداول والدوال والامتيازات وعقود `§7.1`. |
| `v2.7` | `2026-12-15` | مواءمة السلسلة إلى `0001–0026`، فصل `seed.sql` عن `seed.dev.sql`، إضافة `VOUCHER_SIGNING_SECRET` و`/api/health?check=db` والمجدول الداخلي في `server.ts` وتوثيق عقود `§7.1`. |
| `v2.6` | `2026-12-13` | إعادة هيكلة الدليل ليغطي بنية `supabase/`، خطوات تشغيل الترحيلات واختبارات `SQL` محلياً، تفاصيل حاويات `Storage` (`payment-receipts`، `car-photos`، `agency-logos`)، قائمة الفحص السابقة للنشر (`Preflight`)، ومتغيرات البيئة (`ALLOWED_ORIGINS`) وتصحيح وصف ترويسات `vercel.json` إلى `X-Robots-Tag`. |
| `v2.5` | `2026-12-13` | مزامنة نطاق المصدر إلى `0001–0023` وحاوية `agency-logos` ومسار بطاقة الحجز. |

**القاعدة النهائية:** افصل بين نجاح `CI` والتحقق الحي. لا تعِد تشغيل `migrations` أو `seed.sql` على `Production`، ولا تعتبر نجاح النشر الأول دليلاً على اكتمال التحقق الشامل دون تطبيق قائمة فحص القراءة فقط.
