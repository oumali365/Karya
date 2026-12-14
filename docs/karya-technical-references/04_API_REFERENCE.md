---
project: Karya
reference_id: "04"
document_status: approved_with_reconciliation_notes
version: 2.6
last_verified: 2026-12-13
source_of_truth: actual_code
endpoints_total: 16
runtime_status: SOURCE_VERIFIED
---

# المرجع 04 — مرجع واجهات API

> **الملكية:** عقود HTTP الموجودة فعلياً تحت api/، وطرقها ومسؤولياتها وحمايتها. تفاصيل قاعدة البيانات في [05](./05_DATABASE_AND_MIGRATIONS.md)، والأمن المشترك في [06](./06_SECURITY_AND_INVARIANTS.md)، والسياسة المالية في [07](./07_FINANCIAL_POLICY.md).

## 1. بنية الطبقة

تستقبل ملفات api/ الطلبات، ثم تفوضها إلى معالجات src/server/. يتحقق الخادم من المدخلات والجلسة والصلاحيات قبل استخدام Supabase أو Storage. الواجهة ومدخلات العميل ليست مصدراً موثوقاً للهوية أو المبالغ.

```mermaid
flowchart LR
  UI["React UI"] --> R["16 API route files"]
  CRON["Scheduled caller"] --> R
  R --> H["src/server handlers"]
  H --> G["Validation • Auth • CSRF • Rate Limit"]
  G --> DB[("Supabase PostgreSQL / RPC")]
  G --> ST[("Supabase Storage")]
```

## 2. جرد المسارات الفعلية

الجرد التالي يطابق ملفات api/ الحالية، لا عدد العمليات أو دوال RPC:

| المجموعة | المسارات | العدد |
|---|---|---:|
| النظام | GET /api/health | 1 |
| المهام | GET/POST /api/cron/expire-bookings | 1 |
| العميل | POST /api/bookings/receipt-upload، POST /api/bookings/receipt-submit، POST /api/bookings/voucher | 3 |
| الوكالة | session، auth، logout، data، action | 5 |
| الإدارة | session، verify-pin، logout، dashboard، receipt-url، action | 6 |
| **المجموع** | **16 ملف مسار** | **16** |

## 3. المصادقة والحماية المشتركة

- **الإدارة:** جلسة Cookie موقعة ومخزنة قابلة للإبطال، أو Supabase JWT إداري بعد التحقق من ارتباط المستخدم بسجل platform_admins. مسار verify-pin يصدر جلسة بعد التحقق من PIN أو RPC المعتمد.
- **الوكالة:** Cookie جلسة مرتبطة بسجل agency_sessions، مع التحقق من صلاحيتها وحالة الوكالة وإبطال الجلسات الملغاة.
- **CSRF:** يطبق على طلبات التعديل المعتمدة على جلسة المتصفح عبر ترويسات الطلب والتحقق من Origin/المضيف. لا يطبق على GET/HEAD/OPTIONS. رفع الوصل وإرساله يعتمدان Bearer customer_access_token مع تحقق Origin صارم؛ لا يعتمدان Cookie جلسة متصفح.
- **Cookies:** HttpOnly وPath=/؛ خصائص Secure وSameSite تختلف بين HTTPS والتطوير المحلي وفق تنفيذ الخادم. لا تحفظ PIN أو أسرار الجلسات في تخزين المتصفح.
- **Rate Limiting:** حدود منفصلة لدخول الإدارة والوكالة وإصدار رابط رفع الوصل. يستخدم الإنتاج RPC ومخزناً مركزياً؛ ويجب أن يفشل المسار بأمان عند تعذر الخدمة، لا أن يتجاوز الحماية بذاكرة محلية.
- تتطلب بيئة الإنتاج أسرار ADMIN_SESSION_SECRET وRATE_LIMIT_SECRET. لا توثق قيمها ولا تكشفها في السجلات.

