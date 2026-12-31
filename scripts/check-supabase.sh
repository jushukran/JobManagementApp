#!/usr/bin/env bash
# Checks a live Supabase project from the outside, as an anonymous visitor, using the URL and key in
# .env. Read-only: it never signs up, writes, or uses a secret key.
#
# It confirms: the key works; every app table exists and shows nothing to anonymous visitors (RLS);
# key functions exist but refuse anonymous callers; and reports the email-confirmation setting.
#
# Usage: scripts/check-supabase.sh        Exit code 0 = all good.
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="${ENV_FILE:-$ROOT/.env}"
if [[ ! -f "$ENV_FILE" ]]; then
  echo "No .env found. Copy .env.example to .env and fill in your project URL and publishable key." >&2
  exit 1
fi
URL="$(grep -E '^EXPO_PUBLIC_SUPABASE_URL=' "$ENV_FILE" | tail -1 | cut -d= -f2- | tr -d '"'"'"' \r')"
KEY="$(grep -E '^EXPO_PUBLIC_SUPABASE_KEY=' "$ENV_FILE" | tail -1 | cut -d= -f2- | tr -d '"'"'"' \r')"
URL="${URL%/}"
if [[ -z "$URL" || -z "$KEY" || "$URL" == *your-project-ref* || "$KEY" == *xxx* ]]; then
  echo "Fill in EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_KEY in .env first." >&2
  exit 1
fi

# The app bundles this key for everyone to read: refuse anything that bypasses row-level security.
if [[ "$KEY" == sb_secret_* ]]; then
  echo "STOP: .env holds a SECRET key (sb_secret_…). Use the publishable key (sb_publishable_…) instead," >&2
  echo "and rotate the secret key in the dashboard if this file was ever shared or committed." >&2
  exit 1
fi
AUTH_HEADER=()
if [[ "$KEY" == eyJ* ]]; then
  payload="$(cut -d. -f2 <<<"$KEY" | tr '_-' '/+')"
  while (( ${#payload} % 4 )); do payload+="="; done
  role="$(base64 -d <<<"$payload" 2>/dev/null | grep -o '"role" *: *"[a-z_]*"' | grep -o '[a-z_]*"$' | tr -d '"')"
  if [[ "$role" == "service_role" ]]; then
    echo "STOP: .env holds the service_role key. Use the anon/publishable key instead, and rotate" >&2
    echo "the service_role key if this file was ever shared or committed." >&2
    exit 1
  fi
  # Legacy anon keys are JWTs and also go in Authorization; publishable keys must not.
  AUTH_HEADER=(-H "Authorization: Bearer $KEY")
fi

PASS=0
FAIL=0
ok()   { echo "ok    $*"; PASS=$((PASS + 1)); }
bad()  { echo "FAIL  $*"; FAIL=$((FAIL + 1)); }
note() { echo "note  $*"; }

# request METHOD PATH [BODY] → sets STATUS and BODY
request() {
  local method="$1" path="$2" data="${3:-}" out
  if [[ -n "$data" ]]; then
    out="$(curl -sS -m 20 -X "$method" "$URL$path" -H "apikey: $KEY" ${AUTH_HEADER[@]+"${AUTH_HEADER[@]}"} \
           -H 'Content-Type: application/json' --data "$data" -w $'\n%{http_code}' 2>&1)" || { STATUS=000; BODY="$out"; return; }
  else
    out="$(curl -sS -m 20 -X "$method" "$URL$path" -H "apikey: $KEY" ${AUTH_HEADER[@]+"${AUTH_HEADER[@]}"} -w $'\n%{http_code}' 2>&1)" \
      || { STATUS=000; BODY="$out"; return; }
  fi
  STATUS="${out##*$'\n'}"
  BODY="${out%$'\n'*}"
}

echo "Checking $URL"

request GET /auth/v1/settings
if [[ "$STATUS" == 200 ]]; then
  ok "project reachable and key accepted"
  if grep -q '"mailer_autoconfirm" *: *true' <<<"$BODY"; then
    note "email confirmation is OFF (fine for testing; turn it on before real customers sign up)"
  else
    note "email confirmation is ON: new users must click the emailed link before signing in"
  fi
  if grep -q '"disable_signup" *: *true' <<<"$BODY"; then
    bad "sign-ups are disabled (Authentication → Sign In / Providers → allow new users)"
  fi
else
  bad "auth settings returned HTTP $STATUS. Check the URL and key. ${BODY:0:200}"
  echo "Stopping: nothing else can be checked without a working key."
  exit 1
fi

TABLES=(profiles clients properties jobs job_assignments job_checklist_items checklist_templates checklist_template_items recurrences
        time_entries job_photos business_settings quotes invoices line_items payments pay_statements
        contractor_agreements agreement_acceptances booking_requests access_log)
for t in "${TABLES[@]}"; do
  request GET "/rest/v1/$t?select=*&limit=1"
  if [[ "$STATUS" == 200 && "$BODY" == "[]" ]]; then
    ok "table $t exists and shows nothing to anonymous visitors"
  elif [[ "$STATUS" == 200 ]]; then
    bad "table $t is readable anonymously! Row-level security is not protecting it: ${BODY:0:120}"
  elif grep -q 'PGRST205\|does not exist\|Could not find the table' <<<"$BODY"; then
    bad "table $t is missing; run scripts/apply-migrations.sh"
  else
    bad "table $t: HTTP $STATUS ${BODY:0:160}"
  fi
done

# Each function must exist (not PGRST202) and refuse anonymous callers.
check_rpc() {
  local fn="$1" args="$2"
  request POST "/rest/v1/rpc/$fn" "$args"
  if grep -q 'PGRST202\|Could not find the function' <<<"$BODY"; then
    bad "function $fn is missing; run scripts/apply-migrations.sh"
  elif [[ "$STATUS" == 401 || "$STATUS" == 403 ]] || grep -q '42501\|permission denied' <<<"$BODY"; then
    ok "function $fn exists and refuses anonymous callers"
  else
    bad "function $fn answered an anonymous caller (HTTP $STATUS): ${BODY:0:160}"
  fi
}
ZERO=00000000-0000-0000-0000-000000000000
check_rpc check_in "{\"p_job_id\":\"$ZERO\",\"p_lat\":0,\"p_lng\":0,\"p_accuracy_m\":0}"
check_rpc send_invoice "{\"p_id\":\"$ZERO\"}"
check_rpc needs_code '{}'
check_rpc sync_two_step '{}'
check_rpc record_stripe_payment "{\"p_invoice_id\":\"$ZERO\",\"p_amount_cents\":1,\"p_session_id\":\"x\",\"p_payment_intent\":\"x\"}"
check_rpc submit_booking_request "{\"p_property_id\":null,\"p_address\":\"x\",\"p_contact_name\":\"x\",\"p_contact_phone\":null,\"p_service\":\"standard\",\"p_frequency\":null,\"p_preferred_date\":null,\"p_time_window\":\"any\",\"p_alternate_date\":null,\"p_message\":null}"

echo
echo "$PASS passed, $FAIL failed."
if (( FAIL == 0 )); then
  echo "Next: npx expo start, then create YOUR account first. The first account becomes the owner."
fi
(( FAIL == 0 ))
