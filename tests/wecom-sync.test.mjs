import { fixtureMessages, seedHistoricalChats } from './fixtures/historical-chats.mjs';
﻿import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWeComSync, runWeComSync } from '../sales-inbox/wecom-sync.mjs';
import { applyWeComLifecycle, prepareWeComImport } from '../sales-inbox/wecom-leads.mjs';
import { noContactPermission } from '../sales-inbox/status.mjs';
import { createNotifications } from '../sales-inbox/wecom-notify.mjs';
import { customerLifecycle } from '../sales-inbox/customer-lifecycle.mjs';

class RequestError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const corpId = 'wwFixture';
const secret = 'fixture-only-secret-not-real';
const day = '2026-11-24T09:00:00+08:00';
const follow = (userid, createtime = 1234) => ({ userid, createtime });
function fixture(t, { maxPerTick = 1 } = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'sales-sync-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const config = { corpId, secret, workbenchPort: 9, callGapMs: 3, maxPerTick };
  const statePath = join(folder, 'state.json');
  const configPath = join(folder, 'config.json');
  writeFileSync(configPath, JSON.stringify(config));
  const state = () => JSON.parse(readFileSync(statePath));
  const lists = new Map([['a', []], ['b', []]]);
  const details = new Map();
  const records = new Map();
  const calls = [];
  const posts = [];
  const directoryObservations = [];
  const warnings = [];
  const logs = [];
  const sleeps = [];
  let now = Date.parse(day);
  let replyLost;
  const overrides = {
    now: () => now, sleep: async ms => sleeps.push(ms), log: (...row) => logs.push(row.join(' ')), warn: msg => warnings.push(msg),
    async fetchImpl(target, opts) {
      const url = new URL(target);
      const { pathname: path, searchParams: query } = url;
      const user = query.get('userid');
      calls.push([path, user ?? query.get('external_userid')]);
      if (path === '/sales/api/lead') {
        assert.equal(url.port, '9');
        assert.equal(opts.headers['x-sales-pilot'], createHash('sha256').update('sales-wecom-import:' + secret).digest('hex'));
        if (!opts.method) return Response.json({ leads: [...records.values()].map(lead => ({ ...lead.wecom, ownerId: lead.owner.id })) });
        const body = JSON.parse(opts.body);
        if (body.action === 'wecom-directory') {
          assert.equal(body.corpId, corpId);
          directoryObservations.push(body.members);
          return Response.json({ ok: true });
        }
        posts.push(body);
        const existing = records.get(body.externalId);
        try {
          const at = new Date(now).toISOString();
          const lead = body.action === 'wecom-import' ? prepareWeComImport(body, at, existing, RequestError)
            : applyWeComLifecycle(existing, body, at, RequestError);
          records.set(body.externalId, lead);
          if (replyLost?.(body)) throw new Error('fixture reply lost after commit');
          return Response.json({ created: !existing, lead });
        } catch (error) {
          if (!error.status) throw error;
          return Response.json({ error: error.message }, { status: error.status });
        }
      }
      assert.equal(url.hostname, 'qyapi.weixin.qq.com');
      if (path.endsWith('/gettoken')) return Response.json({ errcode: 0, access_token: 'fake-token' });
      assert.equal(query.get('access_token'), 'fake-token');
      if (path.endsWith('/get_follow_user_list')) return Response.json({ errcode: 0, follow_user: [...lists.keys()] });
      if (path.endsWith('/list')) {
        const value = lists.get(user);
        return Response.json(Array.isArray(value) ? { errcode: 0, external_userid: value } : { errcode: value, errmsg: 'fixture' });
      }
      if (path.endsWith('/externalcontact/get')) {
        const id = query.get('external_userid');
        return Response.json({ errcode: 0, external_contact: { external_userid: id, name: id, corp_name: '合成企业' },
          follow_user: details.get(id) });
      }
      assert.equal(path, '/cgi-bin/user/get');
      return Response.json({ errcode: 0, name: '员工 ' + user });
    },
  };
  return { folder, configPath, statePath, state, lists, details, records, calls, posts, directoryObservations, warnings, logs, sleeps,
    create: () => createWeComSync({ config, statePath, ...overrides }),
    cli: (args, extra = {}) => runWeComSync(['--config', configPath, '--state', statePath, ...args], { ...overrides, ...extra }),
    clock: value => { now = Date.parse(value); }, loseReply: predicate => { replyLost = predicate; } };
}

