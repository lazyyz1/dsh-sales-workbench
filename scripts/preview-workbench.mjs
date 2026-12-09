import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createPreviewData, previewTime } from './preview-workbench-data.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const designDir = resolve(root, 'docs/design/sales-workbench');
const outputDir = resolve(root, 'docs/design/screenshots');
const designs = Object.fromEntries(await Promise.all((await readdir(designDir))
  .filter(file => file.endsWith('.dc.html'))
  .map(async file => [file.replace('.dc.html', ''), await readFile(resolve(designDir, file), 'utf8')])));
const assets = {
  'workbench.js': 'sales-inbox/client.js',
  'sales-team-renderer.js': 'sales-inbox/wwwroot/sales-team-renderer.js',
  'workspace.js': 'sales-inbox/workspace.js',
  'workspace.css': 'sales-inbox/workspace.css',
};
const data = createPreviewData();
const portraitPreview = 'PortraitAcceptance';
const purchasePreview = 'PurchaseAcceptance';
let portraitFixture;
let purchaseFixture;
async function loadPortraitFixture() {
  if (portraitFixture) return portraitFixture;
  portraitFixture = (async () => {
    const { createPortraitAcceptance, historicalChats, sampleChat } = await import('../tests/fixtures/portrait-acceptance.mjs');
    const fixture = createPortraitAcceptance(await mkdtemp(join(tmpdir(), 'sales-portrait-preview-')));
    const receipt = await fixture.ingest(historicalChats());
    if (!receipt.ok) throw new Error('未能导入画像验收场景');
    return { fixture, sampleChat };
  })();
  return portraitFixture;
}
async function loadPurchaseFixture() {
  if (purchaseFixture) return purchaseFixture;
  purchaseFixture = (async () => {
    const { createPortraitAcceptance, historicalChats } = await import('../tests/fixtures/portrait-acceptance.mjs');
    const { initialPurchaseMessages, completePurchaseMessages, defaultPurchaseResponse, samplePurchaseChats, revisedQuote, stopped } =
      await import('../tests/fixtures/purchase-acceptance.mjs');
    const fixture = createPortraitAcceptance(await mkdtemp(join(tmpdir(), 'sales-purchase-preview-')),
      { purchaseItems: defaultPurchaseResponse });
    const receipt = await fixture.ingest([...historicalChats().slice(0, 128), ...samplePurchaseChats(initialPurchaseMessages, 128)]);
    if (!receipt.ok) throw new Error('未能导入购买事项验收场景');
    return { fixture, stages: { complete: samplePurchaseChats(completePurchaseMessages, 131),
      revise: samplePurchaseChats(revisedQuote, 138), stop: samplePurchaseChats(stopped, 139) } };
  })();
  return purchaseFixture;
}
const designOnly = new Set(['Sidebar', 'FeishuCards', 'BossBoard']);
const extra = new Set(['WorkspaceDetail', 'SalesSettings', 'AdminFirst', 'Dark', 'Mobile']);
const views = new Set([...Object.keys(designs), ...extra, ...(process.argv.includes('--portrait-acceptance') ? [portraitPreview] : []),
  ...(process.argv.includes('--purchase-acceptance') ? [purchasePreview] : [])]);
const managerViews = new Set(['Team', 'Setup', 'Claims', 'AdminFirst', 'WorkspaceReview', 'BossBoard']);
const appSrc = name => '/preview/app?scenario=' + name + (['Detail', 'Workspace', 'WorkspaceReply', 'WorkspaceReview',
  'WorkspaceDetail', 'Dark', 'Mobile'].includes(name) ? '&customer=teacher' : '') +
  ([portraitPreview, purchasePreview].includes(name) ? '&customer=portrait-customer' : '') +
  (name === 'AdminFirst' ? '' : ['Team'].includes(name) ? '#sales-daily' : '');
const html = (title, body, script) => `<!doctype html><html lang="zh-CN"><meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
  <style>body{margin:0}iframe{display:block;border:0;width:100%;height:100dvh} [hidden]{display:none!important}</style>
  ${body}<script type="module" src="${script}"></script></html>`;

function renderDesign(name) {
  const source = designs[name];
  const markup = source.match(/<x-dc>([\s\S]*?)<\/x-dc>/)?.[1];
  const script = source.match(/<script type="text\/x-dc"[^>]*>([\s\S]*?)<\/script>/)?.[1];
  if (!markup || !script) throw new Error('无法读取设计稿 ' + name);
  return `class DCLogic { constructor(props) { this.props = props; } }
    ${script}
    export const template = ${JSON.stringify(markup)};
    export const values = props => new Component(props).renderVals();`;
}

