# خطة توثيق إعادة هيكلة Supabase Migrations إلى Baseline آمن — Karya

- **تاريخ التوثيق:** 2026-12-12
- **الحالة:** مسودة خطة التوزيع (المرحلة صفر والمرحلة الأولى مكتملتان؛ **بانتظار موافقة المالك قبل إنشاء ملفات Baseline الأربعة أو تعديل/حذف أي ملف ترحيل**)
- **مستوى الإثبات:** `SOURCE VERIFIED` (بناءً على الفحص المباشر لجميع ملفات المصدر والترحيلات الـ 21 والاختبارات والوثائق؛ لم يُنفَّذ أي SQL على قاعدة حية أو اختبارية في هذه المرحلة)

---

## 1. نطاق المرحلة صفر (فحص المستودع والضوابط)

### 1.1 الجرد المصدري المرتبط بـ Supabase
- **مسار الترحيلات:** `supabase/migrations/` ويضم **21 ملفاً** من `0001` إلى `0021`.
- **ملف البيانات الأولية:** `supabase/seed.sql` (بيانات تأسيسية مستقلة `ON CONFLICT DO NOTHING` لـ 12 مدينة، 6 بنوك، صف `platform_settings` رقم `1`، و15 موديل كتالوج).
- **اختبارات قاعدة البيانات:** `supabase/test/` ويضم **15 ملفاً** (14 ملف `.sql` مرقمة `01` إلى `12` — مع وجود ملفين ببادئة `03_` وملف `phase_receipt_atomic_contract.sql` — إضافةً إلى `run_receipt_concurrency.sh`).
- **إعدادات CLI وCI:** لا يوجد `supabase/config.toml` داخل المستودع؛ ينشئه سير عمل `.github/workflows/ci.yml` تلقائياً عبر `supabase init` ثم يطبق `supabase db reset --local` ويشغّل اختبارات `supabase/test/*.sql` و`run_receipt_concurrency.sh`.
- **الوثائق المرجعية ذات الصلة:** `README.md`، `supabase/README.md`، `docs/karya-technical-references/05_DATABASE_AND_MIGRATIONS.md`، و`docs/karya-technical-references/07_FINANCIAL_POLICY.md`.

### 1.2 ملاحظات ومخاطر حرجة مكتشفة في المرحلة صفر
1. **فجوة حالة Production الموثقة:** تشير الوثائق (`README.md` و`supabase/README.md` و`05_DATABASE_AND_MIGRATIONS.md`) إلى أن سجل `supabase_migrations.schema_migrations` في Production يوثّق الإصدارات `0001–0020` فقط، بينما الترحيل `0021_atomic_payment_receipt_submission.sql` موجود في المستودع واجتاز CI دون إثبات تطبيقه على Production. **يُمنع تطبيق Baseline أو `migration repair` على Production قبل مواءمة 0021 ومراجعة السجل الحي.**
2. **اختبارات Vitest تعتمد على أسماء ملفات الترحيلات الأصلية:** تقرأ عدة اختبارات في `src/lib/__tests__/` ملفات الترحيلات الـ 16 الأولى حرفياً بالمسار والاسم:
   - `src/lib/__tests__/karyaPolicyAndSecurity.test.ts` (`0001`–`0011`)
   - `src/lib/__tests__/karyaAdminAuthClosure.test.ts` (`0012`)
   - `src/lib/__tests__/karyaSuspendedAgencyEnforcement.test.ts` (`0013`)
   - `src/lib/__tests__/karyaAgencyActionValidation.test.ts` (`0014`–`0016`)
   لذلك فإن أي حذف لاحق في المرحلة الخامسة سيتطلب معالجة متوافقة ومعتمدة من المالك لهذه الاختبارات (ولن يُحذف أي ملف قديم قبل التحقق والموافقة الصريحة).
