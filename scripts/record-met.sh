#!/usr/bin/env bash
# Records real MET Norway Weather API responses as test fixtures.
#
# Usage:
#   scripts/record-met.sh            fetch every row of the request list whose fixture is missing
#   scripts/record-met.sh --dry-run  validate the list and show what would be sent, no network
#   scripts/record-met.sh --table    print a markdown table of all recorded requests from the meta files
#
# Request list: subjects/met-norway/fixtures/requests.tsv, tab separated:
#   1 fixture name (unique, used as the file name)
#   2 path and query, relative to https://api.met.no/weatherapi, already URL-encoded
#   3 source fixture name for an If-Modified-Since repeat, or "-" for none
#   4 note
# A path may contain {{cap_id:<fixture>}}, replaced by .features[0].properties.id
# of that recorded MetAlerts fixture.
#
# The contact part of the User-Agent comes from the environment variable MET_CONTACT
# (required, one token with an @ and a dot). It is never stored, printed or logged,
# and the meta files do not hold the User-Agent.
#
# Rules enforced in code: HTTPS and GET only, User-Agent "n8n-nodes-metno/0.1.0 <contact>", gzip and deflate,
# at most four decimals in lat and lon, no duplicate URL unless a conditional
# repeat, no redirects followed, 6 to 10 s between requests, no request in minutes
# 59, 00 and 01 of any hour, no URL seen in the earlier request log before
# 21:50 UTC on 2026-12-03, at most 60 requests in total, stop at once on 403, 429
# or a 5xx status, never retry.
set -euo pipefail

readonly BASE="https://api.met.no/weatherapi"
readonly MAX_REQUESTS=60
readonly MIN_GAP=6
readonly EXTRA_MAX=4
readonly EARLIER_LOG_CUTOFF="2026-12-03T21:50:00Z"
readonly LF_MIN_REPEAT=$((31 * 60))
readonly ALERTS_MIN_REPEAT=$((10 * 60))

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
readonly ROOT
readonly FIX="$ROOT/subjects/met-norway/fixtures"
readonly LIST="$FIX/requests.tsv"
UA=""

# Paths already requested earlier on 2026-12-03 (20:28 to 21:10 UTC).
declare -A EARLIER=()
while IFS= read -r p; do
  [[ -n "$p" ]] && EARLIER["$p"]=1
done <<'EARLIER_EOF'
/airqualityforecast/0.1/?lat=51.5074&lon=-0.1278&areaclass=grunnkrets
/airqualityforecast/0.1/?lat=59.9139&lon=10.7522&areaclass=grunnkrets
/airqualityforecast/0.1/reftimes
/locationforecast/2.0/classic?lat=59.9139&lon=10.7522&altitude=10
/locationforecast/2.0/compact?lat=59.9139&lon=10.7522&altitude=10
/locationforecast/2.0/compact?lat=91&lon=10.7522
/locationforecast/2.0/compact?lon=10.7522
/locationforecast/2.0/complete?lat=59.9139&lon=10.7522&altitude=10
/locationforecast/2.0/hourly?lat=59.9139&lon=10.7522
/locationforecast/2.0/status.json
/metalerts/2.0/archive.json?date=2026-04-24&lat=70.3&lon=31.1&geographicDomain=land
/metalerts/2.0/archive.json?period=2018-05
/metalerts/2.0/current.json?lang=en
/metalerts/2.0/current.json?lat=63.4305&lon=10.3951&lang=en
/metalerts/2.0/current.rss?lang=en
/metalerts/2.0/current?cap=2.49.0.1.578.0.20261203191020.068
/metalerts/2.0/example.json?lang=en
/nowcast/2.0/complete?lat=51.5074&lon=-0.1278
/nowcast/2.0/complete?lat=59.9139&lon=10.7522
/oceanforecast/2.0/complete?lat=0&lon=0
/oceanforecast/2.0/complete?lat=60.1&lon=5
/oceanforecast/2.0/complete?lat=61.5&lon=9.5
/subseasonal/1.0/complete?lat=59.9139&lon=10.7522&altitude=10
/sunrise/3.0/moon?lat=59.9139&lon=10.7522&date=2026-12-03&offset=+01:00
/sunrise/3.0/sun?lat=59.9139&lon=10.7522&date=2026-12-03&offset=%2B25:00
/sunrise/3.0/sun?lat=59.9139&lon=10.7522&date=2026-12-03&offset=+01:00
/sunrise/3.0/sun?lat=78.2232&lon=15.6267&date=2026-12-03
/textforecast/3.0/available.json
/textforecast/3.0/landoverview.json
/textforecast/3.0/sea_en.json
/tidalwater/1.1/?harbor=atlantis
/tidalwater/1.1/?harbor=bergen
EARLIER_EOF

