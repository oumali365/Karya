---
project: Karya
reference_id: "03"
document_status: approved_with_reconciliation_notes
version: 3.2
last_verified: 2026-12-17
source_of_truth: actual_code
endpoints_total: 22
runtime_status: SOURCE_VERIFIED
---

# المرجع 03 — مرجع واجهات API وعقود الخادم

> **الملكية (SSOT):** عقود HTTP لجميع المسارات الـ 22 تحت `api/`، التحقق الخادمي للمدخلات، مصفوفة إجراءات الوكالة (17) والإدارة (15)، والتعامل مع الترويسات والأخطاء.
>
> **الحدود:** تفاصيل مخطط قاعدة البيانات والـ RPC في [04](./04_DATABASE_AND_MIGRATIONS.md)، والأمن والجلسات والأسرار في [05](./05_SECURITY_AND_INVARIANTS.md)، والسياسة المالية في [06](./06_FINANCIAL_POLICY.md).

---

## 1. بنية الطبقة ومسار الطلب

تستقبل ملفات `api/` طلبات HTTP وتفوض معالجتها إلى وحدات `src/server/` مع فرض الحماية المسبقة:

```mermaid
flowchart LR
  UI["واجهة React"] --> R["22 مسار API"]
  CRON["مجدول Cron"] --> R
  R --> H["معالجات src/server"]
  H --> G["Input Validation • Session • CSRF • Rate Limit"]
  G --> DB[("PostgreSQL / RPC (service_role)")]
  G --> ST[("Storage Buckets")]
```

---

## 2. جرد المسارات الفعلية (22 مساراً)

| المجموعة | المسار | الطريقة | المسؤولية والحدود |
|---|---|:---:|---|
| **النظام** | `/api/health` | GET | فحص استجابة الخادم مع خيار `?check=db` لمؤشرات الجاهزية غير الحساسة. |
| **المهام المجدولة** | `/api/cron/expire-bookings` | GET/POST | تنفيذ إنهاء المسودات والإتمام التلقائي (يتطلب Bearer `CRON_SECRET`). |
| **العميل — الحجز** | `/api/bookings/create` | POST | إنشاء الحجز خادمياً عبر `service_role` وإصدار رمز الوصول للعميل. |
| **العميل — التتبع** | `/api/bookings/lookup` | POST | جلب حجوزات العميل بالهاتف أو رمز الوصول دون كشف RPC للمتصفح. |
| **العميل — الإلغاء** | `/api/bookings/cancel-draft` | POST | إلغاء مسودة الحجز بملكية العميل وتنظيف ملفات الوصولات غير المثبتة. |
| **العميل — الاسترداد** | `/api/bookings/refund` | POST | تقديم طلب استرداد مالي كامل بعد التحقق الخادمي من الملكية. |
| **العميل — التقييم** | `/api/bookings/review` | POST | تسجيل تقييم العميل للحجز المكتمل. |
| **العميل — الشكاوى** | `/api/bookings/complaint` | POST | رفع شكوى على الحجز لدراستها إدارياً. |
| **العميل — رفع الوصل** | `/api/bookings/receipt-upload` | POST | إصدار رابط رفع مؤقت وموقّع إلى حاوية `payment-receipts` الخاصة. |
| **العميل — اعتماد الوصل** | `/api/bookings/receipt-submit` | POST | استدعاء `submit_payment_receipt_atomic` لتثبيت التحويل ذرياً. |
| **العميل — بطاقة الحجز** | `/api/bookings/voucher` | POST | إصدار بيانات القسيمة الموثقة وتوقيع `qr_token` عبر HMAC-SHA256. |
| **الوكالة — الجلسة** | `/api/agency/session` | GET | التحقق من صلاحية جلسة الوكالة الحالية وحالتها. |
| **الوكالة — الدخول** | `/api/agency/auth` | POST | تسجيل وكالة جديدة أو الدخول برقم الهاتف وPIN. |
| **الوكالة — الخروج** | `/api/agency/logout` | POST | إبطال الجلسة ومسح Cookie. |
| **الوكالة — البيانات** | `/api/agency/data` | GET | استرجاع أسطول وسيارات وحجوزات الوكالة. |
| **الوكالة — الإجراءات** | `/api/agency/action` | POST | تنفيذ عمليات الأسطول ومعالجة الحجوزات والتحقق من القسائم. |
| **الإدارة — الجلسة** | `/api/admin/session` | GET | التحقق من جلسة المشرف الإدارية أو JWT. |
| **الإدارة — الدخول** | `/api/admin/verify-pin` | POST | فحص PIN الإداري وإصدار جلسة المشرف. |
| **الإدارة — الخروج** | `/api/admin/logout` | POST | إنهاء الجلسة الإدارية ومسح الكوكيز. |
| **الإدارة — اللوحة** | `/api/admin/dashboard` | GET | جلب إحصائيات وبيانات لوحة المشرف الشاملة. |
| **الإدارة — معاينة الوصل** | `/api/admin/receipt-url` | GET | إصدار رابط تنزيل موقّع مؤقت لمعاينة إيصال الدفع. |
| **الإدارة — الإجراءات** | `/api/admin/action` | POST | اعتماد الوصولات، تفعيل الوكالات، وحسم الشكاوى والنزاعات. |

