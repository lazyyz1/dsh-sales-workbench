import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createEvidenceList, evidenceCoverageText, evidenceNotice, evidencePath, evidenceSide, evidenceSourceLabels, evidenceText } from '../mobile-client/src/evidence-logic.js';
import { EVIDENCE_COVERAGE, EVIDENCE_SOURCES } from '../sales-inbox/modules/shared/contracts.mjs';

const message = (id, extra = {}) => ({ id, direction: 'incoming', msgType: 'text', content: '消息' + id, source: 'wecom_archive',
  occurredAt: '2026-12-08T0' + id + ':00:00.000Z', ...extra });

test('来源与覆盖文案覆盖后端全部取值', () => {
  for (const source of EVIDENCE_SOURCES) assert.match(evidenceSourceLabels[source], /[㐀-鿿]/);
  for (const coverage of EVIDENCE_COVERAGE) assert.match(evidenceCoverageText[coverage], /[㐀-鿿]/);
});

test('手机聊天保留旧来源，翻页混入历史消息时不能暗示会话存档完整', async () => {
  const pages=[
    {messages:[message(3)],coverage:'covered',nextCursor:'older'},
    {messages:[message(1,{source:'legacy_collector'})],coverage:'partial'},
  ];
  const list=createEvidenceList(async()=>pages.shift(),'customer-one');
  await list.load();
  assert.equal(evidenceNotice(list.state),'');
  await list.load();
  assert.equal(evidenceSourceLabels[list.state.messages[0].source],'历史聊天');
  assert.match(evidenceNotice(list.state),/历史聊天.*只供查看.*不完整/);
  assert.match(evidenceNotice({messages:[],coverage:'partial'}),/不完整/);
  list.reset();
  assert.equal(evidenceNotice(list.state),'');
});

test('消息方向与非文本占位', () => {
  assert.equal(evidenceSide('incoming'), 'customer');
  assert.equal(evidenceSide('outgoing'), 'sales');
  assert.equal(evidenceSide('unknown'), 'unknown');
  assert.equal(evidenceText({ content: '  你好 ' }), '你好');
  assert.equal(evidenceText({ msgType: 'image', content: '' }), '[图片]');
  assert.equal(evidenceText({ msgType: 'weird' }), '[消息]');
});

test('请求路径带分页参数并转义客户编号', () => {
  assert.equal(evidencePath('wm/1'), '/customers/wm%2F1/evidence?limit=30');
  assert.equal(evidencePath('c1', 'abc'), '/customers/c1/evidence?limit=30&cursor=abc');
});

test('分页：接口倒序，界面正序，更早的页补在前面，重复 id 去掉，末页后不再请求', async () => {
  const calls = [];
  const pages = [
    { messages: [message(4), message(3)], nextCursor: 'k1', coverage: 'partial', latestActive: message(4) },
    { messages: [message(3), message(2), message(1)], nextCursor: null, coverage: 'covered', latestActive: message(4) },
  ];
  const request = async (path, { signal }) => {
    calls.push(path);
    assert.equal(signal, 'S');
    return pages[calls.length - 1];
  };
  const list = createEvidenceList(request, 'c1', 'S');
  await list.load();
  assert.deepEqual(list.state.messages.map(row => row.id), [3, 4]);
  assert.equal(list.state.coverage, 'partial');
  await list.load();
  assert.deepEqual(list.state.messages.map(row => row.id), [1, 2, 3, 4]);
  // 覆盖状态以第一页（最新快照）为准。
  assert.equal(list.state.coverage, 'partial');
  assert.equal(list.state.nextCursor, null);
  await list.load();
  assert.deepEqual(calls, ['/customers/c1/evidence?limit=30', '/customers/c1/evidence?limit=30&cursor=k1']);
});

test('加载失败不改变已有记录，可重试；并发调用只发一次请求', async () => {
  let fail = true, count = 0;
  const list = createEvidenceList(async () => {
    count += 1;
    await Promise.resolve();
    if (fail) throw Object.assign(new Error('网络连接失败'), { code: 'NETWORK_ERROR' });
    return { messages: [message(1)], nextCursor: null, coverage: 'covered' };
  }, 'c1');
  await assert.rejects(list.load(), { code: 'NETWORK_ERROR' });
  assert.equal(list.state.loaded, false);
  assert.equal(list.state.loading, false);
  fail = false;
  await Promise.all([list.load(), list.load()]);
  assert.equal(count, 2);
  assert.deepEqual(list.state.messages.map(row => row.id), [1]);
});

test('聊天优先。聊天和附件共用证据分页，纯动态页不预取，截图仍须核对后入档', () => {
  const page = readFileSync(new URL('../mobile-client/src/pages/customer.js', import.meta.url), 'utf8');
  const composer = readFileSync(new URL('../mobile-client/src/pages/chat-composer.js', import.meta.url), 'utf8');
  assert.match(page, /let activeTab = \['evidence', 'recordings', 'activity'\]\.includes\(restoreTab\) \? restoreTab : 'evidence';/);
  assert.match(page, /activeTab = key;\s*ensureChatLoaded\(\);/);
  assert.match(page, /show\(state\);\s*ensureChatLoaded\(\);/);
  assert.match(page, /activeTab !== 'activity' && !evidence\.state\.loaded && !evidence\.state\.loading\) void loadEvidence\(\);/);
  assert.equal(page.match(/createEvidenceList\(/g)?.length, 1);
  assert.match(page, /if \(!isReadOnly && may\('quickNote'\)\) \{[^}]*composer \?\?= chatComposer\(/);
  assert.match(page, /const wecom = hasWeComEvidence\(id\) && may\('uploadScreenshot'\) && may\('confirmScreenshot'\);[\s\S]+wecom, canRecord, saveNote:/);
  assert.match(composer, /const sheet = wecom \? screenshotImport\([\s\S]*?onSaved: afterMedia/);
  assert.doesNotMatch(composer, /screenshots\/confirm/);
});