// The handoff contains the design components, without the editor's support.js.
// Render its three declarative tags and interpolate its original inline styles.
const designRuntime = `
const modules = new Map();
const load = name => {
  if (!modules.has(name)) modules.set(name, import('/preview/design-module/' + name + '.js'));
  return modules.get(name);
};
const value = (path, scope) => path.split('.').reduce((data, key) => data?.[key], scope);
const expand = (text, scope) => text.replace(/\\{\\{\\s*([\\w$.]+)\\s*\\}\\}/g, (_, path) => value(path, scope) ?? '');
export async function draw(name, props = {}) {
  const definition = await load(name);
  const template = document.createElement('template');
  template.innerHTML = definition.template;
  return walk(template.content.childNodes, definition.values(props));
}
async function walk(nodes, scope) {
  const result = document.createDocumentFragment();
  for (const node of nodes) {
    if (node.nodeType === 3) { result.append(document.createTextNode(expand(node.textContent, scope))); continue; }
    if (node.nodeType !== 1) continue;
    if (node.localName === 'sc-for') {
      const path = node.getAttribute('list').slice(2, -2).trim();
      const alias = node.getAttribute('as');
      for (const item of value(path, scope) || []) result.append(await walk(node.childNodes, {...scope, [alias]: item}));
    } else if (node.localName === 'sc-if') {
      const path = node.getAttribute('value').slice(2, -2).trim();
      if (value(path, scope)) result.append(await walk(node.childNodes, scope));
    } else if (node.localName === 'dc-import') {
      const props = Object.fromEntries([...node.attributes].filter(attr => !['name', 'hint-size'].includes(attr.name))
        .map(attr => [attr.name.replace(/-([a-z])/g, (_, char) => char.toUpperCase()), expand(attr.value, scope)]));
      result.append(await draw(node.getAttribute('name'), props));
    } else if (node.localName === 'helmet') {
      document.head.append(await walk(node.childNodes, scope));
    } else {
      const copy = node.cloneNode(false);
      for (const attr of [...copy.attributes]) attr.value = expand(attr.value, scope);
      copy.append(await walk(node.childNodes, scope));
      result.append(copy);
    }
  }
  return result;
}
`;
const referencePage = name => html(name + ' 设计稿', '<main id="reference"></main>', '/preview/reference.js?name=' + name);
const previewPage = name => html(name + ' 工作台预览',
  '<div id="frame" style="display:flex;height:100dvh"><aside id="host" style="flex:none"></aside>' +
  '<div style="flex:1;min-width:0"><iframe title="销售工作台" src="' + appSrc(name) + '"></iframe></div></div>' +
  '<style>@media(max-width:900px){#host{display:none}}</style>',
  '/preview/host.js?name=' + name);
const darkTokens = `color-scheme:dark;
  --dsw-alias-bg-base:#17191e;--dsw-alias-bg-secondary:#24262b;--dsw-alias-label-primary:#eff0f1;
  --dsw-alias-label-secondary:#c6c9cf;--dsw-alias-label-tertiary:#a6acb5;--dsw-alias-state-business-primary:#90b4ff;
  --dsw-alias-interactive-bg-hover:#ffffff15;background:#17191e`;
const framePage = name => html(name + ' 工作台',
  '<body' + (name === 'Dark' ? ' style="' + darkTokens + '"' : '') + '><div id="app"></div></body>', '/preview/app.js');

