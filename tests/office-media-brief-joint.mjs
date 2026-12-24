// Run separately with MEDIA_TEST_ROOT pointing to the compatible isolated media checkout.
import test from 'node:test';
import assert from 'node:assert/strict';
import {defineTool} from '../runtime/node_modules/@deepseek-ai/dsh-tools/lib/index.js';
import {registerMediaBrief} from '../deploy/linux/office-media-brief.mjs';
import {createMediaFixture} from './fixtures/phase2d-media.mjs';

test('本地 Harness 定义只读媒体工具，实际办公与媒体会话双重复验，退出后不能重读',async t=>{
  const f=await createMediaFixture(t);
  const {officeCookie,mediaCookie}=await f.login('editor');
  f.grant('editor','editor',{videoId:'TEST-VIDEO-001'});
  const session={},agent={session};
  const binding={
    async revalidate(){
      const entry=await f.officeCall('/office-api/media-entry',officeCookie);
      if(!entry.ok || !(await entry.json()).visible)return false;
      const current=await f.mediaCall('/media/api/v1/me',mediaCookie);
      await current.arrayBuffer();
      return current.ok;
    },
    read:(path,options)=>f.mediaCall(path,mediaCookie,options),
  };
  let tool,enabled=true;
  registerMediaBrief({defineTool,enabled:()=>enabled,
    bindingFor:(a,s)=>a===agent && s===session && binding,
    tools:{register(value){tool=value;}}});
  const call=()=>tool.execute({},{agent,signal:AbortSignal.timeout(8000)});
  const result=JSON.parse((await call()).data);
  assert.equal(result.scope,'self');
  assert.deepEqual(result.items.map(item=>item.videoId),['TEST-VIDEO-001']);
  assert.ok(result.items[0].tasks.includes('handoff.accept'));
  assert.doesNotMatch(JSON.stringify(result),/private-title|TEST-VIDEO-002|media_session|sales_workbench|account|budget|share_url/);
  enabled=false;
  await assert.rejects(call());
  assert.equal((await f.mediaCall('/media/api/v1/me',mediaCookie)).status,200);
  enabled=true;
  assert.equal((await f.officeCall('/office-logout',officeCookie)).status,302);
  await assert.rejects(call());
  assert.equal(f.stats.external,0);
  assert.equal(f.stats.harness,0);
});
