---
project: Karya
reference_id: "09"
document_status: approved_with_reconciliation_notes
version: 2.3
last_verified: 2026-12-18
source_of_truth: actual_code_and_verified_runtime_evidence
runtime_status: UNVERIFIED
---

# المرجع 09 — SEO وربط النطاق وإعدادات الإنتاج

> **الملكية (SSOT):** البنية التقنية لـ SEO، سياسات Canonical، إعدادات استضافة Vercel، التحقق من Google Search Console، وفحوص ما بعد النشر.
>
> **الحدود:** وجود الإعدادات في المصدر لا يثبت النشر الفعلي أو الفهرسة. المرجع [01](./01_ENGINEERING_GOLDEN_RULES.md) حاكم، وعقود الخادم في [03](./03_API_REFERENCE.md)، والأمن في [05](./05_SECURITY_AND_INVARIANTS.md)، والجاهزية في [07](./07_BUILD_PHASES_AND_READINESS.md).

---

## 1. أساسيات SEO وحالة التنفيذ الميداني

| العنصر | التنفيذ الفعلي في الكود | الحالة الميدانية |
|---|---|---|
| **robots.txt** | يسمح بفهرسة الصفحات العامة ويحجب مسارات `/api/`. | `SOURCE VERIFIED` |
| **وسوم noindex** | فرض ترويسة `X-Robots-Tag: noindex, nofollow` على المسارات الخاصة وبوابات الإدارة والوكالات. | `SOURCE VERIFIED` |
| **وسم Canonical** | تفعيل الرابط الأساسي للصفحة الرئيسية فقط عند تطابق أصل الإنتاج المعتمد. | `SOURCE VERIFIED` |
| **خريطة الموقع (Sitemap)** | غير مفعّلة حالياً؛ مسار `/sitemap.xml` يعيد `404` مع `noindex`. | `MISSING` / `PLANNED` |
| **البيانات المنظمة (JSON-LD)** | بث مخطط `AutoRental` و`FAQPage` على المسار `/` غير التتبّعي فقط مع تحديث `meta[name="description"]` و`og:description` ديناميكياً وحذفها من المسارات الخاصة و`?track=`. | `SOURCE VERIFIED` |
| **Google Search Console** | ملفات التحقق غير مدمجة بالكود وتُدار خارجياً عبر سجلات DNS TXT. | `UNVERIFIED` |

---

## 2. سياسة النطاق الرسمي وروابط Canonical

تلتزم المنصة بقواعد حازمة لضمان سلامة الفهرسة ومنع ازدواجية المحتوى:

| البيئة / المسار | قيمة `VITE_SITE_URL` | سلوك Canonical | وسوم الترويسة (`Robots`) |
|---|---|---|---|
| **الإنتاج (`/`)** | النطاق الرسمي الصريح (HTTPS) | إصدار رابط Canonical الرسمي لمرة واحدة. | `index, follow` |
| **المسارات الخاصة (`/admin-portal`, `/agency`)** | أي قيمة | حذف وسم Canonical بالكامل. | `noindex, nofollow` |
| **صفحات التتبع (`/track`, `/my-bookings`)** | أي قيمة | استبعاد معاملات البحث والتتبع من Canonical. | `noindex, nofollow` |
| **بيئة المعاينة (`Preview` / `localhost`)** | غير مضبوطة أو غير مطابقة | منع توليد أي وسم Canonical أو `og:url` إنتاجي. | `noindex, nofollow` |

---

## 3. إعدادات استضافة Vercel الإنتاجية

| الإعداد التشغيلي | القيمة المطلوبة في Vercel | الضابط الإلزامي |
|---|---|---|
| **Framework Preset** | `Vite` | بناء طبقة العرض باستخدام حزمة Vite القياسية. |
| **Node.js Version** | `22.x` | توافق مع محرك التشغيل وخادم Express الموحد. |
| **Build Command** | `npm run build` | بناء أصول الواجهة وتجميع ملفات الخادم. |
| **Output Directory**| `dist` | مجلد التوزيع النهائي لأصول الموقع. |
| **VITE_SITE_URL** | رابط النطاق الرسمي المعتمد | يُضبط كأصل كامل بدون خط مائل نهائي (مثل `https://karya.ma`). |
| **أسرار الخادم** | تُسجل في مدير أسرار Vercel | يُحظر وضع مفتاح `service_role` أو الأسرار الثلاثية ضمن `VITE_*`. |
| **المهام المجدولة** | إعلان مسار `/api/cron/expire-bookings` | تفعيل جدولة Cron كل 10 دقائق مع حماية `CRON_SECRET`. |

