import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { officeUiSelector } from '../deploy/linux/office-ui.mjs';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';

const tenantId = 'synthetic-sales';
const frame = '/sales/team?desktop=1&standalone=1';
const sheet = '/sales/team-static/standalone.css';
const marker = 'data-office-ui="v10"';

test('V10 名单与入口、待核卡独立，按实时公司和员工选择，失效立即回旧版', async t => {
  let roster;
  const f = await createSalesFixture(t, { multiAccount:true,reviewEnabled:true,
    v10Rollout:()=>roster });
  const {seller,peer} = f.people;
  async function page(role,version) {
    const res = await f.send(frame+'&v10=1', f.cookies[role], undefined, {headers:{'x-office-v10':'1'}});
    assert.equal(res.status,200);
    assert.match(res.headers.get('cache-control'),/no-store/);
    assert.ok(res.headers.get('content-security-policy'));
    assert.equal((await res.text()).includes(marker),version);
    const css = await f.send(sheet,f.cookies[role]);
    assert.equal(css.status,200);
    assert.equal((await css.text()).includes('--ui-r-island'),version);
  }
  await page('seller',false);
  roster={tenantId,sales:[seller]};
  await page('seller',true);
  await page('peer',false);
  const ticket=await f.issue();
  assert.equal(ticket.cohortReviewFor,seller);
  roster={tenantId,sales:[peer]};
  await page('seller',false);
  await page('peer',true);
  assert.equal((await f.send('/sales/m-api/customers',f.cookies.seller,undefined,{token:ticket.token})).status,200);
  assert.equal((await f.issue()).cohortReviewFor,seller);
  roster={tenantId:'wrong',sales:[seller]};
  await page('seller',false);
  roster={tenantId,sales:[seller,seller]};
  await page('seller',false);
  f.offline(true);
  assert.equal((await f.send(frame,f.cookies.seller)).status,503);
});

test('V10 老板单独切换，匿名大厅固定旧版，名单不授予岗位', async t => {
  let roster;
  const f=await createSalesFixture(t,{standaloneBossBoard:true,salesBoss:true,v10Rollout:()=>roster});
  const css='/boss-board-static/summary.css';
  const page=async(path,role)=>await (await f.send(path,f.cookies[role])).text();
  roster={tenantId,sales:[f.people.seller],boss:[f.people.admin]};
  assert.ok((await page(css,'admin')).includes('--ui-r-island'));
  assert.ok(!(await page(css,'boss')).includes('--ui-r-island'));
  assert.ok(!(await page('/office-login')).includes('--ui-r-island'));
  assert.ok((await page('/office-login','seller')).includes('--ui-r-island'));
  roster={tenantId,boss:[f.people.seller]};
  assert.equal((await f.send(css,f.cookies.seller)).status,403);
  assert.ok(!(await page(css,'admin')).includes('--ui-r-island'));
});

test('V10 只使用独立名单，文件原子替换、损坏、冲突和双空回退均不复用旧版选择结果',t=>{
  const dir=mkdtempSync(join(tmpdir(),'office-ui-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,'rollout.json');
  const person={tenantId,personId:'P-test'};
  const roster=JSON.stringify({tenantId,sales:['P-test'],boss:[]});
  const env={DSH_OFFICE_STANDALONE_ROLLOUT:roster};
  assert.equal(officeUiSelector(env).selected(person,'sales'),false);
  env.DSH_OFFICE_V10_ROLLOUT_FILE=file;
  const ui=officeUiSelector(env);
  const publish = text => {
    writeFileSync(file+'.new',text);
    renameSync(file+'.new',file);
  };
  assert.equal(ui.selected(person,'sales'),false);
  publish(roster);
  assert.equal(ui.selected(person,'sales'),true);
  assert.equal(ui.selected(person,'boss'),false);
  assert.equal(officeUiSelector({...env,DSH_OFFICE_V10_ROLLOUT:roster}).selected(person,'sales'),false);
  publish(roster.replace('P-test','P-next'));
  assert.equal(ui.selected(person,'sales'),false);
  publish(roster);
  assert.equal(ui.selected(person,'sales'),true);
  publish('{');
  assert.equal(ui.selected(person,'sales'),false);
  publish(JSON.stringify({tenantId,sales:[],boss:[]}));
  assert.equal(ui.selected(person,'sales'),false);
});
