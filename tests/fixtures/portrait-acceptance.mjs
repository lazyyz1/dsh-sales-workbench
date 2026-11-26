import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { createAiShadow } from '../../sales-inbox/ai-shadow.mjs';
import { createChatWorkspace } from '../../sales-inbox/chat-workspace.mjs';
import { createCustomerAnalysis } from '../../sales-inbox/customer-analysis.mjs';
import { allDossierFields, createCustomerDossiers } from '../../sales-inbox/customer-dossier.mjs';
import { createCustomerMaster } from '../../sales-inbox/customer-master.mjs';
import { createLocalWeComChats } from '../../sales-inbox/local-wecom-chats.mjs';
import { businessDate, createSalesDaily } from '../../sales-inbox/sales-daily.mjs';
import { createGradeSuggestions, gradeSignalLabels } from '../../sales-inbox/sales-grading.mjs';
import { workbenchFor } from '../../sales-inbox/store/index.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
export const acceptanceDate = '2026-11-24';
export const sampleChat = (index, text, direction = 'incoming', at = Date.parse(acceptanceDate + 'T09:00:00+08:00')) =>
  ({ id: hash('portrait-acceptance-' + index), text, direction, at: new Date(at + index * 1000).toISOString() });
export const historicalChats = () => [
  sampleChat(0, '我们公司叫星河培训学校，2个校区、20名老师、300个学生，2025年流水300万，机构位于杭州市，预算5万。'),
  sampleChat(1, '不要电话联系。'),
  sampleChat(2, '周一联系。'),
  sampleChat(3, '我们需要招生系统。'),
  sampleChat(4, '需与合伙人共同决定。'),
  ...Array.from({ length: 126 }, (_, index) => sampleChat(index + 5, '收到。')),
];