test('resident intake imports new customers in time order and skips pre-resume and existing changes', async t => {
  const env = fixture(t, { maxPerTick: 10 });
  const since = '2026-11-24T08:00:00+08:00';
  const timestamp = clock => Date.parse('2026-11-24T' + clock + ':00+08:00') / 1000;
  env.lists.set('a', ['old-owner']);
  env.details.set('old-owner', [follow('a', timestamp('07:30'))]);
  await env.create().tick();
  env.lists.set('a', ['later', 'earlier', 'before-window']);
  env.lists.set('b', ['old-owner']);
  env.details.set('later', [follow('a', timestamp('08:50'))]);
  env.details.set('earlier', [follow('a', timestamp('08:40'))]);
  env.details.set('before-window', [follow('a', timestamp('07:55'))]);
  await env.cli(['--once', '--intake-since', since]);
  assert.deepEqual(env.directoryObservations, [[{ userId: 'a', name: '员工 a' }, { userId: 'b', name: '员工 b' }]]);
  assert.deepEqual(env.posts.map(row => [row.action, row.externalId]), [['wecom-import','earlier'],['wecom-import','later']]);
  assert.equal(env.state().seen['before-window'].baseline, true);
  await env.cli(['--once', '--intake-since', since]);
  assert.equal(env.posts.length, 2);
});

test('removal needs two consecutive complete misses, restores, and keeps prior history', async t => {
  const env = fixture(t);
  await env.create().tick();
  env.lists.set('a', ['customer']);
  env.details.set('customer', [follow('a')]);
  await env.create().tick();
  const original = env.records.get('customer').events[0];
  env.lists.set('a', []);
  await env.create().tick();
  assert.equal(env.posts.length, 1);
  env.lists.set('b', 45009);
  await env.create().tick();
  env.lists.set('b', []);
  await env.create().tick();
  assert.equal(env.posts.length, 1);
  await env.create().tick();
  await env.create().tick();
  assert.deepEqual(env.posts.map(row => row.kind), [undefined, 'removed']);
  assert.equal(customerLifecycle(env.records.get('customer')).queueStatus, 'closed');
  assert.equal(env.records.get('customer').events[0].type, 'wecom-removed');
  env.lists.set('b', ['customer']);
  await env.create().tick();
  assert.deepEqual(env.posts.map(row => row.kind), [undefined, 'removed', 'restored']);
  const restored = env.records.get('customer');
  assert.equal(customerLifecycle(restored).queueStatus, 'following');
  assert.equal(restored.events[0].type, 'wecom-restored');
  assert.deepEqual(restored.events.at(-1), original);
});

test('an observed follower change survives replay without handoff or notification and preserves chats', async t => {
  const env = fixture(t);
  await env.create().tick();
  env.lists.set('a', ['customer']);
  env.details.set('customer', [follow('a'), follow('b', 2345)]);
  await env.create().tick();
  const initial = env.records.get('customer');
  const message = { id: 'f'.repeat(64), text: '既有沟通', direction: 'outgoing', at: day };
  seedHistoricalChats(env.folder, initial, [message]);
  env.lists.set('a', []);
  env.lists.set('b', ['customer']);
  await env.create().tick();
  assert.equal(env.posts.length, 1);
  env.details.set('customer', [follow('b')]);
  env.loseReply(body => body.kind === 'owner-changed');
  await env.create().tick();
  await env.create().tick();
  assert.ok(env.posts.some(row=>row.kind==='owner-changed'));
  assert.equal(new Set(env.posts.filter(row=>row.kind==='owner-changed').map(row=>row.operationId)).size,1);
  const lead = env.records.get('customer');
  assert.equal(lead.id, initial.id);
  assert.equal(lead.wecom.memberId, 'a');
  assert.equal(lead.wecom.transferReview.to,'b');
  assert.deepEqual(lead.owner,initial.owner);
  assert.deepEqual(lead.events,initial.events);
  assert.equal(fixtureMessages(env.folder)(lead).length, 1);
  assert.throws(() => prepareWeComImport({...env.posts[0],memberId:'b'}, day, lead, RequestError), { status: 409 });
  const sent = [];
  const notices = () => createNotifications({ folder: env.folder, readConfig: () => ({
    corpId, secret, notify: { enabled: true, channel: 'wecom', agentId: 100001 },
  }), loadLeads: () => [lead], peopleFor: () => [lead.owner], now: () => Date.parse(day),
  fetchImpl(url, opts) {
    if (url.pathname.endsWith('/gettoken')) return Response.json({ errcode: 0, access_token: 'fake' });
    sent.push(JSON.parse(opts.body));
    return Response.json({ errcode: 0 });
  } });
  await notices().tick();
  await notices().tick();
  assert.deepEqual(sent.filter(row => row.text.content.includes('客户转交')).map(row => row.touser), []);
});

