#!/usr/bin/env node
// node scripts/dev-mobile-session.mjs --data-dir <目录> --kind sales_wecom --person-id <员工编号>
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { mobileExchangeLocation, safeMobileNext } from '../sales-inbox/modules/auth/one-time.mjs';
import { createPeople } from '../sales-inbox/people.mjs';
import { readServiceConfig } from '../sales-inbox/service-config.mjs';
import { workbenchFor } from '../sales-inbox/store/index.mjs';
import { databaseName } from '../sales-inbox/store/schema.mjs';

const devOnly = '仅限本机开发调试，禁止在云端/生产环境签发调试码';

function loopbackOrigin(value) {
  // Match the supplied authority before URL canonicalization (e.g. 127.1).
  if (!/^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/?$/i.test(value)) {
    throw new Error('--origin 仅允许 HTTP(S) 回环地址 127.0.0.1、localhost 或 [::1]');
  }
  return new URL(value).origin;
}

export async function issueDevMobileSession({ dataDir, config = process.env.DSH_SALES_CORE_CONFIG,
  kind, personId, corpId, userId, next, origin = 'http://127.0.0.1:13093' }) {
  if (process.env.NODE_ENV === 'production') throw new Error(devOnly);
  const base = loopbackOrigin(origin);
  if (!dataDir || !personId || !['sales_wecom', 'boss_feishu'].includes(kind)) {
    throw new Error('须指定 --data-dir、--person-id 和 --kind sales_wecom|boss_feishu');
  }
  if (corpId !== undefined || userId !== undefined) {
    if (kind !== 'sales_wecom' || !corpId || !userId) throw new Error('仅销售会话可同时指定 --corp-id 和 --user-id');
  }
  dataDir = resolve(dataDir);
  const localConfig = join(dataDir, 'core.json');
  const configFile = config || (existsSync(localConfig) && localConfig);
  const options = configFile ? readServiceConfig(resolve(configFile)) : {};
  if (options.cloud === true) throw new Error(devOnly);
  if (!existsSync(join(dataDir, databaseName))) throw new Error('找不到本机工作台数据库 workbench.sqlite');
  next = safeMobileNext(next);
  const core = createWorkbenchCore({ dataDir, config: { ...options, workerHome: options.workerHome || dataDir,
    prepareHost: false, syncDaemon: false, harnessEntry: false }, logger: { log() {}, warn() {}, error() {} } });
  try {
    const storage = workbenchFor(dataDir);
    const code = storage.transaction(() => {
      if (kind === 'sales_wecom' && !corpId) {
        const verified = createPeople(storage).wecomAccounts(personId).filter(row => row.bindingStatus === 'verified');
        if (verified.length > 1) throw new Error('存在多条已核验绑定，请同时指定 --corp-id 和 --user-id');
        if (verified.length) ({ corpId, userId } = verified[0]);
      }
      return core.mobileLogin.issueExchangeCode({ sessionKind: kind, personId, corpId, userId, next });
    });
    return { url: new URL(mobileExchangeLocation(next, code), base).href, code, kind, personId, next, expiresInSec: 60 };
  } finally { await core.stop(); }
}

async function main() {
  const string = { type: 'string' };
  const { values: v } = parseArgs({ options: { 'data-dir': string, config: string, kind: string, 'person-id': string,
    'corp-id': string, 'user-id': string, next: string, origin: string, json: { type: 'boolean' } } });
  const result = await issueDevMobileSession({ dataDir: v['data-dir'], config: v.config, kind: v.kind,
    personId: v['person-id'], corpId: v['corp-id'], userId: v['user-id'], next: v.next, origin: v.origin });
  console.log(v.json ? JSON.stringify(result) : result.url);
}

if (import.meta.main) main().catch(error => { console.error(error.message); process.exitCode = 1; });
