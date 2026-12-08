import { spawnSync } from 'node:child_process';
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Windows sandbox runners support inherited file handles even when stdio pipes are unavailable.
export function runNodeCli(script, args, env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'node-cli-output-'));
  const streams = [];
  try {
    for (const stream of ['stdout', 'stderr']) streams.push(openSync(join(dir, stream), 'w', 0o600));
    const r = spawnSync(process.execPath, [script, ...args], { stdio: ['ignore', ...streams], env: { ...process.env, ...env } });
    if (r.error) throw r.error;
    return { status: r.status, stdout: readFileSync(join(dir, 'stdout'), 'utf8'), stderr: readFileSync(join(dir, 'stderr'), 'utf8') };
  } finally {
    for (const fd of streams) closeSync(fd);
    rmSync(dir, { recursive: true, force: true });
  }
}
