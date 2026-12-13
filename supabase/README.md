# دليل تشغيل Supabase وربطه مع Vercel — Karya

هذا الدليل يوضح كيفية تجهيز اتصال Karya بـ Supabase ثم ربط المستودع بـ Vercel والتحقق من النشر. التفاصيل الهندسية الكاملة وسياسات الأمن والبيانات تبقى في مراجع `docs/karya-technical-references/`.

> **الحالة الحالية — 2026-12-13:** مستودع Karya يحتوي على 23 migration (`0001–0023`). سجل Supabase Production الذي فُحص يسجل الإصدارات `0001–0020`، كما تأكد وجود مجموعة الكائنات المختارة من `0012–0020`، وصحة فهرس `uniq_booking_bank_transfer_ref` وتفعيله. الترحيلات `0021–0023` وحاوية `agency-logos` موجودة في المصدر ولم تُثبت على Production بعد. هذا لا يثبت بعد تطابق جميع تعريفات الدوال وصلاحياتها أو حالة مشغلات الضمانة. ربط Vercel ونشر التطبيق لم يُتحقق منهما بعد.

## 1. المراجع الأساسية

- [معمارية النظام](../docs/karya-technical-references/03_SYSTEM_ARCHITECTURE_AND_ROADMAP.md)
- [قاعدة البيانات والترحيلات](../docs/karya-technical-references/05_DATABASE_AND_MIGRATIONS.md)
- [الأمن وثوابت النظام](../docs/karya-technical-references/06_SECURITY_AND_INVARIANTS.md)
- [مراحل البناء والجاهزية](../docs/karya-technical-references/08_BUILD_PHASES_AND_READINESS.md)
- [SEO وCanonical](../docs/karya-technical-references/10_PHASE2_SEO_OPERATIONS_AND_CLOSURE.md)
- [التكاملات الخارجية](../docs/karya-technical-references/14_THIRD_PARTY_INTEGRATIONS.md)
- [DevOps والاستجابة للحوادث](../docs/karya-technical-references/15_DEVOPS_AND_INCIDENT_RESPONSE.md)
- [جمع الأدلة الهندسية](../docs/karya-technical-references/20_ENGINEERING_EVIDENCE_COLLECTION.md)

## 2. فحوص المصدر قبل الربط

المتطلبات المعتمدة في المشروع: Node.js 22.x وnpm.

```bash
npm ci
npm run lint
npm test
npm run build
```

- `npm run lint` ينفذ `tsc --noEmit`.
- `npm test` ينفذ `vitest run`.
- `npm run build` ينفذ `vite build` ويخرج ملفات الواجهة إلى `dist/`.

