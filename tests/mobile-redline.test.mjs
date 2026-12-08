import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import { createApi } from '../mobile-client/src/api.js';
import { homePath, parseRoute, returnPath } from '../mobile-client/src/router.js';
import { redlineActions, redlineCategoryText, redlineErrorAction, redlineLevelMeta, redlineListPath,
  redlineNoteLimit, redlineResolvePath, redlineResolvePayload, redlineStatusFrom, redlineStatuses,
  sortRedlineAlerts } from '../mobile-client/src/redline-logic.js';

test('F9 红线路由与状态参数：未知状态回退 open，next 保留查询串', () => {
  assert.equal(parseRoute('/sales/m/redline'), 'redline');
  assert.equal(parseRoute('/sales/m/redline?status=confirmed'), 'redline');
  assert.equal(returnPath('/sales/m/redline?status=remediated#top'), '/sales/m/redline?status=remediated#top');
  assert.equal(redlineStatusFrom(''), 'open');
  assert.equal(redlineStatusFrom('?status=confirmed'), 'confirmed');
  assert.equal(redlineStatusFrom('?status=remediated'), 'remediated');
  assert.equal(redlineStatusFrom('?status=dismissed'), 'dismissed');
  assert.equal(redlineStatusFrom('?status=unknown'), 'open');
  assert.equal(redlineStatusFrom('?status=constructor'), 'open');
  assert.equal(redlineListPath('confirmed', 30), '/redline/alerts?status=confirmed&limit=30');
  assert.equal(redlineListPath('invalid'), '/redline/alerts?status=open&limit=50');
  assert.equal(redlineResolvePath('alert/1'), '/redline/alerts/alert%2F1/resolve');
  assert.deepEqual(Object.keys(redlineStatuses), ['open', 'confirmed', 'remediated', 'dismissed']);
  assert.deepEqual(Object.keys(redlineActions), ['confirm', 'remediate', 'dismiss']);
});

test('F9 等级、规则中文名与排序：P0 在前，同级按创建时间倒序', () => {
  assert.deepEqual(redlineLevelMeta('P0'), { label: 'P0 阻断', tone: 'danger', hitClass: 'hit-block', ruleClass: 'rule-block' });
  assert.deepEqual(redlineLevelMeta('P1'), { label: 'P1 提醒', tone: 'warn', hitClass: 'hit-warn', ruleClass: 'rule-warn' });
  assert.equal(redlineCategoryText('private_contact', 'x'), '引导私下联系');
  assert.equal(redlineCategoryText('private_payment', 'x'), '引导向个人账户付款');
  assert.equal(redlineCategoryText('illegal_promise', 'x'), '绝对化或违规承诺');
  assert.equal(redlineCategoryText('service_attitude', 'x'), '辱骂或人身攻击');
  assert.equal(redlineCategoryText('custom_rule', '自定义原因'), '自定义原因');
  assert.equal(redlineCategoryText('custom_rule', ''), 'custom_rule');
  const sorted = sortRedlineAlerts([
    { id: '1', level: 'P1', createdAt: '2026-12-08T09:00:00Z' },
    { id: '2', level: 'P0', createdAt: '2026-12-08T08:00:00Z' },
    { id: '3', level: 'P0', createdAt: '2026-12-08T10:00:00Z' },
    { id: '4', level: 'P1', createdAt: '2026-12-08T11:00:00Z' },
  ]);
  assert.deepEqual(sorted.map(a => a.id), ['3', '2', '4', '1']);
});

