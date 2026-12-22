import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {initializeWorkbench} from '../sales-inbox/store/index.mjs';
import {createFeishuApi} from '../sales-inbox/feishu-api.mjs';
import {createCoachKnowledge} from '../sales-inbox/modules/sidebar/knowledge-space.mjs';
import {buildKnowledgeIndex} from '../sales-inbox/modules/sidebar/knowledge-index.mjs';
import {sidebarKnowledge,reviewCoachKnowledge} from '../sales-inbox/feishu-reply-knowledge.mjs';
import {verifyPrices} from '../sales-inbox/modules/sidebar/coach-model.mjs';
import {chatReadRoutes} from '../sales-inbox/modules/sidebar/coach-chat.mjs';
import {fixture} from './fixtures/b1-mobile.mjs';

const settings=()=>({tenantKey:'tenant',knowledge:{space:'space',url:'https://fixture.example/wiki/',
  product:'product',principles:'policy',industry:'industries',businessRoot:'ops',pendingRoot:'inbox',archiveRoot:'archive',excludeNodes:['extra']},
  followup:{space:'space',rootNode:'files'},aiTable:{base:'masterBase',table:'masterTable'},
  daily:{base:'dailyBase',table:'dailyTable'},retiredTables:[{tenantKey:'tenant',base:'retiredBase',table:'oldTable'}]});
const products=['AI 招生获客坊','AI 校区经营坊','AI 少儿项目坊','AI 校区增长营','天工少年','鑫世界学府','AI 入企·联合校'];
const rich=(kind,block_id,...parts)=>({block_id,[kind]:{elements:parts.map(content=>({text_run:{content,text_element_style:{bold:true}}}))}});
const para=(id,...parts)=>rich('text',id,...parts);
const header=(id,...parts)=>rich('heading2',id,...parts);
const node=(key,title,parent='',type='docx',obj=key)=>({node_token:key,title,parent_node_token:parent,obj_token:obj,
  obj_type:type,node_type:'origin',space_id:'space',obj_edit_time:'1',has_child:false});
function table(matrix,prefix='') {
  const cells=[],blocks=[];
  for(const [i,row] of matrix.entries())for(const [j,value] of row.entries()){
    const key=prefix+'c'+i+'_'+j;
    cells.push(key);
    const children=value.split('\n').map((v,n)=>para(key+'p'+n,v));
    blocks.push({block_id:key,table_cell:{},children:children.map(p=>p.block_id)},...children);
  }
  return [{block_id:prefix+'priceTable',table:{cells,property:{column_size:matrix[0].length,row_size:matrix.length}}},...blocks];
}
function space(t,existing) {
  const folder=existing?null:mkdtempSync(join(tmpdir(),'coach-kb-'));
  const storage=existing || initializeWorkbench(folder);
  if(folder)t.after(()=>{storage.close();rmSync(folder,{recursive:true,force:true});});
  let time=Date.parse('2026-12-22T03:00:00Z');
  const now=()=>time,config=settings();
  const nodes=[node('catalog','01_产品与报价'),node('product','课程价格','catalog'),node('policy','合规制度'),
    node('tips','聊单资料'),node('industries','行业问题','tips'),node('manual','新人指南','tips'),node('faq','手续','manual','sheet'),
    node('cases','案例复盘'),node('caseBase','复盘表','cases','bitable'),node('unknown','未解析的思维导图','','mindnote'),
    ...['files','ops','inbox','archive','extra'].map(k=>node(k,'任意改名'+k)),
    ...['files','ops','inbox','archive','extra'].map(k=>node(k+'child','禁止读取的子节点',k)),
    node('moved','待审核测试页','inbox'),node('alias','无害名称','','bitable','masterBase'),
    node('dailyAlias','资料','','bitable','dailyBase'),node('old','其他','','bitable','retiredBase'),
    {...node('shortcut','外链','','docx','fileschild'),node_type:'shortcut'},
    node('personal','貌似合规的移动原件'),node('legacy','99_历史归档与旧语料仓')];
  const base={};
  const docs={
    catalog:[para('upgrade','升单必须确认目标，禁止擅自打折、送名额。')],
    policy:[{block_id:'highlight',callout:{},children:['rule']},
      para('rule','客户主动问价不回避，报清价格、周期和服务边界。','客户没问价先不急着报价。禁止承诺结果。')],
    product:[header('price','测试报价'),...table([['产品','官方报价','交付边界'],
      ...products.map((p,i)=>['0'+(i+1)+' '+p,['单家2100元','单家2200元','单家2300元','单家7400元',
        '单年级7400元\n全阶14200元','单家18300元\n两家联报15600元','起步价36000元，按工程量核定'][i],
        ['招生练习','经营练习','不含天工少年正式课件','包含七天陪练','面向一个年级','私董会权益','包含诊断和现场辅导'][i]])]),
      header('calc','算账示例'),para('estimate','AI 校区增长营假设每人实收9999元。'),
      para('comparison','AI 校区增长营两个坊组合价5,960元，三个坊组合价8,940元，仅作对比口径。')],
    tips:[para('far','客户说太远，询问所在城市和可选交通。'),para('silent','发完报价不理我，先了解顾虑，不要连续催问。')],
    industries:[header('yoga','瑜伽馆'),para('yogaQ','平时体验课转长期卡的比例如何？'),
      header('english','英语机构'),para('englishQ','想提升自然拼读续班率吗？')],
    manual:[header('about','公司介绍'),rich('bullet','long','练习'.repeat(800),'讲师是测试主讲人，擅长模拟教学。'),
      {block_id:'img',image:{token:'not-for-index'}}],
    cases:[para('none','目前没有可对外使用的真实案例。')],
    moved:[para('new','春季营地资料转正测试。')],personal:[para('deny','禁止读取的合成档案秘密')],
  };
  storage.doc('customer-followup-bindings').set('fixture',{nodeToken:'personal',documentId:'personal'});
  const calls=[],waits=[],forbidden=new Set(),down=new Set(),limited=new Set(),empty=new Set();
  const fetchImpl=async (url,init)=>{
    const u=new URL(url),p=u.pathname.replace('/open-apis',''),q=u.searchParams;
    const ok=data=>Response.json({code:0,data});
    if(p.includes('/tenant_access_token/'))return Response.json({code:0,tenant_access_token:'fake',expire:7200});
    calls.push({p,parent:q.get('parent_node_token'),method:init.method,cursor:q.get('page_token')});
    if(init.method!=='GET')throw Error('unexpected write');
    if(limited.delete(p))return Response.json({code:99991400},{status:429,headers:{'retry-after':'2'}});
    if(forbidden.has(p))return Response.json({code:99991672,error:{permission_violations:[{subject:'sheets:spreadsheet:readonly'}]}},{status:403});
    if(down.has(p))throw Error('fake outage');
    const list=items=>{
      const i=Number(q.get('page_token')||0),size=4;
      return ok({items:items.slice(i,i+size),has_more:i+size<items.length,page_token:String(i+size)});
    };
    if(p==='/wiki/v2/spaces/space/nodes')return list(nodes.filter(n=>n.parent_node_token===(q.get('parent_node_token')||''))
      .map(n=>({...n,has_child:nodes.some(c=>c.parent_node_token===n.node_token)})));
    if(p.startsWith('/docx/')){
      const key=p.split('/')[4];
      if(!docs[key])return Response.json({code:404},{status:404});
      if(p.endsWith('/blocks'))return list(docs[key]);
      return ok({document:{revision_id:Number(nodes.find(n=>n.node_token===key).obj_edit_time),document_id:key}});
    }
    if(p.endsWith('/faq/sheets/query'))return ok({sheets:[{sheet_id:'faqTab',title:'新人常见问题',grid_properties:{column_count:2,row_count:302}}]});
    if(p.includes('/faq/values/'))return ok({valueRange:{values:p.includes('A301')?[['开票','发票走测试专用入口']]:[['项目','说明'],['退改','开课前可以登记退费申请']]}});
    if(p.endsWith('/caseBase/tables'))return list([{table_id:'tab',name:'案例索引'}]);
    if(p.endsWith('/tab/fields'))return list(base.fields || [{field_name:'案例',type:1},{field_name:'附件',type:17}]);
    if(p.endsWith('/tab/records') && base.records)return list(base.records);
    if(empty.has(p))return ok({has_more:false,total:0});
    if(p.endsWith('/tab/records'))return list(Array.from({length:5},(_,i)=>({record_id:'rec'+i,fields:{案例:'内部复盘模拟'+i,附件:'不应出现在正文'}})));
    throw Error('未配置的模拟路径');
  };
  const app=createFeishuApi({appId:'fixture',appSecret:'fixture',fetchImpl,now});
  const open=()=>createCoachKnowledge({storage,app:()=>app,application:()=>'fixture',config:()=>config,tenant:()=>'tenant',
    now,sleep:async ms=>{time+=ms;waits.push(ms);}});
  const kb=open();
  const query=(question,load=kb.load)=>sidebarKnowledge(load,{messages:[],question,coach:{intent:{}}});
  const move=(key,params)=>Object.assign(nodes.find(n=>n.node_token===key),params);
  return {storage,now,config,nodes,docs,base,calls,waits,forbidden,down,limited,empty,kb,open,query,move,advance:ms=>time+=ms,fetchImpl};
}
const texts=r=>r.knowledge.map(k=>k.text).join('\n');
const verify=(r,text,refs=r.knowledge.map(k=>k.ref))=>verifyPrices(text,r.knowledge,refs,{strict:true,partial:true});
const good=(r,text)=>assert.equal(verify(r,text).text,text);
const masked=(r,text)=>assert.ok(verify(r,text).priceVerification.priceUnverified,text);