test('只轮询也保留多人接待，原号暂时不可见时不改主责、不判流失', async t => {
  const f = fixture(t);
  const sync = f.create();
  await sync.tick();
  f.lists.set('a', ['customer']);
  const first = { ...follow('a'), add_way: 16, state: 'original' };
  f.details.set('customer', [first]);
  await sync.tick();
  f.lists.set('b', ['customer']);
  const second = { ...follow('b', 3456), add_way: 202 };
  f.details.set('customer', [first,second]);
  await sync.tick();
  await sync.tick();
  const card = () => f.records.get('customer').wecom;
  assert.deepEqual(card().relations.map(r => [r.memberId, r.addWay]), [['a',16],['b',202]]);
  f.lists.delete('a');
  f.details.set('customer', [second]);
  await sync.tick();
  f.lists.set('b', []);
  await sync.tick();
  await sync.tick();
  assert.equal(card().memberId, 'a');
  assert.equal(card().state, 'original');
  assert.equal(Boolean(card().removed), false);
  assert.deepEqual(f.posts.map(p => p.kind), [undefined, 'matching-clues']);
});

test('84061 warns only once, skips that member until the next business day, and status names the member', async t => {
  const env = fixture(t);
  env.lists.set('a', 84061);
  await env.create().tick();
  await env.create().tick();
  assert.equal(env.calls.filter(([path, user]) => path.endsWith('/list') && user === 'a').length, 1);
  assert.equal(env.warnings.filter(row => row.includes('84061')).length, 1);
  assert.deepEqual(noContactPermission(env.state(), day), [{ memberId: 'a', code: 84061 }]);
  env.clock('2026-11-25T00:00:00+08:00');
  await env.create().tick();
  assert.equal(env.warnings.filter(row => row.includes('84061')).length, 2);
  assert.equal(env.logs.filter(row => row.includes('2026-11-24 成员错误汇总：a/84061 × 1')).length, 1);
});

test('repeated member errors count without repeated warning and report once next day', async t => {
  const env = fixture(t);
  await env.create().tick();
  env.lists.set('a', 45009);
  await env.create().tick();
  await env.create().tick();
  assert.equal(env.warnings.length, 1);
  assert.equal(Object.values(env.state().memberWarnings)[0].count, 2);
  env.clock('2026-11-25T00:00:00+08:00');
  await env.create().tick();
  await env.create().tick();
  assert.equal(env.logs.filter(row => row.includes('2026-11-24 成员错误汇总：a/45009 × 2')).length, 1);
});

test('--import-existing --dry-run prints earliest owner distribution without any file or workbench write', async t => {
  const env = fixture(t);
  env.lists.set('a', ['one', 'two']);
  env.lists.set('b', ['one']);
  env.details.set('one', [follow('a', 9999), follow('b')]);
  env.details.set('two', [follow('a')]);
  const names = readdirSync(env.folder);
  const bytes = names.map(name => readFileSync(join(env.folder, name)));
  const result = await env.cli(['--import-existing', '--dry-run']);
  assert.equal(result.candidates, 2);
  assert.deepEqual(result.owners.map(row => [row.memberId, row.count]), [['b', 1], ['a', 1]]);
  assert.ok(env.logs.some(line => line.includes('存量客户结果')));
  assert.ok(env.sleeps.includes(3));
  assert.ok(env.sleeps.includes(60000));
  assert.equal(env.calls.filter(([path]) => path === '/sales/api/lead').length, 0);
  assert.deepEqual(readdirSync(env.folder), names);
  assert.deepEqual(names.map(name => readFileSync(join(env.folder, name))), bytes);
  await env.create().tick();
  const before = readFileSync(env.statePath);
  await env.cli(['--import-existing', '--dry-run']);
  assert.deepEqual(readFileSync(env.statePath), before);
});

