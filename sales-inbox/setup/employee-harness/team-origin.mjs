import { existsSync, readFileSync } from 'node:fs';

const file = new URL('./team-origin.txt', import.meta.url);
const saved = existsSync(file) ? readFileSync(file, 'utf8').trim() : '';
const configured = new URL(process.env.DSH_SALES_TEAM_ORIGIN || saved || 'https://127.0.0.1:3443');
if (configured.protocol !== 'https:' || configured.username || configured.password ||
    configured.pathname !== '/' || configured.search || configured.hash) {
  throw new Error('团队工作台地址必须是 HTTPS 地址。');
}
export const teamOrigin = configured.origin;
