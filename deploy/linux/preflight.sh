#!/usr/bin/env bash
set -euo pipefail
umask 077
root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd -P)
node=${DSH_NODE:-/usr/bin/node}
mode=${1:-}
fail() { printf '%s\n' "$1" >&2; exit 1; }

case "$mode" in core|proxy|inproc) ;; *) fail 'usage: preflight.sh core|proxy|inproc' ;; esac
[[ "$(uname -s)" == Linux ]] || fail 'Linux is required'
"$node" -e 'if (process.versions.node.split(".")[0] !== "24") process.exit(1)' || fail 'Node.js 24 is required'
cd -- "$root"
"$node" scripts/build-client.mjs --check
"$node" scripts/build-boss-board-client.mjs --check
for bundle in sales-inbox boss-board; do
  [[ -r "$root/$bundle/package.json" && -r "$root/$bundle/cordis.patch.yml" ]] || fail "Missing bundle: $bundle"
done
if [[ "$mode" != core ]]; then
  [[ -r "$root/runtime/node_modules/@deepseek-ai/dsh/lib/bin.js" ]] ||
    fail 'Install the pinned Harness dependencies with npm ci --prefix runtime'
fi
if [[ "$mode" == proxy ]]; then
  [[ "${DSH_SALES_CORE_URL:-}" == http://127.0.0.1:3093 ]] || fail 'DSH_SALES_CORE_URL must point to loopback 3093'
  [[ "${DSH_SALES_CORE_PROXY_TOKEN:-}" =~ ^[A-Za-z0-9_-]{32,256}$ ]] || fail 'Set a valid Core proxy token'
  exit 0
fi

for media in ffmpeg ffprobe; do
  command -v "$media" >/dev/null || fail "Install $media"
  "$media" -version >/dev/null || fail "Unable to run $media"
done
data=${DSH_SALES_LAB_DATA:?Set DSH_SALES_LAB_DATA}
config=${DSH_SALES_CORE_CONFIG:?Set DSH_SALES_CORE_CONFIG}
key="$data/.workbench-master-key"
if [[ -e "$key" || -L "$key" ]]; then
  [[ ! -L "$key" && -f "$key" && "$(stat -c %a -- "$key")" == 600 &&
    "$(stat -c %u -- "$key")" == "$(id -u)" && "$(stat -c %s -- "$key")" == 32 ]] ||
    fail 'The workspace file key must be a service-owned 0600 regular file of 32 bytes'
fi
if [[ -n "${DSH_SALES_CONFIG_KEY:-}" ]]; then
  [[ "$DSH_SALES_CONFIG_KEY" =~ ^[0-9A-Fa-f]{64}$ ]] || fail 'Invalid DSH_SALES_CONFIG_KEY'
fi
"$node" --input-type=module - "$config" "$mode" "$data" <<'JS'
import { readServiceConfig } from './sales-inbox/service-config.mjs';
import { checkWorkbenchKey } from './sales-inbox/workbench-config.mjs';
const config = readServiceConfig(process.argv[2]);
if (config.cloud !== true || (config.port ?? 3093) !== 3093 ||
    config.gateway?.port !== 3443 || !config.gateway.reverseProxy || config.gateway.lan) {
  throw new Error('Linux requires cloud mode and a reverse-proxied loopback gateway on 3443');
}
if (process.argv[3] === 'core' && !config.proxyToken) throw new Error('Configure Core proxy authentication');
if (config.env.DSH_SALES_CONFIG_KEY && !/^[a-f0-9]{64}$/i.test(config.env.DSH_SALES_CONFIG_KEY)) {
  throw new Error('Invalid config encryption key');
}
if (config.feishuTargets !== undefined && (!config.feishuTargets ||
    Array.isArray(config.feishuTargets) || typeof config.feishuTargets !== 'object')) {
  throw new Error('feishuTargets must be an object');
}
checkWorkbenchKey(process.argv[4], { env: config.env });
JS
