#!/usr/bin/env bash
set -euo pipefail
umask 077
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
root=$(cd -- "$here/../.." && pwd -P)
node=${DSH_NODE:-/usr/bin/node}
mode=${1:-}
case "$mode" in
  proxy) ;;
  inproc) unset DSH_SALES_CORE_URL; export DSH_SALES_PREPARE_HOST=0 ;;
  *) printf '%s\n' 'usage: launch-harness.sh proxy|inproc' >&2; exit 1 ;;
esac
bash "$here/preflight.sh" "$mode"

: "${DSH_HOME:?Set DSH_HOME to a writable private Harness profile directory}"
profile="$DSH_HOME/profiles/web"
audio_package="$here/harness/node_modules/dsh-audio-tools"
[[ -r "$audio_package/package.json" && -r "$audio_package/cordis.patch.yml" ]] ||
  { printf '%s\n' 'Install Linux Harness dependencies with npm install --prefix deploy/linux/harness --ignore-scripts --no-package-lock' >&2; exit 1; }
mkdir -p -- "$profile/node_modules"
matches_template() {
  local file=$1
  if [[ "$file" == cordis.yml ]]; then
    # Harness writes its own comments above the empty root on first startup.
    [[ "$(sed '/^[[:space:]]*#/d; /^[[:space:]]*$/d; s/[[:space:]]*$//' "$profile/$file")" == '[]' ]]
  else
    bash "$here/patch-template-check.sh" "$here/harness/$file" "$profile/$file"
  fi
}
for file in cordis.yml cordis.patch.yml; do
  if [[ ! -e "$profile/$file" ]]; then
    install -m 0600 -- "$here/harness/$file" "$profile/$file"
  elif ! matches_template "$file"; then
    printf 'Profile template differs: %s\n' "$profile/$file" >&2
    exit 1
  fi
done
for bundle in "$root/sales-inbox" "$root/boss-board" "$audio_package"; do
  name=${bundle##*/}
  path="$profile/node_modules/dsh-${name#dsh-}"
  if [[ ! -e "$path" && ! -L "$path" ]]; then ln -s -- "$bundle" "$path"; fi
  [[ -L "$path" && "$(readlink -f -- "$path")" == "$bundle" ]] ||
    { printf 'Unexpected plugin binding: %s\n' "$path" >&2; exit 1; }
done

hr_authority=$("$node" "$here/prepare-profile.mjs" "$profile")
if [[ -r "$here/office-sidebar.mjs" ]]; then
  "$node" "$here/office-sidebar.mjs" --apply-patch "$profile" "$root/runtime/package.json" >/dev/null ||
    printf '%s\n' '[launch-harness] 销售侧栏二级目录适配失败，本次启动使用 Harness 原生侧栏' >&2
fi
web_args=()
if [[ -n "$hr_authority" ]]; then web_args+=(--trusted-host "$hr_authority"); fi
exec "$node" "$root/runtime/node_modules/@deepseek-ai/dsh/lib/bin.js" --profile web --host 127.0.0.1 --port 3083 --no-open "${web_args[@]}"