3. **اعتماد اختبارات SQL على الدالة المسحوب تنفيذها `submit_payment_receipt`:** يقوم `supabase/test/12_test_transfer_data_required.sql` بقراءة تعريف `public.submit_payment_receipt(uuid,text,uuid,text,text,text,text,text)` واستدعائها ثم التحقق من سحب صلاحية `EXECUTE` عنها، كما يفحص `supabase/test/phase_receipt_atomic_contract.sql` سحب صلاحياتها إذا وُجدت.
4. **قيود بيئة الاختبار الحالية:** تحتوي البيئة المحلية على `node` و`npm` فقط؛ أدوات `supabase` CLI و`psql` و`pg_ctl` و`docker` غير مثبتة محلياً. وعليه يمكن تشغيل فحوص TypeScript/Build/Vitest محلياً، أما اختبارات SQL والتكافؤ فتحتاج بيئة PostgreSQL/Docker/CI أو تُصنّف `UNVERIFIED` صراحةً إن لم تتوفر.

---

## 2. المرحلة الأولى: جدول التتبع الكامل للترحيلات (0001–0021)

| الملف | الجداول المنشأة / المعدّلة | الأعمدة المضافة / المعدّلة | القيود والفهارس | العلاقات (FK) | الدوال وRPC | Triggers | RLS Policies | صلاحيات GRANT / REVOKE | Storage | INSERT / UPDATE / تغييرات أخرى |
|---|---|---|---|---|---|---|---|---|---|---|
| `0001_extensions_and_core_tables.sql` | إنشاء 15 جدولاً: `cities`, `platform_admins`, `platform_banks`, `platform_settings`, `agencies`, `agency_sessions`, `car_catalog`, `agency_cars`, `bookings`, `booking_status_history`, `idempotency_keys`, `payouts`, `agency_reviews`, `booking_complaints`, `audit_logs` | الأعمدة الأساسية للجداول الـ 15 | PKs؛ UNIQUE؛ CHECKs؛ GiST `bookings_no_overlapping_active_dates`؛ 17 فهرساً منها `idx_agencies_phone_normalized` و`idx_car_catalog_brand_model` | علاقات `auth.users` و`agencies` و`agency_cars` و`car_catalog` (`ON DELETE SET NULL` عُدّلت في `0009`) و`platform_banks` و`bookings` و`payouts` (`ON DELETE RESTRICT`) | — | — | — | — | — | تفعيل `pgcrypto` و`btree_gist` |
| `0002_triggers_and_lifecycle_engine.sql` | — | — | — | — | إنشاء 12 دالة: `log_audit_event`, `recalculate_agency_trust_score`, `set_updated_at`, `compute_booking_return_at`, `enforce_catalog_max_limit` (**حُذفت في 0019**), `enforce_car_deposit_policy` (**استُبدلت في 0018**), `verify_admin_pin`, `is_admin`, `is_admin_or_pin`, `get_agency_verification_status`, `guard_booking_update` (**استُبدلت في 0007**), `transition_booking_status` (**استُبدلت في 0007**) | إنشاء 8 Triggers (`trg_*_updated_at` x4، `trg_bookings_compute_return_at`, `trg_car_catalog_max_limit` [**حُذف في 0019**], `trg_enforce_car_deposit_policy` [**أُعيد إنشاؤه في 0018**], `trg_guard_booking_update`) | — | — | — | — |
| `0003_rls_and_storage_hardening.sql` | تفعيل RLS على الجداول الـ 15 | — | — | — | — | — | 18 سياسة RLS على 13 جدولاً (وترك `agency_sessions` و`idempotency_keys` بلا سياسات)؛ و4 سياسات على `storage.objects` | سحب أعمدة حساسة وجداول داخلية (**أُعيد ضبطها في 0010**) | حاويتا `car-photos` (public=true) و`payment-receipts` (public=false) بحد 5MB | `INSERT ... ON CONFLICT DO UPDATE` في `storage.buckets` |
| `0004_public_and_customer_rpcs.sql` | — | — | — | — | إنشاء 10 دوال: `get_platform_settings`, `get_nearby_cars`, `create_booking`, `submit_payment_receipt` (5 معاملات، **حُذفت في 0007**), `cancel_pending_booking`, `get_customer_booking_by_phone`, `get_customer_bookings_by_token`, `request_full_refund`, `submit_booking_review`, `submit_booking_complaint` | — | — | `GRANT EXECUTE` إلى `anon, authenticated, service_role` | — | — |
| `0005_agency_session_and_admin_rpcs.sql` | — | — | — | — | 34 دالة: 6 لجلسات ومصادقة الوكالة (**3 استُبدلت في 0013**)، 16 لعمليات الوكالة (**استُبدلت في 0007, 0009, 0015/0017, 0016, 0018**)، 12 للإدارة (**استُبدلت/حُذفت في 0007, 0009, 0013**) | — | — | `service_role` لدوال الجلسات والـ PIN و`register/login`؛ `authenticated, service_role` للبقية (**قُيّدت في 0010**) | — | — |
| `0006_realtime_and_cron_jobs.sql` | — | — | — | — | `karya_emit_booking_event`, `expire_stale_pending_bookings`, `get_operational_metrics` | `trg_bookings_broadcast_event` على `bookings` | — | `expire_stale_pending_bookings` -> `service_role`؛ `get_operational_metrics` -> `authenticated, service_role` (**قُيّدت في 0010**) | — | جدولة `pg_cron` (`karya-expire-pending-bookings`) إذا وُجد الامتداد |
| `0007_financial_hardening.sql` | تعديل `bookings` و`platform_banks` | +7 أعمدة في `bookings` (`transfer_reference`, `sender_account_name`, `transfer_channel_type`, `payment_rejection_reason`, `settled_at`, `retained_commission_amount`, `refunded_amount`)؛ +`channel_type` في `platform_banks` | `uniq_booking_bank_transfer_ref`؛ `bookings_settlement_equation_check` | — | حذف `submit_payment_receipt(5 args)` وإنشاء نسخة 8 معاملات (**0020/0021**)؛ حذف `admin_mark_payout_sent(3 args)` وإنشاء نسخة 4 معاملات؛ تحديث `guard_booking_update`, `transition_booking_status`, `agency_confirm_car_return`؛ إنشاء `settle_booking_internal`, `admin_reject_payment`, `admin_resolve_dispute`, `auto_complete_returned_bookings`, `admin_upsert_platform_bank`, `admin_toggle_platform_bank` | — | — | سحب SELECT لـ `customer_refund_rib` و`recipient_rib`؛ تقييد الداخلية إلى `service_role`؛ منح `admin_*` إلى `authenticated, service_role` (**قُيّدت في 0010**) | — | — |
| `0008_security_and_rls_verification.sql` | — | — | — | — | — | — | — | إعادة تأكيد صلاحيات الدوال والأعمدة (**أُدمجت في 0010**) | — | `SELECT log_audit_event(...)` لتسجيل `0008` |
| `0009_enforce_catalog_source_and_agency_car_integrity.sql` | تعديل `agency_cars` | `catalog_id SET NOT NULL` (مع توافق `NOT VALID` عند الحاجة) | `idx_agency_cars_catalog`؛ `agency_cars_catalog_id_not_null`, `agency_cars_seats_range_check`, `agency_cars_model_year_range_check`, `agency_cars_daily_price_valid_check` | استبدال FK لـ `agency_cars.catalog_id` إلى `agency_cars_catalog_id_fkey` (`ON DELETE RESTRICT`) | إنشاء `enforce_agency_car_catalog_integrity`؛ تحديث `admin_delete_catalog_car`, `agency_add_catalog_car` (**0018**), `agency_update_car` | `trg_enforce_agency_car_catalog_integrity` على `agency_cars` | — | سحب `PUBLIC/anon` ومنح `authenticated, service_role` (**قُيّدت في 0010**) | — | — |
| `0010_lockdown_permissions_and_rls_grants.sql` | — | — | — | — | — | — | — | سحب كل صلاحيات الجداول والأعمدة للـ 15 جدولاً من `PUBLIC, anon, authenticated`؛ منح `service_role`؛ منح `SELECT` مقيداً؛ حصر 47 دالة في `service_role` فقط؛ إبقاء `is_admin` و10 دوال عميل؛ سحب `rls_auto_enable`؛ `ALTER DEFAULT PRIVILEGES REVOKE EXECUTE` | — | — |
| `0011_distributed_rate_limiting.sql` | إنشاء `rate_limit_buckets` | 5 أعمدة (`rate_key`, `attempt_count`, `reset_at`, `blocked_until`, `updated_at`) | `rate_limit_buckets_attempt_count_check`, `rate_limit_buckets_key_length_check`, `idx_rate_limit_buckets_expiry` | — | `check_rate_limit`, `reset_rate_limit`, `cleanup_expired_rate_limits` | — | تفعيل RLS على `rate_limit_buckets` | `REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated`؛ جدول ودوال لـ `service_role` فقط | — | — |
| `0012_admin_sessions.sql` | إنشاء `admin_sessions` | 6 أعمدة | `token_hash UNIQUE`, `auth_mode CHECK`, `admin_sessions_token_hash_len`, `idx_admin_sessions_expires` | — | `register_admin_session`, `revoke_admin_session`, `cleanup_expired_admin_sessions` | — | تفعيل RLS على `admin_sessions` | جدول ودوال لـ `service_role` فقط | — | — |
| `0013_suspended_agency_enforcement.sql` | — | — | — | — | إنشاء `is_agency_suspended`؛ تحديث 6 دوال (`verify_agency_session_token`, `verify_agency_credentials`, `login_agency_by_phone`, `admin_verify_agency`, `admin_manage_agency_perks`, `admin_handle_complaint`) | — | — | `service_role` فقط للدوال الـ 7 | — | `SELECT log_audit_event(...)` لتسجيل `0013` |
| `0014_agency_profile_lifecycle_closure.sql` | — | — | — | — | إنشاء `agency_update_profile_v2` | — | — | `service_role` فقط | — | `SELECT log_audit_event(...)` لتسجيل `0014` |
| `0015_agency_account_closure_integrity.sql` | — | — | — | — | تحديث `agency_delete_account` (**استُبدلت في 0017**) | — | — | `service_role` فقط | — | — |
| `0016_agency_car_lifecycle_integrity.sql` | — | — | — | — | تحديث `agency_delete_car` (`FOR UPDATE` + حظر `disputed`) | — | — | `service_role` فقط | — | — |
| `0017_agency_account_closure_trigger_compat.sql` | — | — | — | — | تحديث `agency_delete_account` بضبط `karya.allow_internal_booking_mutation` مؤقتاً أثناء `DELETE` | — | — | `service_role` فقط | — | — |
| `0018_partner_deposit_policy.sql` | تعديل `agency_cars` | `deposit_amount DROP DEFAULT`؛ `COMMENT` على العمود والدالتين | — | — | استبدال `enforce_car_deposit_policy`؛ إنشاء `enforce_booking_deposit_policy`؛ تحديث `agency_add_catalog_car` (`p_deposit_amount DEFAULT NULL`) | إعادة إنشاء `trg_enforce_car_deposit_policy`؛ إنشاء `trg_enforce_booking_deposit_policy` | — | `service_role` فقط لـ `agency_add_catalog_car` | — | `UPDATE platform_settings WHERE id = 1` |
| `0019_remove_central_catalog_limit.sql` | — | — | — | — | حذف `enforce_catalog_max_limit()` | حذف `trg_car_catalog_max_limit` | — | — | — | إزالة سقف 50 موديلاً |
| `0020_enforce_payment_transfer_data.sql` | — | — | — | — | استبدال `submit_payment_receipt` (8 معاملات) لفرض مرجع التحويل واسم المرسل | — | — | منح `anon, authenticated, service_role` (**سُحبت في 0021**) | — | — |
| `0021_atomic_payment_receipt_submission.sql` | إنشاء `booking_receipt_submissions` | 8 أعمدة | `idempotency_key UNIQUE`, `request_hash CHECK`, `status CHECK`, `booking_receipt_submissions_completion_check`, `idx_booking_receipt_submissions_booking` | `booking_id -> bookings(id)` (`ON DELETE RESTRICT`) | إنشاء `submit_payment_receipt_atomic` (`SECURITY DEFINER`, `search_path = pg_catalog, public`, `lock_timeout = '2s'`, `statement_timeout = '8s'`) | — | تفعيل RLS على `booking_receipt_submissions` | سحب كل الصلاحيات على `booking_receipt_submissions` (حتى من `service_role`)؛ سحب `EXECUTE` لـ `submit_payment_receipt` من الجميع؛ منح `submit_payment_receipt_atomic` لـ `service_role` فقط | — | التحقق من وجود الملف وحجمه في `storage.objects` |

