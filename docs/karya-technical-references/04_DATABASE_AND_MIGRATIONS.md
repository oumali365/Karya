---
project: Karya
reference_id: "04"
document_status: approved_with_reconciliation_notes
version: 3.1
last_verified: 2026-12-16
source_of_truth: migrations_schema_and_verified_runtime_evidence
runtime_status: PARTIAL
---

# المرجع 04 — قاعدة البيانات والترحيلات — منصة Karya

> **الملكية (SSOT):** مخطط PostgreSQL وعلاقاته، سجل الترحيلات الأساسي المُجمَّع (`0001–0008`)، القيود والدوال والمشغلات، امتيازات SQL وحاويات `Storage`، وملفات اختبارات SQL وسجل مطابقة `Production`.
>
> **الحدود:** يصف هذا المرجع التنفيذ في المستودع وأدلة `Supabase` المتاحة. تُدار السياسة المالية في [06](./06_FINANCIAL_POLICY.md)، وضوابط الأمن في [05](./05_SECURITY_AND_INVARIANTS.md)، ومنهجية الأدلة وتصنيفاتها في [14](./14_ENGINEERING_EVIDENCE_COLLECTION.md).

## خريطة طبقة البيانات

توضح الخريطة حدود المسؤولية ومسار البيانات:

~~~mermaid
flowchart TB
    USERS["العميل • الوكالة • الإدارة"] --> UI["React / Vite"]
    UI --> API["API routes"]
    API --> SERVER["src/server"]
    SERVER --> DB[("Supabase PostgreSQL")]
    SERVER --> STORAGE[("Supabase Storage")]
    DB --- RPC["RPC • Functions • Triggers"]
    DB --- SECURITY["RLS • Grants • Constraints"]
    MIG["supabase/migrations 0001–0008 (مُجمَّعة من 0001–0026)"] --> DB
    SQLTEST["supabase/test 6 حزم اختبار SQL مجمّعة (01–06)"] --> CI["GitHub Actions"]
    MIG --> CI
    CI -. "قاعدة معزولة؛ لا تثبت Production" .-> DB
    CRON["Cron handlers"] --> API
~~~

**مصادر الحقيقة والمسؤوليات:**
- `PostgreSQL` هي مصدر الحقيقة للبيانات والحالات والقيود المالية والتكاملية.
- `RPC` والقيود والمشغلات تفرض القواعد الحساسة داخل قاعدة البيانات.
- `RLS` و`GRANT/REVOKE` وامتيازات الأعمدة تضبط الوصول.
- ملفات `migrations` سجل تغييرات `Append-Only` للمخطط؛ ويختبرها `CI` على قاعدة معزولة.

---

## 1. الحالة والأدلة

### 1.1 ملخص الحالة الحالية

| المجال | حالة المصدر و`CI` | دليل `Production` والقاعدة المستهدفة |
|---|---|---|
| **الترحيلات** | `8` ملفات أساسية مُجمَّعة `0001–0008` (`SOURCE VERIFIED`) | تم تطبيق السلسلة المُجمَّعة `0001–0008` حياً على قاعدة Supabase المستهدفة (`LIVE VERIFIED`). |
| **كائنات `0001–0008` والجداول** | التعريفات الكاملة مدمجة ومثبتة في المصدر | تم التحقق من وجود الجداول الـ `18` الكاملة في المخطط العام (`LIVE VERIFIED`). |
| **فهرس التحويل** | معرّف في `0001` (`uniq_booking_bank_transfer_ref`) | موجود وصالح ضمن هيكل المخطط المنفذ حياً (`LIVE VERIFIED`). |
| **الدوال والصلاحيات** | `0008` يقصر دوال العميل/الوكالة/الإدارة على `service_role` | مثبّتة ومنفذة في القاعدة المستهدفة (`LIVE VERIFIED`). |
| **ضمانة السيارة** | سياسة الضمانة مدمجة في قيود `0001` ومشغلات `0002` | مفعلة ومطبقة في المخطط الحي (`LIVE VERIFIED`). |
| **اختبارات `SQL`** | `6` حزم اختبار `SQL` مجمّعة (`01–06`) + `run_receipt_concurrency.sh` | اختبارات معزولة على قاعدة محلية أو `CI`. |
| **`Storage` و`Cron`** | المسارات والتعريفات موجودة في `0003` و`0007` | الحاويات الثلاث موجودة ومكوّنة حياً (`payment-receipts` خاصة، `agency-logos` عامة بحد 2MB، `car-photos` عامة) (`LIVE VERIFIED`). |

---

## 2. سجل الترحيلات الأساسي المُجمَّع (`0001–0008`)

تم تجميع الترحيلات التاريخية الـ `26` في **8 ملفات أساسية متسلسلة**:

| الترحيل | الملف | التغطية المجمّعة والمسؤولية |
|---|---|---|
| `0001` | `0001_extensions_and_core_tables.sql` | الامتدادات (`pgcrypto`، `btree_gist`)، جميع الجداول الـ `18`، أعمدة المالية والكتالوج والشعار والبطاقة وبروتوكول التسليم، والقيود والفهارس |
| `0002` | `0002_triggers_and_lifecycle_engine.sql` | دوال التدقيق، مشغلات `updated_at` وحساب نهاية الإيجار، ربط الكتالوج، سياسة الضمانة، ومحرك انتقال الحالات |
| `0003` | `0003_rls_and_storage_hardening.sql` | تفعيل `RLS` على كافة الجداول الـ `18`، سياسات الوصول، وحاويات التخزين الثلاث |
| `0004` | `0004_public_and_customer_rpcs.sql` | الدوال العامة ودوال العميل الخادمية (`create_booking` و`submit_payment_receipt_atomic`) |
| `0005` | `0005_agency_auth_and_fleet_rpcs.sql` | مصادقة وجلسات الوكالات، إدارة الأسطول والملف والشعار والدورة التشغيلية |
| `0006` | `0006_admin_and_settlement_rpcs.sql` | جلسات الإدارة وكافة دوال الإدارة والبنوك والتسوية والنزاعات |
| `0007` | `0007_rate_limiting_realtime_and_cron.sql` | دوال `Rate Limiting`، بث `Realtime`، وتنظيف الحجوزات المنتهية |
| `0008` | `0008_permissions_and_security_lockdown.sql` | سحب صلاحيات الأعمدة عن `PUBLIC/anon/authenticated`، وحصر `EXECUTE` وتثبيت `ALTER DEFAULT PRIVILEGES` |

---

## 3. المخطط والعلاقات

### 3.1 الجداول (`18` جدولاً)
تشمل مرجعية المنصة (`cities`, `platform_admins`, `platform_banks`, `platform_settings`)، الوكالات والأسطول (`agencies`, `agency_sessions`, `car_catalog`, `agency_cars`), الحجوزات والمالية (`bookings`, `booking_status_history`, `idempotency_keys`, `payouts`), والثقة والتدقيق والحماية (`agency_reviews`, `booking_complaints`, `audit_logs`, `rate_limit_buckets`, `admin_sessions`, `booking_receipt_submissions`).
يقتصر `supabase/seed.sql` على البيانات المرجعية الآمنة، وتُعزل حسابات البنوك التجريبية في `supabase/seed.dev.sql`.

---

## 4. ثوابت قاعدة البيانات والقيود المالية
- يمنع القيد `bookings_no_overlapping_active_dates` تداخل الحجوزات النشطة.
- تثبت دوال قاعدة البيانات الكراء والعمولة ومستحق الوكالة وقت إنشاء الحجز دون قبول حسابات الواجهة.
- التفاصيل والسياسات المالية في المرجع [06](./06_FINANCIAL_POLICY.md).

---

## 5. RLS والامتيازات وStorage
- **`RLS` مفعّل** على كافة الجداول الـ 18.
- **حاويات `Storage`:**
  - `payment-receipts`: خاصة للوصولات عبر روابط موقّعة.
  - `car-photos`: عامة القراءة لصور السيارات.
  - `agency-logos`: عامة القراءة بحد `2 MB` وصيغ مسموحة، مع حصر الرفع على `service_role`.

---

## 6. اختبارات SQL والتحقق الحي

### 6.1 مصفوفة التحقق الحي
| البند | الحالة الحالية |
|---|---|
| تسجيل `migrations 0001–0008` على قاعدة Supabase المستهدفة | `LIVE VERIFIED` |
| الجداول الـ 18 وتفعيل `RLS` وامتيازات الأعمدة | `LIVE VERIFIED` |
| دوال `RPC` والسياسات و`search_path` و`ACL` | `LIVE VERIFIED` |
| `Storage` (الحاويات الثلاث) | `LIVE VERIFIED` |
| إعداد حسابات المشرف الأول والبنوك الحقيقية والجدولة (`Cron`) | `PENDING OWNER ACTION` |

---

## 7. عقود مراجعة وتصحيح الترحيلات (Phase 4 Contract Lock)
تم تثبيت البنود الإلزامية التالية ضمن الترحيلات (`0020`, `0021`, `0024` وما بعدها):
1. **سلامة المعاملات و`search_path`:** توحيد `SET search_path = pg_catalog, public` في الدوال الحساسة والتغليف بـ `BEGIN;` / `COMMIT;`.
2. **إصلاح عمود التحقق:** استخدام التعبير `(a.verification_status = 'verified')` بدلاً من `a.is_verified`.
3. **التحقق المسبق في `get_booking_voucher_for_customer_v1`:** الحارس الصريح `v_clean_hash = '' AND LENGTH(v_clean_phone) < 8`.
4. **تنظيف `submit_payment_receipt`:** الاعتماد الحصري على `submit_payment_receipt_atomic`.
5. **حصر دوال العملاء في `service_role`:** مثل `create_booking` و `cancel_pending_booking` و `get_customer_booking_by_phone` وغيرها.

---

## المراجع المرتبطة
- [01 — القواعد الهندسية الأساسية](./01_ENGINEERING_GOLDEN_RULES.md) · [02 — المعمارية وبنية النظام](./02_SYSTEM_ARCHITECTURE.md) · [03 — واجهات API](./03_API_REFERENCE.md) · [05 — الأمن](./05_SECURITY_AND_INVARIANTS.md) · [06 — السياسة المالية](./06_FINANCIAL_POLICY.md) · [07 — الجاهزية](./07_BUILD_PHASES_AND_READINESS.md) · [14 — الأدلة والتحقق](./14_ENGINEERING_EVIDENCE_COLLECTION.md).

**حالة المرجع:** `approved_with_reconciliation_notes` — `v3.1`.
