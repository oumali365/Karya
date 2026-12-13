---
project: Karya
reference_id: "03"
document_status: approved_with_reconciliation_notes
version: 2.3
last_verified: 2026-12-13
source_of_truth: actual_code
---

# المرجع 03 — بنية النظام وجرد مكوناته

> **دور هذا المرجع:** تقديم خريطة تنفيذية موجزة لبنية Karya، ومكونات المستودع، ومسار البيانات ودورة حياة الحجز. تفاصيل واجهات API مملوكة للمرجع [04](./04_API_REFERENCE.md)، ومخطط قاعدة البيانات والترحيلات للمرجع [05](./05_DATABASE_AND_MIGRATIONS.md)، والأمن للمرجع [06](./06_SECURITY_AND_INVARIANTS.md)، والجاهزية وخارطة التطوير للمرجع [08](./08_BUILD_PHASES_AND_READINESS.md).

## 1. مبادئ البنية

1. **قاعدة البيانات مصدر الحقيقة:** لا تعتمد صحة الحجز أو السعر أو الصلاحية على حالة محلية في المتصفح.
2. **حدود واضحة للثقة:** الواجهة تجمع المدخلات وتعرض النتائج؛ الخادم يتحقق من الطلبات والصلاحيات؛ وقاعدة البيانات تفرض القيود النهائية.
3. **الكتابة الحساسة مؤكدة:** لا تعرض الواجهة نجاحاً قبل تأكيد العملية من الخادم أو قاعدة البيانات.
4. **التزامن لا يلغي التحقق:** Realtime وسيلة إشعار وتحديث، وليس بديلاً عن إعادة قراءة البيانات المصرح بها.
5. **الفشل الآمن:** لا تُستخدم بيانات تجريبية أو حالة نجاح محلية بديلاً عن خدمة أساسية متعذرة.

## 2. خريطة النظام ومسار البيانات

~~~mermaid
flowchart TB
    UI["واجهة المستخدم<br/>React 19 + Vite"]
    CLIENT["Supabase browser client<br/>عمليات عامة مصرح بها + Realtime"]
    API["طبقة الخادم<br/>Express / Vercel API"]
    DB[("Supabase PostgreSQL<br/>المعاملات والقيود وRLS")]
    STORAGE[("Supabase Storage<br/>ملفات الوصولات والصور")]

    UI --> CLIENT
    UI --> API
    CLIENT --> DB
    API --> DB
    API --> STORAGE
~~~

- **واجهة المستخدم:** بوابات العميل والوكالة والإدارة، ومكونات العرض والتفاعل.
- **عميل Supabase في المتصفح:** يقتصر على العمليات العامة أو المصرح بها وفق صلاحيات قاعدة البيانات.
- **طبقة الخادم:** تشارك منطق المعالجة بين خادم Express وVercel API، وتتعامل مع الجلسات والأسرار والعمليات ذات الامتيازات.
- **PostgreSQL:** يفرض سلامة البيانات، القيود، انتقالات الحالات، وسياسات الوصول.
- **Storage:** يفصل ملفات الوصولات الخاصة عن صور السيارات وشعارات الوكالات العامة القراءة وفق إعدادات الحاويات وسياسات الوصول.

## 3. جرد التنفيذ في المستودع

الأعداد التالية مستخرجة من شجرة GitHub على main بتاريخ المراجعة، وهي جرد ملفات لا قياس لأداء الإنتاج.

### 3.1 الخادم وواجهات API