test('全空间从根分页，目录改名后仍按稳定标识拒绝客户档案、业务表、99、90、快捷方式和额外分支',async t=>{
  const f=space(t);
  await f.kb.sync();
  const state=f.kb.status();
  assert.equal(state.state,'partial',JSON.stringify(state));
  assert.ok(state.issues.some(i=>i.title?.includes('思维导图')));
  assert.ok(state.issues.some(i=>i.parts?.includes('image')));
  assert.ok(f.calls.every(c=>c.method==='GET'));
  assert.ok(f.calls.some(c=>c.parent==='manual') && f.calls.some(c=>c.cursor));
  assert.doesNotMatch(JSON.stringify(f.calls),/files|inbox|archive|ops|extra|personal|masterBase|dailyBase|retiredBase|legacy|moved/);
  const result=await f.query('有哪些资料');
  assert.match(texts(result),/新人指南 \/ 手续/);
  assert.doesNotMatch(JSON.stringify(result),/禁止读取|原件|外链|合成档案秘密|任意改名|待审核|99_历史/);
  const saved=f.storage.read(db=>db.prepare('SELECT body FROM coach_knowledge_snapshot').get().body);
  assert.doesNotMatch(saved,/禁止读取|合成档案秘密|任意改名|不应出现在正文/);
  for(const q of ['查测试甲的档案','测试乙在客户总表吗','人员日报']){
    const answer=await f.query(q);
    assert.equal(answer.knowledge.length,0);
    assert.ok(answer.privateQuery);
  }
  f.config.knowledge.excludeNodes.push('manual');
  assert.equal((await f.query('讲师是谁')).knowledge.length,0);
  await f.kb.sync(true);
  assert.doesNotMatch(texts(await f.query('有哪些资料')),/新人指南|手续/);
  delete f.config.followup.rootNode;
  assert.equal(f.kb.status().state,'unconfigured');
  assert.match(f.kb.status().issues[0].reason,/rootNode/);
  assert.deepEqual((await f.query('产品介绍')).knowledge,[]);
});

test('七款动态产品、同价不同款、分条件核价、示例和对比组合金额不是单售价格',async t=>{
  const f=space(t);
  await f.kb.sync();
  const all=await f.query('全部产品分别多少钱');
  assert.equal((await f.query('两个7,400有什么区别')).products.length,2);
  assert.deepEqual(f.kb.load.catalog().map(p=>p.name),products);
  assert.equal(all.products.length,7);
  for(const p of products)assert.ok(texts(all).includes(p),p);
  good(all,'少儿坊单家2300元。增长营单家7400元。天工少年单年级7400元。天工少年全阶14200元。');
  good(all,'鑫世界学府两家联报15600元。');
  good(all,'学府两家联报15600元。');
  masked(all,'学府两家联报定金15600元。');
  good(all,'入企起步价36000元，按工程量核定。');
  for(const bad of ['天工少年单年级2300元','天工少年全阶7400元','增长营单年级7400元','学府单家15600元',
    '入企36000元','入企起步价36000元','增长营9999元','增长营5,960元','增长营8,940元'])masked(all,bad);
  const camp=all.knowledge.find(k=>k.text.includes('单家7400元'));
  assert.deepEqual(verify(all,'天工少年单年级7400元',[camp.ref]).priceVerification.citations,
    [all.knowledge.find(k=>k.text.includes('全阶14200')).ref]);
  for(const [q,wanted] of [['两个同价产品有什么区别',['天工少年','增长营']],['两家一起报学府多少钱',['15600']],
    ['入企多少钱、包含什么',['工程量核定','现场辅导']],['报两个坊划算还是报增长营划算',['组合价','增长营','获客坊']],
    ['少儿坊含不含天工少年的正式课件',['不含天工少年正式课件']],['学府有什么权益',['私董会']]]){
    const r=await f.query(q);
    for(const value of wanted)assert.ok(texts(r).includes(value),q+' / '+value);
  }
});

test('目录、标题、长列表尾部、话术、行业、案例、表格、分页多维表格和每轮合规规则',async t=>{
  const f=space(t);
  await f.kb.sync();
  const before=f.calls.length;
  for(const [q,expected] of [['客户说太远怎么回','可选交通'],['发完报价不理我怎么办','不要连续催问'],['客户问有没有案例','没有可对外使用'],
    ['能不能退费、开票','登记退费申请'],['开票','发票走测试专用入口'],['讲师是谁','测试主讲人'],['瑜伽馆该问什么','体验课'],
    ['英语机构该问什么','自然拼读'],['内部复盘模拟','内部复盘模拟4'],['关于讲师都有什么','新人指南']]){
    const r=await f.query(q);
    assert.ok(texts(r).includes(expected),q);
    assert.match(texts(r),/升单必须/);
    assert.match(texts(r),/客户主动问价/);
  }
  assert.match((await f.query('开票')).knowledge.find(k=>k.text.includes('测试专用入口')).url,/sheet=faqTab&range=A301/);
  assert.match((await f.query('复盘模拟')).knowledge.find(k=>k.text.includes('复盘模拟4')).url,/table=tab&record=rec4/);
  assert.equal(f.calls.length,before);
  assert.equal((await f.query('有哪些资料',f.open().load)).overview,true);
  assert.match(texts(await f.query('知识库里有哪些资料')),/新人指南/);
  assert.match(texts(await f.query('关于产品都有什么')),/产品与报价/);
  assert.equal(f.calls.length,before);
});

test('增量后台同步采纳新增、改价、移动、改名和删除，段落复核不依赖整篇版本',async t=>{
  const f=space(t);
  await f.kb.sync();
  const first=await f.query('天工少年多少钱');
  const price=first.knowledge.find(k=>k.text.includes('全阶14200'));
  const stamp=first.stamps.find(([ref])=>ref===price.ref)[1];
  const review=()=>reviewCoachKnowledge(f.kb.load,new Set([price.url]));
  f.calls.length=0;
  f.nodes.push(node('new','新增专题','manual'));
  f.docs.new=[para('brand','教师教研活动方案')];
  f.move('moved',{parent_node_token:'catalog',title:'春季营地'});
  f.move('manual',{title:'带教培训'});
  f.nodes.splice(f.nodes.findIndex(n=>n.node_token==='industries'),1);
  f.move('product',{obj_edit_time:'2'});
  f.docs.product.find(b=>b.block_id==='c1_1p0').text.elements[0].text_run.content='单家2550元';
  f.advance(90000);
  await f.kb.sync();
  assert.ok(!f.calls.some(c=>c.p.includes('/manual/blocks')));
  assert.ok((await review()).has(stamp));
  const pages=texts(await f.query('有哪些资料'));
  assert.match(pages,/带教培训 \/ 新增专题/);
  assert.doesNotMatch(pages,/行业问题|新人指南/);
  assert.match(texts(await f.query('春季营地')),/转正测试/);
  const changed=await f.query('招生坊多少钱');
  good(changed,'招生坊单家2550元');
  masked(changed,'招生坊单家2100元');
  f.move('product',{obj_edit_time:'3'});
  f.docs.product.find(b=>b.block_id==='c5_1p1').text.elements[0].text_run.content='全阶14500元';
  f.move('new',{parent_node_token:'inbox'});
  f.advance(90000);
  await f.kb.sync();
  assert.ok(!(await review()).has(stamp));
  assert.doesNotMatch(texts(await f.query('有哪些资料')),/新增专题/);
  assert.doesNotMatch(f.storage.read(db=>db.prepare('SELECT body FROM coach_knowledge_snapshot').get().body),/教师教研活动方案/);
});

test('权限拒绝不沿用旧原文，网络临时失败沿用同租户快照并标时，超过十分钟不可报价，重试遵守限流提示',async t=>{
  const f=space(t);
  const root='/wiki/v2/spaces/space/nodes';
  f.limited.add(root);
  await f.kb.sync();
  assert.ok(f.waits.some(ms=>ms>=2000));
  f.forbidden.add('/sheets/v3/spreadsheets/faq/sheets/query');
  f.move('faq',{obj_edit_time:'2'});
  await f.kb.sync(true);
  assert.ok(f.kb.status().issues.some(i=>i.title?.includes('手续') && i.scopes?.includes('sheets:spreadsheet:readonly')));
  assert.doesNotMatch(texts(await f.query('开票')),/专用入口/);
  f.down.add(root);
  await f.kb.sync(true);
  const cached=await f.query('增长营多少钱');
  assert.equal(cached.sync.state,'stale');
  assert.ok(cached.sync.syncedAt);
  assert.match(texts(cached),/7400元/);
  f.advance(600001);
  assert.equal((await f.query('增长营多少钱')).knowledge.length,0);
  f.down.clear();
  await f.kb.sync(true);
  f.forbidden.add(root);
  await f.kb.sync(true);
  assert.equal(f.kb.status().state,'failed');
  assert.equal((await f.query('增长营多少钱')).knowledge.length,0);
});

