---
project: Karya
reference_id: "03"
document_status: approved_with_reconciliation_notes
version: 2.6
last_verified: 2026-12-15
source_of_truth: actual_code
---

# المرجع 03 — بنية النظام وجرد مكوناته

> **الملكية (SSOT):** تقديم الخريطة البنيوية التنفيذية لمنصة Karya، ومسار البيانات بين الطبقات، والجرد الفعلي لوحدات المستودع، وقائمة متغيرات البيئة (`.env.example`)، وأوامر التطوير في `package.json`.
>
> **الحدود:** رغم ورود مصطلح `ROADMAP` في اسم الملف التاريخي، فإن **مراحل البناء وخارطة الطريق (`P0–P5` و`M1–M4`) مملوكة حصراً للمرجع [08](./08_BUILD_PHASES_AND_READINESS.md)**. وتُدار عقود API في [04](./04_API_REFERENCE.md)، والمخطط في [05](./05_DATABASE_AND_MIGRATIONS.md)، والأمن في [06](./06_SECURITY_AND_INVARIANTS.md)، وسجل الأدلة والاختبارات في [20](./20_ENGINEERING_EVIDENCE_COLLECTION.md).

## 1. مبادئ البنية

1. **قاعدة البيانات مصدر الحقيقة:** لا تعتمد صحة الحجز أو السعر أو الصلاحية على حالة محلية في المتصفح.
2. **حدود واضحة للثقة:** الواجهة تجمع المدخلات وتعرض النتائج؛ الخادم يتحقق من الطلبات والصلاحيات؛ وقاعدة البيانات تفرض القيود النهائية.
3. **الكتابة الحساسة مؤكدة:** لا تعرض الواجهة نجاحاً قبل تأكيد العملية من الخادم أو قاعدة البيانات.
4. **التزامن لا يلغي التحقق:** `Realtime` وسيلة إشعار وتحديث، وليس بديلاً عن إعادة قراءة البيانات المصرح بها.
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
- **طبقة الخادم:** تشارك منطق المعالجة بين خادم `Express` و`Vercel API`، وتتعامل مع الجلسات والأسرار والعمليات ذات الامتيازات.
- **PostgreSQL:** يفرض سلامة البيانات، القيود، انتقالات الحالات، وسياسات الوصول.
- **Storage:** يفصل ملفات الوصولات الخاصة عن صور السيارات وشعارات الوكالات العامة القراءة وفق إعدادات الحاويات وسياسات الوصول.

## 3. جرد التنفيذ في المستودع

الأعداد التالية مستخرجة من شجرة المستودع بتاريخ المراجعة، وهي جرد ملفات لا قياساً لأداء الإنتاج:

### 3.1 الخادم وواجهات API

| المسار / الوحدة | العدد | المسؤولية |
|---|---:|---|
| `api/admin/*` | 6 | جلسات الإدارة، التحقق، لوحة البيانات، الإجراءات، وروابط الوصولات |
| `api/agency/*` | 5 | جلسات الوكالة والمصادقة والبيانات والإجراءات (بما فيها الشعار والتحقق من البطاقة) |
| `api/bookings/*` | 9 | إنشاء الحجز، البحث، الإلغاء، الاسترداد، التقييم، الشكوى، رابط رفع الوصل، الإرسال الذري، وبطاقة الحجز + QR |
| `api/cron/expire-bookings.ts` | 1 | مهام انتهاء الحجوزات والإتمام التلقائي |
| `api/health.ts` | 1 | فحص صحة الخادم والجاهزية غير الحساسة (`?check=db`) |
| **الإجمالي** | **22** | نقاط API منشورة تحت `api/` |

المنطق المشترك في `src/server/` موزع على **10 وحدات**:
- `adminHandlers.ts` و`agencyHandlers.ts`: معالجة طلبات الإدارة والوكالة.
- `bookingHandlers.ts`: إنشاء وتتبع وإلغاء الحجوزات والشكاوى والتقييمات ورفع الوصولات وإرسالها وإصدار بطاقة الحجز الموثّقة.
- `voucherSigning.ts`: توقيع والتحقق من رموز QR الخاصة ببطاقات الحجز (`HMAC-SHA256`).
- `cronHandlers.ts`: تنفيذ المهام المجدولة والمجدول الداخلي في التشغيل المستقل.
- `healthHandler.ts`: فحص صحة الخادم وجاهزية البيئة وقاعدة البيانات بشكل غير حساس.
- `security.ts`: الجلسات، التحقق، وحد الطلبات.
- `http.ts`: تجريد طلب/استجابة HTTP وعنوان العميل.
- `seoHeaders.ts`: ترويسات الفهرسة للمسارات.
- `supabaseAdmin.ts`: عميل Supabase الخادمي.

تفاصيل العقود والأساليب في [04](./04_API_REFERENCE.md)، وضوابط الأمان في [06](./06_SECURITY_AND_INVARIANTS.md).

### 3.2 الواجهة ومكتبات المنطق

| الموقع | العدد | الدور |
|---|---:|---|
| `src/components/` | 23 مكوناً | بوابات العميل والوكالة والإدارة ومكونات العرض والشعار وبطاقة الحجز وعقد الكراء المغربي الموحد |
| `src/lib/` | 13 وحدة | عميل Supabase، سياسات الحجز، المصادقة، التجميع، الصور، الشعارات، البطاقة الموثّقة، بروتوكول التسليم، SEO، والمزامنة وإمكانية الوصول |
| `src/lib/__tests__/` | 31 ملف اختبار | اختبارات السياسات والواجهات والخادم والأمان والشعار والبطاقة وتدقيق الترحيلات |

### 3.3 قاعدة البيانات في المستودع

