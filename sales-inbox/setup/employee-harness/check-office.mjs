import { readFileSync } from 'node:fs';
import { X509Certificate } from 'node:crypto';
import { get } from 'node:https';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { teamOrigin } from './team-origin.mjs';

export function checkOffice({ ca, origin = teamOrigin, getImpl = get }) {
  return new Promise(resolve => {
    const request = getImpl(new URL('/sales/team', origin), { ca, signal: AbortSignal.timeout(7000) }, response => {
      let found = false;
      let tail = '';
      response.setEncoding('utf8');
      response.on('data', chunk => {
        const content = tail + chunk;
        found ||= content.includes('/sales/team-static/sales-team.js');
        tail = content.slice(-80);
      });
      response.on('end', () => resolve(response.statusCode === 200 && found));
      response.once('error', () => resolve(false));
    });
    request.once('error', () => resolve(false));
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const ca = new X509Certificate(readFileSync(new URL('./office-root.cer', import.meta.url))).toString();
  process.exitCode = await checkOffice({ ca }) ? 0 : 1;
}