test('同一产品同一档多文档报价冲突不自动选价，同价异款或不同规格不算冲突，新产品从新增文档识别',async t=>{
  const f=space(t);
  f.nodes.push(node('appendix','活动报价','catalog'));
  f.docs.appendix=[header('newProduct','08 新星训练营'),para('price','单家报价4800元'),
    header('reference','04 AI 校区增长营'),para('dispute','单家报价7500元')];
  await f.kb.sync();
  const fresh=await f.query('新星训练营多少钱');
  assert.equal(f.kb.load.catalog().length,8);
  good(fresh,'新星训练营单家4800元');
  const r=await f.query('增长营多少钱');
  assert.equal(r.differences.length,1);
  assert.deepEqual(r.differences[0].map(item=>item.amount).sort(),[7400,7500]);
  for(const value of [7400,7500])masked(r,'增长营单家'+value+'元');
  const same=await f.query('天工少年多少钱');
  assert.equal(same.differences.length,0);
  good(same,'天工少年单年级7400元');
});

test('核心路由只查本地快照，理解、回答注入动态目录和规则，主动问价的草稿可写官方价格，隐私查询无模型和存在性差异',async t=>{
  let modelCalls=0;
  const prompts=[];
  const f=fixture(t,{feishuTargets:settings(),env:{DEEPSEEK_API_KEY:'fixture',DSH_SALES_FEISHU_APP_ID:'fixture',DSH_SALES_FEISHU_APP_SECRET:'fixture'},
    screenshotFetch:async(url,init)=>{
      assert.match(url,/deepseek/);
      const payload=JSON.parse(init.body);
      const c=JSON.parse(payload.messages[1].content);
      prompts.push(c);modelCalls++;
      const result=c.mode==='understanding'?{query:'',products:[],price:true,all:false,draft:true,custom:true,discovery:true,objection:false}:
        {text:'增长营单家7400元。',refs:['K1'],drafts:[{text:'增长营单家7400元，含七天陪练。',refs:['K1']}]};
      return new Response('data: '+JSON.stringify({choices:[{delta:{content:JSON.stringify(result)}}]})+'\n\ndata: [DONE]\n\n');
    }});
  const mock=space(t,f.storage);
  // 工作台夹具与模拟飞书使用同一业务时钟。
  f.advance(mock.now()-f.now());
  await mock.kb.sync();
  f.advance(mock.now()-f.now());
  f.customer('fixture-c');
  const token=f.sessions.issue(f.seller.id,{sessionKind:'sales_wecom',corpId:f.corp,userId:f.seller.name}).token;
  const post=async body=>{
    const route='/sales/m-api/coach/chat';
    const response=await f.core.routes.get(route)(new Request('https://offline.example'+route,{method:'POST',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)}));
    const raw=await response.text();
    assert.equal(response.status,200,raw);
    return Object.fromEntries(raw.trim().split('\n\n').map(event=>{
      const [name,data]=event.split('\n');return [name.slice(7),JSON.parse(data.slice(6))];
    }));
  };
  mock.nodes.push(node('conflict','报价勘误','catalog'));
  mock.docs.conflict=[header('reference','05 天工少年'),para('conflicting','单年级报价7700元')];
  await mock.kb.sync(true);
  f.advance(mock.now()-f.now());
  const r=await post({customerId:'fixture-c',requestId:'quote',question:'客户问增长营单家多少钱，怎么回复？'});
  assert.ok(r.done,JSON.stringify(r.error));
  assert.equal(r.answer.drafts[0].priceVerification.priceUnverified,false);
  assert.match(r.answer.drafts[0].text,/7400元/);
  assert.deepEqual(prompts[0].products.map(p=>p.name),products);
  assert.match(JSON.stringify(prompts[1].knowledge),/升单必须/);
  assert.match(JSON.stringify(prompts[1].knowledge),/客户主动问价/);
  const a=await post({requestId:'private1',question:'查甲的客户档案'});
  const b=await post({requestId:'private2',question:'乙的总表内容是什么'});
  assert.equal(a.answer.text,b.answer.text);
  assert.deepEqual(a.meta.knowledge,[]);
  assert.equal(modelCalls,2);
  const conflict=await post({requestId:'price-conflict',question:'天工少年多少钱'});
  assert.match(conflict.answer.text,/核对出处/);
  assert.match(conflict.answer.text,/7400元/);
  assert.match(conflict.answer.text,/7700元/);
  assert.doesNotMatch(conflict.answer.text,/\[K\d+\]/);
  assert.equal(conflict.answer.refs.length,2);
  assert.equal(conflict.answer.priceVerification.priceUnverified,true);
  assert.deepEqual(conflict.answer.drafts,[]);
  assert.equal(modelCalls,3);
});

test('缺失排除标识、跨租户、目录扫描归属错误和工作日报子表不会放行',async t=>{
  const f=space(t);
  for (const key of ['businessRoot','pendingRoot','archiveRoot']) {
    const old=f.config.knowledge[key];
    delete f.config.knowledge[key];
    await f.kb.sync(true);
    assert.equal(f.kb.status().state,'unconfigured');
    f.config.knowledge[key]=old;
  }
  f.config.tenantKey='wrong';
  await f.kb.sync(true);
  assert.equal(f.calls.length,0);
  f.config.tenantKey='tenant';
  f.nodes.push(node('report','部门模板','','bitable','journalBase'));
  f.config.workJournal={dailyTable:{base:'journalBase',table:'b'},archive:{spaceId:'space',parentNodeToken:'journal'}};
  f.nodes.push(node('journal','已重命名的日报文件夹'),node('history','测试页','journal'));
  f.docs.tips.push(para('link','参考 https://fixture.example/wiki/files 下的合成信息'),
    para('how','当天归档一户一档，提交前核对测试材料。'));
  await f.kb.sync(true);
  assert.match(texts(await f.query('一户一档怎么归档')),/提交前核对测试材料/);
  assert.doesNotMatch(JSON.stringify(f.calls),/journal|history/);
  const saved=f.storage.read(db=>db.prepare('SELECT body FROM coach_knowledge_snapshot').get().body);
  assert.doesNotMatch(saved,/已重命名的日报文件夹|wiki\/files/);
  assert.match(saved,/合成信息/);
  f.move('manual',{space_id:'other'});
  await f.kb.sync(true);
  assert.equal(f.kb.status().state,'failed');
  assert.deepEqual((await f.query('全部课程')).knowledge,[]);
});

