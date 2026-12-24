// Explicit two-repository test, with MEDIA_TEST_ROOT pointing to the isolated media tree.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMediaFixture } from './fixtures/phase2d-media.mjs';

const me='/media/api/v1/me';
const access='/media/api/v1/videos/TEST-VIDEO-001/access';
const brief='/media/api/v1/workbench/brief';
const get=async (f,cookie,path=me)=>{
  const response=await f.mediaCall(path,cookie);
  assert.equal(response.status,200,path);
  return response.json();
};

test('新媒体入口不继承销售管理、兼职、拍剪和资金权限',async t=>{
  const f=await createMediaFixture(t);
  for(const role of ['seller','admin','parttime']) {
    const result=await f.officeCall('/office-api/media-entry',f.cookie(role));
    assert.deepEqual(await result.json(),{visible:false});
    assert.equal((await f.officeCall('/media',f.cookie(role))).status,403);
  }
  const {mediaCookie}=await f.login('member');
  const profile=await get(f,mediaCookie);
  assert.deepEqual(profile.domainRoles,[]);
  assert.equal(profile.canViewFunds,false);
  assert.deepEqual(profile.navigation,[]);
  assert.equal((await f.mediaCall(access,mediaCookie)).status,403);
  const summary=await get(f,mediaCookie,brief);
  assert.deepEqual([summary.status,summary.videoCount,summary.taskCount,summary.items],['unassigned',0,0,[]]);
  assert.deepEqual(f.stats,{external:0,harness:0});
});

test('剪辑只读获准作品，误配资金无效，投手还需账号资金授权',async t=>{
  const f=await createMediaFixture(t);
  for(const [role,domain,funds] of [['editor','editor',true],['buyer','media_buyer',true],['ops','ops',false]]) {
    const {mediaCookie}=await f.login(role);
    f.grant(role,domain,{videoId:'TEST-VIDEO-001',funds});
    const current=await get(f,mediaCookie,access);
    assert.equal(current.allowedActions.includes('funds.read'),role==='buyer');
    assert.equal(current.allowedActions.includes('handoff.accept'),role==='editor');
    const second=await f.mediaCall(access.replace('001','002'),mediaCookie);
    assert.equal(second.status,403);
    const summary=await get(f,mediaCookie,brief);
    assert.deepEqual(summary.items.map(item=>item.videoId),['TEST-VIDEO-001']);
    assert.equal(summary.items[0].totalPlays,0);
    assert.doesNotMatch(JSON.stringify(summary),/synthetic-private|TEST-VIDEO-002|funds|account|token/);
  }
  assert.deepEqual(f.stats,{external:0,harness:0});
});

test('办公退出后原媒体凭据失效，同人其他设备不被误撤，主部门调出时全部拒绝',async t=>{
  const f=await createMediaFixture(t);
  const first=await f.login('editor'), second=await f.login('editor');
  assert.equal((await f.officeCall('/office-logout',first.officeCookie)).status,302);
  for(const path of [me,brief,access]) assert.equal((await f.mediaCall(path,first.mediaCookie)).status,401);
  await get(f,second.mediaCookie);
  f.department('editor','od_sales');
  assert.equal((await f.mediaCall(me,second.mediaCookie)).status,401);
  assert.deepEqual(f.stats,{external:0,harness:0});
});

test('媒体独立停用及重新启用不恢复旧票，双岗员工始终可进入销售',async t=>{
  const f=await createMediaFixture(t);
  const {officeCookie,mediaCookie}=await f.login('dual');
  const sales=()=>f.officeCall('/?sales-entry=workbench',officeCookie);
  assert.equal((await sales()).status,200);
  f.toggle(false);
  assert.ok([401,403,503].includes((await f.mediaCall(me,mediaCookie)).status));
  assert.equal((await sales()).status,200);
  f.toggle(true);
  assert.equal((await f.mediaCall(me,mediaCookie)).status,401);
  await get(f,(await f.login('dual')).mediaCookie);
  assert.equal((await sales()).status,200);
  assert.deepEqual(f.stats,{external:0,harness:0});
});
