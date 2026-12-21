import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { initializeWorkbench } from '../sales-inbox/store/index.mjs';
import { createFollowupServices } from '../sales-inbox/core/followup.mjs';
import { createFollowupPublisher } from '../sales-inbox/followup-feishu.mjs';
import { fakeFeishu } from './fixtures/followup-data.mjs';

function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(),'archive-directory-'));
  const storage = initializeWorkbench(folder);
  t.after(()=>{ storage.close(); rmSync(folder,{recursive:true,force:true}); });
  const person = {id:'seller1',name:'一号销售',feishu_tenant:'tenant',feishu_user_id:'uid',status:'active',sales_epoch:1};
  const config = {enabled:true,auto:true,autoPrepareFolders:true,allowSalesSelfSelect:false,parents:{other:'other-folder'},
    space:'100',rootNode:'root',bitableEnabled:false};
  const state = {created:0,grants:0,nodes:[],members:[],sharing:'tenant_readable'};
  const node = (key,title='一号销售｜客户跟进') => ({node_token:key,obj_token:'doc-'+key,space_id:'100',node_type:'origin',
    obj_type:'docx',parent_node_token:'root',title});
  const api = {
    async authorized(path,{method,payload}) {
      const url = new URL(path,'https://example.invalid');
      if (url.pathname.endsWith('/get_node')) {
        const id=url.searchParams.get('token');
        return {data:{node:id==='root'?node('root','公司总目录'):state.nodes.find(x=>x.node_token===id)}};
      }
      assert.equal(url.pathname,'/wiki/v2/spaces/100/nodes');
      if (method==='POST') {
        const created=node('new-'+ ++state.created,payload.title);
        state.nodes.push(created);
        if(state.lost) throw new Error('创建超时');
        return {data:{node:created}};
      }
      await state.onList?.();
      return {data:{items:state.nodes,has_more:false}};
    },
    followupPermissions:()=>({
      members:async()=>state.members,
      grant:async(_r,member)=>{
        state.grants++;
        if (!state.noReceipt) state.members.push({...member,perm:'edit',perm_type:'container'});
      },
      linkSharing:async()=>state.sharing,
    }),
  };
  const accounts={directory:{get:id=>id===person.id?person:null,feishuOpenIdFor:()=> 'open',feishuUnionIdFor:()=>null},
    activeSalesMembers:()=>[person],list:()=>[person],officeRolesFor:()=>person.status==='active'?{sales:'sales'}:{}};
  const start=()=>createFollowupServices({storage,folder,accounts,settings:{env:{},get:k=>k==='followup'?config:null},
    getLead:()=>null,readMessages:()=>[],dossiers:{view:()=>({})},gradeSuggestions:{rating:()=>({})},
    feishuTransport:{application:()=>api},feishuAppId:()=> 'app',feishuConfig:{},originalCustomers:()=>false,
    customerMaster:{originalReceipt:()=>null},autoPublish:()=>true,canWrite:()=>true,isSandbox:()=>false,
    companyIdentity:()=>({tenantKey:'tenant'}),now:Date.now});
  return {start,person,config,state,storage,node};
}

test('入职准备目录复用已核实编辑人的同名原节点，不重复建目录、授权或迁档',async t=>{
  const {start,person,state,node,storage}=fixture(t);
  state.nodes.push(node('existing'));
  state.members.push({member_id:'open',member_type:'openid',perm:'edit',perm_type:'container'});
  const service=start();
  await service.prepareEmployeeFolder(person.id,()=>{},'admin');
  assert.equal(storage.doc('followup-owner-locations').get(person.id).nodeToken,'existing');
  assert.deepEqual([state.created,state.grants],[0,0]);
  assert.equal(start().employeeFolder(person.id).state,'configured');
});

