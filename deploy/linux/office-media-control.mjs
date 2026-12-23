import { randomBytes } from 'node:crypto';
import { openSync, fchmodSync, writeFileSync, fsyncSync, closeSync, renameSync, lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { serviceSecret } from '../../sales-inbox/core/external-proof.mjs';

export function publishState(file, enabled) {
  const dir = dirname(file);
  const st = lstatSync(dir);
  if (!st.isDirectory() || (process.platform === 'linux' && (st.uid !== process.getuid() || (st.mode & 0o022))))
    throw Error('Unsafe media control directory');
  const fresh = randomBytes(16).toString('hex');
  const temp = join(dir, '.state-' + fresh);
  const fd = openSync(temp, 'wx', 0o644);
  try {
    writeFileSync(fd, enabled ? 'enabled:' + fresh + '\n' : 'disabled\n');
    fchmodSync(fd,0o644);
    fsyncSync(fd);
  } finally { closeSync(fd); }
  renameSync(temp,file);
  if (process.platform === 'linux') {
    const parent = openSync(dir,'r');
    try { fsyncSync(parent); } finally { closeSync(parent); }
  }
}

export async function control(action, {
  state = '/etc/dsh-office-media/state', key = '/etc/office-private/principal',
  assets = '/opt/dsh-media-workbench/frontend/dist/live', port = 3083, mediaPort = 3460
} = {}) {
  if (!['enable','disable','status'].includes(action)) throw Error('Expected enable, disable or status');
  // Closing must never depend on healthy upstreams or an available key.
  if (action === 'disable') publishState(state,false);
  const authorization = 'Bearer ' + serviceSecret(key);
  const get = (p,path,headers) => fetch('http://127.0.0.1:' + p + path,
    { headers, redirect:'error', signal:AbortSignal.timeout(2500) });
  async function poll() {
    const r = await get(port,'/internal/office-media/status',{authorization});
    const status = r.headers.get('x-media-state');
    if (r.status !== 204 || !['enabled','disabled'].includes(status)) throw Error('Office health/state unconfirmed');
    return status;
  }
  const current = await poll();
  if (action === 'status') return current;
  if (action === 'disable') {
    if (current !== 'disabled') throw Error('Check state path');
    return current;
  }
  const r = await get(mediaPort,'/readyz');
  const report = await r.json();
  if (!r.ok || report.service !== 'media-api' || report.mode !== 'database' || report.status !== 'ready' ||
      report.recoveryHold === true) throw Error('Media not ready');
  for (const name of ['workbench.js','production.css','common.css','ops.css']) {
    const info = lstatSync(join(assets,name));
    if (!info.isFile() || !info.size) throw Error('Media assets incomplete');
  }
  if (current === 'enabled') return current;
  publishState(state,true);
  try {
    if (await poll() !== 'enabled') throw Error('Enable not confirmed');
    return 'enabled';
  } catch (err) { publishState(state,false); throw err; }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.platform !== 'linux' || process.getuid() !== 0) throw Error('Requires Linux operator');
  process.umask(0o022);
  console.log(await control(process.argv[2]));
}
