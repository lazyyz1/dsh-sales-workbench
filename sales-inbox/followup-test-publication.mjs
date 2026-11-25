import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { RequestError } from './core/request-error.mjs';
import { updateChronologicalDoc } from './followup-chronological-doc.mjs';

const exec = promisify(execFile);
const check = (condition, message, status = 409) => {
  if (!condition) throw new RequestError(status, message);
};
const atom = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,150}$/.test(value);
const names = { key: '同步键', name: '客户称呼', progress: '最新跟进情况', link: '跟进档案' };
const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const stamp = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Singapore', year: 'numeric', month: '2-digit',
  day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const time = value => Number.isFinite(Date.parse(value)) ? stamp.format(new Date(value)) : '时间待核对';
const knownLink = value => typeof value === 'string' ?
  value.match(/https:\/\/[a-z0-9.-]+\/docx\/[A-Za-z0-9]+/i)?.[0] : value?.link;
const formatText = (value, length) => value?.length > length ? value.slice(0, length - 1) + '…' : (value || '');
const heading = value => '<h1>' + escape(value) + '</h1>';

function prepareSnapshot(snapshot) {
  const notes = snapshot.notes.filter(note => !snapshot.selectionMode || note.selected).sort((a, b) => (a.at || '').localeCompare(b.at || ''));
  const active = snapshot.picture.purchases.find(item => item.id === snapshot.picture.activePurchaseId);
  const latest = kind => notes.filter(note => !note.correction).flatMap(note => note[kind]).sort((a, b) => a.at.localeCompare(b.at)).at(-1);
  const customer = latest('customer');
  const sale = latest('sales');
  const latestMemo = notes.at(-1);
  const parts = [active?.name];
  if (latestMemo?.correction) parts.push('人工修正 ' + (latestMemo.correction.text || '已清空'));
  else {
    if (customer?.text) parts.push('客户「' + formatText(customer.text, 60) + '」');
    if (sale?.text) parts.push('销售「' + formatText(sale.text, 62) + '」');
  }
  const advice = snapshot.recommendation;
  if (advice) {
    const timing = advice.time && ({ activation: '建议激活', review: '内部回看', appointment: '已确认预约', plan: '已保存内部计划' })[advice.time.type];
    parts.push('跟进建议 ' + advice.label + (timing ? ' · ' + timing + ' ' + advice.time.date : ''));
  }
  const progress = parts.filter(Boolean).join('｜') || snapshot.progress?.text || snapshot.picture.stage;
  const timeline = notes.slice(-8).map(note => {
    const source = note.customer[0] || note.sales[0] || note.results[0];
    return { at: time(source?.at || note.at), speaker: source?.from || '跟进记录',
      label: note.correction ? '人工修正' : note.customer.length ? '客户沟通' : '销售跟进',
      detail: formatText(note.correction ? note.correction.text || '已人工清空' : source?.text, 31) };
  });
  return { notes, active, progress, timeline };
}

