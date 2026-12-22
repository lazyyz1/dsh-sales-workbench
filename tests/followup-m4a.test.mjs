import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFollowupPublisher, createFollowupFeishuTransport } from '../sales-inbox/followup-feishu.mjs';
import { syncFollowupBitable } from '../sales-inbox/followup-bitable.mjs';
import { splitFollowupField } from '../sales-inbox/followup-docx-ledger.mjs';
import { createFeishuApi } from '../sales-inbox/feishu-api.mjs';
import { baseAt, customer, fixture, msg, owner, saveFixture, secondOwner } from './fixtures/followup-data.mjs';

const bindingFor = env => env.storage.doc('customer-followup-bindings').get(customer + '|' + env.target.id);
const receipts = env => env.storage.doc('customer-followup-memo-receipts').entries().map(([, row]) => row);
const request = (action, sync) => new Request('http://127.0.0.1/api/sales/followup', { method: 'POST',
  headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: customer, action,
    version: sync?.version, revision: sync?.conflict?.revision }) });
const insert = (doc, parent, index, id, text) => {
  const block = { id, parent, text, type: 2, style: 'manual' };
  doc.blocks.splice(index, 0, block);
  doc.revision++;
  return block;
};

test('M4a migrates an old bound document in place, with field splitting and continuation pages', async t => {
  const env = fixture(t, { safeCapacity: 58 });
  const original = await env.api.create('100', 'seller-node-1', '原历史档案');
  const doc = env.api.documents.get(original.obj_token);
  const historical = insert(doc, original.obj_token, 0, 'legacy-v1', '已保存的旧版纪要');
  const manual = doc.blocks.at(-1);
  const binding = await env.publisher.bind(customer, owner.id, original.node_token);
  env.storage.doc('customer-followup-bindings').set(customer + '|' + env.target.id, { ...binding, blocks: [historical] });
  env.setLead({ events: Array.from({ length: 40 }, (_, i) => ({ id: 'event-' + i, type: 'grade', at: baseAt,
    actor: owner.name, text: '历史评级 ' + i })) });
  env.readOnlyTarget();
  const { saved } = await saveFixture(env);
  const key = customer + '|' + saved.savedVersion;
  const snapshot = env.service.source.versions.get(key);
  const longField = '字段😀'.repeat(820);
  const field = '当前进展 ' + longField;
  const chunks = splitFollowupField(field);
  assert.equal(chunks.join(''), field);
  assert.deepEqual(chunks, splitFollowupField(field));
  assert.ok(chunks.length > 1 && chunks.every(chunk => chunk.length <= 1200 && !/[\uD800-\uDBFF]$/.test(chunk)));
  snapshot.progress = { text: longField };
  snapshot.publicationNotes[0].customer[0].text = longField;
  env.service.source.versions.set(key, snapshot);
  env.allowWrites();
  await env.publisher.run(saved.publish.id, { retry: true });
  const published = bindingFor(env);
  assert.equal(published.documentId, original.obj_token);
  assert.ok(published.ledger.pages.length >= 1);
  assert.deepEqual(published.ledger.anchors.map(id => doc.blocks.find(block => block.id === id).text),
    ['AI 概览', '跟进纪要', '人工备注']);
  assert.ok(chunks.every(chunk => published.ledger.overview.some(block => block.text === chunk)));
  assert.deepEqual(doc.blocks.slice(-2), [historical, manual]);
  assert.equal(Object.keys(published.ledger.units).length, 41);
  assert.ok(receipts(env).every(memo => memo.complete && memo.anchor && memo.blocks[0] === memo.anchor &&
    memo.batches.every(batch => batch.token && batch.revision > 0 && batch.blockIds.length <= 40)));
  assert.ok([...env.api.documents.values()].every(item => item.blocks.length <= 58));
  assert.ok(published.ledger.pages.every(page => env.api.nodes.get(page.nodeToken).parent_node_token === original.node_token));
  assert.equal(env.view().sync.synced, true);
});