---

## 3. خطة التوزيع المعتمدة على ملفات Baseline الأربعة

التسمية المتسلسلة المعتمدة:
1. `20261212000000_baseline_01_core_schema.sql`
2. `20261212000100_baseline_02_business_logic.sql`
3. `20261212000200_baseline_03_policies_and_functions.sql`
4. `20261212000300_baseline_04_data_and_metadata.sql`

### الملف 1: `20261212000000_baseline_01_core_schema.sql`
**الهدف:** الامتدادات والجداول الأساسية والمرجعية والأمنية غير المعتمدة على جدول `bookings`، بتعريفاتها وأعمدتها وقيودها وفهارسها النهائية مباشرة:
- الامتدادات: `pgcrypto`, `btree_gist` (`0001`).
- `public.cities` (`0001`).
- `public.platform_admins` (`0001`).
- `public.platform_banks` (تشكيلة `0001` مدموجاً مع `channel_type` من `0007`).
- `public.platform_settings` (`0001`).
- `public.agencies` (`0001` + فهارسها الثلاثة).
- `public.agency_sessions` (`0001` + فهرساها).
- `public.admin_sessions` (`0012` + فهرسها).
- `public.rate_limit_buckets` (`0011` بتعريفه النهائي النظيف + قيود الـ `CHECK` + فهرس `idx_rate_limit_buckets_expiry`).
- `public.car_catalog` (`0001` + فهرس `idx_car_catalog_brand_model`).
- `public.agency_cars` (تشكيلة `0001` مدموجة مع `0009` [`catalog_id NOT NULL`, `ON DELETE RESTRICT`, القيود الـ 4، فهرس `idx_agency_cars_catalog`] ومع `0018` [بدون `DEFAULT` على `deposit_amount` + `COMMENT ON COLUMN`]).
- `public.idempotency_keys` (`0001` + فهرسها).
- `public.audit_logs` (`0001` + فهرساها).

