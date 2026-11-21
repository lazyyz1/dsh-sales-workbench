import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createChatWorkspace } from './chat-workspace.mjs';

const date = '2026-11-18';
const dateTime = clock => date + 'T' + clock + ':00+08:00';
const wei = { id: 'wei', name: '魏然' };
const luo = { id: 'luo', name: '罗宁' };
const lead = (id, name, owner, stage, extra = {}) => ({
  id, name, owner, stage, source: '企业微信', contact: '', enteredAt: dateTime('08:00'), nextAt: '', note: '', events: [], ...extra,
});
const leads = [
  lead('demo-01', '许知远', wei, '已跟进', { nextAt: '2026-11-19', events: [{
    type: 'follow', actor: '魏然', at: dateTime('10:31'),
    text: '客户准备先让运营和交付两个小组试用。约好先确认人员范围和周一演示所需权限。', nextAt: '2026-11-19',
  }] }),
  lead('demo-02', '方可', luo, '已跟进'),
  lead('demo-03', '许知远', luo, '待首联'),
  lead('demo-04', '沈嘉', wei, '待首联'),
  lead('demo-05', '梁雨桐', wei, '已跟进'),
  lead('demo-06', '顾言', luo, '待首联'),
];
const threads = [
  ['thread-01', 'desktop-a', '许知远', [
    ['10:14', 'incoming', '我们准备先给运营和交付试一下，大概 12 个人。两种方案的协作权限有什么区别？'],
    ['10:17', 'outgoing', '明白，先给这两个组试用。我按你们的场景把权限差别列一下。'],
    ['10:24', 'incoming', '对，主管要看汇总，销售只需要看自己的客户。我们下周一还有个内部演示。'],
    ['10:33', 'outgoing', '我会把主管和销售分别能看的内容整理出来。你们希望哪一天开始试用？'],
    ['10:40', 'incoming', '最好周五前给 12 个人开上。下周一就要拿去演示。'],
  ]],
  ['thread-02', 'desktop-b', '方可', [
    ['09:12', 'incoming', '今年的客户经理要分三个组，有没有办法先让主管看自己组？'],
    ['09:13', 'outgoing', '可以先按组梳理角色。你们需要主管查看的具体指标有哪些？'],
    ['11:26', 'incoming', '先看看每个人的首联和逾期，报价还在讨论。'],
  ]],
  ['thread-03', 'desktop-b', '许知远', [
    ['13:15', 'incoming', '我是另一位许知远，这边只想先看知识库，不做演示。'],
    ['13:17', 'outgoing', '明白，先确认你们现在的案例资料放在哪里。'],
    ['13:19', 'incoming', '主要是飞书文档，已经做过脱敏。'],
  ]],
  ['thread-04', 'desktop-a', '沈嘉', [
    ['09:40', 'incoming', '方便给我一个团队版大概方案吗？'],
  ]],
  ['thread-05', 'desktop-a', '梁雨桐', [
    ['08:48', 'incoming', '两种方案的部署周期差别大吗？'],
    ['08:55', 'outgoing', '我先确认你们的流程和人员数量，再给可落地的建议。'],
  ]],
];
const chatKey = (id, instance) => JSON.stringify([instance, id]);