test('M4a recovers a lost append response across restart with the original token and concurrent human insertions', async t => {
  const env = fixture(t);
  await saveFixture(env);
  const binding = bindingFor(env);
  const doc = env.api.documents.get(binding.documentId);
  const human = doc.blocks.at(-1);
  human.text = '人工备注已编辑';
  doc.revision++;
  env.add(msg('late-backfill', '历史补录的沟通证据', 'incoming', '2026-11-24T09:00:00+08:00'));
  env.api.hooks.afterAppend = (id, added) => {
    if (!added.some(block => block.text.includes('历史补录的沟通证据'))) return;
    delete env.api.hooks.afterAppend;
    insert(doc, id, doc.blocks.indexOf(added[0]) + 1, 'middle-human', '纪要区手工补充');
    insert(doc, id, doc.blocks.length, 'bottom-human', '人工区追加备注');
    env.api.errors.append = Object.assign(new Error('已写入，响应丢失'), { status: 502 });
  };
  const { saved } = await saveFixture(env);
  assert.equal(saved.publish.phase, 'retry');
  const pending = bindingFor(env).ledger.pending;
  assert.ok(pending.token && pending.revision < doc.revision);
  delete env.api.errors.append;
  env.restart();
  await env.publisher.run(saved.publish.id, { retry: true });
  assert.equal(env.view().sync.synced, true);
  assert.equal(env.api.calls.filter(call => call.op === 'append' && call.token === pending.token).length, 2);
  assert.equal(doc.blocks.filter(block => block.text.startsWith('客户原话 历史补录的沟通证据')).length, 1);
  assert.equal(doc.blocks.find(block => block.id === 'middle-human').text, '纪要区手工补充');
  assert.equal(doc.blocks.at(-1).text, '人工区追加备注');
  assert.equal(human.text, '人工备注已编辑');
  assert.ok(receipts(env).some(memo => memo.batches.some(batch => batch.token === pending.token && !batch.blockIds.includes('middle-human'))));
});

test('M4a reports the overview diff, keeps Feishu edits and continues publishing future memo revisions', async t => {
  const env = fixture(t);
  await saveFixture(env);
  const binding = bindingFor(env);
  const doc = env.api.documents.get(binding.documentId);
  const overview = doc.blocks.find(block => block.id === binding.ledger.overview[0].id);
  overview.text = '人工概览';
  doc.revision++;
  env.add(msg('new-memo', '有新的沟通内容', 'incoming', '2026-11-26T09:00:00+08:00'));
  await saveFixture(env);
  const conflict = env.view().sync;
  assert.equal(conflict.phase, 'needs-review');
  assert.equal(conflict.conflict.revision, doc.revision);
  assert.equal(conflict.conflict.feishu[0].text, '人工概览');
  assert.equal(conflict.conflict.feishu[0].changed, true);
  assert.match(conflict.conflict.ai[0], /合成档案客户/);
  assert.ok(doc.blocks.some(block => block.text.includes('有新的沟通内容')));
  await assert.rejects(env.service.handle(request('keep-feishu', conflict), secondOwner.id), { status: 403 });
  const result = await (await env.service.handle(request('keep-feishu', conflict), owner.id)).json();
  assert.equal(result.sync.conflict, null);
  assert.equal(result.sync.document.overview, 'kept-feishu');
  assert.equal(result.sync.synced, true);
  env.add(msg('new-after-keep', '保留概览后的新纪要', 'incoming', '2026-11-27T09:00:00+08:00'));
  await saveFixture(env);
  assert.equal(overview.text, '人工概览');
  assert.equal(env.view().sync.synced, true);
  assert.ok(doc.blocks.some(block => block.text.includes('保留概览后的新纪要')));
});

