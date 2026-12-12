# خطة توثيق ومراجعة إعادة هيكلة Supabase Migrations إلى Baseline آمن — Karya

- **تاريخ التوثيق والتحديث:** 2026-12-12
- **الحالة:** مراجعة ما قبل التنفيذ (Pre-Implementation Review) مكتملة — **لم تُنشأ ملفات Baseline الأربعة، ولم يُعدَّل أو يُحذف أي ملف Migration أو اختبار، بانتظار موافقة مالك المشروع**
- **مستوى الإثبات العام:** `SOURCE VERIFIED` (بناءً على الفحص المباشر لجميع الترحيلات `0001–0021`، وملف `supabase/seed.sql`، وملف `.github/workflows/ci.yml`، وملفات `supabase/test/*`، واختبارات Vitest الأربعة، وكود الخادم والواجهة؛ أما التشغيل الحي لـ PostgreSQL/Supabase CLI وبيئة Production فمصنفان `UNVERIFIED` لعدم توفر الأدوات محلياً وحظر الاتصال بـ Production).

---

## 1. نطاق المرحلة صفر (فحص المستودع والضوابط)

### 1.1 الجرد المصدري المرتبط بـ Supabase (`SOURCE VERIFIED`)
- **مسار الترحيلات:** `supabase/migrations/` ويضم **21 ملفاً** من `0001` إلى `0021`.
- **ملف البيانات الأولية:** `supabase/seed.sql` (بيانات تأسيسية مستقلة باستخدام `ON CONFLICT DO NOTHING` لـ 12 مدينة، 6 بنوك، صف `platform_settings` رقم `1`، و15 موديل كتالوج).
- **اختبارات قاعدة البيانات:** `supabase/test/` ويضم **15 ملفاً** (14 ملف `.sql` مرقمة `01` إلى `12` — مع وجود ملفين ببادئة `03_` هما `03_test_partner_deposit_policy.sql` و`03_test_security_and_rls.sql` وملف `phase_receipt_atomic_contract.sql` — إضافةً إلى `run_receipt_concurrency.sh`).
- **إعدادات CLI وCI:** لا يوجد ملف `supabase/config.toml` ملتزم داخل المستودع؛ ينشئه سير عمل `.github/workflows/ci.yml` تلقائياً عند التشغيل عبر `supabase init` (السطر 48) ثم `supabase start` (السطر 51) ثم `supabase db reset --local` (السطر 54) ثم تشغيل كل ملفات `supabase/test/*.sql` و`bash supabase/test/run_receipt_concurrency.sh`.
- **الوثائق المرجعية ذات الصلة:** `README.md`، `supabase/README.md`، `docs/karya-technical-references/05_DATABASE_AND_MIGRATIONS.md`، و`docs/karya-technical-references/07_FINANCIAL_POLICY.md`.

### 1.2 ملاحظات ومخاطر حرجة مكتشفة
1. **فجوة حالة Production (`SOURCE VERIFIED` من الوثائق / `UNVERIFIED` حياً في هذه الجلسة):** توثّق مراجع المستودع (`05_DATABASE_AND_MIGRATIONS.md` و`supabase/README.md`) أن `supabase_migrations.schema_migrations` في Production يحتوي على `0001–0020` فقط، بينما `0021_atomic_payment_receipt_submission.sql` اجتاز CI دون إثبات تطبيقه على Production. **يُحظر تطبيق Baseline أو استخدام `migration repair` على Production.**
2. **اختبارات Vitest تعتمد على ملفات الترحيلات الـ 16 الأولى:** تقرأ 4 ملفات في `src/lib/__tests__/` ملفات `0001–0016` حرفياً بالاسم والمحتوى (التفصيل في القسم 7).
3. **اعتماد اختبارات SQL على الدالة المسحوبة `submit_payment_receipt`:** يفحص `supabase/test/12_test_transfer_data_required.sql` تعريفها وتنفيذها بصلاحية المشرف مع تأكيد سحب `EXECUTE` من جميع الأدوار، كما يتحقق `phase_receipt_atomic_contract.sql` من سحب صلاحياتها إذا وُجدت.
4. **قيود بيئة الفحص المحلية:** تتوفر `node` و`npm` فقط؛ أدوات `supabase` CLI و`psql` و`docker` غير مثبتة محلياً (`UNVERIFIED` تنفيذياً للـ SQL محلياً).

---

## 2. المرحلة الأولى: جدول التتبع الكامل للترحيلات (0001–0021) (`SOURCE VERIFIED`)

