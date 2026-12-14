---
project: Karya
reference_id: "10"
document_status: approved_operational_runbook
phase: Phase 2 — SEO Technical Foundation & Canonical Production Safety
version: 1.6
last_verified: 2026-12-10
source_of_truth: actual_code_and_verified_runtime_evidence
runtime_status: UNVERIFIED
---

# المرجع 10 — SEO وربط النطاق وإعدادات الإنتاج

> **الملكية:** SEO التقني، النطاق الرسمي، إعداد Vercel، Google Search Console، وفحوص ما بعد النشر. تنفيذ المصدر لا يثبت النشر أو الفهرسة.

## خريطة الأقسام

1. أساس SEO وحالة التنفيذ
2. النطاق الرسمي وCanonical
3. إعداد Vercel
4. Google Search Console
5. التفعيل والتحقق
6. حالة الإنجاز والمراجع

## 1. أساس SEO وحالة التنفيذ

| العنصر | الموجود فعلياً |
|---|---|
| robots.txt | يسمح بالمحتوى العام ويحجب /api/ فقط؛ لا يحجب صفحات HTML الخاصة. |
| noindex | seoHeaders.ts وvercel.json يفرضان X-Robots-Tag على /api والمسارات الخاصة ومعامل track؛ ويضبط seoMetadata.ts وسوم الصفحة. |
| Canonical | للصفحة الرئيسية فقط عند توفر أصل إنتاج موثوق. |
| Sitemap | غير مولد؛ /sitemap.xml يعيد 404 مع noindex. |
| JSON-LD | غير منفذ. |
| Search Console | الملكية والربط والفهرسة غير مثبتة. |

العنوان والوصف وOpen Graph الأساسي في index.html؛ ويحدث App.tsx بيانات المسار. الاختبارات المصدرية في karyaSeoFoundation.test.ts.

## 2. النطاق الرسمي وCanonical

- يعتمد المالك نطاق Production واحداً ونسخة أساسية واحدة (الجذر أو www)، مع تحويل دائم للنسخة الأخرى.
- يضبط VITE_SITE_URL كأصل HTTPS كامل في Production فقط.
- يرفض المنطق عناوين Preview وlocalhost وHTTP والمضيفات غير الموثوقة، ولا يستبدل الإعداد المفقود بعنوان runtime origin.
- عند غياب التطابق أو الإعداد، يحذف canonical وog:url. ويستبعد معاملات البحث والتتبع من Canonical.
- المسارات الخاصة ورابط track تحصل على noindex, nofollow ولا Canonical.

## 3. إعداد Vercel

من Settings راجع Domains وEnvironment Variables وBuild and Deployment.

- Framework Preset: Vite.
- VITE_SITE_URL: النطاق الرسمي في Production فقط.
- متغيرات VITE_* عامة للمتصفح؛ لا تضع فيها أسرار الخادم. راجع المرجع [06](./06_SECURITY_AND_INVARIANTS.md).
- تُضمّن VITE_* وقت البناء، لذا يتطلب تغييرها Redeploy.
- يتضمن vercel.json قواعد noindex وSPA rewrite إلى index.html، ويعلن Cron للمسار /api/cron/expire-bookings كل 10 دقائق. الإعلان في الملف لا يثبت تفعيل الجدولة أو نجاحها حياً؛ راجع [15](./15_DEVOPS_AND_INCIDENT_RESPONSE.md).

## 4. Google Search Console

بعد ربط النطاق ونشر Production:

1. أضف النطاق في Google Search Console.
2. تحقق من الملكية بسجل DNS TXT.
3. لا تضع رمز التحقق أو ملف HTML داخل المستودع.
4. لا ترسل /sitemap.xml قبل تنفيذ المولد والتحقق من محتواه واستجابته.
5. لا تعلن الفهرسة دون دليل ظاهر في Search Console.

## 5. التفعيل والتحقق

**إجراءات المالك:** اعتماد النطاق ونسخته الأساسية؛ ضبط DNS وSSL وربط Vercel؛ ضبط VITE_SITE_URL ومتغيرات الخادم؛ إعادة النشر؛ ربط Search Console؛ ثم حفظ أدلة الفحص الحي.

| الفحص بعد النشر | المطلوب |
|---|---|
| الصفحة الرئيسية | 200 وindex, follow وCanonical/og:url للنطاق الرسمي مرة واحدة. |
| التتبع والبوابات الخاصة | noindex, nofollow عبر HTTP وDOM، دون Canonical أو og:url. |
| Preview وlocalhost | لا Canonical إنتاجي. |
| robots.txt | متاح، ويسمح بالمحتوى العام ويحجب /api/. |
| sitemap.xml | 404 وnoindex حتى تنفيذ المولد. |
| /api/health | يفحص استجابة المسار فقط، لا جاهزية المنصة كاملة. |

يمكن فحص الترويسات بـ curl -I والوسوم من أدوات المطور؛ لا تكشف الأسرار.

## 6. حالة الإنجاز والمراجع

| المجال | الحالة |
|---|---|
| أساس SEO وCanonical وRobots | SOURCE VERIFIED؛ واختباراته ضمن karyaSeoFoundation.test.ts. |
| CI | CI TESTED في Run 48511255953؛ لا يثبت النشر أو الفهرسة. |
| Sitemap وJSON-LD | MISSING / PLANNED. |
| Vercel والنطاق وDNS وSSL | UNVERIFIED / PENDING OWNER ACTION. |
| Search Console والفهرسة | UNVERIFIED. |
| Cron | موجود في vercel.json؛ التفعيل والتنفيذ الحي غير مثبتين. |
| إغلاق المرحلة تشغيلياً | UNVERIFIED حتى إكمال إعداد المالك وفحوص Production. |

**الخلاصة:** الأساس البرمجي موجود، لكن المرحلة غير مغلقة تشغيلياً. لا تستخدم LIVE VERIFIED دون دليل حي مؤرخ وقابل للمراجعة.

**المراجع:** [00](./00_INDEX.md) الفهرس، [01](./01_ENGINEERING_GOLDEN_RULES.md) القواعد، [04](./04_API_REFERENCE.md) API، [06](./06_SECURITY_AND_INVARIANTS.md) الأمن، [08](./08_BUILD_PHASES_AND_READINESS.md) الجاهزية، [14](./14_THIRD_PARTY_INTEGRATIONS.md) التكاملات، [15](./15_DEVOPS_AND_INCIDENT_RESPONSE.md) التشغيل.

## سجل التغييرات

| الإصدار | التاريخ | التغيير |
|---|---|---|
| 1.6 | 2026-12-10 | اختصار الإجراءات، وفصل تنفيذ SEO عن إعداد المالك، وتوثيق Cron المعلن دون اعتباره مفعلاً حياً. |
| 1.5 | 2026-12-10 | توثيق Canonical وحماية المسارات الخاصة. |

**حالة المرجع:** APPROVED OPERATIONAL RUNBOOK — v1.6. أساس المصدر موثق؛ النطاق والنشر والفهرسة الحية UNVERIFIED.