test('backfill resumes from per-customer checkpoints including a committed import with a lost reply', async t => {
  const env = fixture(t);
  env.lists.set('a', ['one', 'two', 'three']);
  for (const id of ['one', 'two', 'three']) env.details.set(id, [follow('a')]);
  await env.create().tick();
  env.loseReply(body => body.externalId === 'two');
  const first = await env.cli(['--import-existing'], { stopped: () => env.posts.length >= 2 });
  assert.equal(first.imported, 1);
  assert.equal(env.state().seen.one.baseline, undefined);
  assert.equal(env.state().seen.two.baseline, true);
  env.loseReply(() => false);
  const rest = await env.cli(['--import-existing']);
  assert.equal(rest.imported, 1);
  assert.deepEqual(env.posts.map(body => [body.externalId, body.backfill]), [['one', true], ['two', true], ['three', true]]);
  assert.ok(Object.values(env.state().seen).every(row => !row.baseline));
  assert.deepEqual([...env.records.values()].map(row => row.source), Array(3).fill('企微存量导入'));
  assert.equal((await env.cli(['--import-existing'])).imported, 0);
});

test('imports matching clues and enriches old single-owner customers inside the existing rate-limited refresh', async t => {
  const env = fixture(t);
  await env.create().tick();
  const fields = { remark: '老客户备注', description: '客户联系说明', remark_corp_name: '测试公司',
    remark_mobiles: ['13800138009'], createtime: 1234 };
  const legacy = id => prepareWeComImport({ corpId, externalId: id, name: id, memberId: 'a', ownerName: '销售甲',
    enteredAt: day }, day, null, RequestError);
  for (const id of ['old-one', 'old-two', 'new']) env.details.set(id, [{ userid: 'a', ...fields }]);
  env.records.set('old-one', legacy('old-one'));
  env.records.set('old-two', legacy('old-two'));
  env.lists.set('a', ['old-one', 'old-two', 'new']);
  await env.create().tick();
  assert.deepEqual(env.posts.map(row => row.kind), [undefined]);
  assert.equal(env.records.get('new').wecom.remark, fields.remark);
  assert.equal(env.records.get('old-two').wecom.remark, undefined);
  await env.create().tick();
  await env.create().tick();
  await env.create().tick();
  assert.deepEqual(env.posts.map(row => row.kind), [undefined, 'matching-clues', 'matching-clues']);
  for (const [id, record] of env.records) {
    for (const [key, value] of Object.entries(fields)) assert.deepEqual(record.wecom[key], value);
    assert.equal(record.wecom.name, id);
    assert.equal(record.wecom.corpName, '合成企业');
    assert.deepEqual(record.events.map(row => row.type), ['import']);
  }
  assert.ok(env.sleeps.includes(3));
  assert.equal(env.calls.filter(([path]) => path.endsWith('/externalcontact/get')).length, 3);
});

test('retains unprocessed list differences across scans and does not refetch stable contacts with multiple followers', async t => {
  const env = fixture(t);
  await env.create().tick();
  env.details.set('new-one', [follow('a'), follow('b', 2345)]);
  env.details.set('new-two', [follow('a')]);
  env.lists.set('a', ['new-one', 'new-two']);
  env.lists.set('b', ['new-one']);
  await env.create().tick();
  assert.deepEqual(env.posts.map(row => row.externalId), ['new-one']);
  assert.ok(env.state().pending['new-two']);
  await env.create().tick();
  await env.create().tick();
  assert.deepEqual(env.posts.map(row => row.externalId), ['new-one', 'new-two']);
  assert.deepEqual(env.calls.filter(([path]) => path.endsWith('/externalcontact/get')).map(([, value]) => value),
    ['new-one', 'new-two']);
  assert.deepEqual(env.state().pending, {});
});