| الملف | الجداول المنشأة / المعدّلة | الأعمدة المضافة / المعدّلة | القيود والفهارس | العلاقات (FK) | الدوال وRPC | Triggers | RLS Policies | صلاحيات GRANT / REVOKE | Storage | INSERT / UPDATE / تغييرات أخرى |
|---|---|---|---|---|---|---|---|---|---|---|
| `0001_extensions_and_core_tables.sql` | إنشاء 15 جدولاً: `cities`, `platform_admins`, `platform_banks`, `platform_settings`, `agencies`, `agency_sessions`, `car_catalog`, `agency_cars`, `bookings`, `booking_status_history`, `idempotency_keys`, `payouts`, `agency_reviews`, `booking_complaints`, `audit_logs` | الأعمدة الأساسية للجداول الـ 15 | PKs؛ UNIQUE؛ CHECKs؛ GiST `bookings_no_overlapping_active_dates`؛ 17 فهرساً منها `idx_agencies_phone_normalized` و`idx_car_catalog_brand_model` | علاقات `auth.users` و`agencies` و`agency_cars` و`car_catalog` (`ON DELETE SET NULL` عُدّلت في `0009`) و`platform_banks` و`bookings` و`payouts` (`ON DELETE RESTRICT`) | — | — | — | — | — | تفعيل `pgcrypto` و`btree_gist` |
| `0002_triggers_and_lifecycle_engine.sql` | — | — | — | — | 12 دالة: `log_audit_event`, `recalculate_agency_trust_score`, `set_updated_at`, `compute_booking_return_at`, `enforce_catalog_max_limit` (**حُذفت في 0019**), `enforce_car_deposit_policy` (**استُبدلت في 0018**), `verify_admin_pin`, `is_admin`, `is_admin_or_pin`, `get_agency_verification_status`, `guard_booking_update` (**استُبدلت في 0007**), `transition_booking_status` (**استُبدلت في 0007**) | 8 Triggers (`trg_*_updated_at` x4، `trg_bookings_compute_return_at`, `trg_car_catalog_max_limit` [**حُذف في 0019**], `trg_enforce_car_deposit_policy` [**أُعيد إنشاؤه في 0018**], `trg_guard_booking_update`) | — | — | — | — |
| `0003_rls_and_storage_hardening.sql` | تفعيل RLS على الجداول الـ 15 | — | — | — | — | — | 25 سياسة على 13 جدولاً + 4 سياسات على `storage.objects` | سحب أعمدة وجداول داخلية (**أُعيد ضبطها في 0010**) | حاويتا `car-photos` (public=true) و`payment-receipts` (public=false) بحد 5MB | `INSERT ... ON CONFLICT DO UPDATE` في `storage.buckets` |
| `0004_public_and_customer_rpcs.sql` | — | — | — | — | 10 دوال: `get_platform_settings`, `get_nearby_cars`, `create_booking`, `submit_payment_receipt` (5 معاملات، **حُذفت في 0007**), `cancel_pending_booking`, `get_customer_booking_by_phone`, `get_customer_bookings_by_token`, `request_full_refund`, `submit_booking_review`, `submit_booking_complaint` | — | — | `GRANT EXECUTE` إلى `anon, authenticated, service_role` | — | — |
| `0005_agency_session_and_admin_rpcs.sql` | — | — | — | — | 34 دالة (6 جلسات/مصادقة وكالة، 16 عمليات وكالة، 12 إدارة — حُدّث بعضها لاحقاً في `0007, 0009, 0013, 0014, 0015/0017, 0016, 0018`) | — | — | `service_role` للجلسات/PIN؛ `authenticated, service_role` للبقية (**قُيّدت في 0010**) | — | — |
| `0006_realtime_and_cron_jobs.sql` | — | — | — | — | `karya_emit_booking_event`, `expire_stale_pending_bookings`, `get_operational_metrics` | `trg_bookings_broadcast_event` على `bookings` | — | `expire_stale_pending_bookings` -> `service_role`؛ `get_operational_metrics` (**قُيّدت في 0010**) | — | جدولة `pg_cron` (`karya-expire-pending-bookings`) إذا وُجد الامتداد |
| `0007_financial_hardening.sql` | تعديل `bookings` و`platform_banks` | +7 أعمدة في `bookings`؛ +`channel_type` في `platform_banks` | `uniq_booking_bank_transfer_ref`؛ `bookings_settlement_equation_check` | — | حذف `submit_payment_receipt(5 args)` وإنشاء 8 args؛ حذف `admin_mark_payout_sent(3 args)` وإنشاء 4 args؛ تحديث `guard_booking_update`, `transition_booking_status`, `agency_confirm_car_return`؛ إنشاء `settle_booking_internal`, `admin_reject_payment`, `admin_resolve_dispute`, `auto_complete_returned_bookings`, `admin_upsert_platform_bank`, `admin_toggle_platform_bank` | — | — | سحب SELECT لـ `customer_refund_rib` و`recipient_rib`؛ تقييد الداخلية لـ `service_role`؛ منح `admin_*` (**قُيّدت في 0010**) | — | — |
| `0008_security_and_rls_verification.sql` | — | — | — | — | — | — | — | إعادة تأكيد صلاحيات الدوال والأعمدة (**أُدمجت في 0010**) | — | `SELECT log_audit_event(...)` |
| `0009_enforce_catalog_source_and_agency_car_integrity.sql` | تعديل `agency_cars` | `catalog_id SET NOT NULL` | `idx_agency_cars_catalog`؛ 4 CHECKs | `agency_cars_catalog_id_fkey` (`ON DELETE RESTRICT`) | `enforce_agency_car_catalog_integrity`؛ تحديث `admin_delete_catalog_car`, `agency_add_catalog_car` (**0018**), `agency_update_car` | `trg_enforce_agency_car_catalog_integrity` | — | منح `authenticated, service_role` (**قُيّدت في 0010**) | — | — |
| `0010_lockdown_permissions_and_rls_grants.sql` | — | — | — | — | — | — | — | سحب كل صلاحيات الجداول/الأعمدة من `PUBLIC, anon, authenticated`؛ منح `SELECT` مقيداً؛ حصر 47 دالة في `service_role`؛ سحب `rls_auto_enable`؛ `ALTER DEFAULT PRIVILEGES REVOKE EXECUTE` | — | — |
| `0011_distributed_rate_limiting.sql` | إنشاء `rate_limit_buckets` | 5 أعمدة | `rate_limit_buckets_attempt_count_check`, `rate_limit_buckets_key_length_check`, `idx_rate_limit_buckets_expiry` | — | `check_rate_limit`, `reset_rate_limit`, `cleanup_expired_rate_limits` | — | تفعيل RLS | `REVOKE CREATE ON SCHEMA public`؛ جدول ودوال لـ `service_role` فقط | — | — |
| `0012_admin_sessions.sql` | إنشاء `admin_sessions` | 6 أعمدة | `token_hash UNIQUE`, `auth_mode CHECK`, `admin_sessions_token_hash_len`, `idx_admin_sessions_expires` | — | `register_admin_session`, `revoke_admin_session`, `cleanup_expired_admin_sessions` | — | تفعيل RLS | جدول ودوال لـ `service_role` فقط | — | — |
| `0013_suspended_agency_enforcement.sql` | — | — | — | — | إنشاء `is_agency_suspended`؛ تحديث 6 دوال (`verify_agency_session_token`, `verify_agency_credentials`, `login_agency_by_phone`, `admin_verify_agency`, `admin_manage_agency_perks`, `admin_handle_complaint`) | — | — | `service_role` فقط للدوال الـ 7 | — | `SELECT log_audit_event(...)` |
| `0014_agency_profile_lifecycle_closure.sql` | — | — | — | — | إنشاء `agency_update_profile_v2` | — | — | `service_role` فقط | — | `SELECT log_audit_event(...)` |
| `0015_agency_account_closure_integrity.sql` | — | — | — | — | تحديث `agency_delete_account` (**استُبدلت في 0017**) | — | — | `service_role` فقط | — | — |
| `0016_agency_car_lifecycle_integrity.sql` | — | — | — | — | تحديث `agency_delete_car` | — | — | `service_role` فقط | — | — |
| `0017_agency_account_closure_trigger_compat.sql` | — | — | — | — | تحديث `agency_delete_account` | — | — | `service_role` فقط | — | — |
| `0018_partner_deposit_policy.sql` | تعديل `agency_cars` | `deposit_amount DROP DEFAULT`؛ `COMMENT` | — | — | استبدال `enforce_car_deposit_policy`؛ إنشاء `enforce_booking_deposit_policy`؛ تحديث `agency_add_catalog_car` | `trg_enforce_car_deposit_policy`, `trg_enforce_booking_deposit_policy` | — | `service_role` فقط لـ `agency_add_catalog_car` | — | `UPDATE platform_settings WHERE id = 1` |
| `0019_remove_central_catalog_limit.sql` | — | — | — | — | `DROP FUNCTION enforce_catalog_max_limit()` | `DROP TRIGGER trg_car_catalog_max_limit` | — | — | — | إزالة سقف 50 موديلاً |
| `0020_enforce_payment_transfer_data.sql` | — | — | — | — | استبدال `submit_payment_receipt` (8 args) | — | — | منح `anon, authenticated, service_role` (**سُحبت في 0021**) | — | — |
| `0021_atomic_payment_receipt_submission.sql` | إنشاء `booking_receipt_submissions` | 8 أعمدة | `idempotency_key UNIQUE`, `request_hash CHECK`, `status CHECK`, `booking_receipt_submissions_completion_check`, `idx_booking_receipt_submissions_booking` | `booking_id -> bookings(id)` (`ON DELETE RESTRICT`) | `submit_payment_receipt_atomic` (`SECURITY DEFINER`, `search_path = pg_catalog, public`, `lock_timeout = '2s'`, `statement_timeout = '8s'`) | — | تفعيل RLS | سحب كل صلاحيات `booking_receipt_submissions` (حتى من `service_role`)؛ سحب `submit_payment_receipt` من الجميع؛ منح `submit_payment_receipt_atomic` لـ `service_role` فقط | — | التحقق من `storage.objects` |

