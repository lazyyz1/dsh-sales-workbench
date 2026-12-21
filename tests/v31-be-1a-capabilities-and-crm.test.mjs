import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import { request } from 'node:http';
import { createSalesGateway } from '../sales-inbox/sales-team-gateway.mjs';
import { fixture } from './fixtures/b1-mobile.mjs';
import { ensureEvidenceSchema } from '../sales-inbox/modules/evidence-guard/evidence.mjs';
import { setupSpeakerStore } from '../sales-inbox/modules/merge/speaker-store.mjs';
import { routeFor } from '../sales-inbox/core/routes.mjs';
import { effectiveCommunications } from '../sales-inbox/daily-metrics.mjs';
import { projectPlans } from '../sales-inbox/modules/mobile-api/followup-plan-logic.mjs';

function team(f, name) {
  const login = { tenantKey: 'tenant', appId: 'app', openId: 'ou_' + name, name, userId: name };
  const cookie = f.accounts.loginCompanyFeishu(login, login).headers.get('set-cookie').split(';')[0];
  return async (path, body) => {
    const url = new URL('/sales/team-api/' + path, 'https://offline.example');
    const res = await f.core.routes.get(routeFor(url.pathname).path)(new Request(url, {
      method: body ? 'POST' : 'GET', headers: { cookie, origin: url.origin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }));
    const data = await res.json();
    assert.equal(res.status, 200, JSON.stringify(data));
    return data;
  };
}

test('团队能力位在四种响应一致，同一管理员会话切角立即降权及恢复', async t => {
  const f = fixture(t);
  const check = async (read, manager, all) => {
    for (const path of ['session-info','customers?view=bootstrap','customers?view=list','customers']) {
      const result = await read(path);
      assert.deepEqual(result.capabilities, { viewTeamDaily: manager, viewTeamDealDetails: manager,
        backfillAllDaily: all, qualityReview: manager }, path);
      if (path !== 'session-info') assert.equal(result.person.capabilities.viewTeam, manager);
    }
  };
  const admin = team(f, 'admin');
  await check(admin, true, true);
  await admin('view-mode', { mode: 'sales' });
  await check(admin, false, false);
  await admin('view-mode', { mode: 'admin' });
  await check(admin, true, true);
  await check(team(f, 'supervisor'), true, false);
  await check(team(f, 'seller'), false, false);
});

const crm = 'customers/lead/crm';
test('Core 保级先验主责再检查版本，重复旧版本不追加审计', async t => {
  const f = fixture(t);
  f.customer('lead');
  const { version } = f.storage.updateCustomer('lead', lead => ({ ...lead, crmV2: { ...lead.crmV2, sabcGrade: 'A' } }));
  const path = crm + '/confirm-grade', body = { version };
  const origin = new URL('https://offline.example');
  const gateway = createSalesGateway({ readConfig: () => ({ origin }), upstream: origin.origin,
    fetchImpl: (url, init) => f.core.routes.get(routeFor(new URL(url).pathname).path)(new Request(url, init)) });
  gateway.listen(0, '127.0.0.1');
  await once(gateway, 'listening');
  t.after(() => gateway.close());
  const { token } = f.sessions.issue(f.seller.id, { sessionKind: 'sales_wecom', corpId: f.corp, userId: f.seller.name });
  const req = request({ hostname: '127.0.0.1', port: gateway.address().port, agent: false, method: 'POST',
    path: '/sales/m-api/' + path, headers: { host: origin.host, origin: origin.origin, 'content-type': 'application/json',
      authorization: 'Bearer ' + token } });
  req.end(JSON.stringify(body));
  const [res] = await once(req, 'response');
  let data = '';
  for await (const chunk of res) data += chunk;
  assert.equal(res.statusCode, 200, data);
  const ok = JSON.parse(data);
  assert.equal((await f.http(path, { body, who: f.manager, status: 403 })).code, 'READ_ONLY');
  assert.equal((await f.http(path, { body, status: 409 })).code, 'VERSION_CONFLICT');
  assert.equal(f.storage.getCustomer('lead').version, ok.version);
});

test('显式和推断未接通与接通、痛点、排期互斥，历史脏尝试不计有效沟通', async t => {
  const f = fixture(t), { version } = f.customer('lead');
  for (const input of [{ action: 'attempt', quickTags: ['挖出痛点'] }, { quickTags: ['未接通','挖出痛点'] },
    { action: 'attempt', nextFollowAt: null }, { quickTags: ['未接通'], nextFollowAt: '2026-12-11' },
    { action: 'note', quickTags: ['未接通'] }, { action: 'connected', quickTags: ['未接通'] }]) {
    assert.equal((await f.http('customers/lead/quick-note', { body: { version, text: '电话', ...input }, status: 400 })).code, 'INVALID_ARGUMENT');
  }
  assert.equal(f.storage.getCustomer('lead').version, version);
  const event = { quickTags: ['挖出痛点','已接通'], employeeId: 'a', workMemberId: 'test' };
  assert.equal(effectiveCommunications({ events: [{ ...event, type: 'attempt' }, { ...event, type: 'follow' }] }).length, 1);
});

test('仅未迁移或缺字段时回退旧排期，显式清空日期及下一步不复活', () => {
  const plans = crmV2 => projectPlans({ lead: { id: 'lead', wecom: {}, crmV2, events: [], nextAt: '2026-12-12', nextStep: '旧计划' },
    saved: [], messages: [], recordings: [] }, Date.parse('2026-12-10T08:00:00Z')).items;
  for (const crm of [undefined, {}]) assert.equal(plans(crm)[0].day, '2026-12-12');
  assert.deepEqual(plans({ nextFollowAt: null, nextStep: '' }), []);
  assert.ok(!plans({ nextFollowAt: null, nextStep: '未定日期' })[0].day);
});

test('手动定级拒绝无依据、伪造、他客、不同企业或租户、非来信和撤销的截图', async t => {
  const f = fixture(t);
  let { version } = f.customer('lead');
  const grade = (gradeEvidence, status = 400, who) => f.http(crm, { who, status,
    body: { version, patch: { sabcGrade: 'A', gradeEvidence } } });
  assert.equal((await grade()).code, 'INVALID_ARGUMENT');
  f.write(ensureEvidenceSchema);
  const input = { source: 'screenshot', evidenceId: 'm1', quote: '怎么付' };
  f.write(db => db.prepare("INSERT INTO evidence_messages(id,tenant_key,corp_id,customer_id,direction,content,source,occurred_at,observed_at) " +
    "VALUES('m1','tenant',?,'lead','incoming','报名怎么付款','screenshot_vlm','2026-12-10','2026-12-10')").run(f.corp));
  for (const change of [null, { quote: ' ' }, { quote: '付定金' }, { evidenceId: 'no' }, { source: 'paste' }, { recordingId: 'x' }]) {
    assert.equal((await grade(change && { ...input, ...change })).code, 'INVALID_ARGUMENT');
  }
  for (const [field, wrong, right] of [['customer_id','other','lead'], ['tenant_key','else','tenant'], ['corp_id','other',f.corp],
    ['direction','outgoing','incoming'], ['direction','unknown','incoming'], ['source','legacy_collector','screenshot_vlm']]) {
    const set = value => f.write(db => db.prepare('UPDATE evidence_messages SET ' + field + '=?').run(value));
    set(wrong);
    assert.equal((await grade(input)).code, 'INVALID_ARGUMENT');
    set(right);
  }
  version = (await grade(input, 200)).version;
  assert.equal(f.storage.getCustomer('lead').body.crmV2.audit[0].gradeEvidence.evidenceId, 'm1');
  version = (await grade(undefined, 200)).version;
  f.write(db => db.exec("UPDATE evidence_messages SET revoked_at='revoked'"));
  assert.equal((await grade(input, 403, f.manager)).code, 'READ_ONLY');
  assert.equal((await grade(input, 409)).code, 'EVIDENCE_REVOKED');
  assert.equal((await grade()).code, 'INVALID_ARGUMENT');
  assert.equal(f.storage.getCustomer('lead').version, version);
});

test('录音逐段核验当前版本的本人、场景和真实原话，排除待核对、背景、撤销及伪造引用', async t => {
  const f = fixture(t);
  let { version } = f.customer('lead');
  const input = { source: 'recording', evidenceId: 'recording:r:0', recordingId: 'r', segmentId: 0, transcriptVersion: 2, quote: '学费' };
  const grade = (status, change = {}) => f.http(crm, { status, body: { version, patch: { sabcGrade: 'S', gradeEvidence: { ...input, ...change } } } });
  const part = { text: '学费是多少', speaker: '客户', primary: true, side: '客户方' };
  f.write(setupSpeakerStore);
  const save = (changes = {}, segment = {}, line = {}) => f.write(db => {
    const rec = { id: 'r', customerId: 'lead', tenant: 'tenant', state: 'ready', transcriptVersion: 2,
      transcript: { segments: [{ ...part, ...segment }] }, ...changes };
    db.prepare("INSERT OR REPLACE INTO phone_recordings VALUES('r','lead','tenant','hash','2026-12-10',?)").run(JSON.stringify(rec));
    db.prepare("INSERT OR REPLACE INTO speaker_reviews VALUES('tenant',?,'lead','r',2,'employee','now',?)")
      .run(f.corp, JSON.stringify({ lines: [{ ...part, scene: '客户沟通', ...line }] }));
  });
  save();
  for (const change of [{ transcriptVersion: 1 }, { recordingId: 'other' }, { segmentId: 1 }, { quote: '付定金' }, { evidenceId: 'recording:r:9', segmentId: 9 }]) {
    assert.equal((await grade(400, change)).code, 'INVALID_ARGUMENT');
  }
  for (const args of [[{ speakerReviewPending: true }], [{ kind: 'markdown' }], [{ customerId: 'other' }], [{ state: 'queued' }],
    [{}, { speaker: '未知' }], [{}, {}, { scene: '内部复盘' }], [{}, {}, { primary: false }], [{}, {}, { side: '我方' }]]) {
    save(...args);
    assert.equal((await grade(400)).code, 'INVALID_ARGUMENT');
  }
  save();
  version = (await grade(200)).version;
  save({ revokedAt: 'now' });
  assert.equal((await grade(409)).code, 'EVIDENCE_REVOKED');
  assert.equal(f.storage.getCustomer('lead').version, version);
});