test('M4a overwrite rejects stale revisions, saves the reviewed original and preserves the manual section', async t => {
  const env = fixture(t);
  await saveFixture(env);
  const binding = bindingFor(env);
  const doc = env.api.documents.get(binding.documentId);
  const overview = doc.blocks.find(block => block.id === binding.ledger.overview[0].id);
  overview.text = '人工原稿 <核对>';
  overview.raw = { text: { elements: [{ text_run: { content: overview.text, text_element_style: { bold: true } } }] } };
  doc.revision++;
  env.setLead({ name: '新档案客户称呼' });
  await saveFixture(env);
  const stale = env.view().sync;
  const manual = insert(doc, binding.documentId, doc.blocks.length, 'manual-latest', '同时间加入的人工备注');
  await assert.rejects(env.service.handle(request('overwrite-ai', stale), owner.id), { status: 409 });
  const backups = env.storage.doc('customer-followup-overview-backups');
  assert.equal(backups.entries().length, 0);
  const current = env.view().sync;
  assert.equal(current.conflict.revision, doc.revision);
  env.api.hooks.beforePatch = () => {
    delete env.api.hooks.beforePatch;
    overview.text = '写入前的第二次人工修改';
    doc.revision++;
  };
  await assert.rejects(env.service.handle(request('overwrite-ai', current), owner.id), { status: 409 });
  const latest = env.view().sync;
  assert.equal(latest.conflict.feishu[0].text, '写入前的第二次人工修改');
  const result = await (await env.service.handle(request('overwrite-ai', latest), owner.id)).json();
  assert.equal(result.sync.synced, true);
  assert.equal(result.sync.conflict, null);
  assert.equal(overview.text, '客户跟进档案｜新档案客户称呼');
  assert.equal(doc.blocks.at(-1), manual);
  const backup = backups.entries().find(([, item]) => item.revision === current.conflict.revision)[1];
  assert.equal(backup.revision, current.conflict.revision);
  assert.equal(backup.actor, owner.id);
  assert.equal(backup.blocks[0].text, '人工原稿 <核对>');
  assert.equal(backup.blocks[0].raw.text.elements[0].text_run.text_element_style.bold, true);
  assert.ok(backups.entries().some(([, item]) => item.revision === latest.conflict.revision &&
    item.blocks[0].text === '写入前的第二次人工修改'));
});

test('V4 存量认领需逐份批准，旧批次、后台核验和普通重试不能授权或移动', async t => {
  const env = fixture(t);
  await saveFixture(env);
  const binding = bindingFor(env);
  env.api.permissions.set('seller-node-2',[{member_type:'userid',member_id:secondOwner.id,perm:'edit',perm_type:'container'}]);
  env.setLead({owner:secondOwner});
  let claim = 'first';
  const publisher = createFollowupPublisher({storage:env.storage,source:env.service.source,readTarget:()=>env.target,
    transport:()=>env.api,checkInput:env.service.checkInput,membersFor:id=>[{member_id:id,member_type:'userid'}],
    claimFor:()=>claim,autoPublish:()=>false});
  const status = ()=>publisher.aclStatus(customer,secondOwner.id);
  const stale = status().claimVersion;
  claim='second';
  const before = env.api.calls.length;
  await publisher.tick();
  await publisher.tickAcl();
  await assert.rejects(publisher.retryAcl(customer,()=>{}),{status:409});
  await assert.rejects(publisher.retryAcl(customer,()=>{},stale),{status:409});
  assert.equal(env.api.calls.length,before);
  assert.equal(env.api.nodes.get(binding.nodeToken).parent_node_token,'seller-node-1');
  await publisher.retryAcl(customer,()=>{},status().claimVersion);
  assert.equal(env.api.nodes.get(binding.nodeToken).parent_node_token,'seller-node-2');
  assert.equal(status().status,'verified');
  assert.equal(env.api.calls.filter(c=>c.op==='move').length,1);
});