---

## 3. خطة التوزيع المصححة على ملفات Baseline الأربعة

> **تصحيح جوهري عن المسودة السابقة (قرار Seed):** يُبقى `supabase/seed.sql` **مستقلاً تماماً** خارج ملفات Migrations الأربعة ولا تُنسخ بياناته إلى `baseline_04`. في `baseline_04` تبقى فقط مكونات التهيئة غير المرتبطة بالبذور الاختيارية (Storage buckets + جدولة `pg_cron` الاختيارية + التحديث المشروط `UPDATE platform_settings ... WHERE id = 1` من `0018`).

1. **`20261212000000_baseline_01_core_schema.sql`**: الامتدادات (`pgcrypto`, `btree_gist`) + الجداول الأساسية/المرجعية/الأمنية الـ 12 (`cities`, `platform_admins`, `platform_banks` [مع `channel_type`], `platform_settings`, `agencies`, `agency_sessions`, `admin_sessions`, `rate_limit_buckets`, `car_catalog`, `agency_cars` [بـ `catalog_id NOT NULL`, `ON DELETE RESTRICT`, بدون `DEFAULT` على `deposit_amount`, مع `COMMENT ON COLUMN` وقيود `0009`], `idempotency_keys`, `audit_logs`) مع فهارسها النهائية.
2. **`20261212000100_baseline_02_business_logic.sql`**: الجداول الـ 6 المعتمدة على الحجوزات (`bookings` [مع أعمدة `0007` الـ 7 و`bookings_settlement_equation_check` و`uniq_booking_bank_transfer_ref` وقيد GiST والفهارس الـ 7], `booking_status_history`, `payouts`, `agency_reviews`, `booking_complaints`, `booking_receipt_submissions`)؛ مع **تقديم تصحيح أساسي لملاحظة `0010` في `baseline_03`**: سحب كل الصلاحيات يغطي الجداول الـ 18 جميعها وليس الـ 15 القديمة فقط.
3. **`20261212000200_baseline_03_policies_and_functions.sql`**: تقييد `SCHEMA public` و`ALTER DEFAULT PRIVILEGES`، جميع الدوال الـ 75 النشطة (دون الدوال الـ 3 المحذوفة في `0007`/`0019` مع الإبقاء على `submit_payment_receipt` 8-args مسحوبة الصلاحيات)، Triggers الـ 10 النهائية، تفعيل RLS على الجداول الـ 18، السياسات الـ 25 على الجداول الـ 13، سياسات `storage.objects` الـ 4، ومصفوفة `REVOKE`/`GRANT` الكاملة.
4. **`20261212000300_baseline_04_data_and_metadata.sql`**: حاويتا `storage.buckets` (`car-photos`, `payment-receipts`)، جدولة `pg_cron` الاختيارية (`karya-expire-pending-bookings`)، و`UPDATE public.platform_settings ... WHERE id = 1` المشروط من `0018` (متوافق idempotent مع غياب صف `id=1` قبل تشغيل `seed.sql` أو وجوده المسبق).

---

## 4. قرار Seed وإعدادات CI (`SOURCE VERIFIED` / `UNVERIFIED` محلياً)

