import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { buildClient } from '../scripts/build-client.mjs';
import { createEvidenceStore } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { setupSpeakerStore } from '../sales-inbox/modules/merge/speaker-store.mjs';
import { weComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';

function loadClient(exportsList) {
  let factory;
  const source = buildClient().replace('    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, ' + exportsList.join(', ') + ' };');
  runInNewContext(source, {
    URL, URLSearchParams, AbortController, AbortSignal, Headers, TextDecoder, setTimeout, clearTimeout, Event, Intl,
    window: { dispatchEvent() {}, location: new URL('http://localhost/'),
      [Symbol.for('dsh-sales-inbox.team-view')]: value => { factory = value; } },
  });
  const react = {
    Fragment: 'fragment',
    useState: v => [typeof v === 'function' ? v() : v, () => {}],
    useEffect() {},
    useRef: v => ({ current: v }),
    createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat() }),
  };
  return factory(() => react, { team: true });
}
const flat = node => !node || typeof node !== 'object' ? [] : [node, ...(node.children ?? []).flatMap(flat)];
const words = node => typeof node === 'string' ? node : (node?.children ?? []).map(words).join('');

test('客户上传态分组：四类有效上传材料归已上传，手写速记/未接通/待核截图/已撤销归未上传，跨分页计数一致', async t => {
  const f = fixture(t);
  const db = f.storage.open();
  const evidence = createEvidenceStore(db, { now: f.now });
  setupSpeakerStore(db);
  db.exec(`CREATE TABLE IF NOT EXISTS phone_recordings (
    recording_id TEXT PRIMARY KEY, customer_id TEXT NOT NULL, tenant TEXT NOT NULL,
    content_hash TEXT NOT NULL, occurred_at TEXT NOT NULL, body TEXT NOT NULL
  )`);

  const idFor = key => weComCustomerId(f.corp, key);
  const add = (key, who = f.seller, enteredAt = '2026-12-10T01:00:00Z', extra = {}) => {
    const id = idFor(key);
    return { id, row: f.customer(id, who, { stage: '待首联', enteredAt, wecom: { corpId: f.corp, memberId: who === f.seller ? 'seller' : 'peer', externalId: key }, ...extra }) };
  };

  // 4 位已上传客户（分别对应：已确认截图、通话录音、MD 转录、粘贴聊天）
  const shotCust = add('shot', f.seller, '2026-12-10T01:01:00Z');
  const audioCust = add('audio', f.seller, '2026-12-10T01:02:00Z');
  const mdCust = add('md', f.seller, '2026-12-10T01:03:00Z');
  const pasteCust = add('paste', f.seller, '2026-12-10T01:04:00Z');

  // 4 位未上传客户（空白、仅手写速记、仅未接通、已撤销截图与已撤销录音）
  const blankCust = add('blank', f.seller, '2026-12-10T01:05:00Z');
  const noteCust = add('note', f.seller, '2026-12-10T01:06:00Z');
  const attemptCust = add('attempt', f.seller, '2026-12-10T01:07:00Z');
  const revokedCust = add('revoked', f.seller, '2026-12-10T01:08:00Z');

  // 1 位同事客户（已上传粘贴，用于验证 scope=mine 与 scope=all）
  const peer = f.employee('peer', 'sales_rep');
  const peerCust = add('peer_paste', peer, '2026-12-10T01:09:00Z');

  // 1. 已确认截图
  evidence.appendMessages([{
    id: 'ev-shot-1', tenantKey: 'tenant', corpId: f.corp, customerId: shotCust.id,
    source: 'screenshot_vlm', direction: 'incoming', content: '想咨询寒假体验课', occurredAt: f.now(), timeEstimated: false,
  }]);
  // 2. 通话录音（未撤销）
  db.prepare('INSERT INTO phone_recordings VALUES (?,?,?,?,?,?)').run(
    'rec-1', audioCust.id, 'tenant', 'hash-rec-1', '2026-12-10T02:00:00Z',
    JSON.stringify({ id: 'rec-1', customerId: audioCust.id, state: 'ready' })
  );
  // 3. MD 转录（transcript_materials + speaker_reviews）
  db.prepare('INSERT INTO transcript_materials VALUES (?,?,?,?,?,?,?,?,?)').run(
    'tenant', f.corp, mdCust.id, 'md-1', 'hash-md-1', '客户：了解课程', '2026-12-10T02:00:00Z', '2026-12-10T02:01:00Z', 'P-seller'
  );
  db.prepare('INSERT INTO speaker_reviews VALUES (?,?,?,?,?,?,?,?)').run(
    'tenant', f.corp, mdCust.id, 'md-1', 1, 'P-seller', '2026-12-10T02:02:00Z', JSON.stringify({ lines: [] })
  );
  // 4. 粘贴聊天（本人与同事各一位）
  await f.http('customers/' + pasteCust.id + '/quick-note', {
    body: { version: pasteCust.row.version, source: 'paste', text: '客户发来微信消息：下周约试听' },
  });
  await f.http('customers/' + peerCust.id + '/quick-note', {
    who: peer,
    body: { version: peerCust.row.version, source: 'paste', text: '同事客户粘贴聊天' },
  });

  // 未上传排除项：手写速记、未接通、已撤销截图 + 已撤销录音 + 仅待确认截图批次
  await f.http('customers/' + noteCust.id + '/quick-note', {
    body: { version: noteCust.row.version, source: 'note', text: '手写跟进备注' },
  });
  await f.http('customers/' + attemptCust.id + '/quick-note', {
    body: { version: attemptCust.row.version, source: 'note', action: 'attempt', text: '' },
  });
  evidence.appendMessages([{
    id: 'ev-rev-1', tenantKey: 'tenant', corpId: f.corp, customerId: revokedCust.id,
    source: 'screenshot_vlm', direction: 'incoming', content: '已撤销的截图', occurredAt: f.now(), timeEstimated: false,
  }]);
  db.prepare("UPDATE evidence_messages SET revoked_at='2026-12-10T03:00:00Z' WHERE id='ev-rev-1'").run();
  db.prepare('INSERT INTO phone_recordings VALUES (?,?,?,?,?,?)').run(
    'rec-rev-1', revokedCust.id, 'tenant', 'hash-rec-rev', '2026-12-10T02:00:00Z',
    JSON.stringify({ id: 'rec-rev-1', customerId: revokedCust.id, state: 'ready', revokedAt: '2026-12-10T03:00:00Z' })
  );
  db.prepare(`INSERT INTO pending_screenshot_batches
    (batch_id, person_id, binding_id, tenant_key, corp_id, customer_id, partner_title, customer_name, mismatch_reason, payload_json, media_refs_json, created_at, expires_at, confirmed_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    'pend-1', f.seller.id || 'P-seller', 'bind-1', 'tenant', f.corp, blankCust.id, '客户', '客户', 'none', '{}', '[]', f.now(), f.now() + 600000, null
  );

  // 验证本人全部视图 uploadCounts（4 + 4 = 8）
  const allMine = await f.http('customers?scope=mine&planBucket=all&sort=newest');
  assert.deepEqual(allMine.uploadCounts, { all: 8, uploaded: 4, unuploaded: 4 });
  assert.equal(allMine.uploadCounts.uploaded + allMine.uploadCounts.unuploaded, allMine.uploadCounts.all);

  // 验证已上传筛选 + 跨页翻页（limit=2）
  const upPage1 = await f.http('customers?scope=mine&planBucket=all&uploadState=uploaded&sort=newest&limit=2');
  assert.deepEqual(upPage1.uploadCounts, { all: 8, uploaded: 4, unuploaded: 4 });
  assert.equal(upPage1.items.length, 2);
  assert.ok(upPage1.items.every(c => c.uploadState === 'uploaded' && c.hasUploadedMaterial === true));
  const upPage2 = await f.http('customers?scope=mine&planBucket=all&uploadState=uploaded&sort=newest&limit=2&cursor=' + upPage1.nextCursor);
  assert.equal(upPage2.items.length, 2);
  assert.equal(upPage2.nextCursor, null);
  assert.deepEqual(new Set([...upPage1.items, ...upPage2.items].map(c => c.id)),
    new Set([shotCust.id, audioCust.id, mdCust.id, pasteCust.id]));

  // 游标强绑定 uploadState：拿已上传游标查未上传必须报 CURSOR_INVALID
  const badCursorRes = await f.http('customers?scope=mine&planBucket=all&uploadState=unuploaded&sort=newest&limit=2&cursor=' + upPage1.nextCursor, { status: 400 });
  assert.equal(badCursorRes.code, 'CURSOR_INVALID');

  // 验证未上传筛选
  const unup = await f.http('customers?scope=mine&planBucket=all&uploadState=unuploaded&sort=newest');
  assert.deepEqual(new Set(unup.items.map(c => c.id)),
    new Set([blankCust.id, noteCust.id, attemptCust.id, revokedCust.id]));
  assert.ok(unup.items.every(c => c.uploadState === 'unuploaded' && c.hasUploadedMaterial === false));

  // 验证 scope=all 包含同事的已上传客户（5 已上传 + 4 未上传 = 9）
  const allCompany = await f.http('customers?scope=all&planBucket=all&uploadState=uploaded');
  assert.deepEqual(allCompany.uploadCounts, { all: 9, uploaded: 5, unuploaded: 4 });
  assert.equal(allCompany.items.length, 5);

  // 验证不传 planBucket 时同样支持 uploadState 与 uploadCounts
  const plainUp = await f.http('customers?scope=mine&uploadState=uploaded');
  assert.deepEqual(plainUp.uploadCounts, { all: 8, uploaded: 4, unuploaded: 4 });
  assert.equal(plainUp.items.length, 4);

  // 验证 sort=unuploaded（未上传在前且组内按最新添加倒序）与 sort=grade（按 S→A→B→C→待分级）
  const unupFirst = await f.http('customers?scope=mine&planBucket=all&sort=unuploaded');
  assert.deepEqual(unupFirst.items.slice(0, 4).map(c => c.uploadState), ['unuploaded', 'unuploaded', 'unuploaded', 'unuploaded']);
  assert.deepEqual(unupFirst.items.slice(4).map(c => c.uploadState), ['uploaded', 'uploaded', 'uploaded', 'uploaded']);
  assert.equal(unupFirst.items[0].id, revokedCust.id);
  f.storage.updateCustomer(shotCust.id, l => ({ ...l, crmV2: { ...l.crmV2, sabcGrade: 'A', gradeSource: 'manual' } }));
  f.storage.updateCustomer(blankCust.id, l => ({ ...l, crmV2: { ...l.crmV2, sabcGrade: 'S', gradeSource: 'manual' } }));
  const byGrade = await f.http('customers?scope=mine&planBucket=all&sort=grade');
  assert.equal(byGrade.items[0].id, blankCust.id);
  assert.equal(byGrade.items[1].id, shotCust.id);

  // 非法 uploadState 返回 400 INVALID_ARGUMENT
  const badState = await f.http('customers?scope=mine&planBucket=all&uploadState=invalid', { status: 400 });
  assert.equal(badState.code, 'INVALID_ARGUMENT');
});

test('PC 前端客户分组展示全部/已上传/未上传，客户行展示上传状态标，旧服务端自动回退', async () => {
  const ui = loadClient(['VisualList', 'CrmRow', 'crmListQuery', 'crmReadFirst']);
  let picked;
  const view = ui.VisualList({
    page: { planCounts: { all: 4, late: 0, today: 0, wait: 2, done: 0, stop: 1 }, uploadCounts: { all: 4, uploaded: 1, unuploaded: 3 } },
    items: [],
    filters: { scope: 'mine', planBucket: 'all', uploadState: 'unuploaded', sort: 'uncontacted' },
    drafts: new Set(),
    onChange: v => { picked = v; },
  });
  const nav = flat(view).find(n => n.props?.['aria-label'] === '客户分组');
  const btns = flat(nav).filter(n => n.type === 'button');
  assert.deepEqual(btns.map(words), ['全部 4', '已上传 1', '未上传 3']);
  assert.equal(btns[2].props['aria-pressed'], true);
  assert.match(words(view), /3 位客户/);
  btns[1].props.onClick();
  assert.deepEqual({ ...picked }, { planBucket: 'all', uploadState: 'uploaded', bucket: 'ALL' });

  // CrmRow 展示已上传与未上传胶囊
  const baseCard = { id: 'c1', name: '林校长', stage: 'new', enteredAt: '2026-12-10T02:00:00Z', actionBucket: { bucket: 'P0_URGENT', reason: 'never_contacted' } };
  assert.match(words(ui.CrmRow({ card: { ...baseCard, uploadState: 'uploaded' } })), /已上传/);
  assert.match(words(ui.CrmRow({ card: { ...baseCard, uploadState: 'unuploaded' } })), /未上传/);

  // 默认 uploadState=all 不冗余写入 query，选定 unuploaded 时带入，旧服务 400 自动剔除 uploadState 回退
  assert.equal(ui.crmListQuery({ scope: 'mine', planBucket: 'all', uploadState: 'all' }).has('uploadState'), false);
  assert.equal(ui.crmListQuery({ scope: 'mine', planBucket: 'all', uploadState: 'unuploaded' }).get('uploadState'), 'unuploaded');
  const res = await ui.crmReadFirst({ scope: 'mine', planBucket: 'all', uploadState: 'unuploaded', sort: 'uncontacted' }, async path => {
    const p = new URL(path, 'http://localhost').searchParams;
    if (p.has('uploadState')) throw Object.assign(new Error(), { status: 400, code: 'INVALID_ARGUMENT' });
    return { items: [], planCounts: { all: 4 } };
  }, new AbortController().signal);
  assert.equal(res.legacy, false);
  assert.equal(res.query.uploadState, undefined);
});