check_contact() {
  [[ -n "${MET_CONTACT:-}" ]] || die "MET_CONTACT is not set or is empty. Set it to a contact address for the User-Agent."
  [[ "$MET_CONTACT" != *[[:space:]]* ]] || die "MET_CONTACT must not contain whitespace."
  [[ "$MET_CONTACT" == *.* ]] || die "MET_CONTACT must be an email address or a web address, so it must contain a dot."
  if [[ "$MET_CONTACT" == *@* ]]; then CONTACT_KIND="address"; else CONTACT_KIND="profile link"; fi
  UA="n8n-nodes-metno/0.1.0 ${MET_CONTACT}"
}

die() {
  echo "ERROR: $*" >&2
  exit 1
}

iso_now() { date -u +%Y-%m-%dT%H:%M:%SZ; }

meta_files() { find "$FIX" -mindepth 2 -name '*.meta.json' 2>/dev/null; }

count_requests() { meta_files | wc -l; }

# Epoch seconds of the most recent recorded request, 0 when none.
last_request_epoch() {
  local latest
  latest="$(meta_files | xargs -r jq -r '.request.time_utc' | sort | tail -n 1)"
  if [[ -n "$latest" ]]; then date -u -d "$latest" +%s; else echo 0; fi
}

find_meta() { find "$FIX" -mindepth 2 -name "$1.meta.json" | head -n 1; }

check_decimals() {
  local path="$1" kv val
  while IFS= read -r kv; do
    val="${kv#*=}"
    [[ "$val" =~ ^-?[0-9]+(\.[0-9]{1,4})?$ ]] ||
      die "lat/lon value '$val' is not a number with at most four decimals: $path"
  done < <(grep -oE '[?&](lat|lon)=[^&]*' <<<"$path" | sed 's/^[?&]//' || true)
}

# Sleep out minutes 59, 00 and 01 of the hour.
guard_hour() {
  local m s wait
  while :; do
    m="$(date -u +%M)"
    s="$(date -u +%S)"
    m=$((10#$m))
    s=$((10#$s))
    case "$m" in
      59) wait=$((60 - s + 120)) ;;
      0) wait=$((60 - s + 60)) ;;
      1) wait=$((60 - s)) ;;
      *) return 0 ;;
    esac
    echo "  hour change window, sleeping ${wait}s"
    sleep "$((wait + 1))"
  done
}

throttle() {
  local last gap now need
  last="$(last_request_epoch)"
  gap=$((MIN_GAP + RANDOM % (EXTRA_MAX + 1)))
  now="$(date -u +%s)"
  need=$((last + gap - now))
  if ((need > 0)); then sleep "$need"; fi
  guard_hour
}

ext_for() {
  case "${1%%;*}" in
    application/json | *+json) echo json ;;
    application/xml | text/xml | *+xml) echo xml ;;
    text/plain) echo txt ;;
    *) echo body ;;
  esac
}