- **عدم وجود `supabase/config.toml` في المستودع (`SOURCE VERIFIED`):** ينشئه `.github/workflows/ci.yml` لحظياً via `supabase init` (سطر 48) ثم يشغّل `supabase start` (سطر 51) و`supabase db reset --local` (سطر 54) قبل اختبارات `supabase/test/*.sql` و`run_receipt_concurrency.sh`.
- **سلوك `supabase db reset --local` (`SOURCE VERIFIED` من CI والاختبار `05` / `UNVERIFIED` محلياً):** يعتمد إعداد `supabase init` الافتراضي على تفعيل `[db.seed]` لمسار `./seed.sql` وتشغيله بعد تطبيق الترحيلات، والدليل المصادري على ذلك أن `05_test_platform_invariants_and_rpcs.sql` (سطر 14) يفترض وجود `platform_settings(id=1)` فور انتهاء `supabase db reset --local` دون أن يدرجه بنفسه.
- **حالة `platform_settings(id=1)` في `supabase/seed.sql` (`SOURCE VERIFIED`):** يُدرج السطر 30 القيم `(1, 2, false, 3000, 0.1000)` مع `ON CONFLICT (id) DO NOTHING` وتستكمل بقية الأعمدة بقيم الجدول الافتراضية المطابقة لما حدّثه `0018` (`deposit_options='[0, 1000, 2000, 3000]'`, `allow_zero_deposit=true`, `max_deposit_amount=3000`).
- **القرار النهائي:** يظل `supabase/seed.sql` مستقلاً ولا يُنسخ إلى `baseline_04`. عند فحص `Baseline` خارج `supabase db reset` (عبر `psql` مباشر مثلاً)، يجب تشغيل `supabase/seed.sql` بعد الترحيلات في بيئات الاختبار إذا تطلبت الاختبارات بيانات تأسيسية مثل `platform_settings(id=1)`.

---

## 5. الجرد النهائي الدقيق لـ RLS والسياسات والصلاحيات والدوال (`SOURCE VERIFIED`)

### 5.1 الجداول المفعّل عليها RLS (18 جدولاً)
- `cities`, `platform_admins`, `platform_banks`, `platform_settings`, `agencies`, `agency_sessions`, `car_catalog`, `agency_cars`, `bookings`, `booking_status_history`, `idempotency_keys`, `payouts`, `agency_reviews`, `booking_complaints`, `audit_logs` (`0003`)، إضافةً إلى `rate_limit_buckets` (`0011`)، `admin_sessions` (`0012`)، و`booking_receipt_submissions` (`0021`).

### 5.2 الجداول الـ 5 التي تملك RLS مفعّلاً وبلا أي سياسات (Default-Deny)
1. `public.agency_sessions` — رموز جلسات الوكالة المجزأة؛ تُدار حصرياً عبر `service_role`.
2. `public.idempotency_keys` — مفاتيح عدم التكرار للـ RPCs؛ تُقرأ وتُكتب داخلياً فقط.
3. `public.rate_limit_buckets` — عدادات الحد من الطلبات (`0011`)؛ مقصورة على `service_role`.
4. `public.admin_sessions` — بصمات جلسات الإدارة والإبطال (`0012`)؛ مقصورة على `service_role`.
5. `public.booking_receipt_submissions` — معاملات إرسال الوصل الذرية (`0021`)؛ مسحوبة الصلاحيات حتى من `service_role` ولا تُلمس إلا داخل `submit_payment_receipt_atomic`.

### 5.3 سياسات RLS الـ 25 على 13 جدولاً + سياسات `storage.objects` الـ 4 (`0003`)
| الجدول | اسم السياسة | العملية | الدور | `USING` | `WITH CHECK` |
|---|---|---|---|---|---|
| `cities` | `cities_public_read` | `SELECT` | `PUBLIC` | `is_active = true` | — |
| `platform_banks` | `platform_banks_public_read` | `SELECT` | `PUBLIC` | `is_active = true OR public.is_admin()` | — |
| `platform_banks` | `platform_banks_admin_all` | `ALL` | `PUBLIC` | `public.is_admin()` | `public.is_admin()` |
| `platform_settings` | `platform_settings_public_read` | `SELECT` | `PUBLIC` | `true` | — |
| `platform_settings` | `platform_settings_admin_all` | `ALL` | `PUBLIC` | `public.is_admin()` | `public.is_admin()` |
| `car_catalog` | `catalog_public_read` | `SELECT` | `PUBLIC` | `true` | — |
| `car_catalog` | `catalog_admin_all` | `ALL` | `PUBLIC` | `public.is_admin()` | `public.is_admin()` |
| `agency_reviews` | `agency_reviews_public_read` | `SELECT` | `PUBLIC` | `true` | — |
| `agency_reviews` | `agency_reviews_admin_all` | `ALL` | `PUBLIC` | `public.is_admin()` | `public.is_admin()` |
| `platform_admins` | `admins_self_read` | `SELECT` | `authenticated` | `auth.uid() = user_id OR (NULLIF(auth.jwt() ->> 'email', '') IS NOT NULL AND LOWER(email) = LOWER(auth.jwt() ->> 'email'))` | — |
| `audit_logs` | `audit_logs_admin_read` | `SELECT` | `PUBLIC` | `public.is_admin()` | — |
| `booking_status_history` | `booking_history_admin_read` | `SELECT` | `PUBLIC` | `public.is_admin()` | — |
| `booking_complaints` | `complaints_admin_all` | `ALL` | `PUBLIC` | `public.is_admin()` | `public.is_admin()` |
| `agencies` | `agencies_public_read_verified` | `SELECT` | `PUBLIC` | `verification_status = 'verified' OR owner_id = auth.uid() OR public.is_admin()` | — |
| `agencies` | `agencies_owner_insert` | `INSERT` | `PUBLIC` | — | `auth.uid() = owner_id AND verification_status = 'pending'` |
| `agencies` | `agencies_owner_update` | `UPDATE` | `PUBLIC` | `auth.uid() = owner_id OR public.is_admin()` | `public.is_admin() OR (auth.uid() = owner_id AND verification_status = public.get_agency_verification_status(id))` |
| `agency_cars` | `cars_public_read_available` | `SELECT` | `PUBLIC` | `(status = 'available' AND EXISTS (... verification_status = 'verified')) OR EXISTS (... owner_id = auth.uid()) OR public.is_admin()` | — |
| `agency_cars` | `cars_agency_insert` | `INSERT` | `PUBLIC` | — | `EXISTS (... a.id = agency_id AND a.owner_id = auth.uid())` |
| `agency_cars` | `cars_agency_update` | `UPDATE` | `PUBLIC` | `EXISTS (... owner_id = auth.uid()) OR public.is_admin()` | `EXISTS (... owner_id = auth.uid()) OR public.is_admin()` |
| `agency_cars` | `cars_agency_delete` | `DELETE` | `PUBLIC` | `EXISTS (... owner_id = auth.uid()) OR public.is_admin()` | — |
| `bookings` | `bookings_agency_read` | `SELECT` | `authenticated` | `status IN ('payment_verified','confirmed','ready_for_pickup','car_delivered','rental_in_progress') AND EXISTS (... owner_id = auth.uid())` | — |
| `bookings` | `bookings_customer_read` | `SELECT` | `authenticated` | `customer_user_id = auth.uid() OR (phone match) OR (email match)` | — |
| `bookings` | `bookings_admin_all` | `ALL` | `authenticated` | `public.is_admin()` | `public.is_admin()` |
| `payouts` | `payouts_agency_read` | `SELECT` | `PUBLIC` | `EXISTS (... owner_id = auth.uid()) OR public.is_admin()` | — |
| `payouts` | `payouts_admin_all` | `ALL` | `PUBLIC` | `public.is_admin()` | `public.is_admin()` |
| `storage.objects` | `car_photos_public_read` | `SELECT` | `PUBLIC` | `bucket_id = 'car-photos'` | — |
| `storage.objects` | `car_photos_admin_insert` | `INSERT` | `authenticated` | — | `bucket_id = 'car-photos' AND public.is_admin()` |
| `storage.objects` | `car_photos_admin_delete` | `DELETE` | `authenticated` | `bucket_id = 'car-photos' AND public.is_admin()` | — |
| `storage.objects` | `receipts_admin_read` | `SELECT` | `authenticated` | `bucket_id = 'payment-receipts' AND public.is_admin()` | — |

