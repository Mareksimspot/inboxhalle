#!/bin/bash
# Deploys the committed HEAD to https://max.lv/Inboxhalle/ through the cPanel UAPI.
# Needs CPANEL_API_TOKEN (cPanel -> Manage API Tokens, account superset) in the environment.
# Usage: scripts/deploy-maxlv.sh
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

tok=$(printf %s "$CPANEL_API_TOKEN" | tr -d ' \r\n')
AUTH="Authorization: cpanel superset:$tok"
API=https://cpanel-5.hostnet.lv:2083
ROOT=/home3/superset/max.lv/Inboxhalle

REL=/tmp/inboxhalle-release
rm -rf "$REL" && mkdir -p "$REL"
git archive HEAD | tar x -C "$REL"
rm -rf "$REL/README.md" "$REL/.gitignore" "$REL/config.example.php" "$REL/scripts"

for f in "$REL"/*.php; do php -l "$f" >/dev/null; done

remote_files() {
  curl -sf -H "$AUTH" -G "$API/execute/Fileman/list_files" --data-urlencode "dir=$1" --data-urlencode show_hidden=1 |
    jq -r '.data[]?.file'
}

ensure_dir() {
  local parent name
  parent="$ROOT$(dirname "/$1" | sed 's|^/$||')"
  name=$(basename "$1")
  if ! remote_files "$parent" | grep -qx "$name"; then
    curl -sf -H "$AUTH" -G "$API/json-api/cpanel" \
      --data-urlencode cpanel_jsonapi_apiversion=2 --data-urlencode cpanel_jsonapi_module=Fileman \
      --data-urlencode cpanel_jsonapi_func=mkdir --data-urlencode "path=$parent" --data-urlencode "name=$name" |
      jq -e '.cpanelresult.event.result == 1' >/dev/null || { echo "mkdir $1 failed"; exit 1; }
    echo "created $1/"
  fi
}

upload_dir() {
  local rel=$1 target=$ROOT args=() n=0 f
  [ "$rel" != "." ] && target="$ROOT/$rel"
  for f in "$REL/$rel"/* "$REL/$rel"/.htaccess; do
    [ -f "$f" ] || continue
    n=$((n + 1)); args+=(-F "file-$n=@$f")
  done
  [ $n -eq 0 ] && return
  curl -sf -H "$AUTH" "$API/execute/Fileman/upload_files" -F "dir=$target" -F overwrite=1 "${args[@]}" |
    jq -e '.status == 1 and .data.failed == 0' >/dev/null || { echo "upload to $rel failed"; exit 1; }
  echo "uploaded $n files to $rel/"
}

ensure_root() {
  local parent name
  parent=$(dirname "$ROOT")
  name=$(basename "$ROOT")
  if ! remote_files "$parent" | grep -qx "$name"; then
    curl -sf -H "$AUTH" -G "$API/json-api/cpanel" \
      --data-urlencode cpanel_jsonapi_apiversion=2 --data-urlencode cpanel_jsonapi_module=Fileman \
      --data-urlencode cpanel_jsonapi_func=mkdir --data-urlencode "path=$parent" --data-urlencode "name=$name" |
      jq -e '.cpanelresult.event.result == 1' >/dev/null || { echo "mkdir $ROOT failed"; exit 1; }
    echo "created $ROOT/"
  fi
}

ensure_root
for d in $(cd "$REL" && find . -mindepth 1 -type d | sed 's|^\./||' | sort); do ensure_dir "$d"; done
upload_dir .
for d in $(cd "$REL" && find . -mindepth 1 -type d | sed 's|^\./||' | sort); do upload_dir "$d"; done
rm -rf "$REL"
echo "deployed $(git rev-parse --short HEAD) to https://max.lv/Inboxhalle/"