test('V4 接手人正文权限未读回时不移动、不撤权，单户重试只处理权限并保留原文及评论', async t => {
  const env = fixture(t);
  await saveFixture(env);
  const binding = bindingFor(env);
  const original = structuredClone(env.api.documents.get(binding.documentId));
  env.api.permissions.set('seller-node-2',[{member_type:'userid',member_id:secondOwner.id,perm:'edit',perm_type:'container'}]);
  const grant = env.api.grant;
  env.api.grant = (resource,...args) => resource.type === 'wiki' ? grant(resource,...args) : undefined;
  env.setLead({owner:secondOwner});
  await env.publisher.tickAcl();
  assert.equal(env.api.nodes.get(binding.nodeToken).parent_node_token,'seller-node-1');
  assert.equal(env.view().acl.status,'acl-review-needed');
  assert.equal(env.api.calls.some(r => r.op === 'revoke'),false);
  env.api.grant = grant;
  await env.publisher.retryAcl(customer);
  assert.equal(env.api.nodes.get(binding.nodeToken).parent_node_token,'seller-node-2');
  assert.deepEqual(env.api.documents.get(binding.documentId),original);
  assert.equal(env.api.calls.filter(r=>r.op==='move').length,1);
  assert.equal(env.view().acl.status,'verified');
});

test('M4a 未核实接手人目录时保留原件及协作者，等待单户复核', async t => {
  const env = fixture(t);
  await saveFixture(env);
  const binding = bindingFor(env);
  env.api.permissions.set(binding.nodeToken, [{ member_id: owner.id, member_type: 'userid', perm: 'edit', perm_type: 'single_page' }]);
  env.api.nodes.delete('seller-node-2');
  env.setLead({ owner: secondOwner });
  await env.publisher.tickAcl();
  assert.equal(env.api.permissions.get(binding.nodeToken).length, 1);
  assert.equal(env.api.nodes.get(binding.nodeToken).parent_node_token, 'seller-node-1');
  assert.equal(env.view().acl.status, 'acl-review-needed');
  assert.match(env.view().acl.issues.join(), /尚未|仍未/);
  assert.ok(!env.api.calls.some(call => call.op === 'grant'));
});

test('M4a permission transport checks the Wiki and Docx links with the former user token', async () => {
  const requests = [];
  const client = createFeishuApi({ appId: 'fixture-app', appSecret: 'fixture-secret', async fetchImpl(value, init) {
    const url = new URL(value);
    requests.push({ url, method: init.method, bearer: init.headers.authorization, body: init.body && JSON.parse(init.body) });
    if (url.pathname.includes('/tenant_access_token/')) return Response.json({ code: 0, tenant_access_token: 'fixture-tenant', expire: 7200 });
    if (url.pathname.endsWith('/auth')) return Response.json({ code: 0, data: { auth_result: url.searchParams.get('type') === 'docx' } });
    if (init.method === 'GET') return Response.json({ code: 0, data: { items: [] } });
    return Response.json({ code: 0, data: {} });
  } });
  const api = createFollowupFeishuTransport(client, { accessTokenFor: id => id === owner.id ? 'fixture-former-user' : undefined });
  const wiki = { type: 'wiki', token: 'oldWiki' };
  const docx = { type: 'docx', token: 'oldDocx' };
  const member = { member_type: 'userid', member_id: 'old-id', perm_type: 'single_page' };
  await api.members(wiki);
  await api.revoke(wiki, member);
  await api.grant(wiki, { member_type: 'userid', member_id: 'new-id' }, false);
  assert.equal(await api.probeAccess(wiki, owner.id), 'denied');
  assert.equal(await api.probeAccess(docx, owner.id), 'allowed');
  assert.equal(await api.probeAccess(wiki, secondOwner.id), 'unverified');
  assert.deepEqual(requests.filter(item => item.url.pathname.endsWith('/auth')).map(item => [item.bearer,
    item.url.searchParams.get('type'), item.url.searchParams.get('action')]),
  [['Bearer fixture-former-user', 'wiki', 'view'], ['Bearer fixture-former-user', 'docx', 'view']]);
  const revoke = requests.find(item => item.method === 'DELETE');
  assert.equal(revoke.bearer, 'Bearer fixture-tenant');
  assert.equal(revoke.url.searchParams.get('member_type'), 'userid');
  assert.deepEqual(revoke.body, { perm_type: 'single_page' });
  assert.deepEqual(requests.find(item => item.body?.member_id === 'new-id').body,
    { member_type: 'userid', member_id: 'new-id', perm: 'edit', perm_type: 'container' });
});

