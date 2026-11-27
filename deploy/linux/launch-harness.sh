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
mkdir -p -- "$profile/node_modules"
for file in package.json cordis.yml cordis.patch.yml; do
  if [[ ! -e "$profile/$file" ]]; then
    install -m 0600 -- "$here/harness/$file" "$profile/$file"
  elif ! cmp -s -- "$here/harness/$file" "$profile/$file"; then
    printf 'Profile template differs: %s\n' "$profile/$file" >&2
    exit 1
  fi
done
for bundle in sales-inbox boss-board; do
  path="$profile/node_modules/dsh-$bundle"
  if [[ ! -e "$path" && ! -L "$path" ]]; then ln -s -- "$root/$bundle" "$path"; fi
  [[ -L "$path" && "$(readlink -f -- "$path")" == "$root/$bundle" ]] ||
    { printf 'Unexpected plugin binding: %s\n' "$path" >&2; exit 1; }
done

exec "$node" "$root/runtime/node_modules/@deepseek-ai/dsh/lib/bin.js" --profile web --host 127.0.0.1 --port 3083 --no-open
