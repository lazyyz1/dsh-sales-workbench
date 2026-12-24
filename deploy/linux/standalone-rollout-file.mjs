import { closeSync, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { normalizeStandaloneRollout } from './standalone-rollout.mjs';

const maxBytes = 64 * 1024;
const unavailable = () => { throw new Error('无法核对独立工作台灰度名单'); };

function stamp(info) {
  if (!info.isFile() || info.size > maxBytes || !info.size) unavailable();
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join('/');
}

function parse(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > maxBytes) unavailable();
  return normalizeStandaloneRollout(JSON.parse(text.replace(/^\uFEFF/, '')));
}

// Undefined means no pilot was configured. A broken pilot must never be
// mistaken for that case: the original switches alone enable all employees.
export function readStandaloneRollout(env) {
  const inline = env.DSH_OFFICE_STANDALONE_ROLLOUT;
  const path = env.DSH_OFFICE_STANDALONE_ROLLOUT_FILE;
  if (path === undefined && inline === undefined) return undefined;
  if (path === undefined) {
    try {
      const fixed = parse(inline);
      return () => fixed;
    } catch { return unavailable; }
  }
  if (inline !== undefined || typeof path !== 'string' || !isAbsolute(path)) return unavailable;

  // Publish by replacing a local file atomically. Keep at most one validated
  // snapshot, keyed by file identity as well as timestamps (same-size swaps).
  let last;
  return () => {
    try {
      const key = stamp(lstatSync(path, { bigint:true }));
      if (key === last?.key) return last.value;
      const fd = openSync(path, 'r');
      try {
        if (stamp(fstatSync(fd, { bigint:true })) !== key) unavailable();
        const value = parse(readFileSync(fd, 'utf8'));
        if (stamp(fstatSync(fd, { bigint:true })) !== key) unavailable();
        last = { key, value };
        return value;
      } finally { closeSync(fd); }
    } catch {
      last = undefined;
      return unavailable();
    }
  };
}
