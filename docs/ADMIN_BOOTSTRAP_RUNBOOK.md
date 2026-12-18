# الدليل التشغيلي لتأسيس أول مسؤول منصة (Admin Bootstrap Runbook)

> **الغرض:** توثيق الإجراء الآمن والمعتمد لإنشاء أول حساب مسؤول منصة (**Platform Admin**) وربطه بقاعدة البيانات والتحقق من صلاحياته وتسجيل الدخول والخروج في **Karya V3**، دون تخزين أي بيانات اعتماد أو أسرار في المستودع أو ملفات الترحيل.

---

## 1. مسار الهوية الإدارية المعتمد والمخطط الحقيقي في قاعدة البيانات

### أ. المسار المعتمد للهوية الإدارية الفردية
- **الهوية الفردية المعتمدة:** **Supabase Auth (`auth.users`)** مربوطةً بجدول **`public.platform_admins`** عبر العمودين **`user_id`** و**`email`**.
- **مسار الطوارئ / التشغيل المشترك (اختياري):** التحقق عبر **`ADMIN_PIN`** (متغير بيئة خادمي فقط على Vercel / Node.js) أو دالة `verify_admin_pin(p_pin)` المعتمدة على عمود `pin_hash` الاختياري في `platform_admins` والمحصورة في `service_role`.
- **حماية الخادم:** تتحقق نقطة النهاية `GET /api/admin/session` وطبقة `resolveAdminContext` في `src/server/adminHandlers.ts` من:
  1. رمز الجلسة الموقّع بـ `HMAC-SHA256` (`karya_admin_session` أو Bearer الموقّع) مع التحقق من عدم إبطاله.
  2. أو رمز **Supabase JWT** عبر `supabase.auth.getUser(token)` ثم مطابقة **كلا** الحقلين `user_id` و`email` (تطابق تام بحالة أحرف صغيرة) في جدول `public.platform_admins` عبر عميل `service_role`.

### ب. المخطط الحقيقي لجدول `public.platform_admins`
وفق الترحيل المعتمد `supabase/migrations/0001_extensions_and_core_tables.sql`، يتكون الجدول حصراً من الأعمدة التالية (**لا يوجد عمود `role` في هذا الجدول**):

| العمود | النوع والقيود | الملاحظة |
|---|---|---|
| `user_id` | `UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE` | المعرف الفريد المطابق لـ `auth.users.id` |
| `email` | `TEXT UNIQUE NOT NULL` | البريد الإلكتروني للمسؤول (يفضل إدخاله بأحرف صغيرة `LOWER`) |
| `full_name` | `TEXT NOT NULL` | الاسم الكامل للمسؤول |
| `pin_hash` | `TEXT` (اختياري `NULL`) | تجزئة `bcrypt` عند تفعيل PIN خاص في قاعدة البيانات؛ محجوب عن المتصفح |
| `created_at` | `TIMESTAMPTZ NOT NULL DEFAULT NOW()` | تاريخ الإضافة |

### ج. لماذا حُذفت Migration `0012` التاريخية (`0012_admin_bootstrap_and_verification.sql`) ولا يُسمح باستعادتها؟
1. كانت تقوم بإدراج مباشر خام داخل `auth.users` متجاوزةً محرك GoTrue في Supabase، مما يترك `auth.identities` وأعمدة الجلسة ناقصة ويُساوي كلمة المرور بـ PIN.
2. كانت تمنح `EXECUTE` لدالة `audit_admin_readiness()` لدور `authenticated` دون فحص إداري، ما يكشف عدد المسؤولين وبريد مسؤول (`sample_email`) لأي مستخدم عادي ويكسر اختبارات الصلاحيات في `supabase/test/03_test_security_rls_and_permissions.sql`.
3. كانت تضبط `search_path` بشكل غير مطابق لقواعد التحصين، وتحاول إضافة جداول غير موجودة (`cars`, `agency_payouts`) وبيانات حساسة (`bookings`) إلى `supabase_realtime`.

---

## 2. ضوابط الأمان الصارمة قبل البدء

- **ممنوع** وضع أي بريد حقيقي أو كلمة مرور أو `ADMIN_PIN` أو مفتاح `service_role` في `supabase/seed.sql` أو في الكود المصدري أو التوثيق.
- **ممنوع** إنشاء أي نقطة API عامة للتهيئة (`/api/admin/bootstrap` مثلاً) أو دالة SQL قابلة للاستدعاء من `anon` أو `authenticated`.
- **استحالة الترقية الذاتية:** وفق الترحيلين `0003` و`0008`:
  - لا يملك دور `anon` أي صلاحية على `public.platform_admins`.
  - يملك دور `authenticated` صلاحية `SELECT` مقيدة بأعمدة `(user_id, email, full_name, created_at)` فقط (دون `pin_hash`) وبسياسة RLS `admins_self_read` التي تسمح بقراءة سجل المسؤول نفسه فقط.
  - لا توجد أي صلاحية `INSERT` أو `UPDATE` أو `DELETE` لدور `anon` أو `authenticated` على `public.platform_admins`.

