import { appendFileSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { format } from 'node:util';

const dayMs = 86400000;
const pattern = /^workbench-(\d{4}-\d{2}-\d{2})(?:\.(\d+))?\.log$/;

export function createServiceLogger(directory, { now = Date.now, maxBytes = 20 * 1024 * 1024 } = {}) {
  mkdirSync(directory, { recursive: true });
  let current;
  let sequence;
  let size;
  const file = () => join(directory, 'workbench-' + current + (sequence ? '.' + sequence : '') + '.log');

  function write(level, args) {
    const at = new Date(now()).toISOString();
    const day = at.slice(0, 10);
    if (day !== current) {
      const earliest = new Date(Date.parse(day) - 13 * dayMs).toISOString().slice(0, 10);
      current = day;
      sequence = 0;
      for (const name of readdirSync(directory)) {
        const match = pattern.exec(name);
        if (match?.[1] < earliest) rmSync(join(directory, name));
        if (match?.[1] === day) sequence = Math.max(sequence, Number(match[2] || 0));
      }
      size = statSync(file(), { throwIfNoEntry: false })?.size ?? 0;
    }
    const line = Buffer.from(at + ' ' + level + ' ' + format(...args) + '\n');
    const entry = line.length > maxBytes ? Buffer.concat([line.subarray(0, maxBytes - 1), Buffer.from('\n')]) : line;
    if (size + entry.length > maxBytes) {
      sequence++;
      size = 0;
    }
    appendFileSync(file(), entry);
    size += entry.length;
  }

  return {
    log: (...args) => write('INFO', args),
    warn: (...args) => write('WARN', args),
    error: (...args) => write('ERROR', args),
  };
}
