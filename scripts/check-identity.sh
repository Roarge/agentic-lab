#!/usr/bin/env bash
# Fails when any commit reachable from HEAD was not made by the repository's
# one identity, or carries a co-author line.
#
# The expected name is fixed here. The expected address is taken from the root
# commit, so that no address has to be written into this file.
#
# One exception: a merge commit made with GitHub's merge button by the same
# account. GitHub writes the account's display name and the root commit's
# address as its author and its own web-flow identity as its committer. Such a
# commit passes when it has two or more parents, its author address is the root
# commit's, and its committer is GitHub with GitHub's noreply address, whatever
# the author's display name. No other commit may have GitHub as committer.
set -euo pipefail

expected_name="Roarge"

root="$(git rev-list --max-parents=0 HEAD | tail -n 1)"
expected_mail="$(git log -1 --format=%ae "$root")"

fail=0

github_name="GitHub"
github_mail="noreply@github.com"

# The fields are split on the unit separator, which unlike a tab is not white space to read, so an empty list of parents
# keeps its place and a tab in a name or an address cannot move the fields after it. A line that does not split into
# exactly six fields, which only a name or an address holding the separator could cause, fails.
sep=$'\x1f'
while IFS= read -r line; do
  IFS="$sep" read -r -a f <<<"$line"
  if [ "${#f[@]}" -ne 6 ] && ! { [ "${#f[@]}" -eq 5 ] && [ "${line: -1}" = "$sep" ]; }; then
    echo "::error::${line:0:9} a name or address holds a separator, so its fields cannot be read"
    fail=1
    continue
  fi
  sha="${f[0]}" parents="${f[1]}" an="${f[2]}" ae="${f[3]}" cn="${f[4]}" ce="${f[5]:-}"
  if [ "$(wc -w <<<"$parents")" -ge 2 ] && [ "$ae" = "$expected_mail" ] && [ "$cn" = "$github_name" ] && [ "$ce" = "$github_mail" ]; then
    continue
  fi
  if [ "$an" != "$expected_name" ] || [ "$cn" != "$expected_name" ]; then
    echo "::error::${sha:0:9} author '$an' or committer '$cn' is not '$expected_name'"
    fail=1
  fi
  if [ "$ae" != "$expected_mail" ] || [ "$ce" != "$expected_mail" ]; then
    echo "::error::${sha:0:9} author or committer address differs from the root commit's"
    fail=1
  fi
done < <(git log --format='%H%x1f%P%x1f%an%x1f%ae%x1f%cn%x1f%ce' HEAD)

while read -r sha; do
  if git log -1 --format=%B "$sha" | grep -Eiq '^[[:space:]]*(co-authored-by|signed-off-by|generated with|🤖)'; then
    echo "::error::${sha:0:9} carries a co-author, sign-off or generated-by line"
    fail=1
  fi
done < <(git rev-list HEAD)

count="$(git rev-list --count HEAD)"
if [ "$fail" -eq 0 ]; then
  echo "identity check passed for $count commits"
fi
exit "$fail"