---

## 3. خطوات تأسيس أول مسؤول منصة (Bootstrap Procedure)

### الخطوة 1: إنشاء المستخدم في Supabase Auth (عبر لوحة التحكم)
1. افتح مشروع المنصة في **Supabase Dashboard**.
2. انتقل إلى **Authentication → Users**.
3. اضغط **Add user → Create new user**.
4. أدخل البريد الإلكتروني المؤسسي للمسؤول وكلمة مرور قوية وفريدة (من مدير كلمات مرور، ولا تعد استخدامها في أي مكان آخر).
5. فعّل خيار **Auto Confirm User** ثم احفظ المستخدم.
6. انسخ قيمة **User UID** (`UUID`) الظاهرة بجانب الحساب الجديد أو احتفظ بالبريد الإلكتروني المُسجّل.

> **ملاحظة:** استخدام **Dashboard / GoTrue Admin UI** يضمن إنشاء السجلات الصحيحة داخل `auth.users` و`auth.identities` بشكل متوافق تماماً مع Supabase Auth.

### الخطوة 2: ربط الحساب في `public.platform_admins` (عبر SQL Editor بصلاحية المالك)
1. في **Supabase Dashboard**، انتقل إلى **SQL Editor**.
2. نفّذ الاستعلام التالي بعد استبدال القيم البديلة (`<...>`) ببيانات المسؤول الذي أنشأته في الخطوة 1 (**استخدم البريد بأحرف صغيرة دائماً**):

```sql
-- ربط حساب المسؤول الأول الموجود مسبقاً في Supabase Auth
-- استبدل القيم بين <...> بالقيم الفعلية في الجلسة التشغيلية فقط ولا تحفظها في المستودع.
INSERT INTO public.platform_admins (
    user_id,
    email,
    full_name,
    pin_hash
)
SELECT
    u.id,
    LOWER(TRIM(u.email)),
    '<ADMIN_FULL_NAME>',
    NULL -- أو extensions.crypt('<STRONG_OPTIONAL_DB_PIN>', extensions.gen_salt('bf')) عند الحاجة
FROM auth.users u
WHERE u.id = '<ADMIN_AUTH_USER_UUID>'::uuid
  AND LOWER(TRIM(u.email)) = LOWER(TRIM('<ADMIN_EMAIL>'))
ON CONFLICT (user_id) DO UPDATE
SET
    email = EXCLUDED.email,
    full_name = EXCLUDED.full_name;
```

> **ملاحظة حول `pin_hash`:** يُنصح بتركه `NULL` عند الاعتماد على متغير الخادم `ADMIN_PIN` أو الدخول الفردي عبر Supabase Auth. وإذا رغبت باستخدام `verify_admin_pin` من قاعدة البيانات دون `ADMIN_PIN`، شغّل العبارة مباشرة داخل SQL Editor دون كتابة PIN حقيقي في أي ملف محفوظ.

### الخطوة 3: التحقق من الربط والصلاحيات (SQL Verification)
في **SQL Editor**، شغّل الاستعلامات التالية للتحقق من سلامة الربط:

```sql
-- 1. التأكد من وجود الصف ومطابقته مع auth.users (دون كشف pin_hash)
SELECT
    pa.user_id,
    pa.email,
    pa.full_name,
    (pa.pin_hash IS NOT NULL) AS has_db_pin,
    pa.created_at,
    u.email_confirmed_at IS NOT NULL AS auth_confirmed
FROM public.platform_admins pa
JOIN auth.users u ON u.id = pa.user_id
WHERE LOWER(pa.email) = LOWER('<ADMIN_EMAIL>');

-- 2. التأكد من أن المستخدم العادي لا يملك INSERT/UPDATE/DELETE ولا يقرأ pin_hash
SELECT
    grantee,
    privilege_type
FROM information_schema.table_privileges
WHERE table_schema = 'public'
  AND table_name = 'platform_admins'
  AND grantee IN ('PUBLIC', 'anon', 'authenticated');
-- 3. التحقق عبر نقطة الصحة غير الحساسة (بدون كشف بريد أو أعداد)
-- GET /api/health?check=db -> يتحقق من databaseReachable=true و platformSettingsPresent=true و hasPlatformAdmin=true و hasActivePlatformBanks=true
```