| المسار / الوحدة | العدد | المسؤولية |
|---|---:|---|
| api/admin/* | 6 | جلسات الإدارة، التحقق، لوحة البيانات، الإجراءات، وروابط الوصولات |
| api/agency/* | 5 | جلسات الوكالة والمصادقة والبيانات والإجراءات (بما فيها الشعار والتحقق من البطاقة) |
| api/bookings/* | 3 | إصدار رابط رفع الوصل، الإرسال الذري للوصل، وإصدار بطاقة الحجز الموثّقة + QR |
| api/cron/expire-bookings.ts | 1 | مهام انتهاء الحجوزات والإتمام التلقائي |
| api/health.ts | 1 | فحص صحة الخادم |
| **الإجمالي** | **16** | نقاط API منشورة تحت api/ |

المنطق المشترك في src/server/ موزع على **9 وحدات**:

- adminHandlers.ts وagencyHandlers.ts: معالجة طلبات الإدارة والوكالة.
- bookingHandlers.ts: رفع الوصولات وإرسالها وإصدار بطاقة الحجز الموثّقة.
- voucherSigning.ts: توقيع والتحقق من رموز QR الخاصة ببطاقات الحجز (`HMAC-SHA256`).
- cronHandlers.ts: تنفيذ المهام المجدولة.
- security.ts: الجلسات، التحقق، وحد الطلبات.
- http.ts: تجريد طلب/استجابة HTTP وعنوان العميل.
- seoHeaders.ts: ترويسات الفهرسة للمسارات.
- supabaseAdmin.ts: عميل Supabase الخادمي.

تفاصيل الطرق، المصادقة، رموز الاستجابة، والعمليات متاحة في [04](./04_API_REFERENCE.md). تفاصيل ضوابط الأمان في [06](./06_SECURITY_AND_INVARIANTS.md).

### 3.2 الواجهة ومكتبات المنطق

| الموقع | العدد | الدور |
|---|---:|---|
| src/components/ | 22 مكوناً | بوابات العميل والوكالة والإدارة ومكونات العرض والشعار وبطاقة الحجز |
| src/lib/ | 12 وحدة | عميل Supabase، سياسات الحجز، المصادقة، التجميع، الصور، الشعارات، البطاقة الموثّقة، SEO، والمزامنة وإمكانية الوصول |
| src/lib/__tests__/ | 27 ملف اختبار | اختبارات السياسات والواجهات والخادم والأمان والشعار والبطاقة |

الأعداد تمثل الملفات الموجودة في المستودع، وقد تتغير مع التطوير. أسماء المكونات وتفاصيل تجربة الاستخدام ليست قائمة ميزات تشغيلية أو دليلاً على تفعيل كل مسار في الإنتاج.

### 3.3 قاعدة البيانات

يحتوي المستودع حالياً على **23 ملف ترحيل** متسلسلاً من `0001` إلى `0023`، إضافة إلى `supabase/seed.sql` و**15 ملف اختبار SQL مرقّماً (`01–14` مع تكرار `03_`)** إضافة إلى `phase_receipt_atomic_contract.sql` و`run_receipt_concurrency.sh` ضمن `supabase/test/`.

- ملفات الترحيل هي مصدر تعريف بنية قاعدة البيانات وتطورها.
- اختبارات PostgreSQL في CI تُنفذ على قاعدة محلية معزولة؛ ونجاحها لا يثبت تطبيق الترحيلات على Supabase Production.
- لا يعني وجود ملف ترحيل في GitHub أنه طُبق على Supabase Production.
- لا تعاد الترحيلات أو بيانات seed.sql على قاعدة الإنتاج لمجرد نجاح CI.

الجرد التفصيلي للجداول والدوال والقيود وRLS والفروقات بين المصدر والبيئة الحية مملوك للمرجع [05](./05_DATABASE_AND_MIGRATIONS.md).

## 4. دورة حياة الحجز

تتكون دورة الحجز من **14 حالة**. انتقالات الحالات محكومة في قاعدة البيانات بمحرك transition_booking_status(...) والحارس guard_booking_update()، ولا ينبغي للواجهة تعديل الحالة مباشرة خارج المسارات المصرح بها.

~~~mermaid
stateDiagram-v2
    [*] --> pending_payment
    pending_payment --> payment_uploaded
    pending_payment --> cancelled
    payment_uploaded --> payment_verified
    payment_uploaded --> confirmed
    payment_uploaded --> rejected
    payment_uploaded --> refund_requested
    payment_uploaded --> cancelled
    payment_verified --> confirmed
    payment_verified --> ready_for_pickup
    payment_verified --> car_delivered
    payment_verified --> disputed
    confirmed --> ready_for_pickup
    confirmed --> car_delivered
    confirmed --> disputed
    ready_for_pickup --> car_delivered
    ready_for_pickup --> disputed
    car_delivered --> rental_in_progress
    car_delivered --> returned
    car_delivered --> completed
    car_delivered --> disputed
    rental_in_progress --> returned
    rental_in_progress --> completed
    rental_in_progress --> disputed
    returned --> completed
    returned --> disputed
    completed --> disputed
    rejected --> payment_uploaded
    rejected --> payment_verified
    rejected --> refund_requested
    rejected --> refunded
    refund_requested --> refunded
    refund_requested --> payment_verified
    refund_requested --> disputed
    disputed --> completed
    disputed --> refund_requested
    disputed --> refunded
    disputed --> cancelled
~~~

**الحالات:** pending_payment، payment_uploaded، payment_verified، confirmed، ready_for_pickup، car_delivered، rental_in_progress، returned، completed، rejected، refund_requested، disputed، refunded، cancelled.

- تُلغى الحجوزات المعلقة المنتهية وفق مهمة Cron.
- يمكن إتمام الحجز بعد الإرجاع تلقائياً وفق المدة المحددة في منطق النظام.
- completed قد ينتقل إلى disputed لمعالجة نزاع لاحق؛ لذلك لا يوصف بأنه حالة مغلقة مطلقة.
- تفاصيل الأدوار المسموح لها بكل انتقال والآثار المالية موثقة في [05](./05_DATABASE_AND_MIGRATIONS.md) و[07](./07_FINANCIAL_POLICY.md).
- **ملاحظة مطابقة مصدرية:** يسمح محرك SQL (`transition_booking_status`) لدور `system` بالانتقال `returned -> completed` (تستخدمه `auto_complete_returned_bookings`)، بينما تقتصر قائمة `ACTOR_ALLOWED_TARGETS.system` في `src/lib/bookingPolicy.ts` حالياً على `cancelled` و`rental_in_progress`؛ وتبقى قاعدة البيانات هي المرجع التنفيذي الحاكم لدورة الحياة.

## 5. متغيرات البيئة

يعرض .env.example **12 إدخالاً**. الأسماء فقط موضحة أدناه؛ القيم السرية لا تُوثق هنا ولا ينبغي مشاركتها في المحادثات أو إضافتها إلى Git.

| الفئة | المتغيرات |
|---|---|
| إعدادات المتصفح | VITE_SUPABASE_URL، VITE_SUPABASE_ANON_KEY، VITE_SUPPORT_WHATSAPP، VITE_SITE_URL |
| إعدادات الخادم | SUPABASE_URL، SUPABASE_SERVICE_ROLE_KEY، ADMIN_PIN، ADMIN_SESSION_SECRET، CRON_SECRET، RATE_LIMIT_SECRET، ALLOWED_ORIGINS |
| إدخال موجود في المثال وغير مستهلك حالياً في src/ أو api/ | SUPABASE_ANON_KEY |

لا تُنقل أسرار الخادم إلى متغيرات VITE_* لأنها مكشوفة للمتصفح. شروط السرّين والجلسات وRate Limiting وتحديد بيئات Vercel موثقة في [06](./06_SECURITY_AND_INVARIANTS.md)، وإعداد النشر في [15](./15_DEVOPS_AND_INCIDENT_RESPONSE.md).

## 6. أوامر التطوير والفحص

الأوامر التالية مأخوذة من package.json:

| الأمر | الوظيفة |
|---|---|
| npm run dev | تشغيل خادم التطوير |
| npm run lint | فحص TypeScript عبر tsc --noEmit |
| npm test | تشغيل Vitest |
| npm run build | بناء الواجهة |
| npm start | تشغيل server.ts عبر Node |
| npm run preview | تشغيل معاينة Vite المحلية |

## 7. أدلة التحقق وحدودها

- **سجل CI الموثق سابقاً (`Run #155` — `CI TESTED` قبل `0020`):** نجح ([فتح تشغيل CI رقم 155](https://github.com/oumali365/KARYA.V3/actions/runs/48492541316)) على نسخة أقدم من المستودع تضم `198` اختبار Vitest عبر `20` ملفاً وسلسلة الترحيلات `0001–0019` مع `12` ملف اختبار PostgreSQL و`tsc --noEmit` و`vite build`.
- **التحقق المحلي والمصدري بتاريخ `2026-12-13` (`SOURCE VERIFIED` / `TEST REPORTED`):** يضم المستودع الحالي **23 ترحيلاً (`0001–0023`)** و**27 ملف اختبار Vitest** و**15 اختبار SQL مرقّماً** (+ `phase_receipt_atomic_contract.sql`)، مع نجاح `npm run lint` (`tsc --noEmit`) و`npm run build`؛ راجع تفاصيل لقطة الاختبارات وحدودها في [20](./20_ENGINEERING_EVIDENCE_COLLECTION.md).

هذه النتائج لا تثبت تطبيق الترحيلات `0021–0023` على Supabase Production أو اكتمال مطابقة مخططها الحي، ولا تثبت وجود نشر Vercel عام أو ضبط إعداداته. حالة الجاهزية وبوابات الإطلاق مملوكة للمرجع [08](./08_BUILD_PHASES_AND_READINESS.md)، وأدلة قاعدة البيانات الحية للمرجع [05](./05_DATABASE_AND_MIGRATIONS.md).

---

**حالة المرجع:** APPROVED WITH RECONCILIATION NOTES — v2.3 — 2026-12-13. هذا المرجع خريطة للبنية الموجودة في المستودع، وليس بديلاً عن تفاصيل التنفيذ أو إثباتات التشغيل الحي. جرد المصدر ونتائج الاختبارات المحلية لا تثبت تطبيق الترحيلات `0021–0023` على Production؛ آخر دليل فحص مستقل مؤرخ في المرجع [05](./05_DATABASE_AND_MIGRATIONS.md) يثبت تسجيل `0001–0020` فقط.
