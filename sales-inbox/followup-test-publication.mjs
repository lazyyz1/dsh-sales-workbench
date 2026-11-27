import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { RequestError } from './core/request-error.mjs';
import { FeishuApiError } from './feishu-api.mjs';
import { updateChronologicalDoc } from './followup-chronological-doc.mjs';
import { createFollowupBitable, followupLinkField, followupProgressField, syncFollowupBitable } from './followup-bitable.mjs';

const exec = promisify(execFile);
const check = (condition, message, status = 409) => {
  if (!condition) throw new RequestError(status, message);
};
const atom = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,150}$/.test(value);
const keyField = '同步键';
const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const stamp = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit',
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
  harness, expectedRow = () => null, env = process.env, execute = exec, feishuTransport, now = Date.now }) {
  const records = storage.doc('customer-followup-test-publications');
  const running = new Set();
  const dir = join(folder, 'followup-publication-test');
  const cli = () => env.DSH_SALES_LARK_CLI_JS ||
    join(env.APPDATA || '.', 'npm', 'node_modules', '@larksuite', 'cli', 'scripts', 'run.js');
  const application = () => feishuTransport?.application?.();
  const cliAvailable = () => execute !== exec || existsSync(cli());
  function target() {
    const config = readConfig();
    const source = readOriginal();
    if (config?.enabled !== true || !atom(source.base) || !atom(source.table) || config.base !== source.base ||
        config.table !== source.table || source.keyField !== keyField) return null;
    try {
      const origin = new URL(source.url).origin;
      if (!/^https:\/\/[a-z0-9-]+\.feishu\.cn$/i.test(origin)) return null;
      return { base: source.base, table: source.table, origin, id: source.base + '|' + source.table,
        keyField, linkField: followupLinkField, progressField: followupProgressField };
    } catch { return null; }
  }
  const identity = (target, customer) => target.id + '|' + customer;
  function status(customer, version) {
    const where = target();
    if (!where || !harness?.runPublication || !(application() || cliAvailable())) return {};
    const record = records.get(identity(where, customer));

    const document = record?.document || record?.receipt;
    const table = !record?.tableIssue && (record?.table || record?.receipt);
    return { available: true, document: document || null, table: table ? { version: table.version, at: table.at } : null,
      tableIssue: record?.tableIssue || null, ...(document && { receipt: { url: document.url, at: document.at,
        version: document.version, current: version === document.version && version === table?.version } }) };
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
  async function write(customer, snapshot, where, cwd, ensureCurrent, app) {
    const id = identity(where, customer);
    const request = async (path, { method = 'GET', query, payload } = {}) => {
      try {
        const response = await app.authorized(path + (query ? '?' + new URLSearchParams(query) : ''), { method, payload });
        check(response?.data && typeof response.data === 'object', '飞书结果待核对', 502);
        return response.data;
      } catch (error) {
        if (error instanceof FeishuApiError) throw new RequestError(error.status, error.message);
        throw error;
      }
    };
    const basePath = '/base/v3/bases/' + encodeURIComponent(where.base) + '/blocks';
    const baseName = app ? (await request('/bitable/v1/apps/' + encodeURIComponent(where.base))).app?.name :
      (await command(cwd, ['base', '+base-get', '--base-token', where.base])).base?.name;
    check(baseName === '销售客资流转 · 专用测试', '发布范围须为原专用测试 Base');
    const api = createFollowupBitable(async (path, { method = 'GET', query, payload } = {}) => {
      if (app) return request(path, { method, query, payload });
      if (query) writeFileSync(join(cwd, 'query.json'), JSON.stringify(query));
      if (payload) writeFileSync(join(cwd, 'fields.json'), JSON.stringify(payload));
      return command(cwd, ['api', method, '/open-apis' + path, ...(query ? ['--params', '@./query.json'] : []),
        ...(payload ? ['--data', '@./fields.json'] : [])]);
    });
    const prior = records.get(id) || {};
    const content = prepareSnapshot(snapshot);
    let document = prior.document || prior.receipt;
    if (document?.version !== snapshot.version) {
      let row;
      try { row = await api.row(where, customer); } catch { /* The table receives its own independent receipt. */ }
      const currentLink = knownLink(row?.fields[where.linkField]);
      const list = app ? await request(basePath + '/list', { method: 'POST', payload: {} }) :
        await command(cwd, ['base', '+base-block-list', '--base-token', where.base, '--type', 'docx']);
      check(Array.isArray(list.blocks), '飞书测试 Base 文档列表待核对', 502);
      const blocks = app ? list.blocks.filter(block => block?.type === 'docx') : list.blocks;
      const title = '【联调】' + snapshot.name + ' · 跟进纪要';
      const match = blocks.find(block => atom(block.docx_token) && currentLink === where.origin + '/docx/' + block.docx_token);
      let binding = prior.binding || (match && { id: match.id, token: match.docx_token });
      if (binding) check(blocks.some(block => block.id === binding.id && block.docx_token === binding.token),
        '已绑定的文档不在测试 Base 内');
      if (!binding) {
        check(!currentLink, '原档案链接不在测试 Base');
        check(!prior.creating && !blocks.some(block => block.name === title), '原文档创建结果待核对');
        ensureCurrent();
        records.set(id, { ...prior, creating: true });
        const block = app ? await request(basePath, { method: 'POST', payload: { type: 'docx', name: title } }) :
          (await command(cwd, ['base', '+base-block-create', '--base-token', where.base, '--type', 'docx', '--name', title])).block;
        check(atom(block?.id) && atom(block.docx_token), '飞书文档创建结果待核对');
        binding = { id: block.id, token: block.docx_token };
      }
      records.set(id, { ...prior, creating: false, binding });
      const url = where.origin + '/docx/' + binding.token;
      const marker = '档案修订 ' + snapshot.version.slice(0, 16);
      const docPath = '/docs_ai/v1/documents/' + encodeURIComponent(binding.token);
      const readDoc = async () => {
        const result = app ? await request(docPath + '/fetch', { method: 'POST', payload: {
          format: 'xml', export_option: { export_block_id: Boolean(snapshot.selectionMode) },
        } }) : await command(cwd, ['docs', '+fetch', '--doc', url, '--doc-format', 'xml',
          ...(snapshot.selectionMode ? ['--detail', 'with-ids'] : [])]);
        check(result.document?.document_id === binding.token && typeof result.document.content === 'string' &&
          Number.isInteger(result.document.revision_id) && result.document.revision_id > 0, '飞书正文未核对');
        return result.document;
      };
      const update = async (version, commandName, position, xml) => {
        ensureCurrent();
        let result;
        if (app) {
          const payload = { format: 'xml', command: commandName, revision_id: version.revision_id, content: xml };
          for (let i = 0; i < position.length; i += 2) payload[position[i].slice(2).replaceAll('-', '_')] = position[i + 1];
          result = await request(docPath, { method: 'PUT', payload });
        } else {
          writeFileSync(join(cwd, 'doc.xml'), xml);
          result = await command(cwd, ['docs', '+update', '--doc', url, '--command', commandName, ...position,
            '--revision-id', String(version.revision_id), '--doc-format', 'xml', '--content', '@./doc.xml']);
        }
        check(result.result === 'success' && !result.warnings?.length, '部分正文未成功写入');
      };
      let doc = await readDoc();
      const rowUrl = where.origin + '/base/' + where.base + '?table=' + where.table + (row ? '&record=' + row.id : '');
      let overviewProof = prior.overviewProof;
      const graphic = !app && process.platform === 'win32' && content.timeline.length > 0;
      if (snapshot.selectionMode) {
        ({ doc, overviewProof } = await updateChronologicalDoc({ snapshot, progress: content.progress,
          rowUrl, doc, readDoc, update, overviewProof }));
        records.set(id, { ...prior, creating: false, binding, overviewProof });
      } else if (!doc.content.includes(marker) && !doc.content.includes('3083 已保存档案版本 ' + snapshot.version.slice(0, 16))) {
        ensureCurrent();
        if (graphic) {
          writeFileSync(join(cwd, 'draft.json'), JSON.stringify({ timeline: content.timeline }));
          const script = fileURLToPath(new URL('./followup-test-graphic.ps1', import.meta.url));
          await execute('pwsh.exe', ['-NoProfile', '-NonInteractive', '-File', script], { cwd, windowsHide: true, timeout: 23000 });
        }
        await update(doc, 'block_insert_after', ['--block-id', '0'], render(snapshot, content, marker, rowUrl, graphic));
        doc = await readDoc();
      }
      if (!snapshot.selectionMode) check((doc.content.includes(marker) || doc.content.includes('3083 已保存档案版本 ' + snapshot.version.slice(0, 16))) && (!graphic || doc.content.includes('<img')), '飞书正文版本或图片尚未读回');
      ensureCurrent();
      document = { url, at: new Date(now()).toISOString(), version: snapshot.version, revision: doc.revision_id,
        ...(process.platform !== 'win32' && { graphics: { status: 'degraded', reason: 'non-windows-platform' } }) };
      records.set(id, { ...prior, binding, document, creating: false, ...(overviewProof && { overviewProof }) });
    }
    const existing = records.get(id) || prior;
    const legacyUrl = existing.receipt?.url;
    const previous = existing.table || (legacyUrl && { id: existing.receipt.row,
      fields: { [where.linkField]: { text: '查看跟进纪要', link: legacyUrl } } });
    try {
      const row = await syncFollowupBitable({ api, target: where, customer, url: document.url, progress: content.progress,
        previous, expected: expectedRow(customer), active: ensureCurrent });
      ensureCurrent();
      const table = { ...row, at: new Date(now()).toISOString(), version: snapshot.version };
      records.set(id, { ...existing, document, table, tableIssue: null });
      return { document, table };
    } catch (failure) {
      records.set(id, { ...existing, document, tableIssue: String(failure.message || '飞书测试表待同步').slice(0, 220) });
      return { document };
    }
  }
  async function publish(customer, expectedVersion) {
    const where = target();
    const app = application();
    check(where && harness?.runPublication && (app || cliAvailable()), '飞书测试发布暂不可用');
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
        if (verified) return { url: verified.document.url, version: verified.document.version, verified: true };
        try {
          ensureCurrent();
          verified = await write(customer, snapshot, where, cwd, ensureCurrent, app);
          return { url: verified.document.url, version: verified.document.version, verified: true };
        } catch (error) {
          rejection = error;
          throw error;
        }
      }, signal);
      if (!verified && rejection instanceof RequestError) throw rejection;
      check(verified && trace?.sessionId, 'Harness 未返回飞书发布回执', 502);
      const existing = records.get(id);
      if (existing?.document?.version === verified.document.version) records.set(id, { ...existing, trace });
      return { ...status(customer, snapshot.version), published: verified.table?.version === snapshot.version };
    } finally {
      running.delete(id);
      if (cwd && dirname(resolve(cwd)) === resolve(dir)) rmSync(cwd, { recursive: true, force: true });
    }
  }
  return { status, publish };
}
