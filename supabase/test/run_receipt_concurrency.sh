#!/usr/bin/env bash
set -euo pipefail

: "${DB_URL:?DB_URL must point to the isolated local Supabase PostgreSQL database}"

PSQL=(psql "$DB_URL" -X -q -v ON_ERROR_STOP=1 -v VERBOSITY=verbose)
WORK_DIR="$(mktemp -d)"
FIXTURE_TABLE="public.karya_receipt_concurrency_fixtures"

cleanup() {
  "${PSQL[@]}" -c "DROP TABLE IF EXISTS ${FIXTURE_TABLE};" >/dev/null 2>&1 || true
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

echo "Preparing isolated booking and Storage fixtures through create_booking()..."
"${PSQL[@]}" <<'SQL'
DROP TABLE IF EXISTS public.karya_receipt_concurrency_fixtures;
CREATE TABLE public.karya_receipt_concurrency_fixtures (
  fixture_no INTEGER PRIMARY KEY,
  booking_id UUID NOT NULL,
  booking_code TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  bank_id UUID NOT NULL,
  receipt_path TEXT NOT NULL
);

DO $$
DECLARE
  v_agency UUID;
  v_catalog UUID;
  v_car UUID;
  v_bank UUID;
  v_created RECORD;
  v_no INTEGER;
  v_path TEXT;
BEGIN
  SELECT id INTO v_bank
    FROM public.platform_banks
   WHERE is_active = true
   ORDER BY sort_order, code
   LIMIT 1;

  IF v_bank IS NULL THEN
    INSERT INTO public.platform_banks (
      code, short_name, display_name_ar, account_holder_name, rib, is_active, sort_order
    )
    VALUES (
      'CONCURRENCY_TEST_BANK',
      'TEST BANK',
      'بنك اختبار التزامن',
      'Karya Concurrency Test',
      '000 000 0000000000000000 01',
      true,
      99
    )
    ON CONFLICT (code) DO UPDATE SET is_active = true
    RETURNING id INTO v_bank;
  END IF;

  INSERT INTO public.agencies (name, phone, city, verification_status, restriction_level)
  VALUES ('Karya receipt concurrency test agency', '0698000001', 'Fes', 'verified', 'none')
  RETURNING id INTO v_agency;

  INSERT INTO public.car_catalog (brand, model, category, seats, default_fuel, default_transmission)
  VALUES ('KaryaConcurrency', 'ReceiptTest', 'Économique', 5, 'diesel', 'manual')
  RETURNING id INTO v_catalog;

  FOR v_no IN 1..9 LOOP
    INSERT INTO public.agency_cars (
      agency_id, catalog_id, brand, model, daily_price, deposit_amount,
      city, status, primary_image_url
    )
    VALUES (
      v_agency, v_catalog, 'KaryaConcurrency', 'ReceiptTest',
      250.00, 0, 'Fes', 'available', 'https://example.invalid/receipt-test.jpg'
    )
    RETURNING id INTO v_car;

    SELECT *
      INTO STRICT v_created
      FROM public.create_booking(
        p_agency_car_id := v_car,
        p_customer_name := 'Concurrency Customer ' || v_no,
        p_customer_cin := 'KRYCONCIN' || lpad(v_no::text, 3, '0'),
        p_customer_phone := '0698111' || lpad(v_no::text, 4, '0'),
        p_days := 3,
        p_delivery_at := clock_timestamp() + make_interval(days => 30 + v_no * 5),
        p_platform_bank_id := v_bank,
        p_customer_license_number := 'KRYLIC' || lpad(v_no::text, 3, '0'),
        p_customer_license_issue_date := DATE '2020-01-01',
        p_pickup_location := 'Fes',
        p_idempotency_key := 'receipt-concurrency-fixture-' || v_no
      );

    v_path := 'receipts/' || v_created.booking_code || '/' ||
              'aaaaaaaa-aaaa-4aaa-8aaa-' || lpad(v_no::text, 12, '0') || '.jpg';

    INSERT INTO storage.objects (bucket_id, name, metadata)
    VALUES ('payment-receipts', v_path, jsonb_build_object('size', 1024));

    INSERT INTO public.karya_receipt_concurrency_fixtures (
      fixture_no, booking_id, booking_code, token_hash, bank_id, receipt_path
    )
    VALUES (
      v_no,
      v_created.booking_id,
      v_created.booking_code,
      encode(extensions.digest(v_created.customer_access_token, 'sha256'), 'hex'),
      v_bank,
      v_path
    );
  END LOOP;
END;
$$;
SQL

fixture() {
  "${PSQL[@]}" -At -F '|' -c "
    SELECT booking_id, booking_code, token_hash, bank_id, receipt_path
      FROM ${FIXTURE_TABLE}
     WHERE fixture_no = $1
  "
}

submit() {
  local no="$1" idem="$2" request_hash="$3" transfer_ref="$4"
  local row booking_id booking_code token_hash bank_id receipt_path
  row="$(fixture "$no")"
  IFS='|' read -r booking_id booking_code token_hash bank_id receipt_path <<< "$row"
  "${PSQL[@]}" -c "
    SELECT public.submit_payment_receipt_atomic(
      '$booking_id'::uuid,
      '$booking_code',
      '$token_hash',
      '$bank_id'::uuid,
      '$receipt_path',
      '$idem',
      '$request_hash',
      '$transfer_ref',
      'Karya concurrency test',
      'bank'
    );
  "
}

run_pair() {
  local label="$1"
  shift
  local -a args1=("$1" "$2" "$3" "$4")
  shift 4
  local -a args2=("$1" "$2" "$3" "$4")
  local log1="$WORK_DIR/${label}-1.log"
  local log2="$WORK_DIR/${label}-2.log"

  submit "${args1[@]}" >"$log1" 2>&1 &
  local pid1=$!
  submit "${args2[@]}" >"$log2" 2>&1 &
  local pid2=$!

  local status1=0 status2=0
  wait "$pid1" || status1=$?
  wait "$pid2" || status2=$?
  printf '%s\n' "$status1" "$status2"
}

expect_both_success() {
  local label="$1" statuses="$2"
  if [[ "$statuses" != $'0\n0' ]]; then
    echo "FAIL: $label expected both concurrent calls to succeed."
    cat "$WORK_DIR/${label}-1.log" "$WORK_DIR/${label}-2.log"
    exit 1
  fi
  echo "PASS: $label"
}

expect_one_conflict() {
  local label="$1" statuses="$2" expected_code="$3"
  local first second
  first="$(printf '%s\n' "$statuses" | sed -n '1p')"
  second="$(printf '%s\n' "$statuses" | sed -n '2p')"
  if ! { [[ "$first" == 0 && "$second" != 0 ]] || [[ "$first" != 0 && "$second" == 0 ]]; }; then
    echo "FAIL: $label expected exactly one successful call and one conflict."
    cat "$WORK_DIR/${label}-1.log" "$WORK_DIR/${label}-2.log"
    exit 1
  fi
  if ! grep -q "$expected_code" "$WORK_DIR/${label}-1.log" "$WORK_DIR/${label}-2.log"; then
    echo "FAIL: $label did not return the expected PostgreSQL SQLSTATE $expected_code."
    cat "$WORK_DIR/${label}-1.log" "$WORK_DIR/${label}-2.log"
    exit 1
  fi
  echo "PASS: $label (one success, one SQLSTATE $expected_code)"
}

echo "Race 1: same booking + same idempotency key + same payload."
statuses="$(run_pair same-key-same-booking \
  1 "$(printf 'a%.0s' {1..64})" "$(printf '1%.0s' {1..64})" 'RACE-SAME-KEY' \
  1 "$(printf 'a%.0s' {1..64})" "$(printf '1%.0s' {1..64})" 'RACE-SAME-KEY')"
expect_both_success same-key-same-booking "$statuses"

echo "Race 2: same global idempotency key reused by two different bookings."
statuses="$(run_pair same-key-cross-booking \
  2 "$(printf 'b%.0s' {1..64})" "$(printf '2%.0s' {1..64})" 'RACE-CROSS-BOOKING' \
  3 "$(printf 'b%.0s' {1..64})" "$(printf '2%.0s' {1..64})" 'RACE-CROSS-BOOKING')"
expect_one_conflict same-key-cross-booking "$statuses" '23505'

echo "Race 3: two different idempotency keys submitted for the same booking."
statuses="$(run_pair different-keys-same-booking \
  4 "$(printf 'c%.0s' {1..64})" "$(printf '3%.0s' {1..64})" 'RACE-DIFFERENT-KEY-1' \
  4 "$(printf 'd%.0s' {1..64})" "$(printf '4%.0s' {1..64})" 'RACE-DIFFERENT-KEY-2')"
expect_one_conflict different-keys-same-booking "$statuses" '23514'

echo "Race 4: duplicate transfer reference on the same platform bank."
statuses="$(run_pair duplicate-transfer-reference \
  5 "$(printf 'e%.0s' {1..64})" "$(printf '5%.0s' {1..64})" 'RACE-DUPLICATE-TRANSFER' \
  6 "$(printf 'f%.0s' {1..64})" "$(printf '6%.0s' {1..64})" 'RACE-DUPLICATE-TRANSFER')"
expect_one_conflict duplicate-transfer-reference "$statuses" '23505'

echo "Recovery check: terminate the client session after commit, then replay the same key."
row="$(fixture 7)"
IFS='|' read -r booking_id booking_code token_hash bank_id receipt_path <<< "$row"
idem="$(printf '7%.0s' {1..64})"
request_hash="$(printf '8%.0s' {1..64})"
{
  printf '\\o /dev/null\n'
  printf "SELECT public.submit_payment_receipt_atomic('%s'::uuid, '%s', '%s', '%s'::uuid, '%s', '%s', '%s', 'RACE-UNKNOWN-OUTCOME', 'Karya concurrency test', 'bank');\n" \
    "$booking_id" "$booking_code" "$token_hash" "$bank_id" "$receipt_path" "$idem" "$request_hash"
  printf "SELECT pg_sleep(30);\n"
} | "${PSQL[@]}" >/dev/null 2>&1 &
drop_pid=$!

submission_status=""
for attempt in {1..100}; do
  submission_status="$("${PSQL[@]}" -At -c "SELECT status FROM public.booking_receipt_submissions WHERE idempotency_key = '$idem';")"
  if [[ "$submission_status" == "succeeded" ]]; then
    break
  fi
  sleep 0.1
done

if [[ "$submission_status" != "succeeded" ]]; then
  kill "$drop_pid" >/dev/null 2>&1 || true
  wait "$drop_pid" >/dev/null 2>&1 || true
  echo "FAIL: could not observe the committed receipt submission before client termination."
  exit 1
fi

# The first RPC has committed. Terminate its still-open client session while it
# is waiting on a separate statement; the RPC result is intentionally discarded.
kill "$drop_pid" >/dev/null 2>&1 || true
wait "$drop_pid" >/dev/null 2>&1 || true

replay="$(submit 7 "$idem" "$request_hash" 'RACE-UNKNOWN-OUTCOME')"
if ! grep -q '"ok": true' <<< "$replay"; then
  echo "FAIL: replay after client-session termination did not recover the committed result."
  printf '%s\\n' "$replay"
  exit 1
fi
echo "PASS: client session terminated after commit; same-key replay recovered the committed result."

echo "Race 5: admin rejection versus receipt resubmission on a previously uploaded booking."
submit 8 "$(printf '9%.0s' {1..64})" "$(printf '9%.0s' {1..64})" 'ADMIN-REJECT-INITIAL' >/dev/null
row="$(fixture 8)"
IFS='|' read -r booking_id booking_code token_hash bank_id receipt_path <<< "$row"
admin_log="$WORK_DIR/admin-reject-race-admin.log"
receipt_log="$WORK_DIR/admin-reject-race-receipt.log"
(
  "${PSQL[@]}" -c "
    BEGIN;
    SELECT set_config('karya.server_admin_verified', 'on', true);
    SELECT public.admin_reject_payment('$booking_id'::uuid, 'Concurrency rejection test', NULL);
    COMMIT;
  "
) >"$admin_log" 2>&1 &
admin_pid=$!
(
  "${PSQL[@]}" -c "
    SELECT public.submit_payment_receipt_atomic(
      '$booking_id'::uuid,
      '$booking_code',
      '$token_hash',
      '$bank_id'::uuid,
      '$receipt_path',
      '$(printf '0%.0s' {1..64})',
      '$(printf 'a%.0s' {1..64})',
      'ADMIN-REJECT-RACE-RESUBMIT',
      'Karya concurrency test',
      'bank'
    );
  "
) >"$receipt_log" 2>&1 &
receipt_pid=$!
admin_status=0
receipt_status=0
wait "$admin_pid" || admin_status=$?
wait "$receipt_pid" || receipt_status=$?
if [[ "$admin_status" != 0 ]]; then
  echo "FAIL: admin rejection did not complete successfully."
  cat "$admin_log" "$receipt_log"
  exit 1
fi
if [[ "$receipt_status" != 0 ]] && ! grep -q '23514' "$receipt_log"; then
  echo "FAIL: receipt resubmission failed with an unexpected SQLSTATE."
  cat "$admin_log" "$receipt_log"
  exit 1
fi
final_status="$("${PSQL[@]}" -At -c "SELECT status FROM public.bookings WHERE id = '$booking_id'::uuid;")"
if [[ "$receipt_status" == 0 && "$final_status" != "payment_uploaded" ]]; then
  echo "FAIL: successful resubmission did not leave the booking in payment_uploaded."
  cat "$admin_log" "$receipt_log"
  exit 1
fi
if [[ "$receipt_status" != 0 && "$final_status" != "pending_payment" ]]; then
  echo "FAIL: rejected resubmission did not leave the admin-rejected booking in pending_payment."
  cat "$admin_log" "$receipt_log"
  exit 1
fi
echo "PASS: admin rejection won the initial state transition; receipt resubmission outcome=$([[ "$receipt_status" == 0 ]] && echo accepted-after-rejection || echo rejected-before-rejection), final_status=$final_status."

echo "Race 6: stale-booking expiry versus receipt submission."
"${PSQL[@]}" -c "
  UPDATE public.bookings
     SET expires_at = clock_timestamp() - INTERVAL '1 second'
   WHERE id = (SELECT booking_id FROM ${FIXTURE_TABLE} WHERE fixture_no = 9)
     AND status = 'pending_payment';
"
row="$(fixture 9)"
IFS='|' read -r booking_id booking_code token_hash bank_id receipt_path <<< "$row"
expiry_log="$WORK_DIR/stale-expiry-race-expiry.log"
stale_submit_log="$WORK_DIR/stale-expiry-race-submit.log"
(
  "${PSQL[@]}" -c "SELECT public.expire_stale_pending_bookings(100);"
) >"$expiry_log" 2>&1 &
expiry_pid=$!
(
  "${PSQL[@]}" -c "
    SELECT public.submit_payment_receipt_atomic(
      '$booking_id'::uuid,
      '$booking_code',
      '$token_hash',
      '$bank_id'::uuid,
      '$receipt_path',
      '$(printf '1%.0s' {1..64})',
      '$(printf 'b%.0s' {1..64})',
      'STALE-EXPIRY-RACE',
      'Karya concurrency test',
      'bank'
    );
  "
) >"$stale_submit_log" 2>&1 &
stale_submit_pid=$!
expiry_status=0
stale_submit_status=0
wait "$expiry_pid" || expiry_status=$?
wait "$stale_submit_pid" || stale_submit_status=$?
if [[ "$expiry_status" != 0 ]]; then
  echo "FAIL: stale-booking expiry worker failed."
  cat "$expiry_log" "$stale_submit_log"
  exit 1
fi
if [[ "$stale_submit_status" == 0 ]] || ! grep -q '23514' "$stale_submit_log"; then
  echo "FAIL: an expired booking accepted a receipt or failed with an unexpected SQLSTATE."
  cat "$expiry_log" "$stale_submit_log"
  exit 1
fi
final_status="$("${PSQL[@]}" -At -c "SELECT status FROM public.bookings WHERE id = '$booking_id'::uuid;")"
if [[ "$final_status" != "cancelled" ]]; then
  echo "FAIL: expired booking did not finish in cancelled state (actual=$final_status)."
  cat "$expiry_log" "$stale_submit_log"
  exit 1
fi
echo "PASS: stale expiry and receipt submission raced; expired booking remained cancelled and receipt was rejected."

echo "All multi-session receipt-submission checks passed."
