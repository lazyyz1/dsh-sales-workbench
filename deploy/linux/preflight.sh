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
"$node" scripts/build-mobile-client.mjs --check
for bundle in sales-inbox boss-board; do
  [[ -r "$root/$bundle/package.json" && -r "$root/$bundle/cordis.patch.yml" ]] || fail "Missing bundle: $bundle"
done
if [[ "$mode" != core ]]; then
  [[ -r "$root/runtime/node_modules/@deepseek-ai/dsh/lib/bin.js" ]] ||
    fail 'Install the pinned Harness dependencies with npm ci --prefix runtime'
fi
if [[ "$mode" != proxy ]]; then
  for media in ffmpeg ffprobe; do
    command -v "$media" >/dev/null || fail "Install $media"
    "$media" -version >/dev/null || fail "Unable to run $media"
  done
  data=${DSH_SALES_LAB_DATA:?Set DSH_SALES_LAB_DATA}
  key="$data/.workbench-master-key"
  if [[ -e "$key" || -L "$key" ]]; then
    [[ ! -L "$key" && -f "$key" && "$(stat -c %a -- "$key")" == 600 &&
      "$(stat -c %u -- "$key")" == "$(id -u)" && "$(stat -c %s -- "$key")" == 32 ]] ||
      fail 'The workspace file key must be a service-owned 0600 regular file of 32 bytes'
  fi
  if [[ -n "${DSH_SALES_CONFIG_KEY:-}" ]]; then
    [[ "$DSH_SALES_CONFIG_KEY" =~ ^[0-9A-Fa-f]{64}$ ]] || fail 'Invalid DSH_SALES_CONFIG_KEY'
  fi
fi
"$node" --input-type=module - "$mode" "${DSH_SALES_CORE_CONFIG:-}" "${DSH_SALES_LAB_DATA:-}" <<'JS'
import { readServiceConfig } from './sales-inbox/service-config.mjs';
import { checkWorkbenchKey, createWorkbenchConfig } from './sales-inbox/workbench-config.mjs';
import { profileModel, readApiKey } from './sales-inbox/profile.mjs';
import { resolveScreenshotVlm } from './sales-inbox/modules/merge/screenshot-vlm.mjs';
const [mode, configFile, data] = process.argv.slice(2);
const env = process.env;
const staging = env.DSH_SALES_ENV === 'staging';
function port(value, production, fallback) {
  if (!staging) {
    if (value && value !== String(production)) throw new Error('Unexpected production port');
    return production;
  }
  const raw = value || String(fallback);
  const n = Number(raw);
  if (!/^[1-9]\d{3,4}$/.test(raw) || n < 1024 || n > 65535 || n === 3093 || n === 3443)
    throw new Error('Invalid staging port');
  return n;
}
const expectedCorePort = port(env.DSH_SALES_CORE_PORT, 3093, 13093);
const expectedGatewayPort = port(env.DSH_SALES_GATEWAY_PORT, 3443, 13443);
if (expectedCorePort === expectedGatewayPort) throw new Error('Core and gateway ports must differ');
if ((mode === 'proxy' || env.DSH_SALES_CORE_URL) &&
    env.DSH_SALES_CORE_URL !== 'http://127.0.0.1:' + expectedCorePort) throw new Error('Invalid Core loopback URL');
if ((env.DSH_SALES_GATEWAY_UPSTREAM || (staging && mode === 'proxy')) &&
    env.DSH_SALES_GATEWAY_UPSTREAM !== '127.0.0.1:' + expectedGatewayPort) throw new Error('Invalid gateway upstream');
if (mode === 'proxy') {
  if (!/^[A-Za-z0-9_-]{32,256}$/.test(env.DSH_SALES_CORE_PROXY_TOKEN ?? '')) throw new Error('Set a valid Core proxy token');
} else {
  const config = readServiceConfig(configFile);
  if (config.cloud !== true || (config.port ?? 3093) !== expectedCorePort ||
      config.gateway?.port !== expectedGatewayPort || !config.gateway.reverseProxy || config.gateway.lan)
    throw new Error('Invalid Core or reverse-proxied gateway configuration');
  if (mode === 'core' && !config.proxyToken) throw new Error('Configure Core proxy authentication');
  if (config.env.DSH_SALES_CONFIG_KEY && !/^[a-f0-9]{64}$/i.test(config.env.DSH_SALES_CONFIG_KEY))
    throw new Error('Invalid config encryption key');
  if (config.feishuTargets !== undefined && (!config.feishuTargets ||
      Array.isArray(config.feishuTargets) || typeof config.feishuTargets !== 'object'))
    throw new Error('feishuTargets must be an object');
  if (!data) throw new Error('Set DSH_SALES_LAB_DATA');
  checkWorkbenchKey(data, { env: config.env });
  if (mode === 'core') {
    resolveScreenshotVlm(config.screenshotVlm, () => {
      const settings = createWorkbenchConfig(data, { env: config.env, readOnly: true });
      try { return { apiKey: readApiKey(settings.env, false), model: profileModel(settings.env) }; }
      finally { settings.clear(); }
    });
  }
}
JS