test('同名无权限、重名和越界分享均不能冒领已有目录',async t=>{
  const {start,person,state,node,storage}=fixture(t);
  state.nodes.push(node('existing'));
  const prepare=()=>start().prepareEmployeeFolder(person.id,()=>{},'admin');
  await assert.rejects(prepare,{status:409});
  state.members.push({member_id:'uid',member_type:'userid',perm:'edit',perm_type:'container'});
  state.nodes.push(node('other'));
  await assert.rejects(prepare,{status:409});
  state.nodes.pop();
  state.sharing='anyone_readable';
  await assert.rejects(prepare,{status:409});
  assert.equal(storage.doc('followup-owner-locations').get(person.id),undefined);
  assert.deepEqual([state.created,state.grants],[0,0]);
});

test('在职销售自动准备目录独立开关，回执不完整时可续查，重复运行不重复创建',async t=>{
  const {start,person,config,state}=fixture(t);
  config.autoPrepareFolders=false;
  await start().prepareNextFolder();
  assert.equal(state.created,0);
  config.autoPrepareFolders=true;
  state.noReceipt=true;
  await start().prepareNextFolder();
  assert.equal(state.created,1);
  assert.equal(start().employeeFolder(person.id).state,'review');
  state.noReceipt=false;
  await start().prepareEmployeeFolder(person.id,()=>{},'admin');
  await start().prepareNextFolder();
  assert.equal(state.created,1);
  assert.equal(start().employeeFolder(person.id).state,'configured');
});

test('创建回执丢失不盲重试，查到原件并独立证实编辑人后可恢复',async t=>{
  const {start,person,state}=fixture(t);
  state.lost=true;
  const prepare=()=>start().prepareEmployeeFolder(person.id,()=>{},'admin');
  await assert.rejects(prepare);
  await assert.rejects(prepare,{status:409});
  assert.equal(state.created,1);
  assert.equal(state.grants,0);
  state.members.push({member_id:'uid',member_type:'userid',perm:'edit',perm_type:'container'});
  await prepare();
  assert.equal(start().employeeFolder(person.id).state,'configured');
  assert.equal(state.created,1);
});

test('目录核验中发生撤权、任期变化或停用自动开关时不能创建',async t=>{
  for(const change of ['disabled','epoch','policy']){
    const {start,person,state,config}=fixture(t);
    state.onList=()=>{if(change==='disabled')person.status='disabled';else if(change==='epoch')person.sales_epoch++;else config.autoPrepareFolders=false};
    await start().prepareNextFolder();
    assert.equal(state.created,0);
  }
});

test('上级目录公开时不创建空目录也不授权',async t=>{
  const {start,person,state}=fixture(t);
  state.sharing='anyone_readable';
  await assert.rejects(start().prepareEmployeeFolder(person.id,()=>{},'admin'),{status:409});
  assert.deepEqual([state.created,state.grants],[0,0]);
});

test('两工作号 31 + 16 份原件，逐号演练一份，另 45 份保留，审批不可跨客户使用',async t=>{
  const {storage}=fixture(t);
  const api=fakeFeishu(), docs=storage.doc('customer-followup-bindings');
  const target={ id:'fixed',space:'100',rootNode:'root-node',parents:{new:'seller-node-2'},allowMove:true };
  const holder = id=>({member_id:id,member_type:'userid',perm:'edit',perm_type:'container'});
  api.permissions.set('seller-node-2',[holder('new')]);
  const snapshots=[];
  for (const [account,n] of [['first',31],['second',16]]) {
    for(let i=0;i<n;i++){
      const id=account+'-'+i, node=await api.create('100','seller-node-1',id);
      const binding={owner:'old',nodeToken:node.node_token,documentId:node.obj_token,parent:'seller-node-1',space:'100'};
      docs.set(id+'|fixed',binding);
      for(const key of [node.node_token,node.obj_token]){
        api.links.set(key,'tenant_readable');
        api.permissions.set(key,[holder('old')]);
      }
      snapshots.push({id,binding,before:structuredClone(api.documents.get(node.obj_token))});
    }
  }
  const publisher=createFollowupPublisher({storage,readTarget:()=>target,transport:()=>api,
    source:{files:storage.doc('files'),versions:storage.doc('versions'),outbox:storage.doc('outbox')},
    checkInput:()=>({owner:'new'}),membersFor:id=>[{member_id:id,member_type:'userid'}],
    isCurrentMember:()=>true,claimFor:id=>'assignment-'+id,autoPublish:()=>false});
  const approval=id=>publisher.aclStatus(id,'new').claimVersion;
  await publisher.tickAcl();
  assert.equal(api.calls.filter(x=>x.op==='move').length,0);
  await assert.rejects(publisher.retryAcl('second-0',()=>{},approval('first-0')),{status:409});
  for(const id of ['first-0','second-0']){
    const result=await publisher.retryAcl(id,()=>{},approval(id));
    assert.equal(result.status,'verified');
    assert.equal(result.organizationReadable,true);
  }
  assert.equal(api.calls.filter(x=>x.op==='move').length,2);
  for(const {id,binding,before} of snapshots){
    const saved=docs.get(id+'|fixed');
    assert.equal(saved.documentId,binding.documentId);
    assert.equal(saved.nodeToken,binding.nodeToken);
    assert.deepEqual(api.documents.get(binding.documentId),before);
    assert.equal(api.nodes.get(binding.nodeToken).parent_node_token,id.endsWith('-0')?'seller-node-2':'seller-node-1');
    if (!id.endsWith('-0')) assert.deepEqual(saved,binding);
  }
});

