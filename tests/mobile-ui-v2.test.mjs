import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { buildClient } from '../scripts/build-client.mjs';
import { addBusinessDays, bucketReasons, extractTagGroups, filterParams, gradeMarks, lastUploadHint, readFilters } from '../mobile-client/src/customer-logic.js';
import { errorMessages } from '../mobile-client/src/errors.js';
import { parseRoute } from '../mobile-client/src/router.js';
import { savedText } from '../mobile-client/src/screenshot-logic.js';

test('筛选参数支持企微工作号、负责人与标签，不破坏空过滤结果', () => {
  assert.deepEqual(readFilters('?grade=D&stage=x&bucket=y'), { bucket: '', stage: '', grade: '', q: '' });
  const parsed = readFilters('?wecomAccount=wwCorp%3Asales01&ownerId=P-1&tag=VIP&bucket=P0_URGENT');
  assert.deepEqual(parsed, {
    bucket: 'P0_URGENT',
    stage: '',
    grade: '',
    q: '',
    wecomAccount: 'wwCorp:sales01',
    ownerId: 'P-1',
    tag: 'VIP',
  });
  assert.equal(filterParams(parsed).toString(), 'bucket=P0_URGENT&wecomAccount=wwCorp%3Asales01&ownerId=P-1&tag=VIP');
});

test('工作日推算跳过周六和周日', () => {
  // 2026-12-11 是周五：+1 工作日=12/14(周一)，+3 工作日=12/16(周三)
  assert.equal(addBusinessDays('2026-12-11', 1), '2026-12-14');
  assert.equal(addBusinessDays('2026-12-11', 3), '2026-12-16');
  // 2026-12-10 是周四：+3 工作日=12/15(周二)
  assert.equal(addBusinessDays('2026-12-10', 3), '2026-12-15');
});

test('三层标签兼容 Batch 1 分组字段与旧版 tags 数组', () => {
  assert.deepEqual(extractTagGroups({
    systemTags: ['连锁校区'],
    productTags: ['AI 招生获客坊'],
    customTags: ['VIP', '展会'],
    tags: [{ kind: 'channel', value: '视频号' }, { kind: 'custom', value: 'VIP' }],
  }), {
    systemTags: ['连锁校区'],
    productTags: ['AI 招生获客坊'],
    customTags: ['VIP', '展会'],
  });

  assert.deepEqual(extractTagGroups({
    tags: [
      { kind: 'need', value: '寒假招生' },
      { kind: 'product', value: 'AI 校区增长营' },
      { kind: 'custom', value: '校长本人' },
    ],
  }), {
    systemTags: ['需求 · 寒假招生'],
    productTags: ['AI 校区增长营'],
    customTags: ['校长本人'],
  });
});

test('距上次传图提示区分今日、正常与 7 天预警', () => {
  const now = Date.parse('2026-12-10T08:00:00Z');
  assert.equal(lastUploadHint({}, now), null);
  assert.deepEqual(lastUploadHint({ lastUploadedAt: '2026-12-10T04:00:00Z' }, now), {
    days: 0, stale: false, text: '今日已传图',
  });
  assert.deepEqual(lastUploadHint({ lastUploadedAt: '2026-12-03T02:00:00Z' }, now), {
    days: 7, stale: true, text: '7 天未传图',
  });
});

test('截图保存提示兼容 dedupSkippedCount 与 dedupedCount，错误表含 READ_ONLY，老板路由可解析', () => {
  assert.equal(savedText({ insertedCount: 4, dedupSkippedCount: 2, dedupedCount: 2 }), '已保存 4 条到聊天记录，重复的 2 条已跳过');
  assert.equal(savedText({ insertedCount: 3, dedupedCount: 1 }), '已保存 3 条到聊天记录，重复的 1 条已跳过');
  assert.equal(savedText({ insertedCount: 2 }), '已保存 2 条到聊天记录');
  assert.match(errorMessages.READ_ONLY, /只读/);
  assert.match(errorMessages.MEDIA_EXPIRED, /留存期/);
  assert.equal(parseRoute('/sales/m/boss'), 'boss');
  assert.equal(parseRoute('/sales/m/boss?range=week'), 'boss');
  assert.equal(bucketReasons.returning, '回流待联系');
  assert.equal(bucketReasons.contact_restricted, '客户已设勿扰');
  assert.equal(bucketReasons.touched_today, '今日已跟进');
  assert.equal(Object.hasOwn(bucketReasons, 'awaiting_reply'), false);
  assert.ok(gradeMarks({ scale: 'small' }).includes('小校区(封顶B)'));
});