يضم المستودع **8 ملفات ترحيل أساسية مُجمَّعة** من `0001` إلى `0008` (تجمع كامل التاريخ `0001–0026`)، إضافة إلى `supabase/seed.sql` المرجعي الآمن و`supabase/seed.dev.sql` للتطوير المحلي، و**6 حزم اختبار SQL مجمّعة (`01–06`)** + `run_receipt_concurrency.sh` ضمن `supabase/test/`. الجرد التفصيلي للجداول والدوال والحالة الحية مملوك للمرجع [05](./05_DATABASE_AND_MIGRATIONS.md).

## 4. دورة حياة الحجز (نظرة معمارية)

تتكون دورة الحجز من **14 حالة** تحكمها دوال قاعدة البيانات (`transition_booking_status` و`guard_booking_update`):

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

- قد ينتقل الحجز من `completed` إلى `disputed` لمعالجة نزاع لاحق؛ لذا لا تُوصف كحالة مغلقة مطلقة.
- **ملاحظة مطابقة مصدرية:** يسمح محرك SQL (`transition_booking_status`) لدور `system` بالانتقال `returned -> completed` (تستخدمه `auto_complete_returned_bookings`)، بينما تقتصر قائمة `ACTOR_ALLOWED_TARGETS.system` في `src/lib/bookingPolicy.ts` حالياً على `cancelled` و`rental_in_progress`؛ وتبقى قاعدة البيانات المرجع التنفيذي الحاكم.
- تفاصيل الأدوار وشروط الانتقال والآثار المالية مملوكة للمرجعين [05](./05_DATABASE_AND_MIGRATIONS.md) و[07](./07_FINANCIAL_POLICY.md).

## 5. متغيرات البيئة (`.env.example`)

يحتوي القالب على **14 إدخالاً**؛ وتُوثق هنا الأسماء والتصنيف فقط دون قيم سرية:

| الفئة | المتغيرات |
|---|---|
| **إعدادات المتصفح** | `VITE_SUPABASE_URL`، `VITE_SUPABASE_ANON_KEY` (أو Publishable Key)، `VITE_SUPPORT_WHATSAPP`، `VITE_SITE_URL` *(وتلقائياً `VITE_VERCEL_ENV`)* |
| **إعدادات الخادم** | `SUPABASE_URL`، `SUPABASE_SERVICE_ROLE_KEY`، `ADMIN_PIN`، `ADMIN_SESSION_SECRET`، `VOUCHER_SIGNING_SECRET`، `RATE_LIMIT_SECRET`، `CRON_SECRET`، `ALLOWED_ORIGINS`، `SITE_URL` *(واختيارياً `APP_URL` و`DISABLE_INTERNAL_CRON`)* |
| **إدخال غير مستهلك حالياً** | `SUPABASE_ANON_KEY` |

شروط طول الأسرار وحماية الجلسات مملوكة للمرجع [06](./06_SECURITY_AND_INVARIANTS.md)، وإعداد النشر في [15](./15_DEVOPS_AND_INCIDENT_RESPONSE.md).

## 6. أوامر التطوير والفحص (`package.json`)

| الأمر | الوظيفة |
|---|---|
| `npm run dev` | تشغيل خادم التطوير (`server.ts` عبر `tsx`) |
| `npm run lint` | فحص TypeScript عبر `tsc --noEmit` |
| `npm test` | تشغيل `Vitest` (`vitest run`) |
| `npm run build` | بناء الواجهة عبر `Vite` |
| `npm start` | تشغيل `server.ts` عبر `Node` |
| `npm run preview` | تشغيل معاينة `Vite` المحلية |

## 7. حدود التحقق والمرجعية

يركّز هذا المرجع على بنية المستودع الفعلي (`SOURCE VERIFIED`)، ولا يغني عن لقطات الاختبارات أو التحقق الحي:
- تُتابع لقطات نتائج الاختبارات وسجل `CI` في المرجع [20](./20_ENGINEERING_EVIDENCE_COLLECTION.md).
- تُتابع حالة تطبيق الترحيلات المُجمَّعة (`0001–0008`) وحالة البيئة الحية في [05](./05_DATABASE_AND_MIGRATIONS.md).
- تُدار بوابات الإطلاق وخارطة التطوير في [08](./08_BUILD_PHASES_AND_READINESS.md).

## سجل التغييرات

| الإصدار | التاريخ | التغيير |
|---|---|---|
| `2.7` | `2026-12-16` | مواءمة جرد قاعدة البيانات في `§3.3` و`§7` مع التجميع النظيف (`0001–0008` و`01–06` + `run_receipt_concurrency.sh`). |
| `2.6` | `2026-12-15` | مزامنة الجرد الفعلي الكامل (`26` ترحيلاً `0001–0026`، `22` مسار API، `10` وحدات خادم، `13` وحدة `src/lib/`، `31` ملف اختبار، و`14` إدخالاً في `.env.example`). |
| `2.5` | `2026-12-14` | مواءمة مع مراجعة الجرد. |
| `2.4` | `2026-12-13` | إعادة سياقة المرجع داخل نطاقه المملوك (SSOT): توضيح ملكية خارطة الطريق في `08`، وتقليص فقرات الأدلة المكررة في `§7` لصالح المرجع `20`، مع الحفاظ على الجرد الحصري لمكونات المستودع و`.env.example` وأوامر `package.json`. |
| `2.3` | `2026-12-13` | تحديث جرد المستودع (`23` migration، `16` API، `9` وحدات خادم، `22` مكوّن، `27` اختبار). |

**حالة المرجع:** `approved_with_reconciliation_notes` — `v2.7` — `2026-12-16`.
