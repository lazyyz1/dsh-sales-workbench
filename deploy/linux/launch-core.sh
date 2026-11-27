#!/usr/bin/env bash
set -euo pipefail
umask 077
here=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
root=$(cd -- "$here/../.." && pwd -P)
node=${DSH_NODE:-/usr/bin/node}
bash "$here/preflight.sh" core
exec "$node" "$root/sales-inbox/server.mjs" --data-dir "$DSH_SALES_LAB_DATA" --config "$DSH_SALES_CORE_CONFIG"