function render(snapshot, content, marker, rowUrl, graphic) {
  const { notes, active, progress, timeline } = content;
  const latestReview = notes.findLast(note => note.reviewHistory?.[0] && !note.reviewHistory[0].stale)?.reviewHistory[0];
  const actionType = { appointment: '客户已约定', internal: '内部安排', plan: '销售计划' };
  const actions = snapshot.picture.actions.map(item => (actionType[item.type] || '行动') + ' · ' + item.text);
  const suggestion = notes.findLast(item => item.suggestion)?.suggestion;
  if (latestReview?.next) actions.push('复盘建议 · 待确认 · ' + latestReview.next);
  else if (suggestion) actions.push('AI 建议 · 未执行 · ' + suggestion.replace(/^尚未执行[：:]?/, ''));
  const list = values => values.length ? '<ul>' + values.map(value => '<li>' + escape(value) + '</li>').join('') + '</ul>'
    : '<p>待补充</p>';
  const advice = snapshot.recommendation;
  const timing = advice?.time && ({ activation: '建议激活日', review: '内部回看日', appointment: '已确认预约', plan: '已保存内部计划' })[advice.time.type];
  const evaluation = advice ? [
    heading('跟进判断'),
    list([advice.label + ' · ' + advice.why, '卡点 · ' + advice.blocker, '建议 · ' + advice.action,
      timing && timing + ' · ' + (advice.time.at ? time(advice.time.at) : advice.time.date)].filter(Boolean)),
    ...(advice.evidence.length ? [list(advice.evidence.map(item => item.label + ' · ' + time(item.at) + '　「' + item.text + '」'))] : []),
    '<p>建议日期口径 · ' + escape(advice.asOf) + '</p>',
  ] : [];
  const meetings = notes.slice(-8).reverse().flatMap(note => {
    const records = note.correction ? ['人工修正 · ' + (note.correction.text || '已人工清空')] :
      [...note.customer.slice(0, 2), ...note.sales.slice(0, 1)].map(item =>
        time(item.at) + ' · ' + item.from + '　「' + item.text + '」');
    const review = note.reviewHistory?.[0];
    const evaluation = review ? [
      '<p><b>本次 AI 复盘</b> · ' + escape(time(review.at) + (review.stale ? ' · 待更新' : '')) + '</p>',
      list([review.effective && '做得好 · ' + review.effective, review.gap && '可改进 · ' + review.gap,
        review.next && '下次建议（待确认） · ' + review.next].filter(Boolean)),
      list(review.evidence.slice(0, 2).map(item => '复盘依据 · ' + time(item.at) + ' · 「' + item.text + '」')),
    ] : [];
    return ['<h2>' + escape(time(note.at) + ' · ' + note.channel) + '</h2>', list(records), ...evaluation];
  });
  return [
    '<p>' + escape(marker) + '</p>',
    '<p>负责人 ' + escape(snapshot.owner.name) + ' · 覆盖 ' + snapshot.coverage.done + '/' + snapshot.coverage.total +
      ' 组 ｜ <a href="' + escape(rowUrl) + '">查看测试表原行</a></p>',
    '<callout emoji="📌" background-color="light-blue" border-color="blue"><p><b>当前跟进</b></p><p>' + escape(progress) + '</p></callout>',
    ...evaluation, heading('下一步') + list(actions),
    heading('沟通回顾') + (graphic ? '<img path="@./timeline.png" width="720" height="' +
      Math.round((152 + timeline.length * 110) * 720 / 1360) + '" caption="按企微原消息时间排列，UTC+8。"/>' :
      list(timeline.map(item => [item.at, item.label, item.detail].join(' · ')))),
    heading('购买事项') + '<p>' + escape(active?.name || '待判断') + ' · 正式评级 ' + escape(active?.grade || '待确认') + '</p>',
    heading('沟通记录与复盘'), ...meetings,
  ].join('\n');
}