*(مجموع السياسات: **25 سياسة** على 13 جدولاً في `public` + **4 سياسات** على `storage.objects` = **29 سياسة**).*

### 5.4 مصفوفة `GRANT` / `REVOKE` على الجداول والأعمدة (`0010`, `0011`, `0012`, `0021`)
- **امتيازات الكتابة (`INSERT, UPDATE, DELETE`):** مسحوبة كلياً عن `PUBLIC` و`anon` و`authenticated` على جميع الجداول الـ 18 (دفاع عمقي حتى مع وجود سياسات `FOR INSERT/UPDATE/DELETE/ALL` في `0003`).
- **`service_role`:** يملك `GRANT ALL` على 17 جدولاً؛ ومحروم من جميع الصلاحيات (`REVOKE ALL`) على `public.booking_receipt_submissions` (`0021`).
- **القراءة الكاملة لـ `anon, authenticated`:** `cities`, `platform_banks`, `platform_settings`, `car_catalog`, `agency_cars`, `agency_reviews`.
- **القراءة الكاملة لـ `authenticated` فقط:** `booking_status_history`, `booking_complaints`, `audit_logs`.
- **القراءة المقيدة بالأعمدة (`Column-level SELECT`):**
  - `platform_admins` (`authenticated` فقط): `user_id, email, full_name, created_at` (يُحجب `pin_hash`).
  - `agencies` (`anon`): 18 عموداً عاماً (تُحجب `owner_id, pin_hash, bank_*, phone, whatsapp_phone, commercial_register, commission_override, strike_*, warning_count, cancelled_by_agency_count`).
  - `agencies` (`authenticated`): 22 عموداً (يُحجب `pin_hash, bank_*, commission_override, strike_*, warning_count, cancelled_by_agency_count`).
  - `bookings` (`authenticated` فقط): 60 عموداً (يُحجب `customer_refund_rib, customer_access_token_hash, receipt_url`؛ ولا يملك `anon` أي `SELECT`).
  - `payouts` (`authenticated` فقط): 12 عموداً (يُحجب `recipient_rib`).
- **صفر صلاحيات لـ `PUBLIC, anon, authenticated`:** `agency_sessions`, `idempotency_keys`, `rate_limit_buckets`, `admin_sessions`, `booking_receipt_submissions`.
- **حماية المخطط والافتراضات:** `REVOKE CREATE ON SCHEMA public FROM PUBLIC, anon, authenticated` (`0011`) و`ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC` (`0010`).

