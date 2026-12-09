import { createServer } from 'node:http';
import { disabledCollector } from '../collector/protocol.mjs';

// Previously distributed LAN links use a dedicated HTTP port.
export function createRetiredInstaller(gatewayConfig) {
  let listener;
  async function start() {
    const config = gatewayConfig();
    if (listener || !config?.installerPort || !config.peers) return;
    listener = createServer({ headersTimeout: 8000, requestTimeout: 10000 }, (req, res) => {
      const local = config.peers.check(req.socket.remoteAddress || '', 'ipv4') &&
        req.headers.host === config.host + ':' + config.installerPort;
      const gone = ['/install', '/install/download'].includes(req.url);
      res.writeHead(local ? gone ? 410 : 404 : 403, { 'cache-control': 'no-store', 'content-type': 'application/json' });
      res.end(local && gone ? JSON.stringify(disabledCollector) : undefined);
    });
    await new Promise((resolve, reject) => {
      listener.once('error', reject);
      listener.listen(config.installerPort, config.host, resolve);
    });
  }
  async function stop() {
    if (!listener) return;
    const server = listener;
    listener = undefined;
    await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  }
  return { start, stop };
}
