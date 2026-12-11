#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
repo=higamer312/duke-rides
gh api user --jq .login >/dev/null
if ! gh repo view "$repo" >/dev/null 2>&1; then
  gh repo create "$repo" --public --description "Duke to RDU ride-sharing demo"
fi
# Push only committed files. A conflicting remote branch will be rejected.
git push "https://github.com/$repo.git" main:main
if ! gh api "repos/$repo/pages" >/dev/null 2>&1; then
  gh api --method POST "repos/$repo/pages" -f 'source[branch]=main' -f 'source[path]=/' >/dev/null
fi
gh api "repos/$repo/pages" --jq .html_url