### 5.5 الدوال النهائية الـ 75 وصلاحياتها ومالكيها (`SOURCE VERIFIED` تعريفاً / `UNVERIFIED` مالك Production حياً)
- **الملكية (`OWNER`):** لم تُصدر الترحيلات أي `ALTER FUNCTION ... OWNER TO`؛ في CI وSupabase CLI تنشأ الدوال بمالك اتصال الترحيل (`postgres` / superuser)، وهو ما تعتمد عليه `submit_payment_receipt_atomic` للوصول لجدول `booking_receipt_submissions`؛ المالك الحي في Production يظل `UNVERIFIED`.
- **تغييرات الصلاحيات عبر السلسلة:** في `0009` مُنحت `admin_delete_catalog_car`, `agency_add_catalog_car`, `agency_update_car` لـ `authenticated, service_role` ثم حصرها `0010` في `service_role` فقط، وأكد `0018` حصر `agency_add_catalog_car` في `service_role` فقط. الدالة `submit_payment_receipt` (8 معاملات) فُتحت في `0020` ثم سُحبت من `PUBLIC, anon, authenticated, service_role` في `0021`.
- **التصنيف النهائي للدوال الـ 75 (مع حذف الدوال الـ 3: `submit_payment_receipt(5 args)`, `admin_mark_payout_sent(3 args)`, `enforce_catalog_max_limit()`):**
  1. **دوال Triggers (7 دوال غير مستدعاة عبر RPC مباشرة):** `set_updated_at()` (`INVOKER`, بلا `search_path`), `compute_booking_return_at()` (`INVOKER`, بلا `search_path`), `enforce_car_deposit_policy()` (`DEFINER`, `public`), `enforce_booking_deposit_policy()` (`DEFINER`, `public`), `enforce_agency_car_catalog_integrity()` (`DEFINER`, `public`), `guard_booking_update()` (`DEFINER`, `public`), `karya_emit_booking_event()` (`DEFINER`, `public`). *(تنبيه: في `Baseline` عند تطبيق `ALTER DEFAULT PRIVILEGES ... REVOKE EXECUTE ... FROM PUBLIC` قبل إنشاء دوال Triggers، تظل الـ Triggers تعمل لأن محرك PostgreSQL يستدعيها داخلياً، مع التحقق في اختبارات SQL).*
  2. **دوال RLS والمساعدة المتاحة لـ `anon, authenticated, service_role` (10 دوال):** `is_admin()` (`DEFINER`, `public`), `get_platform_settings()` (`DEFINER`, `public`), `get_nearby_cars(...)` (`DEFINER`, `public`), `create_booking(...)` (`DEFINER`, `public, extensions`), `cancel_pending_booking(...)` (`DEFINER`, `public`), `get_customer_booking_by_phone(...)` (`DEFINER`, `public`), `get_customer_bookings_by_token(...)` (`DEFINER`, `public, extensions`), `request_full_refund(...)` (`DEFINER`, `public`), `submit_booking_review(...)` (`DEFINER`, `public`), `submit_booking_complaint(...)` (`DEFINER`, `public`).
  3. **دالة RLS المتاحة لـ `authenticated, service_role` فقط (1 دالة):** `get_agency_verification_status(uuid)` (`DEFINER`, `public`).
  4. **دوال `service_role` فقط (56 دالة، جميعها `DEFINER` ما عدا `is_agency_suspended` فهي `IMMUTABLE SECURITY INVOKER`):**
     - الإدارة (16): `admin_get_dashboard_data`, `admin_verify_payment`, `admin_verify_agency` (`pg_catalog, public, extensions`), `admin_update_platform_settings`, `admin_manage_agency_perks` (`pg_catalog, public, extensions`), `admin_handle_complaint` (`pg_catalog, public, extensions`), `admin_reassign_booking`, `admin_allow_refund`, `admin_reset_agency_pin`, `admin_mark_payout_sent(4 args)`, `admin_upsert_catalog_car`, `admin_delete_catalog_car`, `admin_reject_payment`, `admin_resolve_dispute`, `admin_upsert_platform_bank`, `admin_toggle_platform_bank`.
     - الوكالة ومصادقتها (24): `create_agency_session`, `verify_agency_session_token` (`pg_catalog, public, extensions`), `revoke_agency_session`, `verify_agency_credentials` (`pg_catalog, public, extensions`), `register_agency_by_phone`, `login_agency_by_phone` (`pg_catalog, public, extensions`), `is_agency_suspended` (`INVOKER`, `pg_catalog, public`), `agency_get_cars`, `agency_add_catalog_car` (`0018`: `public, extensions`), `agency_update_car`, `agency_delete_car` (`pg_catalog, public, extensions`), `agency_update_profile`, `agency_update_profile_v2` (`pg_catalog, public, extensions`), `agency_change_pin`, `agency_delete_account` (`0017`: `pg_catalog, public, extensions`), `agency_get_bookings`, `agency_respond_precheck`, `agency_confirm_booking`, `agency_reject_booking`, `agency_mark_ready_for_pickup`, `agency_report_customer_issue`, `agency_confirm_car_delivery`, `agency_mark_rental_in_progress`, `agency_confirm_car_return`.
     - الدفع الذري والداخلية والـ Cron والحدود وجلسات الإدارة (16): `submit_payment_receipt_atomic` (`0021`: `pg_catalog, public`, `lock_timeout='2s'`, `statement_timeout='8s'`), `log_audit_event`, `recalculate_agency_trust_score`, `verify_admin_pin`, `is_admin_or_pin`, `transition_booking_status`, `settle_booking_internal`, `expire_stale_pending_bookings`, `auto_complete_returned_bookings`, `get_operational_metrics`, `check_rate_limit`, `reset_rate_limit`, `cleanup_expired_rate_limits`, `register_admin_session`, `revoke_admin_session`, `cleanup_expired_admin_sessions`.
  5. **دالة مسحوبة الصلاحيات كلياً من جميع الأدوار (1 دالة):** `submit_payment_receipt(uuid, text, uuid, text, text, text, text, text)` (`0020`/`0021`, `DEFINER`, `public`).
  - المجموع الكلي: `7 + 10 + 1 + 56 + 1 = 75` دالة نشطة في الحالة النهائية.

---

## 6. مراجعة دوال الدفع وإثبات التحويل (`0020` و`0021`) (`SOURCE VERIFIED`)