const appScript = `
import { mountSalesWorkbench } from '/sales/team-static/sales-team-renderer.js';
const fixedTime = Date.parse(${JSON.stringify(previewTime)});
const RealDate = Date;
globalThis.Date = class extends RealDate {
  constructor(...args) { super(...(args.length ? args : [fixedTime])); }
  static now() { return fixedTime; }
};
const scenario = new URL(location.href).searchParams.get('scenario');
const source = await fetch('/sales/team-api/customers');
if (!source.ok) throw new Error('无法读取预览数据');
await mountSalesWorkbench(document.querySelector('#app'), await source.json(), {
  onLogout() { document.querySelector('#app').textContent = '示例账号已退出'; },
  onSessionExpired() { document.body.dataset.previewError = 'session expired'; },
});
function waitFor(selector) {
  return new Promise((resolve, reject) => {
    const check = () => { const node = document.querySelector(selector); if (node) { observer.disconnect(); clearTimeout(timer); resolve(node); } };
    const observer = new MutationObserver(check);
    observer.observe(document.body, {childList:true,subtree:true,attributes:true});
    const timer = setTimeout(() => { observer.disconnect(); reject(new Error('找不到预览元素 ' + selector)); }, 7000);
    check();
  });
}
try {
  if (['PortraitAcceptance', 'PurchaseAcceptance'].includes(scenario)) {
    await waitFor('.conversation-head');
    document.body.dataset.previewReady = scenario;
  }
  if (['FirstResponse', 'Claims', 'Daily', 'Setup', 'SalesSettings'].includes(scenario)) {
    const label = { FirstResponse:'首响', Claims:'待认领', Daily:'日报', Setup:'设置', SalesSettings:'设置' }[scenario];
    await waitFor('.sales-tabs');
    [...document.querySelectorAll('.sales-tab')].find(button => button.textContent.startsWith(label)).click();
  }
  const selectors = { Main:'.sales-item', FirstResponse:'.sales-first-row', Claims:'.sales-claim-candidate',
    Daily:'.sales-conversation-card', Team:'.sales-team-table', Setup:'#setup-corpId', SalesSettings:'[aria-label="我的采集"] article',
    AdminFirst:'#setup-corpId', Onboarding:'[data-step-state="current"]', Workspace:'.portrait-facts', Dark:'.portrait-facts', Mobile:'.portrait-facts' };
  if (scenario === 'Detail') {
    (await waitFor('.conversation-head [data-command="detail"]')).click();
    await waitFor('.sales-detail-split');
    await waitFor('[aria-label="客户档案"] .sales-master-facts');
  } else if (scenario === 'WorkspaceReply') {
    (await waitFor('[data-message="message-9"]')).click();
    await waitFor('.draft-area');
  } else if (scenario === 'WorkspaceReview' || scenario === 'WorkspaceDetail') {
    (await waitFor(scenario === 'WorkspaceReview' ? '[data-tab="review"]' : '[data-tab="detail"]')).click();
    await waitFor(scenario === 'WorkspaceReview' ? '.case-library-heading' : '.assistant-settings');
  } else if (selectors[scenario]) await waitFor(selectors[scenario]);
  document.body.dataset.previewReady = scenario;
} catch (error) { document.body.dataset.previewError = error.message; throw error; }
`;

function send(res, type, value, status = 200) {
  res.writeHead(status, { 'content-type': type + '; charset=utf-8', 'cache-control': 'no-store',
    'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'",
    'x-content-type-options': 'nosniff' });
  res.end(value);
}
const text = (res, value, status) => send(res, 'text/plain', value, status);
const js = (res, value) => send(res, 'text/javascript', value);
const page = (res, value) => send(res, 'text/html', value);
const json = (res, value, status) => send(res, 'application/json', JSON.stringify(value), status);

