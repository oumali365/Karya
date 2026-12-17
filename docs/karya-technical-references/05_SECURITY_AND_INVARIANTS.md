---
project: Karya
reference_id: "05"
document_status: approved_with_reconciliation_notes
version: 3.0
last_verified: 2026-12-16
source_of_truth: actual_code_and_verified_runtime_evidence
runtime_status: PARTIAL
---

# المرجع 05 — الأمن وثوابت النظام

> **الملكية (SSOT):** حدود الثقة، المصادقة والجلسات، توقيع بطاقات الحجز (`qr_token`)، `CSRF` و`Rate Limiting` وعنوان العميل الموثوق، سياسات `RLS` وامتيازات `SQL`، أمن التخزين (`Storage`)، وحماية البيانات الشخصية (`PII`) وتنقيح السجلات.
>
> **الحدود:** المرجع [01](./01_ENGINEERING_GOLDEN_RULES.md) حاكم. تُدار تفاصيل المخطط والترحيلات في [04](./04_DATABASE_AND_MIGRATIONS.md)، وعقود HTTP في [03](./03_API_REFERENCE.md)، والسياسة المالية في [06](./06_FINANCIAL_POLICY.md)، وسجل الأدلة وتصنيفات التحقق في [14](./14_ENGINEERING_EVIDENCE_COLLECTION.md).

## نموذج الثقة

```mermaid
flowchart TB
  U["العميل • الوكالة • الإدارة"] --> B["المتصفح — غير موثوق"]
  B --> API["API"]
  API --> AUTH["التحقق من الطلب والجلسة"]
  AUTH --> RL["Rate Limiting"]
  RL --> H["معالجات الخادم والصلاحيات"]
  H --> DB[("PostgreSQL • RLS • Constraints • RPC")]
  H --> S[("Storage • حاويات خاصة وروابط موقعة")]
  C["Cron • CRON_SECRET"] --> API
```

- لا يُوثق بمدخلات المتصفح أو ترويساته في الهوية أو الصلاحيات أو المبالغ.
- يتحقق الخادم من الجلسة و`CSRF` وحد الطلبات والصلاحيات قبل أي عملية حساسة.
- تفرض قاعدة البيانات القيود والعلاقات والـ`RLS` وانتقالات الحالات المعتمدة.

---

## 1. الثوابت الأمنية وسلامة البيانات

| المجال | الثابت الحاكم |
|---|---|
| **الصلاحيات** | لا تُستمد من واجهة المستخدم؛ تُفرض خادمياً وفي قاعدة البيانات حسب الدور والعملية. |
| **الحقوق المالية** | تُحتسب وتُثبّت خادمياً في `Snapshot` الحجز دون قبول حسابات الواجهة، وفق ضوابط [06](./06_FINANCIAL_POLICY.md). |
| **التوفر والكتالوج** | قفل صف السيارة وقيد الاستبعاد الزمني يمنعان التداخل، وترتبط كل سيارة بموديل مركزي عبر `catalog_id`. |
| **دورة الحياة والتدقيق** | تمر انتقالات الحالات عبر الدوال المعتمدة فقط مع تسجيل الأحداث الحساسة. |
| **الخصوصية (`PII`)** | لا تُعرض بيانات الهوية والاتصال والحسابات البنكية إلا للأدوار المخولة وبالحد الأدنى، وتُحجب بيانات العميل عند التحقق من بطاقة الحجز بعد إغلاقه (`returned` / `completed`). |

---

## 2. الجلسات والأسرار وحماية الطلب

- **جلسات الإدارة والوكالة:** تُسجّل باستخدام `token_hash` وتُحمى عبر Cookies موقعة وآمنة مع إبطال الجلسات الملغاة.
- **الأسرار:** يتطلب الإنتاج `ADMIN_SESSION_SECRET` و`RATE_LIMIT_SECRET` و`VOUCHER_SIGNING_SECRET` و`CRON_SECRET` مستقلة وبطول >= 32 محرفاً.
- **حماية `CSRF` و`Origin`:** تُحمى طلبات التعديل المعتمدة على Cookie بفحص `CSRF` ومصدر الطلب والمضيف.
- **توقيع بطاقة الحجز (`qr_token`):** توقّع رموز التحقق خادمياً عبر `HMAC-SHA256` بالمفتاح `VOUCHER_SIGNING_SECRET`.
- **حصر دوال العملاء في الخادم (`0026`):** تُنفَّذ العمليات الحساسة للعملاء عبر `/api/bookings/*` و`service_role` فقط.

---

## 3. Rate Limiting وعنوان العميل
- يعتمد الإنتاج على RPC `check_rate_limit` ومخزن PostgreSQL مركزي (`rate_limit_buckets`).
- يلتزم الخادم بمبدأ `Fail-Closed` ويرفض الطلب (`503`) عند تعذر خدمة الحد في الإنتاج.

---

## 4. RLS وامتيازات SQL وStorage
- **`RLS` وامتيازات الدوال** مفعّلة بالكامل على الجداول الـ 18 وفق الترحيلات المُجمَّعة `0001–0008`.
- **حاويات `Storage`:** `payment-receipts` (خاصة بروابط موقّعة)، `car-photos` (عامة)، و`agency-logos` (عامة بحد 2MB وصيغ آمنة مع حصر الرفع على `service_role`).

---

## 5. حالة التحقق الأمني

| الضابط الأمني | الحالة في المصدر | نطاق التحقق الحي في البيئة المستهدفة |
|---|---|---|
| **`RLS` و`ACL` وصلاحيات الدوال** | `SOURCE VERIFIED` | `LIVE VERIFIED` (تم تطبيق السلسلة وتفعيل RLS على الجداول الـ 18). |
| **جلسات الإدارة والوكالة** | `SOURCE VERIFIED` | `LIVE VERIFIED` (مثبتة في المخطط والترحيلات). |
| **`Rate Limiting`** | `SOURCE VERIFIED` | `LIVE VERIFIED` (الجداول والدوال مفعلة). |
| **تخزين `Storage` والروابط الموقعة** | `SOURCE VERIFIED` | `LIVE VERIFIED` (الحاويات الثلاث موجودة ومكوّنة حياً). |
| **توقيع `qr_token` وحجب `PII`** | `SOURCE VERIFIED` | `LIVE VERIFIED`. |
| **الأسرار و`Cookies` و`Cron Auth`** | `SOURCE VERIFIED` | `PENDING OWNER ACTION` (ضبط الأسرار الفعلية في الاستضافة). |

## المراجع المرتبطة
- [01 — القواعد الهندسية](./01_ENGINEERING_GOLDEN_RULES.md) · [02 — المعمارية وبنية النظام](./02_SYSTEM_ARCHITECTURE.md) · [03 — واجهات API](./03_API_REFERENCE.md) · [04 — قاعدة البيانات](./04_DATABASE_AND_MIGRATIONS.md) · [06 — السياسة المالية](./06_FINANCIAL_POLICY.md) · [07 — الجاهزية](./07_BUILD_PHASES_AND_READINESS.md) · [14 — الأدلة والتحقق](./14_ENGINEERING_EVIDENCE_COLLECTION.md).

**حالة المرجع:** `approved_with_reconciliation_notes` — `v3.0`.
