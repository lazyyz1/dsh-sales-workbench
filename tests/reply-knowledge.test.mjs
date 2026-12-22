import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { defaultBusinessProfile, retiredProducts } from '../sales-inbox/business-profile.mjs';
import { createFeishuTargets } from '../sales-inbox/core/feishu-targets.mjs';
import { createFeishuReplyKnowledge, paragraphs, sidebarKnowledge } from '../sales-inbox/feishu-reply-knowledge.mjs';
import { createWorkbenchConfig } from '../sales-inbox/workbench-config.mjs';

const fixture = name => readFileSync(new URL('./fixtures/' + name, import.meta.url), 'utf8');
const product = fixture('feishu-product-prices.xml');
const industry = fixture('feishu-industry.xml');
const principles = fixture('feishu-principles.xml');
const wiki = 'https://open.feishu.cn/wiki/';
const tokens = { product: 'product', industry: 'industry', principles: 'principles', url: wiki };
const target = (knowledge = tokens, tenant = 'tenant') => createFeishuTargets({
  readConfig: () => ({ tenantKey: tenant, knowledge }), tenantKey: () => 'tenant', legacy: false,
});
const incoming = text => ({ direction: 'incoming', text });
const docs = { product, industry, principles };
const read = createFeishuReplyKnowledge(async args => {
  const token = args[args.indexOf('--doc') + 1].slice(wiki.length);
  return { document: { content: docs[token], revision_id: 1 } };
}, {}, undefined, Date.now, target());

test('飞书原始表格逐行引用表头、完整标题路径和最近的块锚点', () => {
  const blocks = paragraphs({ title: '产品卖点与产品介绍', token: 'product', products: [] },
    { content: '<h1>培训</h1>' + product, revision_id: 4 }, wiki);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].section, '培训 / 价格与团报（拟试行）');
  assert.equal(blocks[0].excerpt, '产品：三个专项坊（招生获客 / 校区经营 / 少儿项目）；1 人：7800 元；2 人同报（每人）：7300 元；3 人及以上同报（每人）：6800 元');
  assert.equal(blocks[0].url, wiki + 'product#doxcnBh3b2szpRHovNFmkEzIAfh');
  const content = '<table id="table"><tr><td>对象</td></tr><tr id="row"><td id="cell">甲</td></tr><tr><td>乙</td></tr></table>';
  assert.deepEqual(paragraphs({ token: 'doc' }, { content }, wiki).map(row => row.url), [wiki + 'doc#row', wiki + 'doc#table']);
});

test('单人和延续上文的团报价选中对应产品价目行，多个产品须先澄清', async () => {
  for (const messages of [[incoming('招生获客坊多少钱')], [incoming('想了解校区经营坊'), incoming('两个人报什么价')]]) {
    const { candidates, readCount } = await read({ messages });
    assert.equal(readCount, 3);
    assert.equal(candidates[0].ref, 'K1');
    assert.match(candidates[0].excerpt, /1 人：7800 元；2 人同报（每人）：7300 元/);
    assert.ok(candidates.every(ref => !ref.excerpt.includes('14800') && !ref.section.includes('上完能多招多少学生')));
  }
  assert.deepEqual((await read({ messages: [incoming('聊聊经营坊'), incoming('私董会多少钱')] })).candidates, []);
  assert.match((await read({ messages: [incoming('增长营多少钱')] })).candidates[0].excerpt, /14800 元/);
  assert.deepEqual((await read({ messages: [incoming('经营坊和增长营多少钱')] })).candidates, []);
});

test('行业从客户消息、已存业务或有效画像取词，最新客户表述优先，至多引用一行', async () => {
  for (const input of [
    { messages: [incoming('我们做晚托的，想了解AI')], portrait: { card: { subject: '晚辅' } } },
    { messages: [incoming('我们是做晚托的'), incoming('想了解 AI')] },
    { messages: [incoming('想了解 AI')], portrait: { card: { subject: '课后托管' } } },
    { messages: [incoming('想了解 AI')], dossier: { business: { value: '主营午托' } } },
    { messages: [incoming('我们晚托和晚辅都做')] },
  ]) {
    const { candidates } = await read(input);
    const refs = candidates.filter(item => item.title === '行业速查');
    assert.ok(candidates.length <= 3);
    assert.equal(refs.length, 1);
    assert.match(refs[0].excerpt, /品类（客户可能这么叫）：托管/);
    assert.match(refs[0].excerpt, /先问这句：主要服务哪个年龄段/);
    assert.match(refs[0].usage, /待核实/);
  }
  const { candidates } = await read({ messages: [{ direction: 'outgoing', text: '举个晚托的例子' }, incoming('想了解AI')] });
  assert.ok(!candidates.some(item => item.title === '行业速查'));
});