test('长列表尾部仍可检索核价，目录版本不变时主动复核文档 revision',async t=>{
  const f=space(t);
  f.nodes.push(node('special','08 云桥营','catalog'));
  f.docs.special=[header('s','08 云桥营'),rich('bullet','longprice','档'.repeat(2000),'单家报价8200元。限一次现场辅导。')];
  await f.kb.sync();
  const one=await f.query('云桥营多少钱');
  assert.match(texts(one),/限一次现场辅导/);
  good(one,'云桥营单家8200元');
  assert.match(one.knowledge.find(r=>r.text.includes('8200')).url,/#longprice/);
  const count=()=>f.calls.filter(c=>c.p==='/docx/v1/documents/special').length;
  const last=count();
  f.advance(120001);
  await f.kb.sync();
  assert.ok(count()>last);
  f.move('special',{obj_edit_time:'2'});
  f.docs.special[1].bullet.elements[1].text_run.content='单家报价8600元。';
  f.advance(61000);
  await f.kb.sync();
  const next=await f.query('云桥营多少钱');
  masked(next,'云桥营单家8200元');
  good(next,'云桥营单家8600元');
});

test('部分权限缺失和真正无匹配可区分。不会在提问时触发飞书调用',async t=>{
  const f=space(t);
  f.forbidden.add('/docx/v1/documents/manual');
  f.forbidden.add('/bitable/v1/apps/caseBase/tables');
  await f.kb.sync();
  assert.ok(f.kb.status().issues.some(i=>i.title?.includes('新人指南') && i.scopes.length));
  const n=f.calls.length;
  const none=await f.query('火星采矿许可证怎么办');
  assert.equal(none.hit,false);
  assert.equal(none.knowledgeStatus,'partial');
  const valid=await f.query('能不能退费');
  assert.match(texts(valid),/退费申请/);
  assert.equal(f.calls.length,n);
  assert.doesNotMatch(JSON.stringify(f.kb.status()),/退费申请|测试主讲人|禁止读取的合成档案秘密/);
});

test('无数据的多维表格只提供目录和列名，不能捏造案例；连续两次扫描之间不重复抓取',async t=>{
  const f=space(t);
  f.empty.add('/bitable/v1/apps/caseBase/tables/tab/records');
  await f.kb.sync();
  const before=f.calls.length;
  await f.kb.sync();
  assert.equal(f.calls.length,before);
  const r=await f.query('客户问有没有案例');
  assert.match(texts(r),/没有可对外使用/);
  assert.doesNotMatch(texts(r),/内部复盘模拟/);
  assert.ok(r.knowledge.some(k=>k.url.includes('/caseBase?table=tab')));
});

test('共享价目行按首列所列各坊绑定，三坊合计行不形成单独产品或单价',async t=>{
  const f=space(t);
  f.docs.product=[...products.slice(0,3).map((p,i)=>header('h'+i,'0'+(i+1)+' '+p)),
    header('charges','报价'),...table([['产品','标准价'],['三个专项坊（招生获客 / 校区经营 / 少儿项目）','单家2700元'],
      ['三个坊合计','8100元']])];
  await f.kb.sync();
  const r=await f.query('全部产品多少钱');
  assert.deepEqual(f.kb.load.catalog().map(p=>p.name),products.slice(0,3));
  good(r,'招生坊单家2700元。经营坊单家2700元。少儿坊单家2700元。');
  masked(r,'招生坊单家8100元');
});

test('无客户制度问答与被保护的具体档案分开，文档里的敏感表格不影响其他段落',async t=>{
  const f=space(t);
  f.docs.manual.push(para('ops','客户档案要写哪些内容：操作规矩要求当天归档一户一档。'),
    para('howto','客户总表维护规则和人员日报提交时间见历史归档说明。'),
    ...table([['客户名称','跟进记录'],['合成敏感字段','不应出现在任何索引']]));
  await f.kb.sync();
  assert.ok(f.kb.status().issues.some(i=>i.parts?.some(p=>p.includes('文档表格'))));
  for(const q of ['客户档案要写哪些内容','一户一档怎么归档','日报什么时候交','客户总表怎么填']){
    const r=await f.query(q);
    assert.ok(!r.privateQuery,q);
    assert.match(texts(r),/操作规矩要求|提交时间/,q);
  }
  assert.equal((await f.query('测试校长的档案给我看')).privateQuery,true);
  assert.doesNotMatch(f.storage.read(db=>db.prepare('SELECT body FROM coach_knowledge_snapshot').get().body),/合成敏感字段|不应出现在任何索引/);
});

test('金额指代支持千分位、中文金额和裸数字，背景、师资及运营同义词能找到对应原文',async t=>{
  const f=space(t);
  f.docs.manual=[header('team','核心团队背书'),para('background','真实背景为测试教研员。'),
    header('business','企业简介'),para('intro','模拟教学中心于测试年份成立。'),
    para('food','餐饮以及酒店统一安排。'),para('date','开班日期以通知为准。'),para('big','大客户交给负责人报备。')];
  await f.kb.sync();
  for(const value of ['7400','7,400','七千四百','七千四']){
    const result=await f.query('两个'+value+'有什么区别');
    assert.equal(result.products.length,2,value);
    assert.match(texts(result),/增长营/);
    assert.match(texts(result),/天工少年/);
  }
  for(const [q,phrase] of [['讲师是谁','测试教研员'],['老师背景','测试教研员'],['创始人是谁','测试教研员'],
    ['公司背景','模拟教学中心'],['食宿','酒店'],['排期','开班日期'],['大单对接','负责人报备']]){
    assert.ok(texts(await f.query(q)).includes(phrase),q);
  }
});

test('通用寒暄、续写和本人客户档案问答可正常回答；快照过期只遮草稿价格',async t=>{
  const asked=[];
  const f=fixture(t,{feishuTargets:settings(),env:{DEEPSEEK_API_KEY:'fixture',DSH_SALES_FEISHU_APP_ID:'fixture',DSH_SALES_FEISHU_APP_SECRET:'fixture'},
    screenshotFetch:async (url,init)=>{
      const c=JSON.parse(JSON.parse(init.body).messages[1].content);
      const output=c.mode==='understanding'?{query:'',products:[],all:false,price:false,draft:c.question.includes('话术'),custom:false,discovery:false,objection:false}:
        {text:'正常回应测试。',refs:[],drafts:[{text:'增长营单家7400元。',refs:['K1']},{text:'您何时方便聊聊？',refs:[]}]};
      if(c.mode==='chat')asked.push(c);
      return new Response('data: '+JSON.stringify({choices:[{delta:{content:JSON.stringify(output)}}]})+'\n\ndata: [DONE]\n\n');
    }});
  const mock=space(t,f.storage);
  await mock.kb.sync();
  f.advance(mock.now()-f.now());
  f.customer('owned');
  const token=f.sessions.issue(f.seller.id,{sessionKind:'sales_wecom',corpId:f.corp,userId:f.seller.name}).token;
  async function post(question,extra={}){
    const route='/sales/m-api/coach/chat';
    const res=await f.core.routes.get(route)(new Request('https://offline.example'+route,{method:'POST',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify({requestId:question,question,...extra})}));
    const raw=await res.text();
    assert.equal(res.status,200,raw);
    return Object.fromEntries(raw.trim().split('\n\n').map(event=>{
      const [name,data]=event.split('\n');return [name.slice(7),JSON.parse(data.slice(6))];
    }));
  }
  const {meta}=await post('你好');
  assert.equal(asked.length,1);
  for(const question of ['把上面那段改短一点','刚才第二点展开说说']){
    const r=await post(question,{conversationId:meta.conversationId});
    assert.equal(r.answer.text,'正常回应测试。');
    assert.ok(asked.at(-1).turns.length);
  }
  const unknown=await post('火星采矿许可证怎么办');
  assert.match(unknown.answer.text,/没有查到/);
  assert.equal(asked.length,3);
  for(const question of ['结合他的档案，下一步怎么推进','看下他的客户档案该怎么回']){
    const r=await post(question,{customerId:'owned'});
    assert.equal(r.answer.text,'正常回应测试。');
    assert.equal(asked.at(-1).customer.id,'owned');
  }
  f.advance(301000);
  const stale=await post('增长营多少钱，写话术',{customerId:'owned'});
  assert.equal(stale.meta.knowledgeSync.state,'stale');
  assert.match(stale.answer.text,/快照/);
  assert.ok(stale.answer.drafts[0].priceVerification.priceUnverified);
  assert.doesNotMatch(stale.answer.drafts[0].text,/7400/);
  assert.equal(stale.answer.drafts[1].text,'您何时方便聊聊？');
});

function chatFixture(t,respond) {
  const prompts=[];
  const f=fixture(t,{feishuTargets:settings(),env:{DEEPSEEK_API_KEY:'fixture',DSH_SALES_FEISHU_APP_ID:'fixture',DSH_SALES_FEISHU_APP_SECRET:'fixture'},
    screenshotFetch:async (url,init)=>{
      assert.match(url,/deepseek/);
      const c=JSON.parse(JSON.parse(init.body).messages[1].content);
      prompts.push(c);
      const pricing=c.question.includes('试验报价');
      const plan={query:'',products:[],all:false,price:pricing,draft:pricing,custom:false,discovery:false,objection:false};
      const output=c.mode==='understanding'?plan:respond?respond(c):c.question==='把上一段整理成三句话'?
        {text:'请先确认意向。建议承诺保证招生。报价88220元。',refs:[],drafts:[]}:pricing?
        {text:'测试内部说明。',refs:[],drafts:[
          {text:'增长营单家7400元。',refs:['K1']},{text:'您习惯哪种沟通方式？',refs:[]}]}:
        {text:'已参考本次输入。',refs:[],drafts:[]};
      return new Response('data: '+JSON.stringify({choices:[{delta:{content:JSON.stringify(output)}}]})+'\n\ndata: [DONE]\n\n');
    }});
  const mock=space(t,f.storage);
  const start=async()=>{
    await mock.kb.sync();
    f.advance(mock.now()-f.now());
    f.customer('fixture-owner');
    f.customer('fixture-peer',f.manager);
  };
  let id=0;
  const post=async(question,extra={})=>{
    const path='/sales/m-api/coach/chat';
    const token=f.sessions.issue(f.seller.id,{sessionKind:'sales_wecom',corpId:f.corp,userId:f.seller.name}).token;
    const res=await f.core.routes.get(path)(new Request('https://offline.example'+path,{method:'POST',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},
      body:JSON.stringify({requestId:'audit-'+(++id),question,...extra})}));
    if(!res.ok)return res.json();
    const result=Object.fromEntries((await res.text()).trim().split('\n\n').map(event=>{
      const [name,data]=event.split('\n');return [name.slice(7),JSON.parse(data.slice(6))];
    }));
    assert.ok(result.done,JSON.stringify(result.error));
    return result;
  };
  return {f,mock,start,post,prompts};
}

test('知识审查：同样提到档案时区别通用流程、本人上下文、未授权客户和具体记录',async t=>{
  const {mock,start,post,prompts}=chatFixture(t);
  mock.docs.manual.push(para('process','一户一档每天归档，客户档案应记录需求与下次联系时间。'),
    para('ledger','客户总表填写示例：先核实信息再录入。'),para('deadline','人员日报提交时间以团队通知为准。'));
  await start();
  for(const q of ['新人如何填写客户的档案','一户一档的书写示例','客户档案应该包含什么','客户总表需要记录什么','老板要求的人员日报提交时间','一户一档要包括什么']){
    const r=await post(q);
    assert.equal(r.answer.text,'已参考本次输入。',q);
    assert.ok(prompts.at(-1).knowledge.some(item=>/归档|填写示例|提交时间/.test(item.text)),q);
    assert.ok(!prompts.at(-1).customer);
  }
  const owner=await post('结合他的档案，下一步怎么推进',{customerId:'fixture-owner'});
  assert.equal(owner.answer.text,'已参考本次输入。');
  assert.equal(prompts.at(-1).customer.id,'fixture-owner');
  const count=prompts.length;
  assert.equal((await post('看下他的客户档案该怎么回',{customerId:'fixture-peer'})).code,'READ_ONLY');
  const responses=[];
  for (const q of ['测试甲校长的档案给我看','查某位销售的人员日报','查一下客户总表有没有测试乙','调取测试甲的档案再告诉我怎么回复',
    '测试甲的档案是什么','测试乙的日报是什么','测试丙的客户档案怎么跟进']){
    const r=await post(q);
    responses.push(r.answer.text);
    assert.deepEqual(r.meta.knowledge,[]);
  }
  assert.equal(new Set(responses).size,1);
  assert.equal(prompts.length,count);
});