export function createFollowupTestPublication({ storage, folder, readConfig, readOriginal, readSnapshot, checkInput,
  harness, expectedRow = () => null, env, execute = exec, now = Date.now }) {
  const records = storage.doc('customer-followup-test-publications');
  const running = new Set();
  const dir = join(folder, 'followup-publication-test');
  const cli = () => env.DSH_SALES_LARK_CLI_JS ||
    join(env.APPDATA || '.', 'npm', 'node_modules', '@larksuite', 'cli', 'scripts', 'run.js');
  function target() {
    const config = readConfig();
    const source = readOriginal();
    if (config?.enabled !== true || !atom(source.base) || !atom(source.table) || config.base !== source.base ||
        config.table !== source.table || source.keyField !== names.key) return null;
    try {
      const origin = new URL(source.url).origin;
      if (!/^https:\/\/[a-z0-9-]+\.feishu\.cn$/i.test(origin)) return null;
      return { base: source.base, table: source.table, origin, id: source.base + '|' + source.table };
    } catch { return null; }
  }
  const identity = (target, customer) => target.id + '|' + customer;
  function status(customer, version) {
    const where = target();
    if (!where || !harness?.runPublication || !existsSync(cli())) return {};
    const record = records.get(identity(where, customer));
    const published = record?.receipt;
    return { available: true, ...(published && { receipt: { url: published.url, at: published.at,
      version: published.version, current: version === published.version } }) };
  }
  async function command(cwd, args) {
    try {
      const { stdout } = await execute(process.execPath, [cli(), ...args, '--as', 'user'],
        { cwd, windowsHide: true, timeout: 27000, maxBuffer: 2 * 1024 * 1024 });
      const result = JSON.parse(stdout);
      if (!result.ok || !result.data) throw new Error();
      return result.data;
    } catch (error) {
      throw new RequestError(502, error?.code === 'ENOENT' ? '主机未找到飞书 CLI' : '飞书没有确认本次写入，请核对原表权限后重试');
    }
  }
  async function write(customer, snapshot, where, cwd, ensureCurrent) {
    const id = identity(where, customer);
    const args = ['--base-token', where.base, '--table-id', where.table];
    const testBase = await command(cwd, ['base', '+base-get', '--base-token', where.base]);
    check(testBase.base?.name === '销售客资流转 · 专用测试', '发布范围须为原专用测试 Base');
    const readRow = () => command(cwd, ['base', '+record-list', ...args, '--limit', '2', '--format', 'json',
      ...Object.values(names).flatMap(field => ['--field-id', field]), '--filter-json',
      JSON.stringify({ logic: 'and', conditions: [[names.key, '==', customer]] })]).then(result => {
      check(!result.has_more && result.record_id_list?.length === 1 && result.data?.length === 1, '未匹配唯一的飞书原行');
      const values = Object.fromEntries(result.fields.map((name, index) => [name, result.data[0][index]]));
      check(values[names.key] === customer && atom(result.record_id_list[0]), '同步键与客户不一致');
      return { id: result.record_id_list[0], values };
    });
    const before = await readRow();
    const content = prepareSnapshot(snapshot);
    const prior = records.get(id) || {};
    if (prior.receipt?.version === snapshot.version) content.progress = prior.receipt.progress;
    const previousRow = expectedRow(customer);
    check(!previousRow?.recordId || previousRow.recordId === before.id, '原行与已知客户绑定不一致');
    check(!prior.receipt?.row || prior.receipt.row === before.id, '原行与之前发布回执不一致');
    const baseline = prior.receipt?.progress ?? previousRow?.confirmedFields?.[names.progress];
    check(!before.values[names.progress] || before.values[names.progress] === baseline ||
      before.values[names.progress] === content.progress, '飞书跟进栏已有内容，需先核对人工修改');
    check(!before.values[names.name] || before.values[names.name] === snapshot.name, '飞书客户名称已被修改');
    const currentLink = knownLink(before.values[names.link]);
    check(!before.values[names.link] || currentLink?.startsWith(where.origin + '/docx/'), '原行档案链接需要核对');
    const list = await command(cwd, ['base', '+base-block-list', '--base-token', where.base, '--type', 'docx']);
    const title = '【联调】' + snapshot.name + ' · 跟进纪要';
    const match = list.blocks.find(block => atom(block.docx_token) && currentLink === where.origin + '/docx/' + block.docx_token);
    let binding = prior.binding || (match && { id: match.id, token: match.docx_token });
    if (binding) check(list.blocks.some(block => block.id === binding.id && block.docx_token === binding.token),
      '已绑定的文档不在测试 Base 内');
    if (!binding) {
      check(!currentLink, '原档案链接不在测试 Base');
      check(!prior.creating && !list.blocks.some(block => block.name === title), '原文档创建结果待核对');
      ensureCurrent();
      records.set(id, { ...prior, creating: true });
      const { block } = await command(cwd, ['base', '+base-block-create', '--base-token', where.base, '--type', 'docx', '--name', title]);
      check(atom(block?.id) && atom(block.docx_token), '飞书文档创建结果待核对');
      binding = { id: block.id, token: block.docx_token };
    }
    records.set(id, { ...prior, creating: false, binding });
    const url = where.origin + '/docx/' + binding.token;
    check(!currentLink || currentLink === url, '原档案链接已变化');
    const marker = '3083 已保存档案版本 ' + snapshot.version.slice(0, 16);
    const readDoc = async () => (await command(cwd, ['docs', '+fetch', '--doc', url, '--doc-format', 'xml',
      ...(snapshot.selectionMode ? ['--detail', 'with-ids'] : [])])).document;
    let doc = await readDoc();
    check(doc?.document_id === binding.token && typeof doc.content === 'string', '飞书正文未核对');
    const rowUrl = where.origin + '/base/' + where.base + '?table=' + where.table + '&record=' + before.id;
    let overviewProof = prior.overviewProof;
    const graphic = process.platform === 'win32' && content.timeline.length > 0;
    if (snapshot.selectionMode) {
      const update = async (version, commandName, position, xml) => {
        ensureCurrent();
        writeFileSync(join(cwd, 'doc.xml'), xml);
        const result = await command(cwd, ['docs', '+update', '--doc', url, '--command', commandName, ...position,
          '--revision-id', String(version.revision_id), '--doc-format', 'xml', '--content', '@./doc.xml']);
        check(result.result === 'success' && !result.warnings?.length, '部分正文未成功写入');
      };
      ({ doc, overviewProof } = await updateChronologicalDoc({ snapshot, progress: content.progress,
        rowUrl, doc, readDoc, update, overviewProof }));
      records.set(id, { ...prior, creating: false, binding, overviewProof });
    } else if (!doc.content.includes(marker)) {
      ensureCurrent();
      if (graphic) {
        writeFileSync(join(cwd, 'draft.json'), JSON.stringify({ timeline: content.timeline }));
        const script = fileURLToPath(new URL('./followup-test-graphic.ps1', import.meta.url));
        await execute('pwsh.exe', ['-NoProfile', '-NonInteractive', '-File', script], { cwd, windowsHide: true, timeout: 23000 });
      }
      writeFileSync(join(cwd, 'doc.xml'), render(snapshot, content, marker, rowUrl, graphic));
      ensureCurrent();
      const update = await command(cwd, ['docs', '+update', '--doc', url, '--command', 'block_insert_after', '--block-id', '0',
        '--revision-id', String(doc.revision_id),
        '--doc-format', 'xml', '--content', '@./doc.xml']);
      check(update.result === 'success' && !update.warnings?.length, '部分正文未成功写入');
      doc = await readDoc();
    }
    if (!snapshot.selectionMode) check(doc.content.includes(marker) && (!graphic || doc.content.includes('<img')), '飞书正文版本或图片尚未读回');
    ensureCurrent();
    const prewrite = await readRow();
    check(prewrite.id === before.id && JSON.stringify(prewrite.values) === JSON.stringify(before.values), '原行刚有修改，请核对后重试');
    if (before.values[names.progress] !== content.progress || currentLink !== url || !before.values[names.name]) {
      const fields = { [names.progress]: content.progress, [names.link]: '[查看跟进纪要](' + url + ')',
        ...(!before.values[names.name] && { [names.name]: snapshot.name }) };
      writeFileSync(join(cwd, 'fields.json'), JSON.stringify(fields));
      await command(cwd, ['base', '+record-upsert', ...args, '--record-id', before.id, '--json', '@./fields.json']);
    }
    const confirmed = await readRow();
    check(confirmed.id === before.id && confirmed.values[names.progress] === content.progress &&
      knownLink(confirmed.values[names.link]) === url && confirmed.values[names.name] === snapshot.name, '飞书原行尚未读回');
    const receipt = { url, row: before.id, at: new Date(now()).toISOString(), version: snapshot.version, progress: content.progress };
    records.set(id, { binding, receipt, ...(overviewProof && { overviewProof }) });
    return receipt;
  }
  async function publish(customer, expectedVersion) {
    const where = target();
    check(where && harness?.runPublication && existsSync(cli()), '飞书测试发布暂不可用');
    const snapshot = readSnapshot(customer);
    check(snapshot?.version && snapshot.version === expectedVersion && snapshot.coverage.pending === 0, '请先整理并保存当前档案');
    const current = checkInput(customer);
    check(current && !current.identityPending && current.owner === snapshot.owner.id, '客户归属或聊天关联待核对');
    const signal = AbortSignal.timeout(76000);
    const ensureCurrent = () => {
      signal.throwIfAborted();
      const again = checkInput(customer);
      check(again?.inputVersion === current.inputVersion && !again.identityPending && again.owner === current.owner &&
        readSnapshot(customer)?.version === snapshot.version && target()?.id === where.id, '资料或发布范围有更新，请重新整理');
    };
    const id = identity(where, customer);
    check(!running.has(id), '本客户正在发布，请稍后查看');
    running.add(id);
    let cwd;
    try {
      mkdirSync(dir, { recursive: true });
      cwd = mkdtempSync(join(dir, 'operation-'));
      let verified;
      let rejection;
      const trace = await harness.runPublication(async () => {
        if (verified) return verified;
        try {
          ensureCurrent();
          verified = await write(customer, snapshot, where, cwd, ensureCurrent);
          return { url: verified.url, version: verified.version, verified: true };
        } catch (error) {
          rejection = error;
          throw error;
        }
      }, signal);
      if (!verified && rejection instanceof RequestError) throw rejection;
      check(verified && trace?.sessionId, 'Harness 未返回飞书发布回执', 502);
      const existing = records.get(id);
      if (existing?.receipt?.version === verified.version) records.set(id, { ...existing, trace });
      return { ...status(customer, snapshot.version), published: true };
    } finally {
      running.delete(id);
      if (cwd && dirname(resolve(cwd)) === resolve(dir)) rmSync(cwd, { recursive: true, force: true });
    }
  }
  return { status, publish };
}