test('切换根目录清空映射后，后台独立准备销售目录，不开放销售自选', async t => {
  const {start, config, state, person} = fixture(t);
  config.parents = {};
  const service = start();
  assert.equal(service.configured(), true);
  await service.prepareNextFolder();
  assert.equal(service.employeeFolder(person.id).state, 'configured');
  assert.equal(state.created, 1);
  assert.equal(config.allowSalesSelfSelect, false);
  config.rootNode = 'another-root';
  assert.equal(service.employeeFolder(person.id).state, 'missing');
  config.autoPrepareFolders = false;
  assert.equal(service.configured(), false);
});

test('同一份已审原件在重启后自动续办，忽略无登录身份的历史占位行，不复用其他人的授权',async t=>{
  const {storage}=fixture(t);
  const api=fakeFeishu();
  const target={id:'fixed',space:'100',rootNode:'root-node',parents:{new:'seller-node-2'},allowMove:true};
  const node=await api.create('100','seller-node-1','唯一原件');
  api.permissions.set('seller-node-2',[{member_id:'new',member_type:'userid',perm:'edit',perm_type:'container'}]);
  const key='one|fixed', docs=storage.doc('customer-followup-bindings');
  docs.set(key,{owner:'old',nodeToken:node.node_token,documentId:node.obj_token,parent:'seller-node-1',space:'100',recovered:true,
    acl:{status:'acl-review-needed',former:['old','placeholder'],owner:'new',at:new Date().toISOString(),issues:['负责人飞书身份待核对']}});
  const source={files:storage.doc('files'),versions:storage.doc('versions'),outbox:storage.doc('outbox')};
  source.files.set('one',{operationId:'op'});
  source.outbox.set('op',{owner:'new',id:'op',phase:'needs-review',issue:'转接后的飞书访问权限待核对'});
  let approval, valid=true, handoff='first';
  const start=()=>createFollowupPublisher({storage,readTarget:()=>target,transport:()=>api,source,
    checkInput:()=>({owner:'new'}),membersFor:id=>id==='placeholder'?[]:[{member_id:id,member_type:'userid'}],
    isPlaceholder:id=>id==='placeholder',claimFor:()=>handoff,isCurrentMember:()=>true,
    recordedApproval:(id,owner,v)=>valid&&id==='one'&&owner==='new'&&v===approval?'approved-1':null});
  const publisher=start();
  approval=publisher.aclStatus('one','new').claimVersion;
  assert.equal(publisher.aclStatus('one','new').authorized,true);
  assert.match(publisher.aclStatus('one','new').issues.join(''),/身份/);
  handoff='different';
  await start().tickAcl();
  handoff='first';valid=false;
  await start().tickAcl();
  assert.equal(api.calls.filter(c=>c.op==='move').length,0);
  valid=true;
  await start().tickAcl();
  await start().tickAcl();
  assert.equal(docs.get(key).acl.status,'verified');
  assert.equal(docs.get(key).documentId,node.obj_token);
  assert.equal(api.calls.filter(c=>c.op==='move').length,1);
  assert.equal(source.outbox.get('op').phase,'queued');
  assert.equal(api.documents.size,1);
});