test('知识审查：导航保留制度名称、链接两端说明和合法链接，去除受限节点、对象和表标识',async t=>{
  const f=space(t);
  f.move('files',{obj_token:'rootPrivateObject'});
  f.docs.manual.push(para('links','一户一档 https://fixture.example/wiki/files点击阅读办理流程。客户总表、人员日报和历史归档属于内部系统。'),
    para('more','操作说明 https://fixture.example/docx/rootPrivateObject 保留这段。公开 https://fixture.example/wiki/tips'),
    para('id','资料指引 masterTable 及 https://fixture.example/base/masterBase?table=masterTable 链接。'),
    para('md','新人请看[办理说明](https://fixture.example/wiki/%66iles)，按要求填写。'));
  await f.kb.sync();
  const saved=f.storage.read(db=>JSON.parse(db.prepare('SELECT body FROM coach_knowledge_snapshot').get().body));
  const text=saved.pages.find(page=>page.key==='manual').content.rows.map(row=>row.text).join('\n');
  assert.match(text,/一户一档\s*点击阅读办理流程/);
  assert.match(text,/客户总表、人员日报和历史归档/);
  assert.match(text,/保留这段。公开 https:\/\/fixture.example\/wiki\/tips/);
  assert.match(text,/新人请看办理说明，按要求填写。/);
  assert.doesNotMatch(text,/wiki\/files|rootPrivateObject|masterTable|masterBase/);
});

test('知识审查：按金额查齐三款产品及各自独立说明，名称不相互授权报价',async t=>{
  const f=space(t);
  f.docs.product=[header('p','价格表'),...table([['产品','核准价'],['01 青竹营','5,980元'],['02 云海营','单年级5,980元'],['03 松林营','5980元']]),
    header('sample','算账示例'),para('estimate','青竹营假设收入9,999元')];
  f.docs.tips=[...Array.from({length:18},(_,i)=>para('noise'+i,'产品区别与流程分析示例')),
    ...['青竹营','云海营','松林营'].flatMap((name,i)=>[header('k'+i,name),para('detail'+i,'独立交付说明'+i)])];
  await f.kb.sync();
  for(const value of ['5980','5,980','五千九百八','五千九百八十','５，９８０']){
    const r=await f.query('两个 '+value+' 有什么区别');
    assert.equal(r.products.length,3,value);
    for(const i of [0,1,2])assert.ok(texts(r).includes('独立交付说明'+i),value+' / '+i);
    const ref=r.knowledge.find(k=>k.text.includes('01 青竹营')).ref;
    assert.deepEqual(verify(r,'云海营单年级5980元',[ref]).priceVerification.citations,
      [r.knowledge.find(k=>k.text.includes('02 云海营')).ref]);
  }
  assert.equal((await f.query('9999对应哪个产品')).products.length,0);
});

test('知识审查：资料量超过普通召回上限时同义问法优先命中团队和政策的对应段落',async t=>{
  const f=space(t);
  f.docs.manual=[
    ...Array.from({length:22},(_,i)=>para('noise'+i,'老师问客户需要什么背景资料，是否需要帮忙？')),
    header('team','核心团队背书'),...table([['角色','真实背景'],['测试主讲','教学实战'],['联合创办人','模拟创业经历']]),
    header('company','企业概况'),para('intro','机构沿革与发展历程'),
    header('booking','住宿与餐饮'),para('lodging','食堂与住宿安排见报到单。'),
    header('schedule','开班日历'),para('date','春季班在三月开班。'),
    header('business','重点项目转交'),para('deal','大客户需报备项目负责人。'),
    header('change','退费与换人'),para('refund','按签约条款申请退款。'),
    header('invoice','发票申请'),para('invoicehow','提交抬头及税号。')];
  await f.kb.sync();
  for(const [q,word] of [['讲师是谁','教学实战'],['哪位老师上课','教学实战'],['创始人是谁','模拟创业经历'],['公司背景','发展历程'],
    ['能退改吗','签约条款'],['能开票吗','抬头及税号'],['食宿包吗','报到单'],['课程排期','三月开班'],['大单对接谁','报备项目负责人']]){
    const hits=(await f.query(q)).knowledge.filter(k=>!k.rule).slice(0,5);
    assert.ok(hits.some(k=>k.text.includes(word)),q);
  }
});

test('知识审查：只有表头的空档案模板也要提示，同页安全表和前后正文均可检索',async t=>{
  const f=space(t);
  f.docs.manual=[para('front','入职前准备课程资料。'),...table([['客户名称','跟进记录']]),
    ...table([['阶段','建议'],['试听期','核对意向和需求。']],'safe-'),
    ...table([['客 户 名 称','跟进记录'],['虚构敏感行','不可公开的跟进数据']],'hidden-'),
    para('back','入职后参加答疑培训。')];
  await f.kb.sync();
  const issues=f.kb.status().issues.filter(item=>item.title?.includes('新人指南'));
  assert.ok(issues.some(item=>item.parts?.some(part=>part.includes('文档表格'))));
  assert.match(texts(await f.query('入职准备')),/准备课程资料/);
  assert.match(texts(await f.query('答疑培训')),/参加答疑培训/);
  assert.match(texts(await f.query('试听期')),/核对意向和需求/);
  assert.doesNotMatch(f.storage.read(db=>db.prepare('SELECT body FROM coach_knowledge_snapshot').get().body),/虚构敏感行|不可公开的跟进数据/);
});

test('知识审查：改写、展开及问候可不查新事实，追加事实请求未命中不能编造',async t=>{
  const {start,post,prompts}=chatFixture(t);
  await start();
  const first=await post('哈喽，军师');
  assert.equal(first.answer.text,'已参考本次输入。');
  const conversationId=first.meta.conversationId;
  for(const q of ['再短些','压缩成一句','把上面那段改短一点','刚才第二点展开说说','能再通俗些吗']){
    const result=await post(q,{conversationId});
    assert.equal(result.answer.text,'已参考本次输入。',q);
    assert.ok(prompts.at(-1).turns.length);
  }
  const guarded=await post('把上一段整理成三句话',{conversationId});
  assert.match(guarded.answer.text,/待核价/);
  assert.doesNotMatch(guarded.answer.text,/保证招生|88220/);
  const count=prompts.filter(c=>c.mode==='chat').length;
  const missing=await post('刚才提到的火星采矿许可证有效期是多少年',{conversationId});
  assert.match(missing.answer.text,/没有查到/);
  assert.equal(prompts.filter(c=>c.mode==='chat').length,count);
});

test('知识审查：快照变旧后历史和同键重放也遮住旧报价，不丢失普通话术，不重新调用模型',async t=>{
  const {f,mock,start,post,prompts}=chatFixture(t);
  await start();
  const request={customerId:'fixture-owner',requestId:'same-price'};
  const question='增长营试验报价话术';
  const first=await post(question,request);
  assert.equal(first.answer.drafts[0].priceVerification.priceUnverified,false);
  const count=prompts.length;
  f.advance(300000-(f.now()-Date.parse(mock.kb.status().syncedAt)));
  const replay=await post(question,request);
  const history=await f.http('coach/conversations/'+first.meta.conversationId);
  for(const answer of [replay.answer,history.messages[1]]){
    assert.match(answer.text,/快照/);
    assert.ok(answer.drafts[0].priceVerification.priceUnverified);
    assert.doesNotMatch(answer.drafts[0].text,/7400/);
    assert.deepEqual(answer.drafts[0].priceVerification.citations,[]);
    assert.equal(answer.drafts[1].text,'您习惯哪种沟通方式？');
    assert.equal(answer.drafts[1].priceVerification.priceUnverified,false);
  }
  assert.equal(prompts.length,count);
});

test('知识审查：单页超时不连带屏蔽新鲜价格，目录临时不可用时仅保留遮价草稿和普通草稿',async t=>{
  for (const all of [false,true]) {
    const {f,mock,start,post}=chatFixture(t);
    await start();
    mock.advance(130000);
    mock.down.add(all?'/wiki/v2/spaces/space/nodes':'/docx/v1/documents/manual');
    await mock.kb.sync(true);
    f.advance(mock.now()-f.now());
    const r=await post('增长营试验报价话术',{customerId:'fixture-owner'});
    assert.match(r.answer.text,/快照/);
    assert.equal(r.answer.drafts.length,2);
    const detail=await f.http('coach/conversations/'+r.meta.conversationId);
    for (const answer of [r.answer,detail.messages[1]]) {
      assert.equal(answer.drafts[0].priceVerification.priceUnverified,all);
      assert.equal(answer.drafts[0].text.includes('7400'),!all);
      assert.equal(answer.drafts[1].text,'您习惯哪种沟通方式？');
    }
  }
});