### الملف 2: `20261212000100_baseline_02_business_logic.sql`
**الهدف:** جميع جداول الحجوزات والعمليات المالية والتجارية وما يرتبط بها عبر مفاتيح أجنبية تشير إلى `public.bookings`:
- **اعتمادية الترتيب:** توضع `agency_reviews` و`booking_complaints` هنا بعد `bookings` مباشرة لأن كلاً منهما يحتوي على `REFERENCES public.bookings(id)`.
- `public.bookings` (تشكيلة `0001` مدموجة مع الأعمدة الـ 7 من `0007` + قيد `bookings_settlement_equation_check` + فهرس `uniq_booking_bank_transfer_ref` + قيد GiST `bookings_no_overlapping_active_dates` + جميع الفهارس السبعة من `0001`).
- `public.booking_status_history` (`0001`).
- `public.payouts` (`0001`).
- `public.agency_reviews` (`0001`).
- `public.booking_complaints` (`0001`).
- `public.booking_receipt_submissions` (`0021`).

> **الثوابت المالية المحفوظة حرفياً:** العمولة الافتراضية `0.1000` (10%) قابلة للتخصيص عبر `agencies.commission_override`، تُحتسب على مبلغ الكراء فقط دون الضمانة، الضمانة مستقلة من 0 إلى 3000 درهم، `settle_booking_internal` وقيد `bookings_settlement_equation_check` يفرضان `retained_commission_amount + refunded_amount = commission_amount`، وقاعدة البيانات هي مصدر الحقيقة الوحيد.

