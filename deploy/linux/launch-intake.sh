#!/usr/bin/env bash
set -euo pipefail
umask 077
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
node=${DSH_NODE:-/usr/bin/node}
[[ $(uname -s) == Linux ]] || { echo 'Linux required' >&2; exit 1; }
[[ $("$node" -p 'process.versions.node.split(".")[0]') == 24 ]] || { echo 'Node.js 24 required' >&2; exit 1; }
data=${INTAKE_DATA_DIR:-${DSH_SALES_LAB_DATA:?Set INTAKE_DATA_DIR or DSH_SALES_LAB_DATA}}
export INTAKE_DATA_DIR="$data"
: "${INTAKE_INTERNAL_TOKEN:?Set INTAKE_INTERNAL_TOKEN}"
export INTAKE_HOST=${INTAKE_HOST:-127.0.0.1}
export DSH_SALES_INTAKE_PORT=${DSH_SALES_INTAKE_PORT:-8091}
args=()
case "${DSH_SALES_INTAKE_TAKEOVER:-}" in
  1|true)
    : "${DSH_SALES_HOST_FORWARD_URL:?Set DSH_SALES_HOST_FORWARD_URL for takeover}"
    : "${DSH_SALES_INTAKE_INTERNAL_SECRET:?Set DSH_SALES_INTAKE_INTERNAL_SECRET for takeover}"
    args+=(--takeover)
    ;;
esac
exec "$node" "$root/sales-inbox/modules/intake-master/server.mjs" "${args[@]}"
