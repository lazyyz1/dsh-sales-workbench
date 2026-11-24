import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// These are fingerprints of the retired generators, not customer-name filters.
const workspaceEnteredAt = '2026-11-18T08:00:00+08:00';
const workspaceOwners = new Map([
  ['demo-01', 'wei'], ['demo-02', 'luo'], ['demo-03', 'luo'],
  ['demo-04', 'wei'], ['demo-05', 'wei'], ['demo-06', 'luo'],
]);
const fixtureCases = [{
  id: 'timing-success', title: '赶在内部演示前确认试用范围', outcome: '有推进',
  situation: '客户给出下周演示时间，试用人员和权限还待确认。',
  action: '先对齐人员与角色，再根据现有排期给出可行范围。',
  lesson: '拿到演示日期后，先确认首批人数和要看的流程，再请交付方核实开通时间。',
  tags: ['试用', '演示', '权限'],
}, {
  id: 'timing-loss', title: '排期未核实就承诺交付日', outcome: '已流失',
  situation: '客户要求在内部演示前拿到试用。可安排的排期尚未核实。',
  action: '销售先给出确定日期，之后才发现时间冲突。客户停止推进。',
  lesson: '给明确的答复时点，等排期确认后再承诺开通日期。',
  tags: ['排期', '演示'],
}];
const retiredFiles = [
  'daily-feishu-simulation.json', 'feishu-manual-test.json', 'feishu-manual-test.json.projection',
  // This retired worker's delivery log can describe REAL customers. Archive the
  // log only; never use it as evidence to delete the customers or their messages.
  'wecom-test-notices.json',
].flatMap(name => [name, name + '.tmp']);
const reviewFiles = ['communication-reviews.json', 'appointment-reviews.json', 'diagnosis-reviews.json'];
const knownFiles = new Set([
  'leads.json', 'lead.json', 'chat-workspace.json', 'chat-product-notes.json',
  'sales-grade-suggestions.json', 'customer-master-sync.json', 'personnel-feishu-sync.json',
  ...reviewFiles, ...retiredFiles,
]);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const realImport = lead => Boolean(lead?.wecom || lead?.localWeComImported ||
  /^(?:WECOM-|local-wecom-)/.test(lead?.id || ''));
const exactCase = item => object(item) && fixtureCases.some(fixture =>
  Object.entries(fixture).every(([key, value]) => JSON.stringify(item[key]) === JSON.stringify(value)));
const fixtureKnowledge = item => object(item) && item.title === '试用流程' &&
  item.body === '记录试用人数、角色和期望日期。开通时间由交付确认后再回复。';

/**
 * Remove only identifiable legacy simulation data before opening business stores.
 * Every changed file is backed up byte-for-byte before ANY active file changes.
 * Unknown records and real imports are retained. This function never opens a
 * SQLite database or calls a remote service; external Feishu rows need a separate,
 * explicitly scoped cleanup. Re-running it does not skip newly reintroduced data.
 */