test('PC 工作台支持企微工作号筛选、工作日推算、自定义标签、30秒速记与只读态保护', () => {
  let factory;
  const client = buildClient().replace('    if (teamMode) return { SalesPanel };',
    '    if (teamMode) return { SalesPanel, crmListQuery, crmAddBusinessDays, v2Messages, CrmStatusPanel };');
  runInNewContext(client, {
    URL, URLSearchParams, AbortController, AbortSignal, Headers, TextDecoder, setTimeout, clearTimeout, Intl, Event,
    window: { dispatchEvent() {}, location: new URL('http://localhost/'), setTimeout: cb => queueMicrotask(cb),
      [Symbol.for('dsh-sales-inbox.team-view')]: value => { factory = value; } },
  });
  const makeReact = states => {
    let idx = 0;
    return {
      Fragment: 'fragment',
      useState: v => [idx < states.length ? states[idx++] : typeof v === 'function' ? v() : v, () => {}],
      useEffect() {},
      useRef: () => ({ current: null }),
      createElement: (tag, props, ...children) => ({ tag, props: props || {}, children: children.flat() }),
    };
  };
  const renderText = node => {
    if (node == null || node === false || node === true) return '';
    if (typeof node !== 'object') return String(node);
    if (typeof node.tag === 'function') return renderText(node.tag({ ...node.props, children: node.children }));
    return node.children.map(renderText).join('');
  };
  const sampleCard = {
    id: 'WECOM-0123456789abcdef01234567', name: '王校长', stage: 'contacting', terminalType: null,
    grade: { grade: 'S' }, tags: [], productTags: ['AI 招生获客坊'], customTags: ['展会来电'],
    wecomAccountName: '小陈企微1号', actionBucket: { bucket: 'P0_URGENT', reason: 'returning' }, events: [],
  };
  const editableApi = factory(() => makeReact([{ version: 2, customer: sampleCard }]), { team: true });
  assert.equal(editableApi.crmListQuery({ bucket: 'P0_URGENT', wecomAccount: 'ww1:u1' }).toString(), 'bucket=P0_URGENT&wecomAccount=ww1%3Au1');
  assert.equal(editableApi.crmAddBusinessDays('2026-12-11', 3), '2026-12-16');
  assert.match(editableApi.v2Messages.READ_ONLY, /只读/);
  const editText = renderText(editableApi.CrmStatusPanel({ id: sampleCard.id, canEdit: true }));
  for (const needle of ['AI 招生获客坊', '展会来电', '小陈企微1号', '记跟进', '已核规模', '挖出痛点']) {
    assert.ok(editText.includes(needle), needle);
  }
  const roApi = factory(() => makeReact([{ version: 2, readOnly: true, customer: sampleCard }]), { team: true });
  const roText = renderText(roApi.CrmStatusPanel({ id: sampleCard.id, canEdit: true }));
  assert.match(roText, /只读视角/);
  assert.doesNotMatch(roText, /记跟进|添加标签|登记成交/);
});

test('PC 老板看板与手机端构建产物包含 Attio 浅色默认主题、Batch 3 军师/朋友圈 v2、红线分页与只读抽屉', () => {
  const bundle = readFileSync(new URL('../boss-board/client.js', import.meta.url), 'utf8');
  for (const token of ['dsh_boss_theme_v2', 'bb-kpi-band', 'bb-prop-bar', 'bb-ring-arc', 'ReadOnlyCustomerDrawer', '按企微号']) {
    assert.ok(bundle.includes(token), 'boss-board/client.js 缺少 ' + token);
  }
  assert.match(errorMessages.DRAFTS_BLOCKED, /红线/);
  assert.match(errorMessages.NURTURE_MODE, /养号/);
});
