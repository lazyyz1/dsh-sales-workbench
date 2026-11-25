import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeWorkbench } from '../../sales-inbox/store/index.mjs';
import { createCustomerFollowup } from '../../sales-inbox/customer-followup.mjs';
import { createFollowupPublisher, validateFollowupTarget } from '../../sales-inbox/followup-feishu.mjs';
import { businessDate } from '../../sales-inbox/sales-daily.mjs';

export const owner = { id: 'seller-one', name: '测试销售甲' };
export const secondOwner = { id: 'seller-two', name: '测试销售乙' };
export const customer = 'fixture-followup';
export const baseAt = '2026-11-25T15:30:00+08:00';
export const msg = (id, text, direction = 'incoming', at = baseAt) =>
  ({ id, text, direction, at, source: 'synthetic-wecom', senderName: direction === 'outgoing' ? owner.name : '' });
export const scope = [{
  id: 'item-a', name: '销售工作台', effective: { grade: 'A', source: 'manual' },
  candidate: { grade: 'S', status: 'ready', missing: ['报价待确认'], nextAction: '核对范围' },
  restriction: { status: 'open' }, permittedOutreach: true, fields: { budget: { value: '2万', state: 'value', manual: true } },
}];

export function fakeFeishu() {
  const nodes = new Map([['seller-node-1', { node_token: 'seller-node-1', parent_node_token: 'root-node', space_id: '100', node_type: 'origin' }],
    ['seller-node-2', { node_token: 'seller-node-2', parent_node_token: 'root-node', space_id: '100', node_type: 'origin' }]]);
  const documents = new Map();
  const table = { id: 'recFixture', fields: { 同步键: customer, 人工备注: '原表人工内容' }, linkType: 'url' };
  const calls = [];
  const errors = {};
  const fail = (slot) => { if (errors[slot]) throw errors[slot]; };
  let ids = 0;
  const trace = (op, extra = {}) => calls.push({ op, ...extra });
  return { nodes, documents, calls, errors, table,
    async node(token) { fail('node'); return nodes.get(token); },
    async children(_space, parent) { return [...nodes.values()].filter(item => item.parent_node_token === parent); },
    async create(space, parent, title) {
      trace('create', { parent, title });
      const n = ++ids;
      const node = { node_token: 'wiki-' + n, obj_token: 'doc-' + n, obj_type: 'docx', node_type: 'origin',
        space_id: space, parent_node_token: parent, title };
      nodes.set(node.node_token, node);
      documents.set(node.obj_token, { revision: 1, blocks: [{ id: 'human-note', parent: node.obj_token, type: 2,
        text: '老板人工补充', style: 'human' }], comments: ['保留评论'] });
      fail('create');
      return node;
    },
    async move(space, token, parent) {
      trace('move', { space, token, parent });
      nodes.get(token).parent_node_token = parent;
    },
    async readDoc(id) {
      fail('doc');
      const source = documents.get(id);
      if (!source) throw Object.assign(new Error('文档已删除'), { status: 404 });
      return structuredClone(source);
    },
    async append(id, revision, token, lines) {
      trace('append', { id, revision, token, lines });
      const source = documents.get(id);
      if (source.revision !== revision) throw Object.assign(new Error('文档版本已变化'), { status: 409 });
      source.blocks.push(...lines.map(text => ({ id: 'block-' + ++ids, type: 2, parent: id, text, style: 'plain' })));
      source.revision++;
      fail('append');
    },
    async patch(id, revision, token, blocks) {
      trace('patch', { id, revision, token });
      const source = documents.get(id);
      if (source.revision !== revision) throw Object.assign(new Error('文档版本已变化'), { status: 409 });
      for (const block of blocks) {
        const target = source.blocks.find(item => item.id === block.id);
        assert.ok(target.id !== 'human-note');
        target.text = block.text;
      }
      source.revision++;
      fail('patch');
    },
    async row() { fail('row'); return table.missing ? null : structuredClone(table); },
    async writeRow(_target, id, fields) {
      trace('row', { id, fields });
      fail('writeRow');
      assert.equal(id, table.id);
      Object.assign(table.fields, fields);
      fail('rowAfterWrite');
    },
  };
}

export function fixture(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-customer-followup-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const api = fakeFeishu();
  const storage = initializeWorkbench(dir);
  const target = validateFollowupTarget({ enabled: true, space: '100', rootNode: 'root-node',
    parents: { [owner.id]: 'seller-node-1', [secondOwner.id]: 'seller-node-2' }, linkField: '跟进档案', progressField: '进度摘要',
    allowMove: true, auto: true, baseUrl: 'https://fixture.feishu.cn' }, { base: 'baseFixture', table: 'tblFixture', keyField: '同步键' });
  let lead = { id: customer, name: '合成档案客户', owner, events: [], stage: '已跟进' };
  let messages = [msg('customer-1', '我们老师会漏跟进，需要一个销售工作台'), msg('seller-1', '先约时间看一下现有流程', 'outgoing')];
  let appointments = [];
  const fields = { budget: { label: '预算', value: '2万', state: 'value', manual: true } };
  let now = Date.parse(baseAt);
  let enabled = true, publishAllowed = true;
  let publisher;
  const config = {
    storage, getLead: id => id === customer ? lead : null, readMessages: () => messages,
    dossierFor: () => ({ fields }), ratingFor: () => ({ activePurchaseId: 'item-a', active: scope[0], items: scope, canFollow: true }),
    appointmentsFor: () => appointments, readTarget: () => enabled ? target : null, now: () => now, dateFor: businessDate,
    harness: options.harness,
    publish: { run: (...args) => publisher.run(...args), tick: () => publisher.tick() },
  };
  let service = createCustomerFollowup(config);
  function restorePublisher() {
    publisher = createFollowupPublisher({ storage, source: service.source, readTarget: config.readTarget, transport: () => api,
      checkInput: service.checkInput, now: () => now, canWrite: () => publishAllowed });
  }
  restorePublisher();
  return { storage, api, target, fields, get service() { return service; }, get publisher() { return publisher; },
    get lead() { return lead; }, get messages() { return messages; },
    add(...rows) { messages = [...messages, ...rows]; },
    setLead(patch) { lead = { ...lead, ...patch }; }, setAppointments(value) { appointments = value; },
    disableTarget() { enabled = false; }, readOnlyTarget() { publishAllowed = false; }, advance(ms) { now += ms; },
    restart() { service = createCustomerFollowup(config); restorePublisher(); },
    view(actor = lead.owner.id) { return service.view(customer, actor); },
    request(retry) { return service.requestTask(customer, lead.owner.id, retry); },
  };
}

export function notesFor(input) {
  return input.units.map(unit => {
    const quote = item => ({ ref: item.ref, text: item.text });
    return { unit: unit.id, customer: unit.sources.filter(item => item.from === '客户').slice(0, 2).map(quote),
      sales: unit.sources.filter(item => item.from !== '客户').slice(0, 2).map(quote), results: unit.sources.slice(0, 1).map(quote),
      blockers: [], purchaseIds: unit.sources.some(item => item.text.includes('销售工作台')) ? ['item-a'] : [] };
  });
}

export async function saveFixture(env) {
  const task = env.request(true);
  const claimed = env.service.claim(task.id);
  const input = env.service.service.context(claimed, {});
  const args = { inputVersion: input.inputVersion, notes: notesFor(input) };
  const saved = await env.service.service.save(claimed, args);
  return { task, claimed, input, args, saved };
}