export function cleanupLegacySimulation(folder) {
  const result = { changed: false, backupDirectory: null, removedLeadIds: [], changedFiles: [], warnings: [] };
  if (!existsSync(folder)) return result;
  const files = new Map();
  const next = new Map();
  const reasons = new Map();
  const archive = new Set();
  const warn = (name, message) => result.warnings.push(name + ': ' + message);

  // Two retired preview modules accepted caller-selected JSON filenames. Their
  // reserved top-level state keys are recognized even in a mixed store, without
  // removing any other key or recursively scanning archives/backups.
  for (const name of readdirSync(folder).filter(name => knownFiles.has(name) || name.endsWith('.json'))) {
    const path = join(folder, name);
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink()) {
      if (knownFiles.has(name)) warn(name, '不是普通文件，已保留');
      continue;
    }
    const raw = readFileSync(path);
    const file = { raw, mode: stat.mode & 0o777 };
    files.set(name, file);
    if (retiredFiles.includes(name)) archive.add(name);
    try {
      file.value = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''));
      next.set(name, file.value);
    } catch {
      if (knownFiles.has(name) && !archive.has(name)) warn(name, 'JSON 无法解析，已保留');
    }
  }
  const edit = (name, value, reason) => {
    if (JSON.stringify(next.get(name)) === JSON.stringify(value)) return;
    next.set(name, value);
    reasons.set(name, [...(reasons.get(name) || []), reason]);
  };

  const manualFixture = next.get('feishu-manual-test.json');
  const fixtureLeadIds = new Set();
  const fixtureEmployeeIds = new Set();
  if (object(manualFixture) && /^TEST-3083-[0-9a-f]{8}-[0-9a-f]{3}-CUSTOMER$/.test(manualFixture.lead?.id || '') &&
      manualFixture.person?.id === manualFixture.lead.id.replace(/-CUSTOMER$/, '-SALES') &&
      manualFixture.lead.owner?.id === manualFixture.person.id) {
    fixtureLeadIds.add(manualFixture.lead.id);
    fixtureEmployeeIds.add(manualFixture.person.id);
  }
  function synthetic(lead) {
    if (!object(lead) || typeof lead.id !== 'string') return false;
    const owner = workspaceOwners.get(lead.id);
    const known = lead.feishuPilot === true || fixtureLeadIds.has(lead.id) ||
      (lead.id === 'DEMO-001' && lead.source === '企业微信 · 模拟') ||
      (owner && lead.enteredAt === workspaceEnteredAt && lead.source === '企业微信' &&
        (lead.initialOwnerId ?? lead.owner?.id) === owner);
    if (known && realImport(lead)) {
      warn('leads', '同一记录同时有真实导入和演练标记，已保留供核对');
      return false;
    }
    return Boolean(known);
  }

  const removed = new Set(fixtureLeadIds);
  const retainedIds = new Set();
  const retainedOwnerIds = new Set();
  const leads = next.get('leads.json');
  if (Array.isArray(leads)) {
    const retained = leads.filter(lead => {
      if (synthetic(lead)) { removed.add(lead.id); return false; }
      if (typeof lead?.id === 'string') retainedIds.add(lead.id);
      if (typeof lead?.owner?.id === 'string') retainedOwnerIds.add(lead.owner.id);
      return true;
    });
    edit('leads.json', retained, '移除有明确旧演练来源的客户');
  } else if (files.has('leads.json') && next.has('leads.json')) {
    warn('leads.json', '不是客户数组，已保留');
  }
  const legacy = next.get('lead.json');
  if (synthetic(legacy)) {
    removed.add(legacy.id);
    archive.add('lead.json');
  } else if (typeof legacy?.id === 'string') {
    retainedIds.add(legacy.id);
    if (typeof legacy.owner?.id === 'string') retainedOwnerIds.add(legacy.owner.id);
  }
  for (const id of retainedIds) {
    if (removed.delete(id)) warn('leads', '真/假记录共用客户 ID，保留此 ID 的派生数据供核对');
  }
  result.removedLeadIds = [...removed].sort();
  for (const id of retainedOwnerIds) fixtureEmployeeIds.delete(id);

  const notes = next.get('chat-product-notes.json');
  const workspace = next.get('chat-workspace.json');
  if (object(workspace)) {
    const analyses = Array.isArray(workspace.analyses) ? workspace.analyses : [];
    const cases = Array.isArray(workspace.cases) ? workspace.cases : [];
    const syntheticAnalysis = item => object(item) && (removed.has(item.leadId) || item.model === '演练回放');
    const analysisIds = new Set(analyses.filter(syntheticAnalysis).map(item => item.id).filter(id => typeof id === 'string'));
    const syntheticCase = item => exactCase(item) || analysisIds.has(item?.reviewId);
    const caseIds = new Set(cases.filter(syntheticCase).map(item => item.id));
    const legacyKnowledge = cases.some(exactCase) || (Array.isArray(notes) && notes.some(fixtureKnowledge));
    const generatedAnalysis = item => object(item) && typeof item.id === 'string' && typeof item.leadId === 'string' &&
      ['portrait', 'reply', 'review'].includes(item.kind);
    // Old analyses did not record complete knowledge inputs. If known demo
    // knowledge is present, invalidate generated caches; keep real evidence,
    // confirmed lead fields/events and manually curated cases about real leads.
    const invalidAnalysis = item => syntheticAnalysis(item) || (generatedAnalysis(item) && (legacyKnowledge ||
      (Array.isArray(item.references) && item.references.some(ref => caseIds.has(ref?.id)))));
    edit('chat-workspace.json', {
      ...workspace,
      ...(Array.isArray(workspace.bindings) ? { bindings: workspace.bindings.filter(item => !removed.has(item?.leadId)) } : {}),
      ...(Array.isArray(workspace.analyses) ? { analyses: analyses.filter(item => !invalidAnalysis(item)) } : {}),
      ...(Array.isArray(workspace.cases) ? { cases: cases.filter(item => !syntheticCase(item)) } : {}),
    }, legacyKnowledge ? '移除演练关联与案例；旧知识输入不可追溯，重置可重建 AI 分析缓存，保留真实人工案例'
      : '移除演练关联、生成结果、案例及受这些案例影响的生成结果');
  } else if (next.has('chat-workspace.json')) warn('chat-workspace.json', '结构无法识别，已保留');

  if (Array.isArray(notes)) {
    edit('chat-product-notes.json', notes.filter(item => !fixtureKnowledge(item)),
    '移除旧演练附带的固定产品知识');
  } else if (next.has('chat-product-notes.json')) warn('chat-product-notes.json', '结构无法识别，已保留');

  function filterStore(name, exclude, reason) {
    const data = next.get(name);
    if (object(data)) edit(name, Object.fromEntries(Object.entries(data).filter(([key, value]) => !exclude(key, value))), reason);
    else if (next.has(name)) warn(name, '结构无法识别，已保留');
  }
  filterStore('sales-grade-suggestions.json', (id, value) => removed.has(id) || value?.model === '演练回放',
    '移除演练客户的分级建议');
  filterStore('customer-master-sync.json', id => removed.has(id), '移除演练客户的本地同步状态');
  for (const name of reviewFiles) {
    filterStore(name, (key, value) => (/^\d{4}-\d{2}-\d{2}\|/.test(key) && removed.has(key.slice(11))) ||
      value?.suggestion?.model === '演练回放', '移除演练客户的日报判定与确认');
  }
  filterStore('personnel-feishu-sync.json', key => /^\d{4}-\d{2}-\d{2}\|/.test(key) && fixtureEmployeeIds.has(key.slice(11)),
    '移除独立联调销售的本地日报回执');

  for (const [name, value] of next) {
    if (!object(value) || archive.has(name)) continue;
    const preview = value['customer-master-demo'];
    const trial = value['customer-master-two-step-trial'];
    const keys = [];
    if (object(preview) && typeof preview.customerId === 'string' &&
        typeof preview.row?.id === 'string' && preview.row.id.startsWith('preview-') &&
        Array.isArray(preview.simulationHistory)) keys.push('customer-master-demo');
    if (object(trial) && Array.isArray(trial.receipts)) keys.push('customer-master-two-step-trial');
    if (keys.length) edit(name, Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key))),
      '移除旧客户主表预览或联调的专用状态键');
  }

  const plans = [...files].flatMap(([name, file]) => archive.has(name)
    ? [{ name, file, operation: 'archive', reasons: ['移出退役模拟/测试流程的专用状态'] }]
    : reasons.has(name) ? [{ name, file, operation: 'rewrite', reasons: reasons.get(name),
      content: JSON.stringify(next.get(name), null, 2) + '\n' }] : []);
  if (!plans.length) return result;

  const backupRoot = join(folder, '.real-data-backups');
  if (existsSync(backupRoot) && (!lstatSync(backupRoot).isDirectory() || lstatSync(backupRoot).isSymbolicLink())) {
    throw new Error('无法安全创建旧演练数据备份目录，清理未执行');
  }
  mkdirSync(backupRoot, { recursive: true, mode: 0o700 });
  const backupDirectory = join(backupRoot, new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID());
  mkdirSync(backupDirectory, { mode: 0o700 });
  mkdirSync(join(backupDirectory, 'files'), { mode: 0o700 });
  const manifest = { version: 1, completed: false, createdAt: new Date().toISOString(),
    removedLeadIds: result.removedLeadIds, files: plans.map(({ name, operation, reasons }) => ({ name, operation, reasons })),
    appliedFiles: [], warnings: result.warnings };
  const saveManifest = () => writeFileSync(join(backupDirectory, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', { mode: 0o600 });
  for (const { name, file } of plans) {
    const path = join(folder, name);
    if (!lstatSync(path).isFile() || lstatSync(path).isSymbolicLink() || !readFileSync(path).equals(file.raw)) {
      throw new Error('清理期间数据发生变化，请停止写入后重新启动；尚未修改活跃文件');
    }
    writeFileSync(join(backupDirectory, 'files', name), file.raw, { flag: 'wx', mode: 0o600 });
  }
  saveManifest();
  try {
    for (const plan of plans) {
      const path = join(folder, plan.name);
      if (!readFileSync(path).equals(plan.file.raw)) throw new Error('清理期间数据发生变化');
      if (plan.operation === 'archive') unlinkSync(path);
      else {
        const temporary = path + '.cleanup-' + randomUUID() + '.tmp';
        writeFileSync(temporary, plan.content, { flag: 'wx', mode: plan.file.mode });
        renameSync(temporary, path);
      }
      manifest.appliedFiles.push(plan.name);
      saveManifest();
    }
    manifest.completed = true;
    saveManifest();
  } catch (error) {
    throw new Error('旧演练数据清理未完成，原始文件已备份至 ' + backupDirectory, { cause: error });
  }
  return { ...result, changed: true, backupDirectory, changedFiles: plans.map(plan => plan.name) };
}