test('M4a appends a stable withdrawal revision when a follow-up source is revoked', async t => {
  const env = fixture(t);
  const event = { id: 'call-registered', type: 'follow', at: baseAt, actor: owner.name, channel: '电话', text: '已补录一条电话沟通' };
  env.setLead({ events: [event] });
  await saveFixture(env);
  const prior = receipts(env).find(memo => memo.id.startsWith('memo:follow:call-registered'));
  assert.equal(prior.revision, 1);
  env.setLead({ events: [{ ...event, revokedAt: '2026-11-26T10:00:00+08:00' }] });
  await saveFixture(env);
  const binding = bindingFor(env);
  const doc = env.api.documents.get(binding.documentId);
  const withdrawal = receipts(env).find(memo => memo.id === prior.id && memo.revision === 2);
  assert.equal(withdrawal.version, 'withdrawn');
  assert.equal(binding.ledger.units[prior.id].anchor, withdrawal.anchor);
  assert.ok(doc.blocks.some(block => block.id === prior.anchor));
  assert.ok(doc.blocks.some(block => block.text.includes('旧纪要失效')));
  env.setLead({ name: '仅更新总览' });
  await saveFixture(env);
  assert.equal(receipts(env).filter(memo => memo.id === prior.id).length, 2);
});

test('M4a reconciles ACL before the next publish, records inherited exposure and retries the former-user link check', async t => {
  const env = fixture(t);
  await saveFixture(env);
  const binding = bindingFor(env);
  const old = { member_id: owner.id, member_type: 'userid', perm: 'edit', perm_type: 'container' };
  env.api.permissions.set(binding.nodeToken, [old]);
  env.api.permissions.set(binding.documentId, [{ ...old, perm_type: undefined }]);
  env.api.permissions.set(env.target.rootNode, [old]);
  env.api.permissions.set('seller-node-2',[{...old,member_id:secondOwner.id}]);
  env.api.probes.set(binding.nodeToken + '|' + owner.id, 'allowed');
  env.setLead({ owner: secondOwner });
  await env.publisher.tickAcl();
  assert.match(env.view().acl.issues.join(),/目录继承/);
  assert.equal(env.api.calls.some(c=>['grant','move','revoke'].includes(c.op)),false);
  env.api.permissions.delete(env.target.rootNode);
  env.api.links.set(binding.documentId,'tenant');
  await env.publisher.retryAcl(customer);
  assert.match(env.view().acl.issues.join(),/分享访问/);
  assert.equal(env.api.calls.some(c=>['grant','move','revoke'].includes(c.op)),false);
  env.api.links.delete(binding.documentId);
  await env.publisher.retryAcl(customer);
  assert.equal(env.api.nodes.get(binding.nodeToken).parent_node_token, 'seller-node-2');
  assert.equal(env.api.calls.filter(call => call.op === 'revoke').length, 2);
  assert.equal(env.api.permissions.get(binding.nodeToken).some(member => member.member_id === secondOwner.id && member.perm === 'edit'), true);
  assert.equal(env.view().acl.status, 'acl-review-needed');
  assert.match(env.view().acl.issues.join(), /旧链接/);
  assert.ok(env.api.calls.some(call => call.op === 'probe' && call.person === owner.id && call.resource.type === 'docx'));
  const blocked = await saveFixture(env);
  assert.equal(blocked.saved.publish.document, null);
  const audit = env.storage.doc('customer-followup-acl-audit');
  const count = audit.entries().length;
  const auditBinding = env.storage.doc('customer-followup-bindings');
  const [key, legacy] = auditBinding.entries()[0];
  delete legacy.lastAclAuditHash;
  auditBinding.set(key, legacy);
  env.advance(30 * 60000);
  await env.publisher.tickAcl();
  assert.equal(audit.entries().length, count, '忽略核验时间，沿用升级前最后一条审计');
  assert.notEqual(auditBinding.get(key).acl.at, legacy.acl.at);
  env.api.probes.set(binding.nodeToken + '|' + owner.id, 'denied');
  env.advance(61000);
  const calls = env.api.calls.length;
  await env.publisher.tick();
  assert.equal(env.api.calls.length, calls);
  env.advance(30 * 60000 - 61000);
  await env.publisher.tick();
  assert.equal(env.view().acl.status, 'verified');
  assert.equal(env.view().sync.synced, true);
  const logs = env.storage.doc('customer-followup-acl-audit').entries().map(([, log]) => log);
  assert.ok(logs.some(log => log.status === 'acl-review-needed' && log.granted && log.moved));
  assert.ok(logs.some(log => log.status === 'verified' && log.resources.some(resource => resource.formerAccess?.[owner.id] === 'denied')));
});