---

## 4. ربط وتفعيل Google Search Console

خطوات التفعيل الرسمية بعد ربط النطاق وتجهيز شهادة SSL:

| الخطوة | الإجراء المطلوب | الضابط المانع |
|:-:|:---|---|
| **1** | إضافة النطاق في Google Search Console بصيغة `Domain Property`. | عدم الاعتماد على نطاقات المعاينة (`Preview`). |
| **2** | إثبات الملكية عبر سجل **DNS TXT** لدى مزود النطاق حصراً. | يُمنع رفع ملفات HTML أو إدراج وسوم تحقق داخل الكود. |
| **3** | إرجاء إرسال `/sitemap.xml` لحين بناء مولد الخرائط واختباره. | يعيد `/sitemap.xml` حالياً `404` مع `noindex`. |
| **4** | التحقق من تقارير الفهرسة والأداء الفعلية في اللوحة. | لا يُعلن اكتمال الفهرسة قبل ظهور بيانات الأداء الحية. |

---

## 5. مصفوفة التحقق بعد النشر الحي (`Post-Deploy Verification`)

| الفحص الميداني | المسار المستهدف | النتيجة المتوقعة لإغلاق البوابة |
|---|---|---|
| **الصفحة الرئيسية** | `GET /` | كود 200، ظهور وسوم `Canonical` و`og:url` للنطاق الرسمي لمرة واحدة. |
| **بوابات الإدارة والوكالات** | `GET /admin-portal`, `/agency` | وجود ترويسة `X-Robots-Tag: noindex, nofollow` عبر HTTP وDOM. |
| **ملف التوجيه** | `GET /robots.txt` | متاح للعموم، يسمح بالصفحات العامة ويحظر مسارات `/api/`. |
| **مسار الجاهزية** | `GET /api/health` | كود 200، وتحقق اتجاه الاتصال بقاعدة البيانات. |
| **شهادة الأمان** | `HTTPS` | شهادة SSL صالحة وتوجيه دائم (`301`) من `HTTP` إلى `HTTPS`. |

---

## المراجع المرتبطة

- [00 — الفهرس المركزي](./00_INDEX.md)
- [01 — القواعد الهندسية](./01_ENGINEERING_GOLDEN_RULES.md)
- [03 — واجهات API وعقود الخادم](./03_API_REFERENCE.md)
- [05 — الأمن وثوابت النظام](./05_SECURITY_AND_INVARIANTS.md)
- [07 — مراحل البناء والجاهزية](./07_BUILD_PHASES_AND_READINESS.md)
- [11 — التكاملات الخارجية](./11_THIRD_PARTY_INTEGRATIONS.md)
- [12 — DevOps والعمليات التشغيلية](./12_DEVOPS_AND_INCIDENT_RESPONSE.md)

---

## سجل التغييرات

| الإصدار | التاريخ | التغيير |
|---|---|---|
| `2.3` | `2026-12-18` | تفعيل البيانات المنظمة `JSON-LD` (`AutoRental` و`FAQPage`) وتحديث `meta[name="description"]` على `/` فقط في `seoMetadata.ts`. |
| `2.2` | `2026-12-17` | توحيد حقول `frontmatter` وتحويل خطوات `Google Search Console` إلى جدول مختصر. |
| `2.1` | `2026-12-16` | جدولة ضوابط Canonical، تنظيم إعدادات استضافة Vercel في جدول تفصيلي، وتفكيك فقرات النطاق. |
| `2.0` | `2026-12-16` | إعادة ترقيم المرجع ومواءمة الروابط المرجعية. |