نجح GitHub Actions بعد دمج الإصلاحات الأخيرة في فحوص البناء والاختبارات، وفي تشغيل سلسلة migrations كاملة على PostgreSQL معزولة واختبارات PostgreSQL. سجل التشغيل: [CI Run 48511255953](https://github.com/oumali365/KARYA.V3/actions/runs/48511255953). هذا دليل CI وليس دليلاً على تشغيل التطبيق في Vercel أو على صحة كل إعداد حي.

## 3. حالة قاعدة بيانات Supabase Production

### الترحيلات

- المصدر: `supabase/migrations/0001–0023`.
- `supabase/seed.sql` ملف بيانات تأسيس منفصل، وليس migration.
- سجل Production يعرض الإصدارات `0001–0020` (أما `0021–0023` فهي ترحيلات أمامية جديدة في المصدر ولم تُثبت حياً بعد).
- تم التحقق من وجود الكائنات المختارة من `0012–0020`.
- فهرس `uniq_booking_bank_transfer_ref` في Production فريد وصالح وجاهز؛ ويستخدم `platform_bank_id` مع `UPPER(TRIM(transfer_reference))`، ويستثني الحجوزات ذات الحالة `cancelled` أو `rejected`.

**قاعدة تشغيل إلزامية:** لا تعِد تشغيل أي migration على Production، ولا تستخدم `supabase db reset` أو `seed.sql` أو ملفات `supabase/test/` على قاعدة البيانات الحية. لا تنفذ SQL يغيّر البيانات أثناء إعداد Vercel. أي ترحيل مستقبلي يحتاج مقارنة للسجل والمخطط وخطة تغيير مستقلة.

### ما لا يزال قيد التحقق الحي

لم يُغلق بعد فحص تعريفات الدوال وصلاحيات تنفيذها، وكذلك تفعيل وتعريف مشغلات سياسة الضمانة. لذلك لا نصف التحقق من جميع مكونات Production بأنه مكتمل. نجاح وجود كائن أو تسجيل migration لا يثبت وحده تطابق تعريفه أو صلاحياته.

## 4. إعداد Vercel وربط GitHub

المستودع: `oumali365/KARYA.V3`  
فرع التطوير والإصدار الحالي: `main`.

1. افتح [Vercel New Project](https://vercel.com/new) وسجّل الدخول عبر GitHub.
2. استورد المستودع `oumali365/KARYA.V3`.
3. راجع إعدادات المشروع قبل أول نشر:

| الإعداد | القيمة |
|---|---|
| Framework Preset | Vite |
| Root Directory | `./` |
| Build Command | `npm run build` |
| Output Directory | `dist` |
| Install Command | `npm install` أو الإعداد التلقائي المتوافق مع lockfile |
| Node.js | 22.x |

ملف `vercel.json` موجود في جذر المستودع ويضبط ترويسات الحماية وإعادة توجيه SPA وجدولة Cron. لا تستبدل إعداداته بقواعد عامة أو تضف Rewrite يتجاوز مسارات `/api/`.

**ابدأ بإنشاء Preview فقط.** لا تفعّل Production ولا تربط النطاق المخصص في هذه الخطوة. لا تمنح Preview أسرار Supabase Production أو مفاتيحها ذات الصلاحيات العالية؛ الأفضل استخدام مشروع Supabase منفصل للاختبار. إذا لم تتوفر بيئة اختبار منفصلة، أبقِ Preview دون أسرار الإنتاج ولا تنفذ عليه عمليات كتابة.

## 5. متغيرات البيئة

تُضبط من Vercel → Project → Settings → Environment Variables. اختر البيئة المناسبة لكل متغير، ولا ترسل القيم السرية في Git أو المحادثات.

### متغيرات الواجهة — تُضمّن في حزمة المتصفح

| المتغير | الاستخدام |
|---|---|
| `VITE_SUPABASE_URL` | رابط مشروع Supabase |
| `VITE_SUPABASE_ANON_KEY` | مفتاح Supabase العام الخاضع لسياسات RLS |
| `VITE_SUPPORT_WHATSAPP` | رقم الدعم، اختياري |
| `VITE_SITE_URL` | عنوان الموقع الأساسي؛ يُضبط في Production وفق مرجع SEO |

كل متغير يبدأ بـ `VITE_` قد يصبح مرئياً في المتصفح. لا تضع فيه أي كلمة مرور أو مفتاح سري.

### متغيرات الخادم — تبقى سرية

| المتغير | الاستخدام |
|---|---|
| `SUPABASE_URL` | رابط Supabase للخادم؛ يمكن أن يسقط إلى `VITE_SUPABASE_URL` عند غيابه |
| `SUPABASE_SERVICE_ROLE_KEY` | مفتاح خادم حساس جداً ويتجاوز RLS |
| `ADMIN_PIN` | رمز PIN الإداري وفق إعداد المنصة |
| `ADMIN_SESSION_SECRET` | توقيع جلسات الإدارة؛ 32 محرفاً على الأقل |
| `RATE_LIMIT_SECRET` | سر مستقل لمفاتيح HMAC؛ 32 محرفاً على الأقل |
| `CRON_SECRET` | مصادقة استدعاء نقطة Cron |

يمكن توليد أسرار قوية محلياً باستخدام:

```bash
openssl rand -hex 32
```

أنشئ قيماً مستقلة للأسرار، ولا تستخدم القيمة نفسها لأكثر من غرض. لا تضع `SUPABASE_SERVICE_ROLE_KEY` أو `ADMIN_PIN` أو أسرار الجلسات وCron وRate Limiting ضمن متغيرات `VITE_*`. بعد تغيير أي متغير، أعد Deployment حتى تُطبق القيم الجديدة.

فعّل خيار **Automatically expose System Environment Variables** عند الحاجة إلى `VITE_VERCEL_ENV`. يضبط Vercel متغير الخادم `VERCEL` تلقائياً.

> **قيد معروف:** في التنفيذ الحالي، يستدعي `normalizeRateLimitKey` الدالة `getRateLimitSecret()` قبل دخول `try/catch` في `checkRateLimit`. غياب السر أو قصره قد يسبب استثناءً مباشراً بدلاً من استجابة `503` المنسقة. راجع المرجع الأمني قبل التشخيص؛ لا تعطّل Fail-Closed.

## 6. نقاط API وCron

توجد نقاط Serverless في `api/`، وتشمل الصحة، ورفع وإرسال إيصالات الحجوزات، وإصدار بطاقة الحجز الموثّقة (`/api/bookings/voucher`)، وواجهات الإدارة والوكالات (بما فيها شعار الوكالة وحاوية `agency-logos` والتحقق من البطاقة)، ومهمة انتهاء الحجوزات.

يحتوي `vercel.json` على Cron للمسار:

```text
/api/cron/expire-bookings
Schedule: */10 * * * *
```

وجود الإعداد في المستودع لا يثبت أن المهمة تعمل في بيئة Vercel. يجب التحقق من ظهور الجدولة وسجلات التشغيل بعد النشر. تشغيل Cron يتأثر بخطة Vercel؛ راجع الخطة الحالية ودليل Vercel قبل اعتماد الجدولة. أي مجدول خارجي بديل يجب أن يرسل `Authorization: Bearer <CRON_SECRET>`.

## 7. فحوص ما بعد النشر

بعد إنشاء Preview أو Production، نفّذ الفحوص غير المدمرة أولاً:

| الفحص | المتوقع / الغرض |
|---|---|
| فتح الصفحة الرئيسية `/` | تحميل الواجهة وRTL دون أخطاء |
| `GET /api/health` | استجابة صحة ناجحة |
| `GET /api/admin/session` | استجابة جلسة غير مصادق عليها دون كشف بيانات |
| إعدادات Environment Variables | التأكد من وجود الأسماء المطلوبة دون كشف القيم |
| سجلات Vercel | مراجعة أخطاء Functions وطلبات API |
| ترويسات الحماية وCanonical | التأكد من عدم فهرسة المسارات الحساسة ومن صحة عنوان Production |

لا تنفذ في فحص النشر الأولي:
- إنشاء حجز فعلي أو رفع إيصال على Production.
- استدعاء Cron يدوياً على Production.
- اختبار حالات تؤدي إلى تغيير حالة حجز أو بيانات مالية.
- SQL تجريبي أو أي تعديل مباشر على قاعدة Production.

تحتاج اختبارات الحجز ورفع الإيصال إلى بيانات اختبار مخصصة وموافقة وخطة تنظيف منفصلة.

## 8. تشخيص الأخطاء

- **HTTP 401:** راجع المصادقة ووجود `ADMIN_SESSION_SECRET` أو `CRON_SECRET` حسب المسار.
- **HTTP 429:** تجاوز حد الطلبات؛ احترم `retryAfterSec`.
- **HTTP 503:** افحص إعدادات Supabase وأسرار الخادم واتصال RPC وRate Limiting وعنوان IP الموثوق. لا تعطل Fail-Closed ولا تضف fallback غير معتمد لترويسات IP.
- **عدم ظهور السيارات:** تحقق من اتصال Supabase، ووجود وكالة موثقة وسيارة متاحة ومرتبطة بالكتالوج.
- **مشكلات Canonical:** راجع `VITE_SITE_URL` وإعدادات بيئة Vercel ومرجع SEO.

لا تعرض الأسرار أو رموز الجلسات أو بيانات العملاء في السجلات أو لقطات الشاشة.

## 9. سجل التحديث

| الإصدار | التاريخ | التغيير |
|---|---|---|
| v2.5 | 2026-12-13 | مزامنة نطاق المصدر إلى `0001–0023` وحاوية `agency-logos` ومسار `/api/bookings/voucher` مع إبقاء Production مثبتاً عند `0001–0020`. |
| v2.4 | 2026-12-10 | اختصار الدليل وإزالة تعليمات النشر المتقادمة، وتحديث حالة Production وفق التحقق المستقل من سجل migrations والكائنات المختارة وفهرس مرجع التحويل، واعتماد Preview أولاً قبل Production. |

---

**القاعدة النهائية:** افصل بين نجاح CI والتحقق الحي. لا تعِد تشغيل migrations أو seed على Production، ولا تعتبر ربط GitHub أو نجاح أول Deployment دليلاً على اكتمال جاهزية Karya التشغيلية.
