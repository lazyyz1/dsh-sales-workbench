import test from 'node:test';
import assert from 'node:assert/strict';
import { governance, tenantKey, corpId } from './fixtures/wecom-governance.mjs';
import { createDirectorySync, directoryInterval, directoryKey } from '../sales-inbox/core/wecom-directory-sync.mjs';
import { createDirectoryClient } from '../sales-inbox/modules/wecom-directory/client.mjs';

const flag = 'DSH_SALES_WECOM_DIRECTORY_SYNC';
function fixture(t) {
  const f = governance(t);
  const env = { [flag]:'1' }, config = { corpId, secret:'test' };
  const records = new Map(['one','two','new','four','five'].map((id,i) =>
    [id,{ errcode:0, status:[1,2,4,5,99][i], name:'姓名'+id, alias:'别名'+id }]));
  const remote = { list:async()=>[...records.keys()], member:async id=>records.get(id) || {errcode:60111} };
  const service = createDirectorySync({ ...f, env, config:()=>config, client:()=>remote });
  const state = id => f.storage.doc('wecom-directory-state').get(directoryKey(tenantKey,corpId,id));
  return { ...f, env, config, records, remote, service, state };
}

test('read-only adapter preserves status, alias and WeCom business errors', async () => {
  const client = createDirectoryClient({ corpId, secret:'contact', agentSecret:'profile', callGapMs:0 },{
    fetchImpl:async url => {
      if (url.pathname.endsWith('/gettoken')) return Response.json({ errcode:0, access_token:url.searchParams.get('corpsecret') });
      if (url.pathname.endsWith('/get_follow_user_list')) return Response.json({ errcode:0, follow_user:['user','user'] });
      assert.equal(url.searchParams.get('access_token'),'profile');
      return Response.json(url.searchParams.get('userid') === 'user' ?
        { errcode:0, userid:'user', status:2, name:'姓名', alias:'别名' } : { errcode:60111 });
    },
  });
  assert.deepEqual(await client.list(),['user']);
  assert.deepEqual(await client.member('user'),{ errcode:0, status:2, name:'姓名', alias:'别名' });
  assert.equal((await client.member('gone')).errcode,60111);
});

test('directory displays unbound members, protects former names, ownership and custom alias', async t => {
  const f = fixture(t);
  f.directory.unbindWecom(f.first,'two',corpId);
  f.write(db => db.prepare('INSERT INTO wecom_account_profiles(corp_id,user_id,display_name,updated_at,updated_by) VALUES(?,?,?,?,?)')
    .run(corpId,'one','自定义','date',f.first));
  f.storage.insertCustomer({ id:'C', owner:{id:f.first}, initialOwnerId:f.first, wecomOwnerId:f.first,
    wecom:{corpId,memberId:'one'},events:[] });
  const before = f.storage.getCustomer('C');
  await f.service.sync();
  assert.deepEqual([...f.records.keys()].map(id=>f.state(id).directoryStatus),['active','disabled','inactive','exited','unknown']);
  const row = f.service.read().items.find(r=>r.userId==='new');
  assert.equal(row.employeeId,null);
  assert.equal(row.liveAlias,'别名new');
  assert.equal(f.directory.bindingOwner(corpId,'new'),undefined);
  const changed = f.state('one').lastNameChangedAt;
  assert.ok(changed);
  f.advance(1000);
  await f.service.sync();
  assert.equal(f.state('one').lastNameChangedAt,changed);
  assert.deepEqual(f.directory.wecomAccounts(f.first,{includeUnbound:true}).map(r=>r.name),['姓名one','原名two']);
  assert.equal(f.storage.read(db=>db.prepare('SELECT display_name FROM wecom_account_profiles').get().display_name),'自定义');
  assert.deepEqual(f.storage.getCustomer('C'),before);
});

test('60111 remains pending even when repeated, deletion requires a matching official receipt',async t=>{
  const f=fixture(t);
  f.records.set('one',{errcode:60111});
  await f.service.sync();
  await f.service.sync();
  assert.equal(f.state('one').directoryStatus,'missing_review');
  assert.equal(f.state('one').consecutiveMissing,2);
  assert.equal(f.directory.bindingOwner(corpId,'one').id,f.first);
  const boundAt=f.directory.wecomAccounts(f.first)[0].boundAt;
  f.directory.removeDirectoryAccount(f.first,corpId,'one','event');
  f.storage.doc('office-directory-state').set('deleted-account:'+JSON.stringify([corpId,'one']),{owner:f.first,boundAt});
  await f.service.sync();
  assert.equal(f.state('one').directoryStatus,'deleted');
});

test('strict switch, scheduler and manual single flight, stale result and mass-drop protection',async t=>{
  const f=fixture(t);
  assert.equal(directoryInterval,1800000);
  for(const invalid of [undefined,1,'true','0']) {
    f.env[flag]=invalid;
    await assert.rejects(f.service.sync(),{status:409});
  }
  f.env[flag]='1';
  const first=f.service.sync();
  assert.equal(first,f.service.sync());
  await first;
  const initial=f.state('one');
  const late=f.service.sync();
  assert.equal(f.service.observation(tenantKey,corpId,'one').liveAlias,'别名one');
  f.config.secret='changed';
  assert.equal(f.service.observation(tenantKey,corpId,'one'),undefined);
  assert.equal((await late).stale,true);
  assert.equal((await f.service.sync()).breaker,'config_changed');
  f.remote.list=async()=>['one'];
  assert.equal((await f.service.sync()).breaker,'list_drop');
  assert.deepEqual(f.state('one'),initial);
  f.remote.list=async()=>[...f.records.keys()];
  const stale=f.service.sync();
  f.storage.doc('wecom-directory-state').set(directoryKey(tenantKey,corpId,'one'),{...initial,revision:99});
  assert.equal((await stale).stale,true);
  assert.equal(f.state('one').revision,99);
});

test('absent zombie 60111 does not trip member_errors, while real API errors or listed 60111 do', async t => {
  const f = fixture(t);
  // 2 existing bound accounts are already absent from follow_user_list and return 60111,
  // while 3 live accounts in follow_user_list succeed (2/5 = 40% >= 30%): must succeed, not break.
  f.records.delete('one');
  f.records.delete('two');
  const ok = await f.service.sync();
  assert.equal(ok.breaker, undefined);
  assert.equal(ok.failures, 0);
  assert.equal(f.state('one').directoryStatus, 'missing_review');
  assert.equal(f.state('two').directoryStatus, 'missing_review');
  assert.equal(f.state('new').directoryStatus, 'inactive');
  const preserved = f.state('new');

  // Real WeCom permission errors (>=2 and >=30%) trip member_errors and keep old state.
  f.records.set('new', { errcode: 60011 });
  f.records.set('four', { errcode: 60011 });
  const permFail = await f.service.sync();
  assert.equal(permFail.breaker, 'member_errors');
  assert.deepEqual(f.state('new'), preserved);

  // Contradictory 60111 on IDs returned by follow_user_list also trips member_errors.
  f.records.set('new', { errcode: 60111 });
  f.records.set('four', { errcode: 60111 });
  const listedMissing = await f.service.sync();
  assert.equal(listedMissing.breaker, 'member_errors');
  assert.deepEqual(f.state('new'), preserved);
});