---

## 3. معايير الحماية والمصادقة المشتركة

تخضع كافة المسارات لضوابط أمنية موحدة تفرض التثبت قبل تنفيذ أي عملية:

| الضابط الأمني | آلية التطبيق | نطاق التغطية |
|---|---|---|
| **جلسات الإدارة** | Cookie مشفرة وموقعة وقابلة للإبطال (`HttpOnly`)، أو Supabase JWT إداري مرتبط بجدول `platform_admins`. | مسارات `/api/admin/*`. |
| **جلسات الوكالة** | Cookie جلسة مسجلة في جدول `agency_sessions`، مع فحص حالة الوكالة (`verified`). | مسارات `/api/agency/*`. |
| **حماية CSRF** | فحص ترويسات `Origin` و`Host` على جميع طلبات التعديل المعتمدة على الكوكيز. | طلبات `POST` للإدارة والوكالة والعميل. |
| **Rate Limiting** | حدود منفصلة بآلية `Fail-Closed` عبر PostgreSQL لصد هجمات القوة الغاشمة. | الدخول، رفع الوصلات، وإنشاء وتتبع الحجوزات. |
| **أسرار الإنتاج الإلزامية** | عزل تام للأسرار الخادمية المستقلة وفق متطلبات [05](./05_SECURITY_AND_INVARIANTS.md). | بيئة الإنتاج وVercel. |

---

## 4. مصفوفة إجراءات الوكالة (`/api/agency/action`)

تُدار عمليات بوابة الوكالة عبر موزع إجراءات موحد في `src/server/agencyHandlers.ts` يضم **17 إجراءً فعلياً** خاضعاً للجلسة والتحقق الخادمي:

| الإجراء (`action`) | الوصف والمدخلات الأساسية | الضوابط والقواعد الإلزامية |
|---|---|---|
| `add_car` | إضافة سيارة للأسطول (`catalogId`، السنة، السعر، الضمانة، الوقود، الناقل). | موديل معتمد من الكتالوج، سنة `2015–الحالية+2`، والضمانة ضمن `0–3000` درهم. |
| `update_car` | تعديل تسعير أو ضمانة أو حالة سيارة (`carId`). | التحقق من ملكية الوكالة وحدود السعر والضمانة. |
| `delete_car` | حذف سيارة من الأسطول (`carId`). | يُحظر الحذف إذا كانت السيارة مرتبطة بحجز نشط. |
| `update_profile` | تحديث ملف الوكالة (`name`, `phone`, `city`, `lat`, `lng`, `additionalTerms`). | تحقق خادمي من الجلسة والهاتف وصلاحية المدينة. |
| `request_logo_upload` | طلب رابط رفع موقّع لشعار الوكالة (`contentType`). | حد أقصى للطلبات (`Rate Limit`)، وصيغ `PNG/WebP/JPG` فقط. |
| `set_logo` | تثبيت مسار الشعار أو إزالته (`logoPath`). | مطابقة المسار لمعرف الوكالة داخل `agency-logos` وحذف الشعار السابق. |
| `change_pin` | تغيير رمز الدخول (`currentPin`, `newPin`). | إبطال الجلسة السابقة وإصدار Cookie جلسة جديدة. |
| `delete_account` | إغلاق/حذف حساب الوكالة (`pin`). | مسح كوكيز الجلسة؛ يُرفض عند وجود حجوزات جارية أو مستحقات معلقة. |
| `respond_precheck` | الرد على الفحص المسبق (`bookingId`, `ackStatus`: `available`/`unavailable`, `note`). | التحقق من ملكية الوكالة للحجز. |
| `confirm_booking` | تأكيد الحجز بعد توثيق الأداء (`bookingId`, `note`). | لا يُتاح إلا بعد وصول الحجز لحالة `payment_verified`. |
| `reject_booking` | رفض الحجز مع سبب اختياري (`bookingId`, `reason`). | تحويل الحجز للمسار المالي وإشعار العميل. |
| `ready_for_pickup` | إعلان جاهزية السيارة للاستلام (`bookingId`). | نقل الحالة ضمن دورة حياة الحجز. |
| `confirm_car_delivery` | تأكيد تسليم السيارة للعميل (`bookingId`, `checklist`). | التحقق الميداني من الوثائق الأصلية وتوثيق قائمة الفحص. |
| `mark_rental_in_progress` | بدء سريان فترة الكراء الفعلية (`bookingId`). | تسجيل بدء الكراء تشغيلياً. |
| `confirm_car_return` | تأكيد استرجاع السيارة (`bookingId`, `checklist`, `completeImmediately`). | ينتقل إلى `completed` عند الإقفال الفوري أو `returned` عند خلاف ذلك. |
| `verify_voucher` | التحقق من بطاقة الحجز (`lookupInput` / `qrToken` / `bookingCode`). | فحص التوقيع عبر `VOUCHER_SIGNING_SECRET` مع `Rate Limit` وحجب `PII` بعد الإغلاق. |
| `report_customer_issue` | التبليغ عن مشكلة عميل (`bookingId`, `issueType`: `invalid_license`/`customer_no_show`). | تسجيل الشكوى لمراجعة الإدارة. |

---

## 5. مصفوفة إجراءات الإدارة (`/api/admin/action`)

تُنفذ العمليات الإدارية عبر `src/server/adminHandlers.ts` وتضم **15 إجراءً فعلياً** خاضعاً لمصادقة المشرف والتدقيق:

| الإجراء (`action`) | الوصف والمدخلات الأساسية | الضوابط والقواعد الإلزامية |
|---|---|---|
| `verify_payment` | اعتماد وصل التحويل البنكي (`bookingId`, `idempotencyKey`). | مطابقة كشف الحساب الفعلي؛ يدعم عدم التكرار عبر `idempotencyKey`. |
| `reject_payment` | رفض الوصل مع بيان السبب (`bookingId`, `reason`). | حقل `reason` إلزامي خادمياً. |
| `resolve_dispute` | حسم النزاع المالي (`bookingId`, `resolution`, `refundAmount`, `reason`). | القيم: `resolved_agency` / `resolved_customer` / `resolved_split` وفق معادلة [06](./06_FINANCIAL_POLICY.md). |
| `allow_refund` | السماح الإداري بفتح مسار الاسترداد للحجز (`bookingId`). | تفعيل أهلية الاسترداد للحجز المعني. |
| `mark_payout_sent` | توثيق صرف مستحق أو استرداد (`payoutId`, `bankTransferReference`). | `bankTransferReference` إلزامي؛ لا يُسجل قبل التحويل البنكي الفعلي. |
| `upsert_platform_bank` | إضافة أو تعديل حساب بنكي للمنصة (`code`, `shortName`, `displayNameAr`, `accountHolderName`, `rib`). | إلزامية الحقول الأساسية وصحة `sortOrder`. |
| `toggle_platform_bank` | تفعيل أو تعطيل حساب بنكي (`bankId`, `isActive`). | ضمان بقاء حساب بنكي نشط واحد على الأقل في `platform_banks`. |
| `verify_agency` | اعتماد أو تحديث حالة توثيق الوكالة (`agencyId`, `status`). | المراجعة اليدوية للوثائق قبل الاعتماد. |
| `reset_agency_pin` | إعادة تعيين رمز PIN لوكالة (`agencyId`, `newPin`). | تسليم الرمز عبر قناة آمنة. |
| `reassign_booking` | إعادة إسناد حجز لسيارة/وكالة بديلة (`bookingId`, `targetCarId`). | التأكد من توفر السيارة البديلة وتوافقها. |
| `manage_agency_perks` | تعديل شارة الثقة، الأولوية، التقييد، أو `commission_override` (`agencyId`). | العمولة المخصصة بين `0.01` (`1%`) و`0.50` (`50%`) أو `0` لاستعادة الافتراضية. |
| `handle_complaint` | حسم شكوى (`complaintId`, `enforcementAction`, `adminNote`). | تطبيق الجزاء المناسب وتوثيقه في سجل التدقيق. |
| `update_platform_settings` | تحديث إعدادات المنصة العامة (`settings`). | لا تسري التعديلات بأثر رجعي على الحجوزات القائمة (`Snapshot`). |
| `upsert_catalog_car` | إضافة أو تحديث موديل بالكتالوج (`brand`, `model`, `imageBase64` / `imageUrl`). | فحص صيغ الصور (`JPG/PNG/WebP`) وبحد أقصى `5 MB` ورفعها إلى `car-photos`. |
| `delete_catalog_car` | حذف موديل من الكتالوج المركزي (`catalogId`). | يُمنع الحذف عند ارتباطه بسيارات قائمة (`FK`). |

---

## 6. سلوك HTTP وتتبع الطلبات

| الضابط | الآلية المطبقة (`src/server/http.ts`) | السلوك المعتمد |
|---|---|---|
| **معرف الارتباط** | `X-Correlation-Id` | قراءة المعرف الوارد أو توليد `UUID` فريد وإعادته في كل استجابة. |
| **الترويسات الأمنية** | `X-Content-Type-Options`, `Referrer-Policy`, `X-Robots-Tag` | فرض `nosniff`، `strict-origin-when-cross-origin`، ومنع الفهرسة لمسارات API. |
| **تنقيح الأخطاء** | `sanitizeDatabaseErrorMessage` | حجب تفاصيل `PostgreSQL` الداخلية عن العميل وتسجيلها خادمياً مع تنقيح الحساس منها. |

---

## المراجع المرتبطة

- [01 — القواعد الهندسية الأساسية](./01_ENGINEERING_GOLDEN_RULES.md)
- [02 — المعمارية وبنية النظام](./02_SYSTEM_ARCHITECTURE.md)
- [04 — قاعدة البيانات والترحيلات](./04_DATABASE_AND_MIGRATIONS.md)
- [05 — الأمن وثوابت النظام](./05_SECURITY_AND_INVARIANTS.md)
- [06 — السياسة المالية والمحاسبية](./06_FINANCIAL_POLICY.md)
- [12 — DevOps والاستجابة للحوادث](./12_DEVOPS_AND_INCIDENT_RESPONSE.md)

---

## سجل التغييرات

| الإصدار | التاريخ | التغيير |
|---|---|---|
| `3.2` | `2026-12-17` | مزامنة جميع إجراءات الوكالة (17) والإدارة (15) مع الكود الفعلي، تصحيح ذكر Zod إلى التحقق الخادمي، وجدولة سلوك HTTP. |
| `3.1` | `2026-12-16` | تفكيك كتل الأمان السردية، إضافة جداول مصفوفة إجراءات الوكالة والإدارة، وجدولة ضوابط الحماية المشتركة. |
| `3.0` | `2026-12-16` | إعادة ترقيم المرجع إلى 03 ومواءمة الروابط المرجعية. |