export const previewServer = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const path = url.pathname;
  try {
    if (path === '/') return page(res, html('工作台预览',
      '<h1>工作台预览</h1><ul>' + [...views].map(name => '<li><a href="/preview/' + name + '">' + name +
        '</a>' + (designs[name] ? ' · <a href="/reference/' + name + '">设计稿</a>' : '') + '</li>').join('') + '</ul>',
      '/preview/empty.js'));
    if (path === '/preview/empty.js') return js(res, '');
    if (path === '/preview/design-runtime.js') return js(res, designRuntime);
    if (path === '/preview/app.js') return js(res, appScript);
    if (path === '/preview/host.js' || path === '/preview/reference.js') {
      const name = url.searchParams.get('name');
      if (!views.has(name)) return text(res, '未知页面', 404);
      const host = path.includes('host');
      const props = managerViews.has(name) ? { userName: '李俊恒', userRole: '管理员' }
        : name === 'Onboarding' ? { userName: '孙晓', userRole: '销售' } : {};
      return js(res, `import {draw} from '/preview/design-runtime.js';
        document.querySelector(${JSON.stringify(host ? '#host' : '#reference')}).append(
          await draw(${JSON.stringify(host ? 'Sidebar' : name)}, ${JSON.stringify(host ? props : {})}));
        document.body.dataset.previewReady = ${JSON.stringify(name)};`);
    }
    const name = path.split('/').at(-1);
    if (path.startsWith('/reference/') && Object.hasOwn(designs, name)) return page(res, referencePage(name));
    if (path === '/preview/app') {
      const scenario = url.searchParams.get('scenario');
      return views.has(scenario) ? page(res, framePage(scenario)) : text(res, '未知预览场景', 404);
    }
    if (path.startsWith('/preview/') && views.has(name)) return page(res, designOnly.has(name) ? referencePage(name) : previewPage(name));
    if (path.startsWith('/preview/design-module/') && Object.hasOwn(designs, name.replace(/\.js$/, ''))) {
      return js(res, renderDesign(name.replace(/\.js$/, '')));
    }
    if (path.startsWith('/sales/team-static/') && Object.hasOwn(assets, name)) {
      return send(res, name.endsWith('.css') ? 'text/css' : 'text/javascript', await readFile(resolve(root, assets[name])));
    }
    if (path.startsWith('/sales/team-api/')) {
      const referrer = new URL(req.headers.referer || '/', 'http://127.0.0.1');
      const scenario = referrer.searchParams.get('scenario') || 'Main';
      if (!views.has(scenario)) return json(res, { error: '未知预览场景' }, 404);
      let body;
      if (req.method === 'POST') {
        let raw = '';
        for await (const chunk of req) { raw += chunk; if (raw.length > 64000) return json(res, { error: '请求过大' }, 413); }
        body = JSON.parse(raw);
      }
      if ([portraitPreview, purchasePreview].includes(scenario)) {
        const { fixture } = await (scenario === portraitPreview ? loadPortraitFixture() : loadPurchaseFixture());
        if (name === 'customers') {
          const rows = fixture.readMessages(fixture.lead);
          const defaults = data('Main', name, url.searchParams);
          return json(res, { ...defaults, person: { ...defaults.person, ...fixture.lead.owner },
            leads: [{ ...fixture.lead, capabilities: { edit: true }, chatFacts: { count: rows.length, version: String(rows.length),
              recent: rows.slice(-24), lastAt: rows.at(-1)?.at, incomingCount: rows.length, outgoingCount: 0 } }],
            firstResponseToday: [], pendingClaims: 0 });
        }
        if (name === 'daily' && body?.action?.includes('upload')) return json(res, { error: '独立预览只读，不上传飞书。' }, 409);
        if (name === 'chat' || name === 'daily' && (body?.action?.startsWith('dossier-') || body?.action?.startsWith('purchase-') ||
          ['customer-dossier', 'customer-fill-preview', 'customer-master', 'purchase-repair-preview'].includes(url.searchParams.get('view')))) {
          const response = name === 'chat' ? await fixture.chat(body) : await fixture.daily(body, url.search);
          return send(res, 'application/json', await response.text(), response.status);
        }
      }
      if (name === 'pc-mobile-session') return json(res, { token: 'dsh_m_' + 'p'.repeat(43), expiresAt: Date.now() + 7200000, sessionKind: 'sales_wecom' });
      if (name === 'collector' && url.searchParams.has('download')) {
        data(scenario, name, url.searchParams, body);
        res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'content-disposition': 'attachment; filename=preview-collector.txt' });
        return res.end('本文件只验证下载入口，未包含采集助手。');
      }
      const result = data(scenario, name, url.searchParams, body);
      return typeof result === 'undefined' ? json(res, { error: '该接口没有预览数据' }, 404) : json(res, result);
    }
    // 电脑端 AI 军师、朋友圈文案的示例回答（只验证页面，不调模型）。
    if (path.startsWith('/sales/m-api/')) {
      for await (const chunk of req) void chunk;
      const knowledge = [{ ref: 'K1', title: '价格异议话术', url: 'https://example.com/k1' }];
      if (path === '/sales/m-api/moments/draft') return json(res, { knowledgeStatus: 'matched', knowledge, drafts: [
        { style: '自然', text: '这周又帮一位客户把方案落地了。\n从第一次聊到交付，用了不到十天。', refs: ['K1'] },
        { style: '简洁', text: '新品到了，想了解的私信我。', refs: [] }] });
      if (/\/screenshots(?:\/confirm)?$/.test(path)) return json(res, { status: 'confirmed', batchId: 'B1', insertedCount: 6, dedupedCount: 0 });
      if (path === '/sales/m-api/sidebar/coach') {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' });
        const events = [['meta', { knowledgeStatus: 'matched', knowledge }], ['section', { name: 'diagnosis' }],
          ['delta', { text: '客户在比价，担心预算超出。' }], ['section', { name: 'approach' }],
          ['delta', { text: '先确认预算范围，再给出分期方案。' }],
          ['drafts', { items: [{ id: 'd1', text: '理解您的顾虑，我们可以按您的预算先做基础版。', refs: ['K1'] }] }], ['done', {}]];
        for (const [event, data] of events) {
          res.write('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n');
          await new Promise(done => setTimeout(done, 250));
        }
        return res.end();
      }
      const card = (id, name, bucket, reason, extra = {}) => ({ id, name, ownerId: 'sales', stage: 'contacting', terminalType: null,
        terminalReason: '', wakeAt: null, nextFollowAt: '2026-12-10', nextStep: '发报价单', grade: { grade: 'A', decayed: false },
        tags: [{ kind: 'need', value: '企业培训' }], contactRestricted: false, aiPendingSuggestion: null,
        actionBucket: { bucket, reason, dueDate: '2026-12-10', evidenceCoverage: 'covered' }, ...extra });
      const cards = [card('WECOM-0123456789abcdef01234567', '李老师', 'P0_URGENT', 'awaiting_reply', {
        aiPendingSuggestion: { type: 'sleeping', reason: '客户说过年后再说', quote: '年后再联系吧', wakeAt: '2027-02-20', signature: 'sig' } }),
      card('lead-2', '王女士', 'P0_URGENT', 'never_contacted', { grade: { grade: 'pending' }, nextStep: '' }),
      card('lead-3', '刘先生', 'P1_DUE', 'follow_due', { stage: 'won', terminalType: 'won' })];
      const alert = (id, level, category, quote, status = 'open') => ({ id, level, category, reason: '', quoteRedacted: quote, customerId: 'WECOM-0123456789abcdef01234567',
        ownerId: 'sales', status, version: 1, evidenceVersion: 1, createdAt: '2026-12-08T06:00:00Z',
        ...(status !== 'open' && { resolvedAction: 'confirm', resolvedBy: '老板', resolvedAt: '2026-12-08T08:00:00Z', resolvedNote: '已提醒' }) });
      if (path === '/sales/m-api/redline/alerts') {
        const status = url.searchParams.get('status') || 'open';
        return json(res, status === 'open' ? [alert('R2', 'P1', 'illegal_promise', '保证三个月一定拿证'), alert('R1', 'P0', 'private_payment', '直接转我微信就行')]
          : status === 'confirmed' ? [alert('R0', 'P0', 'private_contact', '加我私人号聊', 'confirmed')] : []);
      }
      if (/^\/sales\/m-api\/redline\/alerts\/[^/]+\/resolve$/.test(path)) return json(res, { ok: true });
      const packet = (version, promises, hits) => ({ id: 'P' + version, customerId: 'lead-3', version, createdBy: 'sales', createdByName: '周佳玥',
        createdAt: '2026-12-08T09:00:00Z', body: { customerVersion: 3, customerName: '刘先生', owner: { id: 'sales', name: '周佳玥' },
          deals: [{ id: 'D1', product: '年度企业培训', amount: 12000 }], dealMissing: false, tags: [{ kind: 'need', value: '企业培训' }],
          grade: { grade: 'A', decayed: false }, promises, notes: '客户希望 1 月开课', timeline: [], redlineHits: hits } });

      if (path === '/sales/m-api/customers') return json(res, { asOf: new Date().toISOString(),
        counts: { P0_URGENT: 2, P1_OVERDUE: 0, P1_DUE: 1, P2_WAITING: 0, P3_CLOSED: 0 },
        items: cards.filter(item => item.actionBucket.bucket === (url.searchParams.get('bucket') || 'P0_URGENT')), nextCursor: null });
      const detail = /^\/sales\/m-api\/customers\/([^/]+)(\/.*)?$/.exec(path);
      if (detail) {
        const found = cards.find(item => item.id === decodeURIComponent(detail[1])) || card(decodeURIComponent(detail[1]), '客户', 'P2_WAITING', 'waiting');
        if (detail[2] === '/evidence') return json(res, { coverage: 'covered', nextCursor: url.searchParams.get('cursor') ? null : 'older', messages:
          url.searchParams.get('cursor') ? [{ id: 'm0', direction: 'outgoing', content: '您好，我是周佳玥', occurredAt: '2026-12-01T02:00:00Z', source: 'wecom_archive' }]
            : [{ id: 'm3', direction: 'incoming', content: '年后再联系吧', occurredAt: '2026-12-08T03:10:00Z', source: 'wecom_archive' },
              { id: 'm2', direction: 'outgoing', msgType: 'file', occurredAt: '2026-12-08T03:05:00Z', source: 'wecom_archive' },
              { id: 'm1', direction: 'incoming', content: '课程报价发我看看', occurredAt: '2026-12-08T03:00:00Z', source: 'screenshot_vlm' }] });
        if (detail[2] === '/handoffs') return req.method === 'POST'
          ? json(res, packet(2, ['一月开课，包教包会', '保证全员通过考试'], [{ index: 1, rule: 'illegal_promise', level: 'block' }]), 201)
          : json(res, { items: found.terminalType === 'won' ? [packet(1, ['一月开课'], [])] : [] });
        if (detail[2] === '/deals') return json(res, { deal: { id: 'D1' }, version: 4, customer: { ...found, stage: 'won', terminalType: 'won' } });
        if (detail[2]) return json(res, { version: 4, customer: { ...found, aiPendingSuggestion: null } });
        return json(res, { version: 3, evidenceCoverage: 'covered', customer: { ...found, source: '企微客户联系', enteredAt: '2026-11-20T02:00:00Z',
          events: [{ type: 'follow', at: '2026-12-08T03:00:00Z', text: '电话沟通了需求', actor: '周佳玥' }] } });
      }
      return json(res, { error: '该接口没有预览数据' }, 404);
    }
    if (views.has(purchasePreview) && path === '/preview/purchase-acceptance-state') {
      const { fixture, stages } = await loadPurchaseFixture();
      if (req.method === 'POST') {
        const stage = url.searchParams.get('stage');
        if (!Object.hasOwn(stages, stage)) return json(res, { error: '未知验收步骤' }, 400);
        if (!(await fixture.ingest(stages[stage])).ok) return json(res, { error: '未能追加验收记录' }, 400);
      }
      const rating = fixture.analysis.rating(fixture.lead);
      const dossier = fixture.dossiers.view(fixture.lead);
      return json(res, { id: fixture.lead.id, count: dossier.history.total, organized: dossier.history.done,
        facts: dossier.evidence.length, calls: fixture.calls.length, writes: fixture.writes, grade: rating.active?.candidate.grade,
        ratingStatus: rating.status, review: rating.active?.review, contact: rating.active?.restriction.status });
    }
    if (views.has(portraitPreview) && path === '/preview/portrait-acceptance-state') {
      const { fixture, sampleChat } = await loadPortraitFixture();
      if (req.method === 'POST') {
        const response = await fixture.ingest([sampleChat(131, '预算撤回，暂时不采购了。')]);
        if (!response.ok) return json(res, { error: '未能追加验收记录' }, 400);
      }
      const dossier = fixture.dossiers.view(fixture.lead);
      return json(res, { id: fixture.lead.id, count: dossier.history.total, organized: dossier.history.done,
        facts: dossier.evidence.length, calls: fixture.calls.length, writes: fixture.writes });
    }
    if (['/preview/knowledge', '/preview/daily-receipt', '/preview/customer-receipt'].includes(path)) return text(res, '本地示例资料');
    text(res, '页面不存在', 404);
  } catch (error) {
    console.error(req.method, path, error.message);
    json(res, { error: '本地示例无法处理此请求' }, 500);
  }
});

const requestedPort = Number(process.env.PREVIEW_WORKBENCH_PORT ?? 0);
if (!Number.isInteger(requestedPort) || requestedPort === 3083 || requestedPort < 0 || requestedPort > 65535) {
  throw new Error('请为预览选择独立的本机端口');
}
await new Promise((accept, reject) => {
  previewServer.once('error', reject);
  previewServer.listen(requestedPort, '127.0.0.1', accept);
});
const origin = 'http://127.0.0.1:' + previewServer.address().port;
console.log('工作台预览 ' + origin);
if (['--screenshots', '--verify', '--verify-m2'].some(flag => process.argv.includes(flag))) {
  try {
    await mkdir(outputDir, { recursive: true });
    const { captureWorkbench } = await import('./preview-workbench-browser.mjs');
    await captureWorkbench({ origin, outputDir, views: [...views], designs: Object.keys(designs), designOnly,
      screenshots: process.argv.includes('--screenshots'), verify: process.argv.includes('--verify'),
      verifyM2: process.argv.includes('--verify-m2') });
  } finally { previewServer.close(); }
}