- **`submit_payment_receipt` (8 معاملات — `0020`):** `SECURITY DEFINER`, `SET search_path = public`؛ سحب `0021` صلاحية `EXECUTE` عنها من `PUBLIC, anon, authenticated, service_role` بالكامل. وجودها في `baseline_03` مع إبقائها مسحوبة الصلاحيات يحقق تكافؤ اختبارات `12_test_transfer_data_required.sql` و`phase_receipt_atomic_contract.sql`.
- **`submit_payment_receipt_atomic` (10 معاملات — `0021`):** `SECURITY DEFINER`, `SET search_path = pg_catalog, public`, `SET lock_timeout = '2s'`, `SET statement_timeout = '8s'`, وممنوحة حصرياً لـ `service_role`.
- **`booking_receipt_submissions`:** RLS مفعّل، صفر سياسات، و`REVOKE ALL` حتى من `service_role` (الوصول فقط من داخل الدالة بصلاحية المالك).
- **الضمانات الأمنية والتزامنية داخل المعاملة الواحدة:**
  1. فحص صيغ المدخلات (`KRY-...`، بصمات `64-hex`، مسار `receipts/<CODE>/<UUID>.(jpg|png|pdf)`، طول المرجع واسم المرسل `1..120`، وقناة الدفع).
  2. ترتيب القفل العالمي يبدأ بـ `SELECT ... FROM public.bookings WHERE id = p_booking_id FOR UPDATE` والتحقق من `booking_code` وتطابق `customer_access_token_hash` غير الفارغ (`42501`) **قبل أي قراءة لجدول `booking_receipt_submissions`**.
  3. قفل `booking_receipt_submissions FOR UPDATE`: رفض إعادة استخدام المفتاح لحجز أو حمولة مختلفة (`23505`)، إرجاع `response_json` المحفوظ عند `succeeded` (دون تغيير مسار الملف الأصلي)، ورفض صف `processing` العالق (`55P03`).
  4. التحقق بساعة PostgreSQL (`clock_timestamp()`) من `status = 'pending_payment'` وعدم انتهاء `expires_at`، ومن فعالية `platform_banks`.
  5. **التحقق الفعلي في `storage.objects`:** `bucket_id = 'payment-receipts'` و`name = v_clean_path` و`0 < (metadata ->> 'size')::NUMERIC <= 5242880` (`23514`).
  6. الإدراج عبر `ON CONFLICT (idempotency_key) DO NOTHING` مع إعادة الفحص والقفل عند التنافس، ثم ضبط `karya.allow_internal_booking_mutation = 'on'` وتحديث `bookings` (مع التقاط `unique_violation` على `uniq_booking_bank_transfer_ref` برمز `23505`) واستدعاء `transition_booking_status` وتحديث حالة `booking_receipt_submissions` إلى `succeeded`.
  7. التزامن مغطى باختبارات `supabase/test/run_receipt_concurrency.sh` (`SOURCE VERIFIED` وجوده / `UNVERIFIED` تشغيله محلياً).

---

## 7. خطة معالجة اختبارات Vitest الأربعة (للتنفيذ بعد الموافقة فقط)

| ملف الاختبار | ماذا يختبر الآن (تاريخ أم حالة نهائية؟) | التعديل المطلوب بعد إعادة الهيكلة | الحفاظ على التغطية ومنع النجاح الزائف (False Pass) |
|---|---|---|---|
| `src/lib/__tests__/karyaPolicyAndSecurity.test.ts` | الغالبية سلوك وتدقيق `src/`/`api/` وSQL؛ لكن الأسطر `364–426` (`0001–0006`) و`503–515` (`0007`) و`594–629` (`0008–0010`) و`731–796` (`0011`) تقرأ ملفات الترحيلات القديمة حرفياً، وبعضها يفحص كود الترحيل الترقوي التاريخي في `0011` (`pg_constraint` reconciliation و`idx_rate_limit_buckets_expiry_v2`) | إعادة توجيه قراءة مخططات الجداول/القيود/الدوال/الصلاحيات من `0001–0011` إلى `baseline_01..03`؛ واستبدال فحص منطق ترقية `0011` بفحص أن تعريف `rate_limit_buckets` و`check_rate_limit` في `baseline_01`/`03` يحافظ على القيود والفهارس و`search_path = pg_catalog, public` و`REVOKE CREATE ON SCHEMA public` | لا يُحذف أي `expect`؛ استبدال كل قيد/سياسة/GRANT بفحصها الصريح في `baseline_01..03`، والاعتماد الإلزامي على `06_test_permissions_and_rls_audit.sql` للتحقق الفعلي داخل PostgreSQL |
| `src/lib/__tests__/karyaAdminAuthClosure.test.ts` | الأقسام A/B تختبر مسارات ومعالجات الخادم سلوكياً؛ القسم C (سطر `547`) يقرأ `0012_admin_sessions.sql` ويثبت غياب `0012_admin_bootstrap_and_verification.sql` ويفحص `seed.sql` و`ADMIN_BOOTSTRAP_RUNBOOK.md` | تحديث قراءة جدول ودوال جلسات الإدارة من `0012_admin_sessions.sql` إلى `baseline_01` و`baseline_03` | الإبقاء على `expect(existsSync(...0012_admin_bootstrap...)).toBe(false)` وفحص `seed.sql` + منع أي `pin_hash` أو بريد إداري داخل Baseline |
| `src/lib/__tests__/karyaSuspendedAgencyEnforcement.test.ts` | الأسطر `387–995` محاكاة سلوكية شاملة؛ والأسطر `997–1058` تقرأ `0013_suspended_agency_enforcement.sql` حرفياً (بصيغة `pg_catalog, public, extensions` وفروع `admin_verify_agency` وإبطال `agency_sessions`) | تحويل فحوص SQL من `0013` إلى `baseline_03` على الدوال الست + `is_agency_suspended` مع فحص `07_test_suspended_agency_enforcement.sql` | التحقق من أجسام الدوال النهائية المستخلصة من `baseline_03` (خصوصاً `UPDATE public.agency_sessions SET revoked_at = NOW()` وعدم إحياء الجلسات المبطلة) |
| `src/lib/__tests__/karyaAgencyActionValidation.test.ts` | الأسطر `47–139` و`190–204` اختبارات وحدة للمعالجات؛ والأسطر `141–188` تقرأ `0014` و`0015` و`0016` حرفياً (علماً أن `0017` استبدل `agency_delete_account` بعد `0015`!) | توجيه الفحص نحو `baseline_03` للنسخ النهائية: `agency_update_profile_v2` (`0014`)، `agency_delete_car` (`0016`)، والنسخة النهائية `agency_delete_account` (`0017` مع `karya.allow_internal_booking_mutation`) | الحفاظ على فحص الترتيب المنطقي (`IF EXISTS` قبل `DELETE` في `agency_delete_account`، و`FOR UPDATE` ثم `bookings` ثم `DELETE` في `agency_delete_car`) داخل `baseline_03` |

---

## 8. التوافق المالي والتباينات الموثقة (`SOURCE VERIFIED`)