---

## 4. التحقق من متطلبات الخادم والبيئة (Vercel / Node.js)

تأكد في إعدادات الخادم (مثل متغيرات بيئة Vercel الإنتاجية — وليس في ملفات الكود) من ضبط المتغيرات التالية:

| المتغير | الضابط والغرض في مسار الإدارة |
|---|---|
| `SUPABASE_URL` و`SUPABASE_SERVICE_ROLE_KEY` | إلزاميان لتحقق الخادم من JWT المسؤول عبر `getUser()` وقراءة `platform_admins` وتشغيل لوحة الإدارة. |
| `VITE_SUPABASE_URL` و`VITE_SUPABASE_ANON_KEY` | إلزاميان لتسجيل الدخول في المتصفح عبر Supabase Auth. |
| `ADMIN_SESSION_SECRET` و`RATE_LIMIT_SECRET` | سرّان عشوائيان مستقلان بطول **32 محرفاً على الأقل** لكل منهما (إلزاميان في الإنتاج). |
| `VOUCHER_SIGNING_SECRET` | سر مستقل بطول **32 محرفاً على الأقل** لتوقيع رموز QR لبطاقات الحجز وعزلها عن سر جلسات الإدارة. |
| `CRON_SECRET` | سر لمصادقة نقطة `/api/cron/expire-bookings` (`16` محرفاً على الأقل في فحص الجاهزية). |
| `ADMIN_PIN` | *(اختياري عند الاقتصار على Supabase Auth، أو مطلوب كمسار دخول سريع بالرمز السري لا يقل عن 4 محارف)*. |

- **حالة سلسلة الترحيلات عند ربط قاعدة بيانات Supabase جديدة:** السلسلة المصدرية المُجمَّعة في `supabase/migrations/` تغطي `0001–0008` (مدمج فيها `admin_sessions` وإغلاق الصلاحيات وتصحيحات `0020–0026` السابقة) متبوعة بالبذور المرجعية الآمنة `supabase/seed.sql` (دون `seed.dev.sql` الوهمية في الإنتاج). على أي قاعدة قائمة، افحص `supabase_migrations.schema_migrations` قراءةً فقط أولاً، وعلى القاعدة الجديدة شغّل `0001–0008` بالترتيب ثم `seed.sql`.

---

## 5. إجراء تسجيل الدخول والتحقق من تسجيل الخروج

### أ. تسجيل الدخول عبر Supabase Auth
1. افتح التطبيق وانتقل إلى `/admin-portal` (أو انقر ثلاث مرات على رمز الحقوق في التذييل).
2. اختر: **«أو التحقق عبر حساب المسؤول (Supabase)»**.
3. أدخل البريد الإلكتروني وكلمة المرور الخاصين بحساب المسؤول المُنشأ في الخطوة 1.
4. يتحقق المتصفح عبر `supabase.auth.signInWithPassword` ثم يستدعي `GET /api/admin/session` مع ترويسة `Authorization: Bearer <access_token>`.
5. يطابق الخادم (`src/server/adminHandlers.ts`) الـ `user_id` و`email` مع `public.platform_admins`:
   - إذا كان الحساب غير مدرج في `platform_admins`، ينفّذ التطبيق `supabase.auth.signOut()` فوراً ويعرض رسالة رفض الصلاحية.
   - إذا كان مدرجاً، تُفتح `AdminConsole` وتُحمّل البيانات عبر `GET /api/admin/dashboard`.

### ب. تسجيل الخروج وإبطال الجلسة
1. من داخل `AdminConsole`، اضغط زر **«قفل الإدارة»**.
2. ينفّذ التطبيق بالترتيب:
   - مسح رمز الذاكرة `inMemoryAdminToken`.
   - إرسال `POST /api/admin/logout` مع ترويسة الحماية `X-Requested-With: XMLHttpRequest` (ومع `Authorization: Bearer` عند استخدام مسار PIN) لإبطال الرمز خادمياً ومسح الكعكة `karya_admin_session` (`Max-Age=0`).
   - تنفيذ `supabase.auth.signOut()` لإنهاء جلسة Supabase Auth في المتصفح والخادم.
   - تحديث حالة التطبيق (`isAdmin = false`) وإعادة التوجيه خارج `/admin-portal`.
3. بعد الخروج، أعد تحميل `/admin-portal` وتأكد من رفض الوصول وطلب المصادقة من جديد.