test('F9 处置载荷校验与错误分类：校验版本、动作、码点上限，403 保留会话，409 触发刷新', () => {
  const sample = { id: 'a1', version: 2, evidenceVersion: 1 };
  assert.deepEqual(redlineResolvePayload(sample, 'confirm', '  已核实  '), {
    expectedVersion: 2, expectedEvidenceVersion: 1, action: 'confirm', note: '已核实',
  });
  assert.deepEqual(redlineResolvePayload(sample, 'dismiss', '😀'.repeat(redlineNoteLimit)), {
    expectedVersion: 2, expectedEvidenceVersion: 1, action: 'dismiss', note: '😀'.repeat(redlineNoteLimit),
  });
  assert.throws(() => redlineResolvePayload(sample, 'dismiss', 'a'.repeat(redlineNoteLimit + 1)), /500/);
  assert.throws(() => redlineResolvePayload(sample, 'delete', ''), /处置动作/);
  assert.throws(() => redlineResolvePayload({ version: 0, evidenceVersion: 1 }, 'confirm', ''), /告警版本/);
  assert.throws(() => redlineResolvePayload({ version: 1, evidenceVersion: 0 }, 'confirm', ''), /证据版本/);

  assert.equal(redlineErrorAction({ status: 403, code: 'FORBIDDEN_SCOPE' }), 'forbidden');
  assert.equal(redlineErrorAction({ status: 404, code: null }), 'refresh');
  for (const code of ['VERSION_CONFLICT', 'ALREADY_RESOLVED', 'EVIDENCE_REVOKED']) {
    assert.equal(redlineErrorAction({ status: 409, code }), 'refresh');
  }
  assert.equal(redlineErrorAction({ status: 500, code: 'NETWORK_ERROR' }), 'message');
});

test('F9 请求层：查询与处置接口带 Bearer，403 FORBIDDEN_SCOPE 不清会话，409 返回对应中文提示', async () => {
  const token = 'dsh_m_' + 'r'.repeat(43);
  let stored = { token };
  let invalidated = 0;
  const calls = [];
  const request = createApi({
    session: { read: () => stored, clear: () => { stored = null; } },
    onInvalidSession: () => { invalidated += 1; },
    fetchImpl: async (url, init) => {
      calls.push([url, init.method, init.headers.get('authorization'), init.body ? JSON.parse(init.body) : null]);
      if (url.startsWith('/sales/m-api/redline/alerts?')) {
        return Response.json({ code: 'FORBIDDEN_SCOPE', error: '无权处理该红线告警' }, { status: 403 });
      }
      return Response.json({ code: 'ALREADY_RESOLVED', error: '告警已处置' }, { status: 409 });
    },
  });
  await assert.rejects(request(redlineListPath('open')), { status: 403, code: 'FORBIDDEN_SCOPE' });
  assert.equal(invalidated, 0);
  assert.deepEqual(stored, { token });

  const payload = redlineResolvePayload({ version: 1, evidenceVersion: 1 }, 'remediate', '已沟通整改');
  await assert.rejects(request(redlineResolvePath('al-1'), { method: 'POST', json: payload }), {
    status: 409, code: 'ALREADY_RESOLVED', message: '记录已处理，请刷新查看。',
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], [
    '/sales/m-api/redline/alerts/al-1/resolve',
    'POST',
    'Bearer ' + token,
    { expectedVersion: 1, expectedEvidenceVersion: 1, action: 'remediate', note: '已沟通整改' },
  ]);
});

test('F9 构建产物包含红线页入口且语法合法', () => {
  const index = readFileSync(new URL('../mobile-client/dist/index.html', import.meta.url), 'utf8');
  const scriptFile = /src="\/sales\/m\/(assets\/app-[0-9a-f]{8}\.js)"/.exec(index)?.[1];
  assert.ok(scriptFile, 'dist/index.html 缺少构建脚本');
  const bundle = readFileSync(new URL('../mobile-client/dist/' + scriptFile, import.meta.url), 'utf8');
  assert.doesNotThrow(() => new Script(bundle));
  assert.ok(bundle.includes('redlinePage'), '构建产物缺少 redlinePage');
  assert.ok(bundle.includes('/redline/alerts'), '构建产物缺少红线接口路径');
  assert.ok(bundle.includes(homePath + 'redline') || bundle.includes("'redline'"), '构建产物缺少红线路由');
});