# Sets DEFER_REASON and returns 1 when the row may not be sent yet.
DEFER_REASON=""
eligible() {
  local path="$1" src="$2" now smeta sstatus slm sexp sreq
  now="$(date -u +%s)"
  if [[ -n "${EARLIER[$path]:-}" ]] && ((now < $(date -u -d "$EARLIER_LOG_CUTOFF" +%s))); then
    DEFER_REASON="URL is in the earlier request log, not before $EARLIER_LOG_CUTOFF"
    return 1
  fi
  if [[ "$src" != "-" ]]; then
    smeta="$(find_meta "$src")"
    if [[ -z "$smeta" ]]; then
      DEFER_REASON="source fixture $src not recorded yet"
      return 1
    fi
    sstatus="$(jq -r '.response.status' "$smeta")"
    slm="$(jq -r '.response.headers["last-modified"] // empty' "$smeta")"
    sexp="$(jq -r '.response.headers.expires // empty' "$smeta")"
    sreq="$(date -u -d "$(jq -r '.request.time_utc' "$smeta")" +%s)"
    [[ "$sstatus" == "200" && -n "$slm" ]] || die "source $src has no 200 with Last-Modified"
    if [[ -n "$sexp" ]] && ((now <= $(date -u -d "$sexp" +%s))); then
      DEFER_REASON="source Expires ($sexp) not passed"
      return 1
    fi
    if [[ "$path" == /locationforecast/* ]] && ((now < sreq + LF_MIN_REPEAT)); then
      DEFER_REASON="Locationforecast repeat needs 31 min since source request"
      return 1
    fi
    if [[ "$path" == /metalerts/* ]] && ((now < sreq + ALERTS_MIN_REPEAT)); then
      DEFER_REASON="MetAlerts repeat kept at least 10 min after source request"
      return 1
    fi
  fi
  return 0
}

resolve_placeholders() {
  local path="$1" fx id smeta body
  if [[ "$path" =~ \{\{cap_id:([A-Za-z0-9_.-]+)\}\} ]]; then
    fx="${BASH_REMATCH[1]}"
    smeta="$(find_meta "$fx")"
    if [[ -z "$smeta" ]]; then
      echo "__DEFER__ source fixture $fx not recorded yet"
      return 0
    fi
    body="$(dirname "$smeta")/$(jq -r '.body_file' "$smeta")"
    id="$(jq -r '.features[0].properties.id // empty' "$body")"
    if [[ -z "$id" ]]; then
      echo "__DEFER__ no alert id in $fx"
      return 0
    fi
    [[ "$id" =~ ^[A-Za-z0-9._-]+$ ]] || die "unexpected alert id '$id'"
    path="${path//\{\{cap_id:$fx\}\}/$id}"
  fi
  echo "$path"
}

record_one() {
  local name="$1" path="$2" src="$3" note="$4"
  local product tmp status ims="" ctype ext outdir reqtime hdrjson reqhdrs
  product="${path#/}"
  product="${product%%/*}"
  outdir="$FIX/$product"
  mkdir -p "$outdir"
  tmp="$(mktemp -d)"
  # shellcheck disable=SC2064
  trap "rm -rf '$tmp'" RETURN

  local -a args=(
    --silent --show-error --compressed --max-redirs 0 --proto '=https' --tlsv1.2
    --globoff --max-time 90
    --user-agent "$UA"
    -H 'Accept-Encoding: gzip, deflate'
    --dump-header "$tmp/h" --output "$tmp/b" --write-out '%{http_code}'
  )
  reqhdrs='{"Accept":"*/*","Accept-Encoding":"gzip, deflate"}'
  if [[ "$src" != "-" ]]; then
    ims="$(jq -r '.response.headers["last-modified"]' "$(find_meta "$src")")"
    args+=(-H "If-Modified-Since: $ims")
    reqhdrs="$(jq -c --arg v "$ims" '. + {"If-Modified-Since": $v}' <<<"$reqhdrs")"
  fi

  # A response without a body, such as a 304, leaves no output file. Create it
  # first so that an empty body is stored and the response is not lost.
  : >"$tmp/b"
  throttle
  reqtime="$(iso_now)"
  echo "$reqtime GET $path"
  status="$(curl "${args[@]}" "$BASE$path")" || die "curl failed for $name, nothing recorded, not retrying"

  # Last header block only, lower-case names, selected headers.
  hdrjson="$(tr -d '\r' <"$tmp/h" |
    awk '/^HTTP\//{blk=""} {blk=blk $0 "\n"} END{printf "%s", blk}' |
    awk -F': ' 'BEGIN{
        split("content-type expires last-modified date age x-errorclass location cache-control content-encoding vary content-length", w, " ");
        for (i in w) want[w[i]]=1 }
      NF>=2 { k=tolower($1); v=substr($0, length($1)+3);
        if (k in want) { if (k in out) out[k]=out[k] ", " v; else out[k]=v } }
      END{ for (k in out) printf "%s\t%s\n", k, out[k] }' |
    jq -Rn '[inputs | split("\t") | {(.[0]): .[1]}] | add // {}')"
  ctype="$(jq -r '.["content-type"] // ""' <<<"$hdrjson")"
  ext="$(ext_for "$ctype")"
  cp "$tmp/b" "$outdir/$name.$ext"
  jq -n --arg name "$name" --arg path "$path" --argjson reqh "$reqhdrs" \
    --arg t "$reqtime" --argjson status "$status" --argjson rh "$hdrjson" \
    --arg body "$name.$ext" --arg note "$note" --arg src "$src" \
    --arg contact "$CONTACT_KIND" \
    '{fixture: $name,
      request: {method: "GET", path: $path, headers: $reqh, time_utc: $t},
      response: {status: $status, headers: $rh},
      contact_kind: $contact,
      body_file: $body, note: $note,
      conditional_source: (if $src == "-" then null else $src end)}' \
    >"$outdir/$name.meta.json"
  echo "  -> $status  $outdir/$name.$ext ($(wc -c <"$tmp/b") bytes)"

  case "$status" in
    403 | 429)
      echo "STOP: received $status for $name. Recorded, run aborted, nothing retried." >&2
      exit 3
      ;;
    5??)
      echo "STOP: received $status for $name. Recorded, run aborted, nothing retried." >&2
      exit 4
      ;;
  esac
}