test('M4a Bitable preflights paginated fields, preserves unrelated columns and verifies the typed URL readback', async () => {
  const target = { base: 'baseFixture', table: 'tblFixture', keyField: '同步键', linkField: '跟进档案', progressField: '工作台跟进摘要' };
  const row = { record_id: 'recFixture', fields: { 同步键: [{ text: customer }], 人工备注: '人工保留' } };
  let writes = 0;
  let wrongReadback = false;
  const api = createFollowupFeishuTransport({ async authorized(path, options) {
    const url = new URL(path, 'https://open.feishu.cn');
    if (url.pathname.endsWith('/fields')) {
      return { data: url.searchParams.has('page_token') ? { has_more: false, items: [
        { field_name: '跟进档案', type: 15 }, { field_name: '工作台跟进摘要', type: 1 }] } :
        { has_more: true, page_token: 'second', items: [{ field_name: '同步键', type: 1 }] } };
    }
    if (url.pathname.endsWith('/records/search')) return { data: { items: [structuredClone(row)], has_more: false } };
    assert.equal(options.method, 'PUT');
    assert.equal(url.pathname.endsWith('/records/recFixture'), true);
    assert.deepEqual(Object.keys(options.payload.fields).sort(), ['工作台跟进摘要', '跟进档案']);
    assert.deepEqual(options.payload.fields.跟进档案, { text: '跟进档案', link: 'https://fixture.feishu.cn/wiki/node' });
    Object.assign(row.fields, options.payload.fields);
    if (wrongReadback) row.fields.跟进档案 = { ...row.fields.跟进档案, text: '不一致的标签' };
    writes++;
    return { data: { record: row } };
  } });
  const options = { api, target, customer, url: 'https://fixture.feishu.cn/wiki/node', progress: '已跟进', active() {} };
  const receipt = await syncFollowupBitable(options);
  await syncFollowupBitable({ ...options, previous: receipt });
  assert.equal(writes, 1);
  assert.equal(row.fields.人工备注, '人工保留');
  wrongReadback = true;
  await assert.rejects(syncFollowupBitable({ ...options, previous: receipt, progress: '更新摘要' }), /未能读回/);
});