test('单户部门例外只匹配同一原件、交接授权和在职双方，不能复用于其他客户、目录或离职人员',async()=>{
  const {checkDepartmentException}=await import('../sales-inbox/core/archive-exception.mjs');
  const consent={customer:'one',owner:'new',former:'old',tenant:'t',space:'100',node:'n',doc:'d',
    destination:'dir',approval:'v',department:'od-existing'};
  const context={customer:'one',owner:'new',tenant:'t',space:'100',node:'n',doc:'d',destination:'dir',approval:'v',
    former:['old'],isActive:()=>true,openId:i=>i,api:{async authorized(path){
      if(path.includes('/members?')) return {data:{has_more:false,members:[{member_type:'department',member_id:'od-existing',member_perm:'edit'}]}};
      const id=path.split('?')[0].split('/').at(-1);
      return {data:{user:{open_id:id,status:{is_activated:true},department_ids:['od-existing']}}};
    }}};
  assert.equal(await checkDepartmentException(consent,context),'old');
  for(const patch of [{customer:'two'},{former:['other']},{destination:'dir2'},{approval:'changed'},{doc:'changed'},
    {isActive:()=>false},{tenant:'other'},{owner:'new2'},{api:{authorized:async()=>({data:{members:[],has_more:false}})}}]){
    assert.equal(await checkDepartmentException(consent,{...context,...patch}),null);
  }
});

test('仅已允许的在职原负责人保留既有部门权限，仍移除个人显式授权并保留审计',async()=>{
  const {reconcileFollowupAcl}=await import('../sales-inbox/followup-acl.mjs');
  const api=fakeFeishu(), n=await api.create('100','seller-node-1','历史原件');
  const member=id=>({member_type:'userid',member_id:id,perm:'edit',perm_type:'container'});
  api.permissions.set('seller-node-2',[member('new')]);
  for(const token of [n.node_token,n.obj_token]){
    api.links.set(token,'tenant_readable');
    api.permissions.set(token,[member('old'),{member_id:'100',member_type:'wikispaceid',perm:'edit'}]);
    api.probes.set(token+'|old','allowed');
  }
  const checked=await reconcileFollowupAcl({api,binding:{nodeToken:n.node_token,documentId:n.obj_token,owner:'old',parent:'seller-node-1'},
    target:{rootNode:'root-node',space:'100',allowMove:true},owner:'new',parent:'seller-node-2',
    verified:n,membersFor:id=>[member(id)],active(){},now:Date.now,formerOwners:['old'],isCurrentMember:()=>true,
    retainedDepartmentEditor:'old'});
  assert.equal(checked.status,'verified');
  assert.equal(checked.formerVerified,false);
  assert.equal(checked.departmentException,true);
  assert.equal(api.calls.filter(x=>x.op==='revoke').length,2);
  assert.equal(api.documents.size,1);
});

test('真实花名册把 pending-login 投影成 placeholder，仍按底层状态及三种身份映射判定',async t=>{
  const {storage}=fixture(t);
  const {createPeople,insertPerson}=await import('../sales-inbox/people.mjs');
  const {isUnlinkedPlaceholder}=await import('../sales-inbox/core/archive-exception.mjs');
  const roster=createPeople(storage);
  storage.transaction(()=>storage.read(db=>{
    insertPerson(db,{id:'P-placeholder',name:'历史工作号',status:'pending-login'},new Date().toISOString());
    db.prepare("UPDATE people SET placeholder=1 WHERE id='P-placeholder'").run();
  }));
  assert.equal(roster.get('P-placeholder').status,'placeholder');
  assert.equal(isUnlinkedPlaceholder(storage,'P-placeholder'),true);
  assert.equal(isUnlinkedPlaceholder(storage,'unknown'),false);
  storage.transaction(()=>storage.read(db=>db.prepare("UPDATE people SET feishu_user_id='actual' WHERE id='P-placeholder'").run()));
  assert.equal(isUnlinkedPlaceholder(storage,'P-placeholder'),false);
});