### الملف 3: `20261212000200_baseline_03_policies_and_functions.sql`
**الهدف:** كافة دوال PostgreSQL/RPC والـ Triggers وRLS والصلاحيات (مرتبة حسب الاعتماديات):
1. تقييد المخطط والافتراضات: `REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated;` (`0011`) و`ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;` (`0010`).
2. الدوال المساعدة الأساسية والأمنية (المطلوبة لسياسات RLS والمحركات): `log_audit_event`, `is_admin`, `verify_admin_pin`, `is_admin_or_pin`, `get_agency_verification_status`, `is_agency_suspended` (`0013`), `recalculate_agency_trust_score`.
3. دوال الـ Triggers والـ Triggers الـ 10 النهائية (مع استبعاد `enforce_catalog_max_limit` و`trg_car_catalog_max_limit` المحذوفين في `0019`): `set_updated_at` (x4)، `compute_booking_return_at`، `enforce_car_deposit_policy` (`0018` + `COMMENT`)، `enforce_booking_deposit_policy` (`0018` + `COMMENT`)، `enforce_agency_car_catalog_integrity` (`0009`)، `guard_booking_update` (`0007`)، `karya_emit_booking_event` (`0006`).
4. محرك الحجوزات والتسوية بنسخته النهائية: `transition_booking_status` (`0007`), `settle_booking_internal` (`0007`).
5. دوال الجمهور والعميل (`0004`) + الدالة الذرية `submit_payment_receipt_atomic` (`0021`) + الدالة `submit_payment_receipt` بنسخة `0020` (مسحوبة الصلاحيات لاحقاً حسب قرار المالك).
6. دوال الوكالة (`0005` محدّثةً بنسخ `0007, 0009, 0013, 0014, 0016, 0017, 0018`).
7. دوال الإدارة والـ Cron والـ Rate Limiting وجلسات الإدارة (`0005, 0006, 0007, 0009, 0011, 0012, 0013`).
8. تفعيل RLS على الـ 18 جدولاً + السياسات الـ 18 من `0003` + سياسات `storage.objects` الـ 4 من `0003`.
9. مصفوفة `REVOKE/GRANT` الكاملة للجداول والأعمدة والدوال من `0010`, `0011`, `0012`, `0013`, `0014`, `0016`, `0017`, `0018`, `0021` (بما فيها سحب كل صلاحيات `booking_receipt_submissions` حتى من `service_role` وسحب `EXECUTE` لـ `submit_payment_receipt` من الجميع).

