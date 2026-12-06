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

while IFS=$'\t' read -r sha an ae cn ce parents; do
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
done < <(git log --format='%H%x09%an%x09%ae%x09%cn%x09%ce%x09%P' HEAD)

while read -r sha; do
  if git log -1 --format=%B "$sha" | grep -Eiq '^(co-authored-by|signed-off-by|generated with|🤖)'; then
    echo "::error::${sha:0:9} carries a co-author, sign-off or generated-by line"
    fail=1
  fi
done < <(git rev-list HEAD)

count="$(git rev-list --count HEAD)"
if [ "$fail" -eq 0 ]; then
  echo "identity check passed for $count commits"
fi
exit "$fail"
