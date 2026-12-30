import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSalesAccounts } from '../../sales-inbox/sales-accounts.mjs';
import { initializeWorkbench } from '../../sales-inbox/store/index.mjs';

export const corpId = 'wwGovernance', tenantKey = 'test-company';
export function governance(t) {
  const folder = mkdtempSync(join(tmpdir(), 'wecom-governance-'));
  const storage = initializeWorkbench(folder);
  t.after(() => { storage.close(); rmSync(folder,{ recursive:true, force:true }); });
  let time = Date.parse('2026-12-01T09:00:00+08:00');
  const now = () => time;
  const accounts = createSalesAccounts({ storage, now });
  const { directory } = accounts;
  const write = fn => storage.transaction(() => storage.read(fn));
  function person(userId, role) {
    const { id } = directory.login({ tenantKey, appId:'cli_test', openId:'ou_'+userId, userId, name:userId });
    write(db => db.prepare('UPDATE people SET role=? WHERE id=?').run(role,id));
    return id;
  }
  const admin = person('admin','admin'), first = person('first','sales'), next = person('next','sales');
  const bind = (id,userId) => directory.bind(id,{ corpId,userId,name:'原名'+userId });
  bind(first,'one');
  bind(first,'two');
  return { folder, storage, accounts, directory, write, bind, first, next, admin, now, tenant:()=>tenantKey, corp:()=>corpId,
    advance: ms => { time += ms; }, setTime: at => { time = Date.parse(at); } };
}