export async function prepareWorkspaceDemo(folder, archivePath) {
  mkdirSync(folder, { recursive: true });
  mkdirSync(dirname(archivePath), { recursive: true });
  if (!existsSync(archivePath)) {
    const db = new DatabaseSync(archivePath);
    try {
      db.exec("create table conversations (conversation_id text primary key, display_name text, conversation_type text)");
      db.exec("create table messages (stable_message_id text primary key, source_instance_id text, conversation_id text, sent_at text, direction text, message_type text, body_text text)");
      const insertConversation = db.prepare("insert into conversations values (?, ?, 'direct')");
      const insertMessage = db.prepare("insert into messages values (?, ?, ?, ?, ?, 'text', ?)");
      for (const [id, instance, name, messages] of threads) {
        insertConversation.run(id, name);
        messages.forEach(([clock, direction, body], i) => insertMessage.run(id + '-m' + i, instance, id, dateTime(clock), direction, body));
      }
    } finally {
      db.close();
    }
    const demoCases = [{
      id: 'timing-success', title: '赶在内部演示前确认试用范围', outcome: '有推进',
      situation: '客户给出下周演示时间，试用人员和权限还待确认。',
      action: '先对齐人员与角色，再根据现有排期给出可行范围。',
      lesson: '拿到演示日期后，先确认首批人数和要看的流程，再请交付方核实开通时间。',
      tags: ['试用', '演示', '权限'], status: 'published', reviewedAt: dateTime('08:00'),
    }, {
      id: 'timing-loss', title: '排期未核实就承诺交付日', outcome: '已流失',
      situation: '客户要求在内部演示前拿到试用。可安排的排期尚未核实。',
      action: '销售先给出确定日期，之后才发现时间冲突。客户停止推进。',
      lesson: '给明确的答复时点，等排期确认后再承诺开通日期。',
      tags: ['排期', '演示'], status: 'published', reviewedAt: dateTime('08:20'),
    }];
    writeFileSync(join(folder, 'chat-workspace.json'), JSON.stringify({
      bindings: [
        { leadId: 'demo-01', chatKey: chatKey('thread-01', 'desktop-a') },
        { leadId: 'demo-02', chatKey: chatKey('thread-02', 'desktop-b') },
        { leadId: 'demo-05', chatKey: chatKey('thread-05', 'desktop-a') },
      ],
      analyses: [],
      cases: demoCases,
    }, null, 2), 'utf8');
    writeFileSync(join(folder, 'chat-product-notes.json'), JSON.stringify([
      { title: '试用流程', body: '记录试用人数、角色和期望日期。开通时间由交付确认后再回复。' },
    ]), 'utf8');
  }
  const leadsPath = join(folder, 'leads.json');
  if (!existsSync(leadsPath)) writeFileSync(leadsPath, JSON.stringify(leads, null, 2), 'utf8');
  const loadLeads = () => JSON.parse(readFileSync(leadsPath, 'utf8'));
  const workspace = createChatWorkspace({ folder, archivePath, loadLeads, generate: simulateWorkspaceAnalysis, demo: true });
  const analyses = JSON.parse(readFileSync(join(folder, 'chat-workspace.json'), 'utf8')).analyses;
  for (const kind of ['portrait', 'reply']) {
    if (analyses.some(item => item.kind === kind && item.leadId === 'demo-01')) continue;
    const result = await workspace(new Request('http://127.0.0.1/api/sales/chat-workspace?actor=manager', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: kind, leadId: 'demo-01' }),
    }));
    if (!result.ok) throw new Error('Preview fixture initialization failed: ' + result.status);
  }
  return workspace;
}

export function simulateWorkspaceAnalysis({ kind, target, messages, followups, cases }) {
  const latest = target || messages.findLast(item => item.direction === 'incoming');
  const timing = latest?.text.includes('演示') || latest?.text.includes('周五');
  const reference = latest ? [latest.id] : [];
  const evidence = [...reference, ...messages.filter(item => item.id !== latest?.id).slice(-1).map(item => item.id)];
  if (kind === 'portrait') {
    const needs = timing
      ? ['给运营和交付两个组的 12 位同事试用。', '主管看团队汇总，销售仅看本人客户。']
      : [latest?.text || '等客户明确需要验证的范围。'];
    return {
      summary: timing ? '客户正在安排团队试用，准备下周一内部演示。已明确人数和期望启动日期，角色分配仍待确认。' : '客户正在确认可先试用的范围。',
      approach: timing ? '核对角色和人数，确认开通排期后回复。' : '让客户说清最想验证的流程，约一个回复时间。',
      portrait: {
        intent: timing ? '高' : '未知', urgency: timing ? '高' : '未知', budget: '未提及', decisionMaker: '未提及',
        needs, objections: timing ? ['周五前能否开通，赶上下周一演示。'] : [],
      },
      evidence, model: '演练回放',
    };
  }
  if (timing) {
    return {
      summary: '客户希望周五前给 12 位同事开放试用，供下周一内部演示。还需确认主管和销售的试用权限。',
      approach: '先复述试用安排，问清两类账号的人数。核实开通排期后，再给客户明确答复。',
      draft: '明白，你们计划周五前给 12 位同事试用，下周一拿去演示。方便告诉我主管和销售各几位吗？我按这个范围核一下权限和排期，确认后再给你答复。',
      strength: '销售已问到具体试用时间，也记下了主管看汇总、销售看本人客户的权限需求。',
      gap: '试用人员还没有按角色拆清楚。确认人数后再协调开通会更准确。',
      evidence, model: '演练回放',
    };
  }
  return {
    summary: latest?.text || followups[0]?.text || '目前要先确认客户希望推进的范围。',
    approach: cases.length ? '核对当前需求，再按案例里的适用条件确认下一步。' : '先复述客户提到的需求，再问一个能确定范围的问题。',
    draft: '收到，我先把你刚才提到的需求记下来。为了给你更贴合的方案，方便说一下这次最想先验证哪一个流程吗？',
    strength: kind === 'review' ? '以客户明确提出的需求作为下一轮确认的依据。' : '',
    gap: kind === 'review' ? '可以把待确认的问题收成一句，并约好反馈时间。' : '',
    evidence, model: '演练回放',
  };
}

