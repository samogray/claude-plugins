#!/usr/bin/env bash
# Create or update one PR comment that starts with a marker line.
# The script finds the comment by the marker and by the github-actions bot author,
# so a later run updates the old comment instead of adding a new one.
#
# Usage: upsert-comment.sh <marker> <body-file>
# Env:   GH_TOKEN (pull-requests: write), REPO (owner/name), PR (number)
set -euo pipefail

marker=${1:?marker is required}
body=${2:?body file is required}
: "${REPO:?REPO is required}" "${PR:?PR is required}"

if [ ! -s "$body" ]; then
  echo "upsert-comment: $body is empty" >&2
  exit 1
fi
if [ "$(head -n 1 "$body")" != "$marker" ]; then
  echo "upsert-comment: the first line of $body must be the marker $marker" >&2
  exit 1
fi

id=$(gh api "repos/$REPO/issues/$PR/comments?per_page=100" --paginate \
  --jq ".[] | select(.user.login == \"github-actions[bot]\" and (.body | startswith(\"$marker\"))) | .id" \
  | awk 'NR == 1')

if [ -n "$id" ]; then
  gh api -X PATCH "repos/$REPO/issues/comments/$id" -F "body=@$body" > /dev/null
  echo "upsert-comment: updated comment $id"
else
  gh api -X POST "repos/$REPO/issues/$PR/comments" -F "body=@$body" > /dev/null
  echo "upsert-comment: created a comment on #$PR"
fi