test('保证招生的问题引用销售原则红线', async () => {
  const { candidates } = await read({ messages: [incoming('能保证招多少学生吗')] });
  assert.equal(candidates[0].title, '销售原则');
  assert.match(candidates[0].excerpt, /没法跟您打包票/);
  assert.ok(candidates.some(ref => ref.excerpt.includes('不能做（遇到就转负责人）：保证招生')));
  assert.match((await read({ messages: [incoming('能给折扣吗')] })).candidates[0].excerpt, /自己给折扣/);
});

test('显式行业节点限当前租户且独立可选', () => {
  assert.equal(target().env.DSH_SALES_FEISHU_INDUSTRY_NODE, 'industry');
  for (const config of [target({ ...tokens, industry: '../wrong' }), target({ ...tokens, industry: undefined }), target(tokens, 'other')]) {
    assert.equal(config.env.DSH_SALES_FEISHU_INDUSTRY_NODE, undefined);
  }
});

test('加密业务配置迁移预演、首次保存与重复执行，保留自定义数据和已存第 1 版', t => {
  const folder = mkdtempSync(join(tmpdir(), 'sales-product-migration-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const env = { ...process.env, DSH_SALES_CONFIG_KEY: 'e'.repeat(64) };
  const config = createWorkbenchConfig(folder, { env });
  t.after(() => config.clear());
  const before = defaultBusinessProfile();
  const custom = { productId: 'custom', name: '客户自定义', aliases: [], knowledgeNode: 'private', principlesNode: 'customRules' };
  before.products = [...retiredProducts.map(row => ({ ...row, knowledgeNode: 'prod', principlesNode: 'rules' })), custom];
  before.daily.cutoff = '18:15';
  before.departmentName = '销售二部';
  config.setMany({ business_profile: before });
  const file = fileURLToPath(new URL('../scripts/migrate-products-2026-12.mjs', import.meta.url));
  const run = (...flags) => JSON.parse(execFileSync(process.execPath, [file, '--data-dir', folder, ...flags], { env, encoding: 'utf8' }));
  const preview = run('--dry-run');
  assert.deepEqual(preview.before.products, before.products);
  assert.deepEqual(config.get('business_profile'), before);
  const apply = run();
  assert.deepEqual(apply.after, preview.after);
  assert.equal(apply.after.revision, 2);
  assert.deepEqual(apply.after.products, [custom, ...defaultBusinessProfile({ feishu: { product: 'prod', principles: 'rules' } }).products]);
  const after = { ...before, ...apply.after };
  assert.deepEqual(config.get('business_profile'), after);
  const again = run();
  assert.equal(again.changed, false);
  assert.deepEqual(again.before, again.after);
  assert.deepEqual(config.get('business_profile'), after);
});

test('可选知识槽位校验、去重、跨租户隔离和单篇读取失败', async () => {
  assert.equal(Object.hasOwn(target().knowledge(), 'slots'), false);
  const keys = ['company', 'pricing', 'cases', 'faq', 'scripts', 'custom1', 'custom2', 'custom3'];
  const slots = keys.map(key => ({ key, title: '文档 ' + key, token: 'test-' + key }));
  const config = { ...tokens, slots: [
    { key: 'faq', token: 'bad/url', title: '无效' }, { key: 'unknown', token: 'extra', title: '未允许' },
    ...slots, { key: 'company', token: 'duplicate', title: '重复' }] };
  assert.deepEqual(target(config).knowledge().slots, slots);
  assert.equal(target(config, 'other').knowledge(), null);
  const urls = [];
  const fetch = createFeishuReplyKnowledge(async args => {
    const url = args[args.indexOf('--doc') + 1];
    urls.push(url);
    if (url.endsWith('test-pricing')) throw new Error('替身拒绝读取');
    return { document: { content: url.endsWith('test-faq')
      ? '<p id="answer">开班流程登记需要核对负责人、校区以及每期的教室安排。</p>'
      : docs[url.slice(wiki.length)] || '<p id="other">这一页记录公司内部的联系时间以及办公地点。</p>' } };
  }, {}, undefined, Date.now, target(config));
  const result = await sidebarKnowledge(fetch, { messages: [incoming('开班流程登记怎么操作')] });
  assert.equal(result.knowledgeStatus, 'partial');
  assert.ok(result.knowledge.some(row => row.url === wiki + 'test-faq#answer'));
  assert.deepEqual(urls.sort(), [...Object.keys(docs), ...slots.map(slot => slot.token)].map(token => wiki + token).sort());
});

test('侧栏按最新客户消息、粘贴或问题定位报价，同句多产品及下架产品仍锁定', async () => {
  const earlier = incoming('招生获客坊多少钱'), recent = incoming('增长营多少钱');
  for (const input of [
    { messages: [earlier, recent, { direction: 'outgoing', text: '经营坊' }] },
    { messages: [earlier], pastedText: recent.text },
    { messages: [earlier], pastedText: '经营坊', question: recent.text },
    { messages: [earlier, incoming('增长营')], question: '价格呢' },
  ]) assert.match((await sidebarKnowledge(read, input)).knowledge[0].text, /14800 元/);
  for (const question of ['增长营和经营坊多少钱', '私董会多少钱', '私董会和增长营多少钱'])
    assert.deepEqual((await sidebarKnowledge(read, { messages: [earlier], question })).knowledge, []);
});

function pricedProfile(profile) {
  const rows=profile.products.map((p,i)=>'<tr id="row'+i+'"><td>'+p.name+'</td><td>'+(1100+i)+' 元</td></tr>');
  const content='<table><tr><th>产品</th><th>价格</th></tr>'+rows.join('')+'</table>';
  return createFeishuReplyKnowledge(async()=>({document:{content,revision_id:1}}),{},()=>profile);
}

test('旧四款目录未承接的旧称和缺失的正名都切断上文报价，普通追问仍能承接',async()=>{
  const profile=defaultBusinessProfile({feishu:{product:'p'}});
  const missing=profile.products.splice(4);
  const load=pricedProfile(profile);
  const prior=incoming('想了解增长营');
  for(const name of ['私董会','私董','入企','入企定制',...missing.map(p=>p.name),'经营实操课']){
    for(const [messages,question] of [[[prior],name+'多少钱'],[[prior,incoming(name)],'那它的价格呢']]){
      const direct=await load({messages:[...messages,incoming(question)]});
      assert.deepEqual(direct.candidates,[],name);
      const result=await sidebarKnowledge(load,{messages:[],question,coach:{turns:messages.map(m=>({question:m.text})),
        intent:{price:true,query:'增长营多少钱',products:['xq-zengzhang']}}});
      assert.deepEqual(result.knowledge,[],name);
      assert.deepEqual(result.products,[],name);
    }
    for(const input of [{question:name+'呢'},{question:'那它多少钱',pastedText:name}]){
      const result=await sidebarKnowledge(load,{...input,messages:[],coach:{turns:[{question:'增长营多少钱'}]}});
      assert.deepEqual(result.knowledge,[],name);
    }
  }
  const linked=await load({messages:[prior,incoming('多少钱')]});
  assert.equal(linked.candidates[0].productId,'xq-zengzhang');
  const fresh=await sidebarKnowledge(load,{messages:[incoming('入企')],question:'招生坊多少钱',coach:{}});
  assert.equal(fresh.knowledge[0].productId,'zs-huoke');
});

test('七款和有明确别名的自定义目录仍按当前归属报价，两条检索链不误拦',async()=>{
  const profile=defaultBusinessProfile({feishu:{product:'p'}});
  for(const custom of [false,true]){
    if (custom) profile.products[5].productId='custom-academy';
    const load=pricedProfile(profile);
    for (const [name,i] of [['私董会',5],['私董',5],['鑫世界学府',5],['入企',6],['入企定制',6],['AI 入企·联合校',6],['天工少年',4]]){
      const messages=[incoming('先了解增长营'),incoming(name+'多少钱')];
      const direct=await load({messages});
      assert.deepEqual(direct.candidates.map(c=>c.productId),[profile.products[i].productId],name);
      const coach=await sidebarKnowledge(load,{messages:[messages[0]],question:messages[1].text,coach:{}});
      assert.deepEqual(coach.knowledge.map(c=>c.productId),[profile.products[i].productId],name);
      const next=await sidebarKnowledge(load,{messages:[],question:'那它多少钱',pastedText:name,coach:{turns:[{question:'增长营'}]}});
      assert.deepEqual(next.knowledge.map(c=>c.productId),[profile.products[i].productId],name);
    }
  }
});

test('旧目录错把未配置的正名写入另一款别名时，不能据此给该正名报价',async()=>{
  const profile=defaultBusinessProfile({feishu:{product:'p'}});
  profile.products=profile.products.slice(0,4);
  profile.products[2].aliases.push('天工少年');
  const load=pricedProfile(profile);
  const question='天工少年多少钱';
  assert.deepEqual((await load({messages:[incoming('增长营'),incoming(question)]})).candidates,[]);
  assert.deepEqual((await sidebarKnowledge(load,{messages:[],question,coach:{turns:[{question:'增长营'}]}})).knowledge,[]);
});
