import { readFileSync } from 'node:fs';
import { X509Certificate } from 'node:crypto';
import { get } from 'node:https';

const ca = new X509Certificate(readFileSync(new URL('./office-root.cer', import.meta.url))).toString();
const request = get(new URL('/sales/team', process.env.DSH_SALES_TEAM_ORIGIN || 'https://127.0.0.1:3443'), { ca, signal: AbortSignal.timeout(7000) }, response => {
  let found = false;
  let tail = '';
  response.setEncoding('utf8');
  response.on('data', chunk => {
    const content = tail + chunk;
    found ||= content.includes('/sales/team-static/sales-team.js');
    tail = content.slice(-80);
  });
  response.on('end', () => { process.exitCode = response.statusCode === 200 && found ? 0 : 1; });
  response.once('error', () => { process.exitCode = 1; });
});
request.once('error', () => { process.exitCode = 1; });