### الملف 4: `20261212000300_baseline_04_data_and_metadata.sql`
**الهدف:** البيانات الأولية وإعدادات Storage والبيانات الوصفية والمهام المجدولة:
- إنشاء/تحديث حاويات `storage.buckets` (`car-photos` و`payment-receipts`) من `0003`.
- جدولة `pg_cron` الاختيارية (`karya-expire-pending-bookings`) من `0006`.
- التحديث المشروط لـ `platform_settings` من `0018` (وملاحظة إدراج بيانات `seed.sql` المرجعية حسب قرار المالك أدناه).

---

## 4. نقاط القرار المفتوحة قبل الانتقال للمرحلة الثانية والثالثة

| # | البند | الخيارات | التوصية الهندسية |
|---|---|---|---|
| 1 | بيانات `supabase/seed.sql` مقابل `baseline_04` | (أ) إدراجها داخل `baseline_04` بـ `ON CONFLICT DO NOTHING` مع بقاء `seed.sql` Idempotent، أو (ب) إبقاء `seed.sql` فقط | **(أ)** لتجنب فشل تطبيق النظيف عند غياب `seed.sql` وضمان وجود `platform_settings(id=1)` للاختبار `05` |
| 2 | دالة `submit_payment_receipt` (نسخة `0020` المسحوبة صلاحياتها في `0021`) | (أ) الإبقاء عليها في `baseline_03` مع `REVOKE EXECUTE ... FROM PUBLIC, anon, authenticated, service_role`، أو (ب) حذفها | **(أ)** للحفاظ على التكافؤ البنيوي الكامل مع `0021` واجتياز الاختبارات `12` و`phase_receipt_atomic_contract` |
| 3 | سجلات التدقيق التاريخية (`0008`, `0013`, `0014`) | (أ) إغفالها في Baseline نظيف، أو (ب) تسجيل حدث إنشاء Baseline واحد في `baseline_04` | **(أ)** لأنها أحداث تشغيلية لتطبيق ترحيلات سابقة وليست بيانات نظام مطلوبة (مع توثيق هذا الفرق في مقارنة A/B) |