تفاصيل تنفيذ الأمن وحدود الثقة في [06](./06_SECURITY_AND_INVARIANTS.md).

## 4. مسارات النظام والعميل

| المسار | الوظيفة والحدود |
|---|---|
| GET /api/health | فحص استجابة المسار؛ لا يثبت سلامة Supabase أو جاهزية المنصة. |
| GET/POST /api/cron/expire-bookings | يتطلب Bearer CRON_SECRET؛ ينفذ انتهاء الحجوزات المعلقة وإكمال الحجوزات المعادة وفق قواعد قاعدة البيانات. المسار يغير البيانات، ووجوده لا يثبت جدولة Cron الحية. |
| POST /api/bookings/receipt-upload | يتحقق من Bearer customer_access_token وملكية الحجز وحالته، ثم يصدر رابط رفع موقّعاً إلى حاوية payment-receipts الخاصة. لا يعتمد الدفع ولا يثبت وصول التحويل. |
| POST /api/bookings/receipt-submit | يعيد التحقق من الملكية وCSRF/Origin والمدخلات، ثم يستدعي submit_payment_receipt_atomic عبر service_role. PostgreSQL يتحقق من الرمز والحالة والمهلة ووجود الملف ويثبت النتيجة ومفتاح Idempotency في معاملة واحدة. |
| POST /api/bookings/voucher | يتحقق من Rate Limiting وCSRF/Origin، ثم من رمز الحجز مع ملكية العميل (Bearer customer_access_token أو customerPhone) عبر get_booking_voucher_for_customer_v1؛ يصدر بيانات بطاقة الحجز للحالات المؤكدة مالياً وما بعدها (payment_verified حتى completed) مع qr_token موقّع بـ HMAC-SHA256. |

**رفع الوصل:** يقبل JPEG/JPG وPNG وPDF بحد أقصى 5 MB، ويطبق حد الطلبات الموثق في المعالج. الترحيلان 0020 و0021 يفرضان بيانات التحويل والإرسال الذري المرتبط بملكية الحجز. المطابقة البنكية تظل يدوية؛ راجع [07](./07_FINANCIAL_POLICY.md).

## 5. مسارات الوكالة

| المسار | الطريقة | المسؤولية |
|---|---|---|
| /api/agency/session | GET | التحقق من الجلسة وحالة الوكالة. |
| /api/agency/auth | POST | تسجيل أو دخول الوكالة. |
| /api/agency/logout | POST | إبطال الجلسة ومسح Cookie. |
| /api/agency/data | GET | جلب بيانات الوكالة بعد التحقق. |
| /api/agency/action | POST | تنفيذ إجراء وكالة بعد التحقق من الجلسة وCSRF والمدخلات. |

تغطي إجراءات action إدارة السيارات والملف وشعار الوكالة (request_logo_upload لطلب رابط رفع موقّع إلى agency-logos بصيغ PNG/WebP/JPG بحد 2 MB، وset_logo لربط المسار أو إزالة الشعار) وPIN والحساب، والاستجابة للفحص المسبق، ومعالجة الحجز والتسليم والكراء والإرجاع والإبلاغ عن مشكلة، إضافة إلى verify_voucher للتحقق من بطاقة الحجز الموثّقة عبر qr_token الموقّع أو رمز الحجز مع Rate Limiting واحترام حجب PII بعد الإغلاق. إضافة السيارة تعتمد catalogId صالحاً مرتبطاً بالكتالوج المركزي؛ لا تثق ببيانات الموديل التي يرسلها العميل.

## 6. مسارات الإدارة

| المسار | الطريقة | المسؤولية |
|---|---|---|
| /api/admin/session | GET | التحقق من جلسة الإدارة أو JWT الإداري. |
| /api/admin/verify-pin | POST | التحقق من PIN وإصدار الجلسة. |
| /api/admin/logout | POST | إبطال الجلسة ومسح Cookie. |
| /api/admin/dashboard | GET | جلب بيانات لوحة الإدارة. |
| /api/admin/receipt-url | GET | إصدار رابط تنزيل مؤقت لوصل الدفع بعد التحقق الإداري. |
| /api/admin/action | POST | تنفيذ الإجراء الإداري المسموح بعد التحقق. |

