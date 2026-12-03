#!/usr/bin/env bash
# Creates or updates the repository rulesets stored in subjects/met-norway/rulesets/.
#
# Usage: scripts/apply-rulesets.sh [--dry-run] <owner/repo> <app-id>
#
# The App id replaces the placeholder actor_id of every Integration bypass actor.
# A ruleset is matched to an existing one by name: POST when none exists, PUT otherwise.
# With --dry-run, no request that writes is made. Listing existing rulesets is a read
# and is still attempted, so the dry run can say whether it would POST or PUT.
set -euo pipefail

usage() {
  echo "Usage: $0 [--dry-run] <owner/repo> <app-id>" >&2
  exit 2
}

dry_run=0
args=()
for a in "$@"; do
  case "$a" in
    --dry-run) dry_run=1 ;;
    -h | --help) usage ;;
    *) args+=("$a") ;;
  esac
done
[ "${#args[@]}" -eq 2 ] || usage

repo="${args[0]}"
app_id="${args[1]}"

[[ "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || {
  echo "Repository must look like owner/repo, got '$repo'" >&2
  exit 2
}
[[ "$app_id" =~ ^[1-9][0-9]*$ ]] || {
  echo "App id must be a positive integer, got '$app_id'" >&2
  exit 2
}

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dir="$script_dir/../subjects/met-norway/rulesets"
files=(main.json acceptance-tags-create.json acceptance-tags-freeze.json issue-branches.json)

command -v jq > /dev/null || {
  echo "jq is required" >&2
  exit 1
}
command -v gh > /dev/null || {
  echo "gh is required" >&2
  exit 1
}

# Validate every file before any request is made.
bodies=()
for f in "${files[@]}"; do
  path="$dir/$f"
  [ -f "$path" ] || {
    echo "Missing $path" >&2
    exit 1
  }
  body="$(jq --argjson id "$app_id" '
    if (.name | type) != "string" or (.name | length) == 0 then error("name missing")
    elif (.rules | type) != "array" or (.rules | length) == 0 then error("rules missing")
    elif (.target | IN("branch", "tag")) | not then error("target must be branch or tag")
    else
      .bypass_actors |= map(if .actor_type == "Integration" then .actor_id = $id else . end)
    end' "$path")" || {
    echo "Invalid ruleset file $path" >&2
    exit 1
  }
  bodies+=("$body")
done

for i in "${!files[@]}"; do
  body="${bodies[$i]}"
  name="$(jq -r '.name' <<< "$body")"

  existing_id=""
  if lookup="$(gh api --paginate "repos/$repo/rulesets?per_page=100" 2>&1)"; then
    existing_id="$(jq -rs --arg n "$name" 'add // [] | map(select(.name == $n)) | .[0].id // empty' <<< "$lookup")"
  elif [ "$dry_run" -eq 1 ]; then
    echo "Note: could not list rulesets for $repo, assuming '$name' does not exist yet." >&2
  else
    echo "Could not list rulesets for $repo: $lookup" >&2
    exit 1
  fi

  if [ -n "$existing_id" ]; then
    method="PUT"
    endpoint="repos/$repo/rulesets/$existing_id"
  else
    method="POST"
    endpoint="repos/$repo/rulesets"
  fi

  if [ "$dry_run" -eq 1 ]; then
    echo "DRY RUN: $method /$endpoint"
    jq . <<< "$body"
  else
    echo "Applying '$name': $method /$endpoint"
    gh api --method "$method" "$endpoint" --input - <<< "$body" > /dev/null
  fi
done

if [ "$dry_run" -eq 1 ]; then
  echo "Dry run finished. No request that writes was sent."
fi