- **القواعد المحفوظة في المصدر الفعلي:**
  1. العمولة الافتراضية `platform_settings.default_commission_rate = 0.1000` (10%) ضمن `[0, 0.5000]` (`0001:56`).
  2. التخصيص لكل وكالة عبر `agencies.commission_override` (`0001:86`) وإدارته عبر `admin_manage_agency_perks` (`0013:300-304`؛ القيمة `<= 0` تعيدها إلى `NULL`).
  3. احتساب العمولة في `create_booking` (`0004:314-318`) على إجمالي الكراء فقط (`total_amount = daily_price * days`) مع استبعاد `deposit_amount` كلياً، وحساب `agency_payout_amount = total_amount - commission_amount`.
  4. استقلال الضمانة من `0` إلى `3000` درهم وتثبيتها بالمشغلات على `agency_cars` و`bookings` (`0018`).
  5. معادلة التسوية المحاسبية المحفوظة بقيد `bookings_settlement_equation_check` (`0007:31-32`) ودالة `settle_booking_internal` (`0007:252`): `retained_commission_amount + refunded_amount = commission_amount`.
  6. قاعدة البيانات مصدر الحقيقة الوحيد؛ الحسابات لا تفترض توزيعاً ثابتاً 90% للوكالة عند حساب المبالغ الفعلية.
- **تباينات وغموض موثقة (دون تعديل أي قاعدة الآن):**
  1. **غياب حد أعلى في SQL على `agencies.commission_override`:** جدول `agencies` ودالة `admin_manage_agency_perks` لا يفرضان `CHECK (commission_override <= 0.5000)` داخل SQL؛ الفحص يقع فقط في `src/server/adminHandlers.ts:681`.
  2. **الفرق بين SQL والواجهة في الحد الأدنى للعمولة العامة:** يقبل SQL قيمة `>= 0`، بينما يقيد `src/components/AdminConsole.tsx:2590` الإدخال بحد أدنى `0.05` (5%).
  3. **نصوص ثابتة تذكر `(10%)` و`(90%)` رغم تغيّر النسبة ديناميكياً:**
     - في SQL: رسالة الخطأ في `settle_booking_internal` (`0007:253`) تذكر `(10٪)` رغم أن الشرط يتحقق من `v_booking.commission_amount` الفعلي؛ وكذلك نصوص الملاحظات في `0004:527,811` و`0005:1274`.
     - في الواجهة: نصوص تسليم/ملخص في `MyBookingsView.tsx:83,84,736,1157,1166`, `AdminConsole.tsx:848,995,1030,1035,2076,2733`, `AgencyPortal.tsx:2958,3102`, `CustomerPortal.tsx:86-111`, `Footer.tsx:70,74,179,180`, و`App.tsx:652,658` تذكر `10%` أو `90%` حرفياً رغم عرضها للأرقام المحسوبة ديناميكياً من قاعدة البيانات.

---

## 9. مقارنة خطة الترحيل: المسار (A) مقابل المسار (B)

| المحور | المسار (A): إنشاء قاعدة جديدة باستخدام Baseline الأربعة | المسار (B): التعامل مع Production (`0001–0020` مسجلة، و`0021` غير مؤكدة) |
|---|---|---|
| **آلية التنفيذ** | تطبيق `baseline_01..04` بالترتيب ثم تشغيل `supabase/seed.sql` (أو عبر `supabase db reset --local`) | **ممنوع** تطبيق ملفات Baseline على قاعدة تحتوي تاريخ `0001–0020`، وممنوع استخدام `migration repair` أو حذف/تعديل سجل `schema_migrations` |
| **التكافؤ مع `0001–0021`** | تطابق بنيوي وأمني ووظيفي كامل مع الحالة النهائية لـ `0001–0021`؛ الاختلاف الوحيد هو غياب 3 صفوف تاريخية من `audit_logs` (`0008, 0013, 0014`) لأنها سجلات تنفيذ تاريخية لا تؤثر على سلوك النظام | يتطلب أولاً **فحص Preflight للقراءة فقط** على Production للتحقق من وجود/تعريفات `0011–0020` و`0021` ومن مالكي الدوال وتفعيل مشغلات `0018`، ثم تطبيق الترحيل الأمامي المفقود (`0021`) وفق سجل Append-Only |
| **وضع `0021`** | مدمج أصلاً في `baseline_02` (`booking_receipt_submissions`) و`baseline_03` (`submit_payment_receipt_atomic` وسحب صلاحية الدالة القديمة) | إن ثبت عدم تطبيق `0021` في Production، يُطبق `0021` فقط كترحيل أمامي قبل أي دمج لسجل Baseline، ويُختبر عقد `phase_receipt_atomic_contract.sql` بدون بيانات كتابية ضارة |

---

## 10. المخاطر المتبقية والفحوص غير المنفذة

### 10.1 المخاطر المتبقية
1. عدم تطابق بعض التعريفات الحية التاريخية في Production مع المصدر كما أشار `05_DATABASE_AND_MIGRATIONS.md` §5.3 و§8.2 (مثلاً اختلافات `0011` أو عدم اكتمال تدقيق الدوال ومشغلات `0018`).
2. اعتماد اختبارات Vitest الأربعة ومشاريع التوثيق على أسماء `0001–0021` حتى اعتماد تحديثها بعد تنفيذ Baseline.
3. وجود نصوص UI/SQL تذكر `10%`/`90%` وبقاء حد `0.50` لـ `commission_override` في طبقة الخادم فقط دون `CHECK` في SQL.
4. أي حذف مبكر لـ `0001–0021` قبل مطابقة حالة Production وموافقة المالك سيعرض بيئة Production لعدم تطابق `schema_migrations` مستقبلاً.

### 10.2 الفحوص التي لم يمكن تنفيذها (`UNVERIFIED`)
1. تشغيل `supabase db reset --local` محلياً وتنفيذ مصفوفة اختبارات `supabase/test/*.sql` الـ 14 و`run_receipt_concurrency.sh` (لغياب `supabase` CLI و`psql` و`docker` محلياً).
2. مقارنة التكافؤ الآلي (`pg_dump --schema-only`) بين تطبيق `0001–0021` وتطبيق `baseline_01..04`.
3. فحص Production الحي (القراءة فقط) لجدول `supabase_migrations.schema_migrations`، ومالك الدوال (`pg_proc.proowner`)، وتعريفات الدوال وACL و`proconfig`، وحالة تفعيل Triggers، و`storage.buckets`، و`pg_cron`.