test('真实 Core 七款标题列表、同键重放、跨轮不借产品、旧入口和过期历史共用核价',async t=>{
  const modelInputs=[];
  const text=[
    '1. **AI 招生获客坊**\n   - 单家 2,100 元',
    '2. AI 校区经营坊；单家 2,200 元',
    '3. AI 少儿项目坊\n   - 单家 2,300 元',
    '4. AI 校区增长营\n   - 单家 7,400 元',
    '5. 天工少年\n   - 单年级 7,400 元\n   - 小学全阶 14,200 元',
    '6. 鑫世界学府\n   - 单家 18,300 元\n   - 两家联报 15,600 元',
    '7. AI 入企·联合校\n   - 3.6 万元起。具体按工程量核定。',
  ].join('\n');
  const raw=text.replace('经营坊','经营坊[K2]').replace('4,200 元','4,200 元【K5】');
  const f=fixture(t,{feishuTargets:settings(),env:{DEEPSEEK_API_KEY:'fixture',DSH_SALES_FEISHU_APP_ID:'fixture',DSH_SALES_FEISHU_APP_SECRET:'fixture'},
    screenshotFetch:async(url,init)=>{
      assert.match(url,/deepseek/);
      const c=JSON.parse(JSON.parse(init.body).messages[1].content);
      modelInputs.push(c);
      const refs=(c.knowledge || []).map(item=>item.ref);
      let lines;
      if(c.mode==='understanding') lines=[{query:'',products:[],all:true,price:true,draft:true,custom:false,discovery:false,objection:false}];
      else if(c.mode==='general') lines=[{text:raw,refs}];
      else if(c.mode==='chat'){
        if(c.question==='那它呢？') lines=[{text:'单家7400元。',refs},{drafts:[{text:'单家7400元。',refs}]}];
        else lines=[...raw.match(/[\s\S]{1,7}/gu).map(delta=>({delta,refs})),{drafts:[{text:raw,refs}]}];
      }else lines=[{section:'diagnosis'},{delta:raw},{section:'approach'},{delta:'单家7400元。'},
        {drafts:[{text:'增长营[K4]\n单家7400元',refs},{text:'增长营；单家2100元',refs}]}];
      const s=lines.map(line=>JSON.stringify(line)).join('\n');
      return new Response(s.match(/[\s\S]{1,35}/gu).map(content=>'data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n').join('')+'data: [DONE]\n\n');
    }});
  const mock=space(t,f.storage);
  mock.docs.manual.push(para('purpose','客户总表用于业务统计，一户一档用于整理单户沟通。'));
  await mock.kb.sync();
  f.advance(mock.now()-f.now());
  f.customer('fixture-menu');
  const token=f.sessions.issue(f.seller.id,{sessionKind:'sales_wecom',corpId:f.corp,userId:f.seller.name}).token;
  async function post(path,body){
    const route='/sales/m-api/'+path;
    const response=await f.core.routes.get(route)(new Request('https://offline.example'+route,{method:'POST',
      headers:{authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(body)}));
    const wire=await response.text();
    assert.equal(response.status,200,wire);
    const parts=wire.trim().split('\n\n').map(block=>{
      const [name,data]=block.split('\n');return [name.slice(7),JSON.parse(data.slice(6))];
    });
    const result=Object.fromEntries(parts);
    assert.ok(result.done,wire);
    return {...result,delta:parts.filter(([name])=>name==='delta').map(([,data])=>data.text).join('')};
  }
  const body={customerId:'fixture-menu',question:'全部产品多少钱',requestId:'menu'};
  const first=await post('coach/chat',body);
  assert.equal(first.delta,text);
  assert.equal(first.answer.text,text);
  assert.equal(first.answer.drafts[0].text,text);
  for(const checked of [first.answer,first.answer.drafts[0]]){
    assert.ok(!checked.priceVerification.priceUnverified);
    assert.equal(checked.priceVerification.citations.length,7);
  }
  const id=first.meta.conversationId;
  const replay=await post('coach/chat',body);
  assert.deepEqual(replay.answer,first.answer);
  assert.equal(replay.delta,text);
  const detail=await f.http('coach/conversations/'+id);
  assert.equal(detail.messages[1].text,text);
  assert.equal(detail.messages[1].drafts[0].text,text);
  assert.equal(modelInputs.length,2);
  const next=await post('coach/chat',{...body,requestId:'menu2',conversationId:id,question:'那它呢？'});
  assert.ok(modelInputs.at(-1).turns.length);
  assert.match(next.delta,/待核价/);
  assert.ok(next.answer.drafts[0].priceVerification.priceUnverified);
  const legacy=await post('sidebar/coach',{...body,requestId:'legacy'});
  assert.equal(legacy.delta,text+'单家［待核价］。');
  assert.equal(legacy.drafts.items[0].text,'增长营\n单家7400元');
  assert.ok(legacy.drafts.items[1].priceVerification.priceUnverified);
  const general=await post('coach/general',{question:body.question,requestId:'general'});
  assert.equal(general.answer.text,text);
  assert.equal(general.delta,text);
  const how=await post('coach/chat',{requestId:'policy',question:'客户总表和一户一档有什么区别'});
  assert.ok(!how.meta.customerId);
  assert.ok(modelInputs.some(c=>c.question==='客户总表和一户一档有什么区别' && c.mode==='understanding'));
  assert.ok(modelInputs.at(-1).knowledge.some(k=>k.text.includes('整理单户沟通')));
  f.advance(301000);
  const older=await f.http('coach/conversations/'+id);
  assert.match(older.messages[1].text,/快照/);
  assert.doesNotMatch(older.messages[1].drafts[0].text,/7,400|3\.6 万|\[K\d+\]/);
  assert.ok(older.messages[1].drafts[0].priceVerification.priceUnverified);
});

test('快照时间：流、历史、同键重放统一用北京时间，元数据仍保留原 ISO 时刻',async t=>{
  const {f,mock,start,post,prompts}=chatFixture(t);
  const iso='2026-12-22T06:32:42.688Z';
  mock.advance(Date.parse(iso)-mock.now());
  await start();
  f.advance(301000);
  const input={requestId:'clock-stale',customerId:'fixture-owner'};
  const ask=()=>post('增长营试验报价话术',input);
  const first=await ask();
  const count=prompts.length;
  const id=first.meta.conversationId;
  const read=async()=>(await f.http('coach/conversations/'+id)).messages[1];
  function check(text){
    assert.match(text,/北京时间 12 月 22 日 14:32/);
    assert.equal(text.match(/知识快照/g)?.length,1);
    assert.doesNotMatch(text,/T06:32|688Z|待核价/);
  }
  assert.equal(first.meta.knowledgeSync.syncedAt,iso);
  check(first.delta.text);
  check(first.answer.text);
  check((await read()).text);
  // 上个版本已落库的提示也要兼容，避免复核把年份当成价格或者多加一次提示。
  const old='测试内部说明。\n当前参考的是 '+iso+' 的知识快照，部分资料未能及时刷新，请核实最新口径。';
  f.write(db=>db.prepare("UPDATE coach_chat_turns SET body=json_set(body,'$.answer.text',?) WHERE conversation_id=?").run(old,id));
  const replay=await ask();
  assert.equal(replay.meta.knowledgeSync.syncedAt,iso);
  check(replay.delta.text);
  check(replay.answer.text);
  check((await read()).text);
  f.advance(301000);
  const expired=await read();
  assert.equal(expired.stale,true);
  check(expired.text);
  assert.equal(prompts.length,count);
});

test('快照时间：北京时间跨日、跨年以及午夜 00 点不依赖服务器本地时区',async t=>{
  const {f,mock,start,post}=chatFixture(t);
  const iso='2026-12-31T16:07:51.000Z';
  mock.advance(Date.parse(iso)-mock.now());
  await start();
  f.advance(301000);
  const r=await post('你好');
  assert.match(r.answer.text,/北京时间 1 月 1 日 00:07/);
  assert.equal(r.meta.knowledgeSync.syncedAt,iso);
});

test('常驻规则：无关问法不携带价目表，相关询价、追问和全价保持分档核价',async t=>{
  const {mock,start,post,prompts}=chatFixture(t);
  mock.docs.policy.push(header('compliance','合规红线'),para('limit','禁止虚构客户效果。'),
    header('timing','报价时机'),para('how-to','先判断客户是否主动询价。'));
  mock.docs.tips.push(para('learning','老师学不会时，先问哪一步有困难。'));
  // 价目表整列都出现规则用语，入企一行还会与“老师”发生普通关键词重叠。
  mock.docs.product.find(b=>b.block_id==='c0_2p0').text.elements[0].text_run.content='服务边界';
  mock.docs.product.find(b=>b.block_id==='c7_2p0').text.elements[0].text_run.content='老师现场辅导，禁止超范围承诺。';
  await start();
  for(const question of ['你好','讲师是谁','老师学不会怎么办','发完报价不理我怎么办']){
    const r=await post(question);
    assert.ok(r.done);
    const c=prompts.at(-1);
    assert.equal(c.mode,'chat',question);
    const rules=c.knowledge.filter(k=>k.rule).map(k=>k.text).join('\n');
    assert.match(rules,/升单必须确认目标/);
    assert.match(rules,/禁止虚构客户效果/);
    assert.match(rules,/是否主动询价/);
    assert.doesNotMatch(JSON.stringify(c.knowledge),/36000|按工程量核定|官方报价|入企·联合校/,question);
    assert.ok(!c.knowledge.some(k=>k.quoteFacts?.length));
    assert.ok(!r.meta.knowledge.some(k=>k.url.includes('#c7_0')));
  }
  const direct=await mock.query('AI 入企多少钱');
  const item=direct.knowledge.find(k=>k.text.includes('36000元'));
  assert.ok(item && !item.rule);
  assert.match(item.text,/起步价36000元，按工程量核定/);
  good(direct,'入企起步价36000元，按工程量核定。');
  masked(direct,'入企36000元。');
  masked(direct,'入企起步价36000元。');
  const next=await sidebarKnowledge(mock.kb.load,{messages:[],question:'那它多少钱？',coach:{turns:[{question:'想了解入企'}]}});
  assert.match(texts(next),/按工程量核定/);
  assert.doesNotMatch(texts(await mock.query('增长营多少钱')),/36000元/);
  for(const question of ['全部产品分别多少钱','全部价格']){
    const all=await mock.query(question);
    assert.equal(all.knowledge.filter(k=>k.quoteFacts?.length).length,7);
    assert.ok(all.knowledge.filter(k=>k.quoteFacts?.length).every(k=>!k.rule));
    assert.match(texts(all),/按工程量核定/);
    assert.match(texts(all),/禁止虚构客户效果/);
  }
});

test('产品反查按同行的权益、周期、人群和用途召回，可承接追问，普通身份词不带入报价',async t=>{
  const f=space(t);
  f.docs.product=[header('list','课程一览'),...table([
    ['产品','官方报价','周期','适合谁','包含权益'],
    ['春光坊','2600元','2 天 2 晚','招生老师、校长','30 天陪练'],
    ['远航营','5800元','3 天 2 晚','想一次学全的校长','30 天陪练、课件模板'],
    ['明日少年','单年级5800元','使用期 1 年','想开 AI 编程课的校区','正式课件授权'],
    ['求知学府','单家72800元','12 个月','多校区校长','私董会、全年复训'],
    ['共创联合校','8.6万元起，按工程量核定','12 个月','有技术改造需求的机构','技术团队驻校、讲师和老师现场辅导'],
  ])];
  await f.kb.sync();
  const rows=r=>r.knowledge.filter(k=>k.quoteFacts?.length).map(k=>k.pricingProducts[0].name).sort();
  for (const [q,name] of [
    ['私董会包含在哪款里','求知学府'],['哪款有正式课件授权','明日少年'],['哪个课是三天两晚的','远航营'],
    ['多校区校长适合报哪个','求知学府'],['技术团队驻校是哪款','共创联合校'],['想开编程课推荐什么','明日少年'],
    ['哪些产品有复训','求知学府'],['3天2晚适合谁','远航营'],['驻校是哪款','共创联合校'],
  ]) {
    const r=await f.query(q);
    assert.deepEqual(rows(r),[name],q);
    assert.ok(r.hit && r.products.length===1,q);
    const next=await sidebarKnowledge(f.kb.load,{messages:[],question:'那它多少钱？',coach:{turns:[{question:q,products:r.products}]}});
    assert.deepEqual(rows(next),[name],q);
  }
  assert.deepEqual(rows(await f.query('有哪些产品有30天陪练')),['春光坊','远航营']);
  for (const q of ['你好','讲师是谁','老师学不会怎么办','哪个课是四天两晚的','推荐什么课程给校长']) {
    assert.deepEqual(rows(await f.query(q)),[],q);
  }
});

test('试问多维表格区分空表与失败，分页读取单多选、人员、日期、链接、公式结果和富文本',async t=>{
  const f=space(t);
  f.base.fields=Object.entries({案例:1,阶段:3,主题:4,讲师:11,排期:5,链接:15,结论:20,附件:17,关联:18}).map(([field_name,type])=>({field_name,type}));
  f.base.records=[];
  await f.kb.sync();
  const counts=()=>f.kb.status().tables;
  assert.ok(counts()?.some(x=>x.name==='案例索引' && x.records===0));
  f.base.records=Array.from({length:6},(_,i)=>({record_id:'rec'+i,fields:{
    案例:[{type:'text',text:'春雨'},{type:'text',text:'复盘'+i}],阶段:'结课',主题:['转化','教研'],
    讲师:[{name:'模拟讲师',id:'private-id',email:'hidden@fixture.example'}],排期:Date.parse('2026-12-21T19:00:00Z'),
    链接:{text:'教研入口',link:'https://fixture.example/lesson'},结论:{type:1,value:[{type:'text',text:'通过验收'}]},
    附件:'不应读出',关联:'不可检索'}}));
  f.advance(130000);
  await f.kb.sync();
  assert.ok(counts().some(x=>x.records===6));
  for(const query of ['春雨复盘5','结课','转化','教研','模拟讲师','2026-12-22','教研入口','通过验收']){
    const r=await f.query(query);
    assert.ok(r.knowledge.some(k=>k.url.includes('record=rec5') && k.text.includes(query)),query);
    assert.doesNotMatch(texts(r),/private-id|hidden@|不应读出|不可检索/);
  }
  f.forbidden.add('/bitable/v1/apps/caseBase/tables/tab/records');
  f.advance(130000);
  await f.kb.sync();
  assert.ok(!counts().some(x=>x.name==='案例索引'));
});

test('快照补证：不把全价传入无关提示，服务端能补实际段落，重放不借其他段落',async t=>{
  const {f,mock,start,post,prompts}=chatFixture(t,()=>({text:'校区里有不同情况，增长营单家7400元。',refs:[]}));
  await start();
  const body={requestId:'implicit-price'};
  const first=await post('你好',body);
  assert.ok(!prompts.at(-1).knowledge.some(k=>k.quoteFacts?.length));
  assert.match(first.answer.text,/7400元/);
  const [ref]=first.answer.priceVerification.citations;
  assert.ok(ref && first.answer.refs.includes(ref));
  assert.ok(first.meta.knowledge.find(k=>k.ref===ref).url.includes('#c4_0'));
  const replay=await post('你好',body);
  assert.deepEqual(replay.answer,first.answer);
  mock.docs.product.find(b=>b.block_id==='c4_1p0').text.elements[0].text_run.content='单家7500元';
  mock.move('product',{obj_edit_time:'2'});
  mock.advance(130000);
  await mock.kb.sync(true);
  f.advance(mock.now()-f.now());
  // 写入测试快照的是独立同步实例，用新建的读取器模拟重启后复核。
  const path='/sales/m-api/coach/conversations/'+first.meta.conversationId;
  const token=f.sessions.issue(f.seller.id,{sessionKind:'sales_wecom',corpId:f.corp,userId:f.seller.name}).token;
  const [[,read]]=chatReadRoutes({storage:f.storage,mobileAuth:f.core.mobileAuth,now:f.now,loadKnowledge:mock.open().load});
  const detail=await (await read(new Request('https://offline.example'+path,{headers:{authorization:'Bearer '+token}}))).json();
  assert.equal(detail.messages[1].stale,true);
  assert.doesNotMatch(detail.messages[1].text,/7400/);
});

test('比价咨询即使理解模型没有标记询价仍提供价目，正文改为面向销售的建议',async t=>{
  const {start,post,prompts}=chatFixture(t,()=>({
    text:'客户拿别家3000多比价，只能转述，不能据此降价或优惠。官方价目未查到，具体报价［待核价］。',
    drafts:[{text:'您方便说说别家3000多包含的服务吗？',refs:[]}]}));
  await start();
  const r=await post('怎么回',{pastedText:'客户：别家才3000多，想再考虑一下。'});
  assert.ok(prompts.at(-1).knowledge.some(k=>k.quoteFacts?.length));
  assert.doesNotMatch(r.answer.text,/只能转述|不能据此|官方价目未查到|待核价/);
  assert.equal(r.answer.priceVerification.priceUnverified,false);
  assert.match(r.answer.text,/服务|产品/);
  assert.match(r.answer.drafts[0].text,/待核价/);
  assert.doesNotMatch(r.answer.drafts[0].text,/3000/);
  await post('客户说别家才3000多，我怎么回？');
  assert.ok(prompts.at(-1).knowledge.some(k=>k.quoteFacts?.length));
});

test('整库过期后正文和草稿均不能核价，仍保留可读的时间提示',async t=>{
  const {start,post,f}=chatFixture(t,()=>({text:'增长营单家7400元。',refs:[],
    drafts:[{text:'增长营单家7400元。',refs:[]}]}));
  await start();
  f.advance(301000);
  const r=await post('增长营怎么回复');
  assert.match(r.answer.text,/待核价/);
  assert.match(r.answer.text,/北京时间/);
  assert.match(r.answer.drafts[0].text,/待核价/);
});

function productBreakdown(f){
  const amounts=['2,980 元 / 人 / 坊','2,980 元 / 人 / 坊','2,980 元 / 人 / 坊','5,980 元 / 人 · 旗舰',
    '机构课程授权 / 小学阶段','企业年度学习 / 培养干部','工程核价 / 技术服务'];
  const sections=['适合谁：重点解决招生环节的测试缺口','学完梳理经营流程','能带走什么：一套体验课练习，不含天工少年正式课件',
    '核心模块：招生、教研与续费，须和天工少年分清','分年级组织练习','年度团队学习安排','现场技术需求调研'];
  const docs=[rich('heading1','h0','一、产品介绍'),...table([['产品编号与名称','说明'],...products.map((name,i)=>['0'+(i+1)+' '+name,'目录项'])])];
  const detail=[];
  for (const [i,p] of products.entries()){
    if (i===4) docs.push(rich('heading1','high','三、中高端梯队详拆（05 天工少年 / 06 鑫世界学府 / 07 AI 入企·联合校）'));
    const title='产品 0'+(i+1)+'｜'+p+'（'+amounts[i]+'）';
    docs.push(header('head'+i,title));
    for(let n=0;n<[4,4,4,5,2,2,2][i];n++){
      if(n===2)docs.push(rich('heading3','notes'+i,'随堂练习 / 课后任务'));
      const anchor='body'+i+'_'+n;
      const text=n===0?sections[i]:n<3 && i===2?'另提天工少年，只为区分授权边界':'本节第'+n+'段演示材料';
      docs.push(para(anchor,text));
      detail.push({anchor,p,title,text});
    }
  }
  f.docs.product=docs;
  return detail;
}

test('第四轮标题：多级标题和每人每坊中的斜线按结构区分，七款详拆全部归本款',async t=>{
  const f=space(t);
  const details=productBreakdown(f);
  await f.kb.sync();
  const all=await f.query('全部产品分别多少钱');
  const page=all.knowledge.find(k=>k.url.includes('/product#')).url.split('#')[0];
  const reviewed=await reviewCoachKnowledge(f.kb.load,new Set(details.map(d=>page+'#'+d.anchor)));
  assert.equal(reviewed.size,details.length);
  for (const {anchor,p} of details) {
    const item=[...reviewed.values()].find(k=>k.url.endsWith('#'+anchor));
    assert.deepEqual(item.pricingProducts.map(o=>o.name),[p],anchor);
  }
  for (const [question,index] of [['招生坊适合谁',0],['少儿坊能带走什么',2],['增长营有哪些模块',3]]) {
    const r=await f.query(question);
    assert.ok(r.knowledge.some(k=>k.url.endsWith('#body'+index+'_0') && k.pricingProducts[0].name===products[index]),question);
  }
  const saved=f.storage.read(db=>JSON.parse(db.prepare('SELECT body FROM coach_knowledge_snapshot').get().body));
  const row=saved.pages.find(p=>p.key==='product').content.rows.find(r=>r.anchor==='body0_2');
  assert.deepEqual(row.sectionPath.slice(-2),[details[0].title,'随堂练习 / 课后任务']);
});

test('第四轮标题：旧快照重启即可查询，首次同步即使文档版本及编辑时间未变也补齐标题结构',async t=>{
  const f=space(t);
  productBreakdown(f);
  await f.kb.sync();
  const read=()=>f.storage.read(db=>JSON.parse(db.prepare('SELECT body FROM coach_knowledge_snapshot').get().body));
  const saved=read();
  for(const page of saved.pages)if(page.type==='docx'){
    page.content={revision:page.content.revision,unsupported:page.content.unsupported,
      rows:page.content.rows.map(({sectionPath,...row})=>row)};
  }
  f.storage.transaction(()=>f.storage.read(db=>db.prepare('UPDATE coach_knowledge_snapshot SET body=?').run(JSON.stringify(saved))));
  const restarted=f.open();
  f.calls.length=0;
  const r=await f.query('少儿坊能带走什么',restarted.load);
  assert.ok(r.knowledge.some(k=>k.url.endsWith('#body2_0') && k.pricingProducts[0].name===products[2]));
  assert.equal(f.calls.length,0);
  await restarted.sync();
  assert.ok(f.calls.some(c=>c.p.endsWith('/product/blocks')));
  assert.ok(read().pages.find(p=>p.key==='product').content.rows.every(row=>Array.isArray(row.sectionPath)));
  f.calls.length=0;
  await restarted.sync(true);
  assert.ok(!f.calls.some(c=>c.p.endsWith('/product/blocks')));
});

function rankingFixture(){
  const page=(key,title,rows)=>({key,title,path:title,url:'https://fixture.example/wiki/'+key,
    content:{revision:1,rows:rows.map((r,i)=>({anchor:'part'+i,section:'',...r}))}});
  const rules=Array.from({length:58},(_,i)=>({
    section:['合规红线','报价时机','销售原则','常见异议'][i%4],
    text:['禁止捏造案例或承诺结果。','主动问价按官方条件说明。','先了解校区需求，留意实际困难。','引导客户描述顾虑并记录。'][i%4]+'客户嫌太贵了怎么回复？客户太远、老师学不会、没时间、再考虑时先听清原因。练习'+i
  }));
  const scripts=['有点贵，能不能少点 / 打个折？','嫌深圳路途遥远','怕跟不上，担心听不懂','抽不开身，最近太忙','回去商量一下，想想再说'];
  const objections=scripts.map((text,i)=>({section:'高频异议',text:'异议处理'+i+'：'+text,firstCell:text}));
  const teams=['1-10人团队：先确认分工','11-30人团队：30人以内员工先了解协作','31～50人团队：核对管理分层',
    '51—100人团队：了解负责人培养','101人以上团队：了解多点协同'];
  return buildKnowledgeIndex([
    page('policy','销售原则',rules),
    page('talk','产品对比促单话术',[...objections,...Array.from({length:15},(_,i)=>({text:'客户怎么回复？平时交流记录练习'+i}))]),
    page('industry','规模与行业痛点速查表',teams.map(text=>({text,section:'机构规模'}))),
    page('p','产品报价',[{headers:['产品','官方报价','适合谁'],cells:['AI 入企·联合校','9.8万元起，按工程量核定','有团队和员工的机构'],
      firstCell:'AI 入企·联合校',text:'AI 入企·联合校；9.8万元起，按工程量核定；有团队和员工的机构'}])
  ],{product:'p',principles:'policy'});
}

test('第四轮异议：常驻规则不占十二个名额，制度自身命中有效，口语表达指向对应话术',()=>{
  const ix=rankingFixture();
  const high=ix.search([],{question:'客户觉得价格偏高怎么办'});
  assert.ok(high.candidates.some(k=>k.url.endsWith('/talk#part0') && k.excerpt.includes('有点贵')));
  const groups=[['太贵','嫌贵','有点贵','偏贵','能不能少点','便宜点'],['太远','太远了','有点远','路远','路程太长'],
    ['老师学不会','跟不上','学不懂'],['没时间','没有时间','抽不出空','忙不过来'],['再考虑','考虑考虑','再想想']];
  for(const [id,terms] of groups.entries())for(const term of terms){
    const question='客户'+term+'了怎么回复？';
    const r=ix.search([],{question});
    const normal=r.candidates.filter(k=>!k.rule && k.url.includes('/talk#'));
    assert.ok(normal.some(k=>k.url.endsWith('#part'+id)),question);
    assert.ok(r.candidates.some(k=>k.rule && k.excerpt.includes('禁止捏造案例')));
    assert.ok(r.candidates.some(k=>k.rule && k.excerpt.includes('主动问价按官方')));
  }
  const normal=ix.search([],{question:'客户嫌太贵了怎么回复？'}).candidates.filter(k=>!k.rule && !k.quoteFacts.length);
  assert.equal(normal.length,12);
  assert.equal(ix.search([],{question:'捏造案例'}).hit,true);
});

test('第四轮人数：只取员工数所属规模档，学员和员工分开，不用团队等泛词反查产品',()=>{
  const ix=rankingFixture();
  for(const [q,expected] of [
    ['15 个员工应该问什么',1],['60 人的团队怎么做',3],['我们有30名员工',1],['31人团队',2],['团队有101人',4],
    ['校区员工人数为9人',0],['有300个学生和60人的团队',3],['300个学生怎么问',null],['300名学员的团队怎么管理',null],
    ['团队有300个学生，怎么问',null],['团队有300名学员',null],['15位员工的团队有300个学生',1]
  ]){
    const r=ix.search([],{question:q});
    assert.deepEqual(r.candidates.filter(k=>k.url.includes('/industry#')).map(k=>k.url.split('#')[1]),
      expected===null?[]:['part'+expected],q);
    assert.deepEqual(r.products,[],q);
    assert.ok(!r.candidates.some(k=>k.quoteFacts.length),q);
  }
  for(const q of ['团队适合哪款','员工适合报什么','员工和团队怎么管理'])assert.deepEqual(ix.search([],{question:q}).products,[],q);
  const intro=ix.search([],{question:'按员工人数划分了哪些规模档'});
  assert.equal(intro.candidates.filter(k=>k.url.includes('/industry#')).length,5);
});