تغطي إجراءات action مراجعة الدفع والاسترداد والنزاعات وإعادة الإسناد، وإدارة الوكالات والشكاوى، وإعدادات المنصة والبنوك والكتالوج. تفرض المعالجة تحققاً خاصاً بكل إجراء؛ مثلاً يتطلب رفض الوصل سبباً، ويتطلب تسجيل الصرف مرجع تحويل في مسار API.

رابط تنزيل الوصل موقّع ومؤقت؛ لا يمثل رابطاً عاماً دائماً.

## 7. سلوك HTTP المشترك

- يمرر الخادم X-Correlation-Id صالحاً أو ينشئ UUID جديداً ويعيده في الاستجابة.
- تضيف طبقة HTTP ترويسات حماية مثل X-Content-Type-Options وReferrer-Policy وX-Robots-Tag.
- ترفض الطرق غير المدعومة، وتنقح أخطاء قاعدة البيانات قبل تسجيلها أو إرجاعها.
- تعذر خدمة لازمة للعملية يعامل كفشل واضح؛ لا تستبدل بيانات الإنتاج ببيانات seed أو بيانات وهمية.

## 8. حدود الإثبات

| المثبت بالمصدر | ما يحتاج دليلاً مستقلاً |
|---|---|
| ملفات المسارات الـ16 ومعالجاتها | نشرها وعملها في Production. |
| منطق الجلسات وCSRF وRate Limiting | ضبط أسرار البيئة وسلوكها الحي. |
| إصدار روابط Storage الموقعة | إعداد الحاوية وسياساتها الفعلية. |
| معالج Cron | وجود الجدولة وتشغيلها وسجلاتها. |
| استدعاءات RPC | مطابقة كل تعريف وصلاحية في قاعدة Production. |

لا تشغّل Cron أو عمليات ذات أثر على بيانات Production كتجربة يدوية. ابدأ الفحص الحي بالقراءة فقط وبموافقة مالك البيئة.

## المراجع المرتبطة

- [01 — القواعد الهندسية الأساسية](./01_ENGINEERING_GOLDEN_RULES.md)
- [05 — قاعدة البيانات والترحيلات](./05_DATABASE_AND_MIGRATIONS.md)
- [06 — الأمن وثوابت النظام](./06_SECURITY_AND_INVARIANTS.md)
- [07 — السياسة المالية والمحاسبية](./07_FINANCIAL_POLICY.md)
- [15 — DevOps والاستجابة للحوادث](./15_DEVOPS_AND_INCIDENT_RESPONSE.md)

## سجل التغييرات

| الإصدار | التاريخ | التغيير |
|---|---|---|
| 2.6 | 2026-12-13 | إضافة POST /api/bookings/voucher وتوثيق إجراءات الوكالة request_logo_upload وset_logo وverify_voucher، وتحديث إجمالي المسارات إلى 16 ملفاً. |
| 2.5 | 2026-12-10 | إضافة receipt-submit وتوثيق الإرسال الذري والتحقق من الملكية في قاعدة البيانات. |
| 2.4 | 2026-12-10 | اختصار الشرح، وإعادة بناء الجرد على ملفات api/ الفعلية وعددها 14، وفصل مسؤوليات المسارات عن حدود إثبات Production. |
| 2.3 | 2026-12-10 | توثيق عقود المسارات وبيانات التحويل والحماية المشتركة. |

**حالة المرجع:** APPROVED WITH RECONCILIATION NOTES — v2.6. Source/local verification only for migrations 0021–0023 until production rollout is independently verified. الجرد مطابق لمصدر المسارات؛ لا يمثل اختباراً حياً شاملاً لكل endpoint.