table() {
  echo "| Time (UTC) | Status | Fixture | Contact | Request |"
  echo "|---|---|---|---|---|"
  # shellcheck disable=SC2016
  meta_files | xargs -r jq -r \
    '[.request.time_utc, (.response.status|tostring), ("`" + .fixture + "`"), (.contact_kind // "profile link"),
      ("`" + .request.path + "`" + (if .conditional_source then " (If-Modified-Since from `" + .conditional_source + "`)" else "" end))]
     | "| " + join(" | ") + " |"' | sort
}

main() {
  local dry=0
  case "${1:-}" in
    --table)
      table
      return 0
      ;;
    --dry-run) dry=1 ;;
    "") ;;
    *) die "unknown argument $1" ;;
  esac
  check_contact

  exec 9<"${BASH_SOURCE[0]}"
  flock -n 9 || die "another run is active"
  [[ -f "$LIST" ]] || die "missing $LIST"
  command -v jq >/dev/null || die "jq is required"

  local -a names=() paths=() srcs=() notes=()
  local -A seen_name=() seen_url=() path_of=()
  local name path src note
  # Column 3 is "-" when empty so that tab splitting keeps the columns.
  while IFS=$'\t' read -r name path src note || [[ -n "$name" ]]; do
    [[ -z "$name" || "$name" == \#* ]] && continue
    [[ "$name" =~ ^[A-Za-z0-9._-]+$ ]] || die "bad fixture name '$name'"
    [[ -z "${seen_name[$name]:-}" ]] || die "duplicate fixture name $name"
    [[ "$path" == /* ]] || die "path must start with /: $name"
    [[ "$path" != *"://"* ]] || die "path must be relative: $name"
    [[ -n "$src" ]] || die "column 3 empty (use -): $name"
    check_decimals "$path"
    if [[ "$src" == "-" ]]; then
      [[ -z "${seen_url[$path]:-}" ]] || die "duplicate URL without a source fixture: $name"
      seen_url["$path"]=1
    else
      [[ -n "${path_of[$src]:-}" ]] || die "source $src must be listed before $name"
      [[ "${path_of[$src]}" == "$path" ]] || die "conditional row $name must repeat the path of $src"
    fi
    seen_name["$name"]=1
    path_of["$name"]="$path"
    names+=("$name")
    paths+=("$path")
    srcs+=("$src")
    notes+=("${note:-}")
  done <"$LIST"

  local i pending=0 done_n=0 skipped=0 resolved
  for i in "${!names[@]}"; do
    name="${names[$i]}"
    if [[ -n "$(find_meta "$name")" ]]; then
      skipped=$((skipped + 1))
      continue
    fi
    resolved="$(resolve_placeholders "${paths[$i]}")"
    if [[ "$resolved" == __DEFER__* ]]; then
      echo "DEFER $name: ${resolved#__DEFER__ }"
      pending=$((pending + 1))
      continue
    fi
    check_decimals "$resolved"
    if [[ "${srcs[$i]}" == "-" && "$resolved" != "${paths[$i]}" ]]; then
      [[ -z "${seen_url[$resolved]:-}" ]] || die "duplicate URL after substitution: $name"
      seen_url["$resolved"]=1
    fi
    if ! eligible "$resolved" "${srcs[$i]}"; then
      echo "DEFER $name: $DEFER_REASON"
      pending=$((pending + 1))
      continue
    fi
    if ((dry)); then
      echo "WOULD SEND $name: $resolved"
      continue
    fi
    (($(count_requests) < MAX_REQUESTS)) || die "request cap of $MAX_REQUESTS reached"
    record_one "$name" "$resolved" "${srcs[$i]}" "${notes[$i]}"
    done_n=$((done_n + 1))
  done
  echo "Run finished: $done_n sent, $skipped already recorded, $pending deferred. Total recorded: $(count_requests)."
}

main "$@"