export function createPortraitAcceptance(folder, options = {}) {
  let lead = { id: 'portrait-customer', name: '星河培训学校（验收）', owner: { id: 'sales-fixture', name: '验收销售' },
    source: '企微本机会话', wecom: true, events: [], grade: 'B', enteredAt: historicalChats()[0].at, ...options.lead };
  const file = name => join(folder, name + '.json');
  const now = () => Date.parse(acceptanceDate + 'T20:00:00+08:00');
  const storage = workbenchFor(folder);
  const ai = createAiShadow({ storage, now });
  const local = createLocalWeComChats(folder, { now, trackDossier: true });
  const calls = [];
  const remote = { '同步键': lead.id, '客户 ID': lead.id };
  let writes = 0;
  const readMessages = customer => workspace.readMessages(customer);
  async function generate(input) {
    calls.push(input);
    const facts = input.messages.flatMap(message => message.text.includes('机构位于杭州市') ?
      [{ field: 'region', ref: message.ref, quote: '机构位于杭州市', value: '杭州市' }] : []);
    if (input.evidenceOnly) return { ...(await options.history?.(input)), result: { facts }, model: 'fixture' };
    const plain = { status: 'none', confidence: 'high', reason: '无相应记录', evidence: [] };
    const nextAction = options.nextAction || '周一致电确认需求';
    const result = {
      dossier: Object.fromEntries(Object.keys(allDossierFields).map(key => [key, facts.filter(item => item.field === key)])),
      gradeSignals: { ...Object.fromEntries(Object.keys(gradeSignalLabels).map(key => [key, []])), missing: [], nextAction },
      days: input.days.map(({ date }) => ({ date, communication: { ...plain, status: 'effective',
        evidence: [input.messages.find(item => item.from === '客户')?.ref || 'M1'] },
        appointment: { ...plain, acceptedAt: '', scheduledAt: '', acceptedRef: '', timeRefs: [] },
        diagnosis: { ...plain, completedOn: '', completedRef: '', findingRef: '' } })),
      portrait: { summary: '客户预算5万，按报价安排。', intent: '高', urgency: '未知', budget: '5万',
        decisionMaker: '需与合伙人共同决定', nextAction, needs: ['招生系统'], objections: [],
        talkingPoints: [nextAction], tags: [], risks: [], evidence: [], confidence: 'medium' }, nextAction,
    };
    await options.portrait?.(input, result);
    if (options.purchaseItems) result.purchaseItems = options.purchaseItems(input, result);
    return { result, model: 'fixture' };
  }
  const dossiers = createCustomerDossiers({ file: file('customer-dossiers'), readMessages, fieldVersion: options.fieldVersion || 'fixture-v1', generate });
  const analysis = createCustomerAnalysis({ folder, readMessages, readContext: (customer, persist) => workspace.readAnalysisContext(customer, persist),
    refreshLead: id => id === lead.id ? lead : null, fieldVersion: options.fieldVersion || 'fixture-v1', dossiers,
    dateFor: businessDate, now, generate, model: () => 'fixture', commitFiles: local.commitCustomerAnalysis, ai,
    enablePurchases: Boolean(options.purchaseItems) });
  const gradeSuggestions = createGradeSuggestions({ file: file('sales-grade-suggestions'), readMessages,
    unifiedAnalysis: () => analysis, enablePurchases: Boolean(options.purchaseItems) });
  const workspace = createChatWorkspace({ folder, archivePath: file('absent'), loadLeads: () => [lead], localWeCom: local,
    unifiedAnalysis: () => analysis, dossierFor: dossiers.view,
    generate: async () => ({ summary: '客户需要看资料', approach: '文字核对', draft: '我可以先发您一份资料。' }) });
  const master = createCustomerMaster({ file: file('customer-dossier-sync'), table: 'fixture', url: 'https://example.test/?table=fixture',
    original: true, loadLead: id => id === lead.id ? lead : null, loadSuggestion: () => null, dateFor: businessDate,
    loadPurchaseRating: gradeSuggestions.rating,
    dossierFor: dossiers.view, readMessages, loadPortrait: customer => {
      const latest = analysis.latest(customer);
      return latest && { ...latest, stale: latest.signature !== analysis.signature(customer) };
    }, async callFeishu(action, args) {
      if (action === '+record-upsert') { writes++; Object.assign(remote, JSON.parse(args[args.indexOf('--json') + 1])); return {}; }
      const fields = args.flatMap((part, index) => part === '--field-id' ? [args[index + 1]] : []);
      return { fields, record_id_list: ['recFixture'], data: [fields.map(name => remote[name])] };
    } });
  const daily = createSalesDaily({ loadLeads: () => [lead], peopleFor: () => [lead.owner], readMessages, now, ai,
    updateLead: (_id, change) => (lead = change(lead)),
    transaction: storage.transaction, dossiers, customerMaster: master, gradeSuggestions });
  const request = (path, body) => new Request('http://127.0.0.1' + path, body ? { method: 'POST',
    headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
  return { storage, ai, calls, dossiers, analysis, workspace, master, remote, get writes() { return writes; },
    get lead() { return lead; }, readMessages,
    overwriteLead(changes) { lead = { ...lead, ...changes }; },
    async ingest(messages) {
      let result;
      for (let offset = 0; offset < messages.length; offset += 100) {
        result = await local.receive(request('/local-wecom', { leadId: lead.id, source: hash('fixture-source'),
          messages: messages.slice(offset, offset + 100) }), lead.owner.id, () => [lead]);
        if (!result.ok) break;
      }
      return result;
    },
    chat: (body, actor = lead.owner.id) => workspace(request('/chat?lead=' + lead.id, body && { leadId: lead.id, ...body }), actor),
    daily: (body, query = '', actor = lead.owner.id) =>
      daily(request('/daily' + query, body && { id: lead.id, ...body }), actor),
    edit: changes => dossiers.edit(lead, lead.owner.id, { version: dossiers.view(lead).version, changes }),
    organize: opts => dossiers.organize(lead, () => lead, opts),
  };
}