test('编辑权限拒绝跨版本退避，其他客户可继续发布，恢复后清除跳过计数', async t => {
  const env = fixture(t);
  const { saved } = await saveFixture(env);
  const { files, versions, outbox } = env.service.source;
  const seed = outbox.get(saved.publish.id);
  const content = versions.get(customer + '|' + seed.version);
  const target = { ...env.target, bitableEnabled: false };
  let clock = Date.parse(baseAt);
  const input = { owner: owner.id, inputVersion: seed.inputVersion, autoEligible: true };
  const publisher = createFollowupPublisher({ storage: env.storage, source: env.service.source, transport: () => env.api,
    readTarget: () => target, checkInput: () => input, now: () => clock });
  const attempts = [];
  let deny = true;
  const deniedId = bindingFor(env).documentId;
  env.api.probeWrite = async id => {
    attempts.push(id);
    if (id === deniedId && deny) throw Object.assign(new Error('mock permission'), { code: 1770032 });
  };
  function enqueue(customerId, id) {
    files.set(customerId, { operationId: id });
    versions.set(customerId + '|' + seed.version, { ...content, name: customerId, customerId });
    outbox.set(id, { ...seed, id, customerId, lease: null, document: null, table: null, phase: 'queued' });
  }
  enqueue(customer, 'denied-v1');
  enqueue('other', 'other-v1');
  await publisher.tick();
  assert.equal(outbox.get('denied-v1').phase, 'permission-denied');
  assert.equal(publisher.permissionDeniedCount(), 1);
  await publisher.tick();
  assert.equal(outbox.get('other-v1').phase, 'synced');
  enqueue(customer, 'denied-v2');
  clock += 30 * 60000 - 1;
  await publisher.run('denied-v2', { retry: true });
  assert.equal(attempts.filter(id => id === deniedId).length, 1);
  deny = false;
  clock++;
  await publisher.run('denied-v2');
  assert.equal(outbox.get('denied-v2').phase, 'synced');
  assert.equal(publisher.permissionDeniedCount(), 0);
  assert.equal(attempts.filter(id => id === deniedId).length, 2);

  const probe = createFollowupFeishuTransport({ authorized: async path => {
    assert.match(path, /members\/auth\?type=docx&action=edit$/);
    return { data: { auth_result: false } };
  } });
  await assert.rejects(probe.probeWrite('fake-doc'), { status: 403 });
  const broken = createFollowupFeishuTransport({ authorized: async () => { throw Object.assign(new Error('scope missing'), { code: 99991672 }); } });
  await broken.probeWrite('fake-doc');
});

test('无正式提交的自动请求不创建，手动整理和已有绑定继续同步', async t => {
  const env = fixture(t, { gradeFor: () => 'C', submitted:false });
  const result = await saveFixture(env);
  assert.equal(result.saved.publish.phase, 'ineligible');
  assert.equal(env.api.documents.size, 0);
  await env.service.handle(request('retry-sync'), owner.id);
  assert.equal(env.view().sync.synced, true);
  env.setLead({ name: '已有绑定的 C 级客户' });
  assert.equal((await saveFixture(env)).saved.publish.synced, true);
  assert.equal(env.api.documents.size, 1);
});

test('同一户换根目录后即使改了昵称或并发重试，也不能另建第二份',async t=>{
  const env=fixture(t,{gradeFor:()=> 'C'});
  const first=await saveFixture(env);
  assert.equal(first.saved.publish.synced,true);
  env.target.id='another-target';
  env.setLead({name:'客户改名'});
  const next=await saveFixture(env);
  assert.equal(next.saved.publish.phase,'needs-review');
  await Promise.all([1,2].map(()=>env.publisher.run(next.saved.publish.id,{retry:true})));
  assert.equal(env.api.calls.filter(x=>x.op==='create').length,1);
});
test('旧目标创建结果未知，服务重启换目标后仍禁止再次创建',async t=>{
  const env=fixture(t);
  env.api.errors.create=Object.assign(new Error('response lost'),{status:502});
  await saveFixture(env);
  delete env.api.errors.create;
  env.target.id='retry-target';
  env.restart();
  env.setLead({name:'换了称呼'});
  const next=await saveFixture(env);
  assert.equal(env.api.documents.size,1);
  assert.equal(next.saved.publish.phase,'needs-review');
});
