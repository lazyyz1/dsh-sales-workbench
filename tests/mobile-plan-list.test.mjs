import assert from 'node:assert/strict';
import test from 'node:test';
import { createCustomerList,filterParams,readFilters } from '../mobile-client/src/customer-logic.js';
import { followupQueuePath } from '../mobile-client/src/followups.js';
import { mobilePlanLine } from '../mobile-client/src/pages/customers.js';
import { fixture } from './fixtures/b1-mobile.mjs';

test('手机 · 计划分组按人、顶部日程按件。工作号选项同时限制日程和客户卡，翻页保留选择',async t=>{
  const f=fixture(t);
  f.customer('who'); f.customer('next');
  const schedule=(id,key,start)=>f.http('customers/'+id+'/followups',{body:{
    action:'create',kind:'call',day:'2026-12-10',title:'回访确认计划',start,requestId:key}});
  await schedule('who','t1','09:05'); await schedule('who','t2','09:15'); await schedule('next','t3','09:45');
  const filters=readFilters('?scope=mine&planBucket=late&wecomAccount=wwTest%3Aseller');
  assert.deepEqual(readFilters(filterParams(filters)),filters);
  const queue=await f.http(followupQueuePath({bucket:'late',wecomAccount:filters.wecomAccount}).slice(1));
  const list=createCustomerList(path=>f.http(path.slice(1)+'&limit=1'),filters);
  const page=await list.first();
  assert.equal(queue.counts.late,3);
  assert.equal(page.planCounts.late,2);
  assert.equal(page.items.length,1);
  assert.deepEqual(mobilePlanLine(page.items[0]),{description:'回访确认计划 → 回访确认计划',status:'逾期 09:05',tone:'danger'});
  assert.deepEqual((await list.more()).items.map(row=>row.id),['who','next']);
  assert.equal((await f.http(followupQueuePath({bucket:'late',wecomAccount:'wwTest:second'}).slice(1))).counts.late,0);
});

test('手机看板只取精确 S/A 名单，全部不套默认分组，拒绝时不换查询重试',async()=>{
  for (const bucket of ['', 'P1_OVERDUE']) {
    const calls=[];
    const criteria=readFilters('?focus=saPipeline&bucket='+bucket+'&wecomAccount=ww%3Aone');
    const list=createCustomerList(async path=>{
      calls.push(path);
      return {items:[],asOf:'at',nextCursor:calls.length===1?'more':null};
    }, criteria);
    await list.first(); await list.more();
    for (const path of calls) {
      const p=new URL(path,'http://localhost').searchParams;
      assert.equal(p.get('focus'),'saPipeline');
      assert.equal(p.get('bucket'),bucket||null);
      assert.equal(p.get('wecomAccount'),'ww:one');
    }
    assert.match(calls[1], /cursor=more/);
    for (const status of [400,403]) {
      let n=0;
      const blocked=createCustomerList(async()=>{ n++;throw Object.assign(Error(),{status,code:'INVALID_ARGUMENT'}); },criteria);
      await assert.rejects(blocked.first(),{status});
      assert.equal(n,1);
    }
  }
});

test('手机全部客户在新旧查询协议间保留工作号和搜索词', async()=>{
  for (const mode of ['a','b','combined']) {
    const list=createCustomerList(async path=>{
      const p=new URL(path,'http://localhost').searchParams;
      assert.equal(p.get('wecomAccount'),'x:y');
      assert.equal(p.get('q'),'学校');
      if (mode==='a' && p.has('scope') || mode==='b' && p.has('planBucket'))
        throw Object.assign(Error(),{status:400,code:'INVALID_ARGUMENT'});
      if (mode!=='a') assert.equal(p.get('scope'),'all');
      return { items:[{id:'one'}],counts:{P0_URGENT:1},...(mode!=='b' && {planCounts:{all:1}}) };
    },readFilters('?scope=all&planBucket=all&wecomAccount=x%3Ay&q=学校'));
    assert.equal((await list.first()).items[0].id,'one');
  }
});

test('手机 · 旧版列表降级且权限错误禁止重试，历史链接保持旧语义',async()=>{
  const params=readFilters('?scope=mine&planBucket=all');
  const calls=[];
  const list=createCustomerList(async path=>{
    calls.push(path);
    if(path.includes('planBucket')) throw Object.assign(new Error('older'),{status:400,code:'INVALID_ARGUMENT'});
    return {counts:{P0_URGENT:1},items:[{id:'A'}]};
  },params);
  assert.equal((await list.first()).items[0].id,'A');
  assert.equal(calls.length,2);
  assert.equal(list.filters.planBucket,'');
  assert.equal(list.groupingUnavailable,true);
  assert.doesNotMatch(calls[1],/scope|planBucket/);
  const other=[];
  const restricted=createCustomerList(async path=>{other.push(path);throw Object.assign(new Error('denied'),{status:403})},params);
  await assert.rejects(restricted.first(),{status:403});
  assert.equal(other.length,1);
  assert.equal(readFilters('?bucket=P0_URGENT&planBucket=late').planBucket,undefined);
  assert.equal(readFilters('?ownerId=P-2&planBucket=late').planBucket,undefined);
});

test('手机 · 缺少计划计数时提示旧分组，普通请求错误和中止不能放宽条件', async()=>{
  const filters=readFilters('?scope=mine&planBucket=late&grade=A');
  const plain=createCustomerList(async()=>({items:[],counts:{P0_URGENT:0}}),filters);
  await plain.first();
  assert.equal(plain.groupingUnavailable,true);
  const newServer=createCustomerList(async()=>({items:[],planCounts:{late:0}}),filters);
  await newServer.first();
  assert.equal(newServer.groupingUnavailable,false);
  for (const code of ['BAD_ACCOUNT',undefined,'INVALID_ARGUMENT']) {
    const controller=new AbortController();
    let calls=0;
    const list=createCustomerList(async()=>{
      calls++;
      if (code==='INVALID_ARGUMENT') controller.abort();
      throw Object.assign(new Error('参数未确认'),{code,status:400});
    },filters,controller.signal);
    await assert.rejects(list.first(),{status:400});
    assert.equal(calls,1);
    assert.equal(list.filters.scope,'mine');
  }
});

test('手机 · 勿扰不显示可外联标题，重排、待核对和完成有不同标签',()=>{
  const line=(group,state)=>mobilePlanLine({planBucket:group,planSummary:{first:{state,start:'10:10'},actions:[{title:'本应隐藏的电话'}]}});
  assert.equal(line('stop','open').description,'暂停主动联系');
  assert.equal(line('today','retry').status,'待重排');
  assert.equal(line('wait','review').status,'待确认');
  assert.equal(line('done','done').status,'已完成');
});
