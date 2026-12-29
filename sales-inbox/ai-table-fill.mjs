// 每日按公司时区补做 AI 分析，每两分钟把已有客户行的字段变化同步到飞书。
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { workbenchFor } from './store/index.mjs';
import { createManualTableDeletions } from './store/manual-table-deletions.mjs';
import { isFeishuPermissionDenied } from './feishu-api.mjs';
import { transferText } from './customer-transfers.mjs';
import { followStatusLabels } from './follow-status.mjs';
import { reviewDueText } from './modules/crm-v2/grade-review.mjs';
import { isManualCustomer, isManualCustomerId, isWeComCustomerId } from './wecom-leads.mjs';

// 企微新客由 M1 建行，已绑定当前档案的老客可在保护期后补行。
export const workbenchCreatesRow = (id, rowsByIntake = false) => !(rowsByIntake && isWeComCustomerId(id));

export const aiTableDefaults = { base: 'UIX5bxioGa3d70sz3hqc1Sw0n6g', table: 'tblmR9Nnw69fpwK4', at: '18:30' };
export const aiTableOutputColumns = Object.freeze([
  '客户编号', '客户', '负责销售', '等级', '从哪来', '加好友时间', '移交记录',
  '热度', '一句话画像', '客户身份', '教学科目', '所在城市', '学员规模', '想要什么', '感兴趣的',
  '还没回答的问题', '问过的问题', '客户担心什么', '下次顺口问', 'AI建议下一步', '销售定的下一步',
  '客户最近说的话', '聊天条数', '客户说了几句', '跟进档案', 'AI更新时间', '下次跟进日期',
  '客户最后回复', '几天没回', '我们最后发消息', '跟进状态', '状态理由', '成交日期', '成交金额', '已收金额', '最新跟进',
  '评级依据', '评级来源', '评级时间', '等级变化',
]);
export const aiTableColumn = (fieldMap, name) => Object.hasOwn(fieldMap || {}, name) ? fieldMap[name].trim() : name;

const smallTalk = /^(?:你好|您好|好的?|嗯+|哦+|收到|谢谢|多谢|了解|可以|明白了?|行|没问题|ok|\[.{1,6}\])[\s，。！？、,.!?~～]*$/i;
const askLike = /[？?]|怎么|多少|如何|能不能|可以.{0,6}吗|有没有|是什么|什么样/;
const roles = new Set(['机构老板', '机构老师', '家长', '想创业', '企业公司', '个人学习']);
const products = [['三天两夜线下营', /三天两夜|线下营|实操营|训练营|深圳/], ['课程合作', /课程合作|引进课程|直接引进|课程引进/], ['AI素养课', /素养/],
  ['AI经营工具', /经营工具|工具/], ['私董会', /私董/], ['入企定制', /入企|定制/], ['经营实操课', /经营实操/]];
const clip = (value, max = 500) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const stamp = at => { const n = Date.parse(at); return Number.isFinite(n) ? n : null; };
const yieldTurn = () => new Promise(resolve => setImmediate(resolve));
const rowQueues = new WeakMap();
const emptyIncremental = () => ({ lastRunAt: null, scanned: 0, written: 0, pending: 0, lastError: null });
function stableHash(input) {
  const json = JSON.stringify(input, (_, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value);
  return createHash('sha256').update(json).digest('hex').slice(0, 32);
}
// 客户编号相同但飞书行被重建时也要重新写入。调整每日分析时间则可以沿用指纹。
const fingerprint = (recordId, fields) => stableHash([recordId, fields]);
export const fingerprintTarget = ({ tenantKey, base, table, fieldMap }) => stableHash([tenantKey, base, table, fieldMap || {}]);
const replicationGrace = 60_000;

const customerName = lead => isManualCustomer(lead)
  ? [lead.name, lead.manualEntry.organization].filter(Boolean).join(' · ') : clip(lead.name, 100) || lead.id;
const manualSource = lead => ['手动添加', lead.manualEntry.sourceNote].filter(Boolean).join(' · ');

const protectedFields = new Set(['客户编号', '负责销售', '接待企微账号', '客户来源', '从哪来', '渠道活码', '渠道来源', '加微时间', '加好友时间']);
const clearableFields = new Set(['成交日期', '成交金额', '已收金额', '最新跟进', '下一步', '销售定的下一步',
  '下次跟进日期', '客户最后回复', '几天没回', '我们最后发消息']);

// 同一个投影同时用于增量比较和实际请求。校验逻辑列与映射后列，防止别名绕过 M1 的写权限。
export function aiTableUpdateFields(fields, fieldMap, columns, protectedRow) {
  const reserved = protectedRow && new Set([...protectedFields].map(name => aiTableColumn(fieldMap, name)));
  const result = {};
  for (const [name, value] of Object.entries(fields)) {
    const column = aiTableColumn(fieldMap, name);
    if (value === undefined || !columns.has(column)) continue;
    if (protectedRow && (protectedFields.has(name) || protectedFields.has(column) || reserved.has(column) ||
        value === '' || (value === null && !clearableFields.has(name)))) continue;
    result[column] = value;
  }
  return result;
}

export function createAiTableFill({ folder, storage = workbenchFor(folder), isManagedByIntakeMaster = () => false, load, analysis, readMessages, readRecordings = () => [], feishu, hasModel, now = Date.now, dateFor, timezoneClock, followupUrls = () => new Map(), followStatusOf = () => null, deals = null,
  logger = console, deferred = () => false, settings = () => aiTableDefaults, gradeView = null, rowsByIntake = false }) {
  const protectedRow = (lead, config) => isWeComCustomerId(lead.id) && (rowsByIntake || isManagedByIntakeMaster(lead, config));
  function mayCreate(lead, config, docs, updateOnly = false) {
    if (isManualCustomer(lead)) return !updateOnly;
    if (workbenchCreatesRow(lead.id, rowsByIntake)) return !updateOnly && !isManagedByIntakeMaster(lead, config);
    const dates = [lead.enteredAt, lead.wecom?.addedAt].filter(Boolean);
    return Boolean(docs.get(lead.id) && dates.length && dates.every(at => Date.parse(at) <= now() - 10 * 60_000));
  }
  const stateDoc = storage.doc('ai-table-fill');
  const deletions = createManualTableDeletions(storage, now);
  function validate(state) {
    // 在途标记不能因状态损坏而被当成空集合。
    if (!state || typeof state !== 'object' || Array.isArray(state) ||
        (state.pendingWrites !== undefined && (!state.pendingWrites || typeof state.pendingWrites !== 'object' ||
          Array.isArray(state.pendingWrites) || !Object.values(state.pendingWrites).every(Array.isArray)))) {
      throw new Error('客户跟进总表同步状态异常，请核对后再写入');
    }
    return state;
  }
  function legacyState() {
    const path = join(folder, 'ai-table-fill.json');
    return existsSync(path) ? validate(JSON.parse(readFileSync(path, 'utf8'))) : {};
  }
  function stateTimestamp(state) {
    return Math.max(
      Date.parse(state?.lastWrite) || 0,
      Date.parse(state?.incremental?.lastRunAt) || 0,
      Date.parse(state?.last?.finishedAt) || 0,
    );
  }
  function mergePending(saved, legacy) {
    const out = {};
    for (const source of [saved?.pendingWrites, legacy?.pendingWrites]) {
      if (!source) continue;
      for (const [k, ids] of Object.entries(source)) {
        out[k] = [...new Set([...(out[k] || []), ...ids])];
      }
    }
    return Object.keys(out).length ? out : undefined;
  }
  function readLegacyFile() {
    const path = join(folder, 'ai-table-fill.json');
    if (!existsSync(path)) return null;
    const raw = readFileSync(path, 'utf8');
    return { raw, hash: createHash('sha256').update(raw).digest('hex') };
  }
  // 迁入和回滚后对账在一个 SQLite 事务中完成。保留原文件，不再双写。
  if (!storage.readOnly) {
    storage.transaction(() => {
      const saved = stateDoc.get('state');
      const marker = stateDoc.get('legacy');
      if (saved === undefined) {
        const file = readLegacyFile();
        const initial = file ? validate(JSON.parse(file.raw)) : {};
        stateDoc.set('state', initial);
        if (file) stateDoc.set('legacy', { hash: file.hash });
        return;
      }
      const file = readLegacyFile();
      if (!file || marker?.hash === file.hash) return;
      let legacy;
      try {
        legacy = validate(JSON.parse(file.raw));
      } catch (error) {
        // 已完成迁移并记录标记后，旧 JSON 不再是权威来源；未标记（如回滚后首次升级）则阻断损坏文件。
        if (marker) return;
        throw error;
      }
      if (stateTimestamp(legacy) > stateTimestamp(saved)) {
        const current = validate(saved);
        const pendingWrites = mergePending(current, legacy);
        const next = { ...legacy };
        delete next.activeWrites;
        if (pendingWrites) next.pendingWrites = pendingWrites;
        else delete next.pendingWrites;
        stateDoc.set('state', next);
      }
      stateDoc.set('legacy', { hash: file.hash });
    });
  }
  const readState = () => validate(stateDoc.get('state') ?? (storage.readOnly ? legacyState() : null));
  const updateState = mutate => stateDoc.update('state', saved => {
    const state = validate(saved);
    mutate(state);
    return state;
  });
  const indexKey = config => 'rows:' + fingerprintTarget(config);
  let running = null;
  let readFailures = 0;
  let retryBasicsAt = 0;
  // 全量分析之间串行；建行锁只覆盖飞书索引读取和建行，不等待模型。
  function withRows(task) {
    const work = (rowQueues.get(storage) || Promise.resolve()).then(task);
    rowQueues.set(storage, work.catch(() => {}));
    return work;
  }
  const omitNulls = fields => Object.fromEntries(Object.entries(fields).filter(([, value]) => value != null));

  function readGrade(lead) {
    try { return gradeView?.(lead) || null; } catch { return { grade: '待评估' }; }
  }
  function statusFields(lead, view = readGrade(lead)) {
    let follow = null;
    try { follow = followStatusOf(lead); } catch { follow = null; }
    const deal = deals?.latestConfirmed(lead.id);
    const nextAt = lead.crmV2?.nextFollowAt === undefined ? lead.nextAt : lead.crmV2.nextFollowAt;
    const nextStep = lead.crmV2?.nextStep === undefined ? lead.nextStep : lead.crmV2.nextStep;
    const reason = [view?.reviewDue && reviewDueText, view?.decayed, follow?.reason].filter(Boolean).join('；');
    return { ...(follow && { 跟进状态: followStatusLabels[follow.queueStatus] }), ...((view || follow) && { 状态理由: clip(reason, 120) }),
      下次跟进日期: nextAt === undefined ? undefined : stamp(nextAt), 加好友时间: stamp(lead.enteredAt),
      销售定的下一步: nextStep === undefined ? undefined : clip(nextStep, 200) || null,
      最新跟进: lead.latest === undefined ? undefined : clip(lead.latest, 500) || null,
      成交日期: deal === null ? null : deal?.date ? stamp(deal.date + 'T00:00:00+08:00') : undefined,
      成交金额: deal === null ? null : deal?.amount, 已收金额: deal === null ? null : deal?.paid };
  }

  // 更新时显式传 null 清空旧值。时间列排除截图估时，内容和热度仍沿用原消息集合。
  function messageTimes(messages) {
    if (!messages) return {}; // 读取失败不能当作消息已清空
    const last = direction => stamp(messages.findLast(item => item.direction === direction && item.text?.trim() &&
      item.timeEstimated !== true && stamp(item.at) !== null)?.at);
    const reply = last('incoming');
    return { 客户最后回复: reply, 几天没回: reply === null ? null : Math.floor((now() - reply) / 86400000),
      我们最后发消息: last('outgoing') };
  }

  function row(lead, result, messages, rating, docUrl) {
    const times = messageTimes(messages);
    messages ??= [];
    const portrait = result?.portrait || {};
    const card = portrait.card || {};
    const incoming = messages.filter(item => item.direction === 'incoming' && item.text?.trim());
    const meaningful = incoming.filter(item => !smallTalk.test(item.text.trim()));
    const lastIn = incoming.at(-1);
    const days = lastIn ? Math.floor((now() - Date.parse(lastIn.at)) / 86400000) : null;
    const asked = meaningful.filter(item => askLike.test(item.text)).length;
    const heat = !meaningful.length || days > 7 ? '冷' : days <= 2 && (asked >= 2 || meaningful.length >= 4) ? '热' : '温';
    const deal = rating?.active || (rating?.items?.length === 1 ? rating.items[0] : null);
    // 等级统一用「只看聊天记录」的 SABC（AI 优先、人工可改）；没接入时沿用旧逻辑
    const view = readGrade(lead);
    const grade = view ? view.grade : (deal?.effective && !deal.effective.cleared && deal.effective.grade) ||
      (rating?.legacy && !rating.legacy.cleared && rating.legacy.grade) || lead.effectiveGrade || lead.grade || '';
    const questions = Array.isArray(card.questions) ? card.questions : [];
    const interestText = [...(card.interests || []), card.want || ''].join(' ');
    const interests = products.filter(([, pattern]) => pattern.test(interestText)).map(([name]) => name);
    const concerns = (portrait.objections || []).map(item => typeof item === 'string' ? item : item?.text).filter(Boolean);
    const fields = {
      客户: customerName(lead),
      负责销售: clip(lead.owner?.name, 50),
      等级: /^[SABC]$/.test(grade) || ['待回复', '待评估'].includes(grade) ? grade : '还没定',
      热度: heat,
      一句话画像: clip(card.headline || result?.summary, 200),
      客户身份: roles.has(card.role) ? card.role : '还不清楚',
      教学科目: clip(card.subject, 50),
      所在城市: clip(card.city, 50),
      学员规模: clip(card.students, 50),
      从哪来: isManualCustomer(lead) ? manualSource(lead) : clip(card.source, 120),
      想要什么: clip(card.want, 300),
      感兴趣的: interests,
      还没回答的问题: questions.filter(item => !item.answered).map(item => '· ' + clip(item.q, 120)).join('\n'),
      问过的问题: questions.map(item => (item.answered ? '✓ ' : '✗ ') + clip(item.q, 120)).join('\n'),
      客户担心什么: concerns.slice(0, 4).map(item => '· ' + clip(item, 120)).join('\n'),
      下次顺口问: (card.unknowns || []).slice(0, 4).join('、'),
      AI建议下一步: clip(({ '先确认当前要推进的购买事项。': '先问清楚客户最想要哪个产品。', '暂停主动联系，先核对客户许可。': '先别主动联系，等客户来找你。' })[result?.approach] || result?.approach, 300),
      客户最近说的话: lastIn ? clip(lastIn.text, 200) : '',
      聊天条数: messages.filter(item => item.text?.trim()).length,
      客户说了几句: incoming.length,
      客户编号: lead.id,
      移交记录: transferText(lead),
      ...(docUrl && { 跟进档案: { link: docUrl, text: '打开跟进档案' } }),
      AI更新时间: stamp(result?.at),
      ...(view && {
        评级依据: clip(view.reason, 300),
        评级来源: view.source === '人工' ? '人工调整' : view.source === '规则' ? '规则判定' : view.source ? 'AI 评定' : '',
        ...(stamp(view.at) && { 评级时间: stamp(view.at) }),
        等级变化: clip(view.change, 120),
      }),
    };
    return { ...omitNulls(fields), ...times, ...statusFields(lead, view) };
  }

  const unconfigured = { status: 'unconfigured' };
  const targetKey = config => createHash('sha256').update(JSON.stringify(config)).digest('hex');
  function guard(app, config, stopped) {
    const key = targetKey(config);
    return () => {
      const current = settings();
      return stopped() || !current || targetKey(current) !== key || feishu() !== app;
    };
  }

  // 记住每位客户在总表里的行，新客播报直接链到这一行
  let recordIds = { key: '', rows: new Map(), missing: new Set(), at: 0 };
  function recordUrl(id) {
    const config = settings();
    if (config && recordIds.key !== targetKey(config)) {
      const index = stateDoc.get(indexKey(config));
      // 仅恢复链接和刚建行的回执。重启后写入前强制复查远端行号。
      recordIds = { key: targetKey(config), rows: new Map(index?.rows), missing: new Set(), at: -Infinity };
    }
    const recordId = config && recordIds.rows.get(id);
    if (!recordId) return '';
    if (!storage.readOnly && isManualCustomerId(id) && deletions.get(id, fingerprintTarget(config))) return '';
    const url = new URL('https://feishu.cn/base/' + config.base);
    url.searchParams.set('table', config.table);
    url.searchParams.set('record', recordId);
    return url.href;
  }

  async function existingRows(app, config, stopped, preserve, verify) {
    const { base, table } = config;
    const idField = aiTableColumn(config.fieldMap, '客户编号');
    const rows = new Map();
    const cursors = new Set();
    let pageToken = '';
    do {
      if (verify) verify();
      else if (stopped()) return rows;
      const query = new URLSearchParams({ page_size: '500', ...(pageToken && { page_token: pageToken }) });
      const response = await app.authorized(`/bitable/v1/apps/${base}/tables/${table}/records/search?${query}`,
        { method: 'POST', payload: { field_names: [idField, ...(preserve?.columns || [])] },
          ...(verify && { retryLimit: 0, retryInvalidToken: false, preSend: verify }) });
      if (response?.code || response?.status >= 400) throw response;
      const data = response?.data;
      const items = data?.items ?? (data?.total === 0 && data.has_more === false ? [] : undefined);
      if (!Array.isArray(items) || typeof data.has_more !== 'boolean') throw new Error('客户跟进总表索引响应缺少有效的 data/items');
      for (const item of items) {
        const key = item?.fields?.[idField];
        if (verify && (!item?.fields || typeof item.record_id !== 'string' || !item.record_id.trim() ||
            (Array.isArray(key) && !key.every(part => typeof part?.text === 'string')))) {
          throw new Error('总表核对响应不完整');
        }
        const id = Array.isArray(key) ? key.map(part => part?.text || '').join('') : key;
        if (!id) continue;
        if (typeof id !== 'string' || typeof item.record_id !== 'string' || !item.record_id) {
          throw new Error('客户跟进总表索引包含无效记录');
        }
        if (rows.has(id)) throw Object.assign(new Error('客户跟进总表有重复客户编号 ' + id + '，请删掉多余的一行后重试'),
          { code: 'DUPLICATE_CUSTOMER_ID' });
        rows.set(id, item.record_id);
        if (preserve) preserve.fields.set(id, item.fields);
      }
      pageToken = data.has_more ? data.page_token : '';
      if (data.has_more && (typeof pageToken !== 'string' || !pageToken.trim() || cursors.has(pageToken))) {
        throw new Error('客户跟进总表分页游标缺失或重复');
      }
      cursors.add(pageToken);
    } while (pageToken);
    // Compensation needs the actual search result, never cached recentCreates.
    if (verify) return rows;
    if (!stopped()) {
      const key = targetKey(config);
      stateDoc.update(indexKey(config), previous => {
        // 刚确认的建行可能尚未出现在搜索索引中，避免相邻任务重复创建。
        const recentCreates = new Map(previous?.recentCreates);
        for (const [id, created] of recentCreates) {
          if (rows.has(id) && isManualCustomerId(id) && rows.get(id) === created.recordId &&
              now() - created.at < replicationGrace) continue;
          if (rows.has(id) || now() - created.at >= 5 * 60000) recentCreates.delete(id);
          else rows.set(id, created.recordId);
        }
        const target = fingerprintTarget(config);
        for (const id of rows.keys()) if (isManualCustomerId(id) && deletions.get(id, target)) {
          rows.delete(id);
          recentCreates.delete(id);
        }
        return { rows: [...rows], recentCreates: [...recentCreates] };
      });
      const missing = recordIds.key === key ? recordIds.missing : new Set();
      for (const id of missing) if (rows.has(id)) missing.delete(id);
      recordIds = { key, rows, missing, at: now() };
    }
    return rows;
  }

  async function cachedRows(app, config, stopped, leads, force = false) {
    if (force || recordIds.key !== targetKey(config) || now() - recordIds.at >= 10 * 60000 ||
        leads.some(({ id }) => !recordIds.rows.has(id) && !recordIds.missing.has(id))) {
      await existingRows(app, config, stopped);
      if (!stopped()) {
        for (const { id } of leads) if (!recordIds.rows.has(id)) recordIds.missing.add(id);
      }
    }
    return recordIds.rows;
  }

  function basicGrade(lead) {
    if (!gradeView) return '还没定';
    try { return gradeView(lead)?.grade || '待评估'; } catch { return '待评估'; }
  }

  // 只写表里真有的列：旧表少了新加的列也不会整批写失败
  const columnCache = new Map();
  async function tableColumns(app, config) {
    const key = fingerprintTarget(config);
    const hit = columnCache.get(key);
    if (hit && now() - hit.at < 10 * 60000) return hit.names;
    const names = new Set(), tokens = new Set();
    let pageToken = '';
    do {
      const query = new URLSearchParams({ page_size: '100', ...(pageToken && { page_token: pageToken }) });
      const { data } = await app.authorized(`/bitable/v1/apps/${config.base}/tables/${config.table}/fields?${query}`) ?? {};
      if (!Array.isArray(data?.items) || typeof data.has_more !== 'boolean') throw new Error('无法读取客户跟进总表列');
      for (const field of data.items) {
        if (typeof field?.field_name !== 'string' || !field.field_name.trim()) throw new Error('客户跟进总表列名无效');
        names.add(field.field_name);
      }
      pageToken = data.has_more ? data.page_token : '';
      if (data.has_more && (typeof pageToken !== 'string' || !pageToken.trim() || tokens.has(pageToken))) {
        throw new Error('客户跟进总表列分页游标缺失或重复');
      }
      tokens.add(pageToken);
    } while (pageToken);
    if (!names.size) throw new Error('客户跟进总表没有有效列');
    columnCache.set(key, { at: now(), names });
    return names;
  }

  // 先落盘在途客户编号，断线、回执残缺或进程中断后禁止后台自动重发。
  const pendingKey = config => stableHash([config.tenantKey, config.base, config.table]);
  function enqueueDeletion(lead) {
    if (!isManualCustomer(lead)) return;
    const { id, tenantKey } = lead;
    const state = readState();
    // If the target changed mid-create, keep the original destination for review.
    const flight = Object.values(state.activeWrites || {}).find(item => item?.create?.id === id);
    const config = flight?.create.target ?? settings();
    if (!config?.base || !config.table || config.enabled === false) return;
    const pending = pendingKey(config);
    const index = stateDoc.get(indexKey(config));
    const recent = new Map(index?.recentCreates).get(id);
    const recordId = new Map(index?.rows).get(id) ?? recent?.recordId;
    const active = state.activeWrites?.[JSON.stringify([pending, id])];
    const awaitingUntil = !recordId && active?.until > now() ? active.until : null;
    return deletions.enqueue(id, tenantKey, config, fingerprintTarget(config), {
      recordId, awaitingUntil, createdAt: recent?.at,
      locateAfter: !recordId && state.pendingWrites?.[pending]?.includes(id) ? now() + replicationGrace : null,
    });
  }
  function release(state, key, ids) {
    const other = (state.pendingWrites[key] || []).filter(id => !ids.includes(id));
    if (other.length) state.pendingWrites[key] = other;
    else delete state.pendingWrites[key];
  }

  async function writeBatch(app, config, action, records, stopped, { markFields = false, skipDeferred = false, manual = false } = {}) {
    const columns = await tableColumns(app, config);
    if (action === 'batch_create' && !columns.has(aiTableColumn(config.fieldMap, '客户编号'))) {
      throw new Error('客户跟进总表缺少客户编号列');
    }
    if (stopped()) return 0;
    const current = new Map(load().map(lead => [lead.id, lead]));
    const docs = action === 'batch_create' && rowsByIntake ? followupUrls() : null;
    records = records.filter(record => {
      const lead = current.get(record.id ?? record.fields.客户编号);
      if (!lead || (skipDeferred && deferred(lead))) return false;
      if (action !== 'batch_create') return true;
      if (!mayCreate(lead, config, docs)) return false;
      if (rowsByIntake && isWeComCustomerId(lead.id)) {
        // run 可能先于基础同步建行，后续更新不会再写入受保护的身份列。
        const { fields } = record;
        fields.跟进档案 ??= { link: docs.get(lead.id), text: '打开跟进档案' };
        const addedAt = stamp(lead.enteredAt || lead.wecom?.addedAt);
        const source = clip(lead.source, 120), owner = clip(lead.owner?.name, 50);
        if (addedAt !== null) fields.加好友时间 ??= addedAt;
        if (source) fields.从哪来 ||= source;
        if (owner) fields.负责销售 ||= owner;
      }
      return true;
    });
    const create = action === 'batch_create';
    const protectedIds = new Set(create ? [] : records.filter(({ id }) => protectedRow(current.get(id), config)).map(r => r.id));
    // 增量比较与回执指纹使用同一份规范投影（过滤飞书已占人工列之前），避免不变行每轮重复更新。
    const canonical = new Map();
    for (const record of records) {
      const id = record.id ?? record.fields.客户编号;
      canonical.set(id, aiTableUpdateFields(create ? omitNulls(record.fields) : record.fields,
        config.fieldMap, columns, protectedIds.has(id)));
    }
    if (protectedIds.size) {
      // Read the occupied cells and the ID from the same Feishu record. A
      // cached ID alone cannot tell us whether a salesperson filled a cell.
      const fillOnly = ['客户', '跟进档案', '销售定的下一步'].map(name => aiTableColumn(config.fieldMap, name));
      const allowed = columns && fillOnly.filter(name => columns.has(name));
      const preserve = allowed?.length ? { columns: allowed, fields: new Map() } : null;
      const fresh = !preserve && recordIds.key === targetKey(config) && now() - recordIds.at < 1000 ?
        recordIds.rows : await existingRows(app, config, stopped, preserve);
      if (stopped()) return 0;
      records = records.map(record => {
        if (!protectedIds.has(record.id)) return record;
        if (fresh.get(record.id) !== record.record_id) {
          throw new Error('客户编号与总表记录已变化，请核对后重试');
        }
        const fields = Object.fromEntries(Object.entries(record.fields).filter(([name]) => {
          const column = aiTableColumn(config.fieldMap, name);
          if (!fillOnly.includes(column)) return true;
          const existing = preserve?.fields.get(record.id);
          if (!existing) return false;
          const cell = existing[column];
          return cell == null || cell === '' || (Array.isArray(cell) && !cell.length);
        }));
        return { ...record, fields };
      });
    }
    const pending = pendingKey(config);
    const key = fingerprintTarget(config);
    const prepared = records.map(record => {
      const id = record.id ?? record.fields.客户编号;
      const fields = aiTableUpdateFields(create ? omitNulls(record.fields) : record.fields,
        config.fieldMap, columns, protectedIds.has(id));
      return { id, record_id: record.record_id, fields, mark: canonical.get(id) || fields };
    });
    const preservedSkipped = !create && markFields
      ? prepared.filter(({ id, record_id, fields, mark }) =>
        protectedIds.has(id) && record_id && !Object.keys(fields).length && Object.keys(mark).length)
      : [];
    records = prepared.filter(({ fields }) => Object.keys(fields).length);
    if (stopped()) return 0;
    const claimKey = id => JSON.stringify([pending, id]);
    if (preservedSkipped.length) {
      updateState(state => {
        const heldNow = new Set(state.pendingWrites?.[pending]);
        const active = state.activeWrites ?? {};
        const marks = state.fingerprintTarget === key ? state.fingerprints || {} : {};
        let touched = false;
        for (const row of preservedSkipped) {
          if ((!manual && heldNow.has(row.id)) || active[claimKey(row.id)]?.until > now()) continue;
          marks[row.id] = fingerprint(row.record_id, row.mark);
          touched = true;
        }
        if (touched) Object.assign(state, { fingerprintTarget: key, fingerprints: marks });
      });
    }
    if (!records.length) return 0;
    let held, customerIds;
    const claim = randomUUID();
    updateState(state => {
      const writes = state.pendingWrites ??= {};
      const active = state.activeWrites ??= {};
      held = new Set(writes[pending]);
      const known = create ? new Map(stateDoc.get(indexKey(config))?.rows) : null;
      // 手动核对可以解除未知回执，不能抢占另一个进程仍在等待的请求。
      records = records.filter(({ id }) => (!isManualCustomerId(id) || !deletions.get(id, key)) &&
        (manual || !held.has(id)) && !known?.has(id) &&
        !(active[claimKey(id)]?.until > now()));
      customerIds = records.map(record => record.id);
      const { tenantKey, base, table, fieldMap } = config;
      for (const id of customerIds) active[claimKey(id)] = { claim, until: now() + 120000,
        ...(create && isManualCustomerId(id) && { create: { id, target: { tenantKey, base, table, fieldMap } } }) };
      if (customerIds.length) writes[pending] = [...new Set([...held, ...customerIds])];
    });
    if (!records.length) return 0;
    function finishClaim(state) {
      for (const id of customerIds) {
        const active = state.activeWrites?.[claimKey(id)];
        if (active?.claim === claim) delete state.activeWrites[claimKey(id)];
        else if (active || !isManualCustomerId(id) || !deletions.get(id, key)) {
          throw new Error('总表写入任务已变化，请重新核对');
        }
      }
    }
    const payload = { records: records.map(({ record_id, fields }) => ({ ...(record_id && { record_id }), fields })) };
    const manualCreates = create ? customerIds.filter(isManualCustomerId) : [];
    function preSend() {
      // authorized() may have awaited a token since the SQLite claim.
      if (stopped() || manualCreates.some(id => deletions.get(id, key))) {
        throw Object.assign(new Error('总表建行已取消'), { definitelyNotSent: true });
      }
    }
    let body;
    try {
      body = await app.authorized(`/bitable/v1/apps/${config.base}/tables/${config.table}/records/${action}`,
        { method: 'POST', payload, retryLimit: 0, ...(manualCreates.length && { preSend }) });
    } catch (error) {
      updateState(state => {
        finishClaim(state);
        if (error.definitelyNotSent || error.code === 'SANDBOX_BLOCKED') {
          release(state, pending, customerIds.filter(id => !held.has(id)));
        }
      });
      throw error;
    }
    const returned = body?.data?.records;
    if ((body?.code !== undefined && body.code !== 0) || !Array.isArray(returned) || returned.length !== records.length ||
        returned.some(item => typeof item?.record_id !== 'string' || !item.record_id.trim())) {
      updateState(finishClaim);
      throw new Error('客户跟进总表写入批次未获完整确认');
    }
    const ids = new Set(returned.map(item => item.record_id));
    if (ids.size !== records.length || (action === 'batch_update' && records.some(item => !ids.has(item.record_id)))) {
      updateState(finishClaim);
      throw new Error('客户跟进总表写入批次返回的记录编号有误');
    }
    const removed = new Set();
    updateState(state => {
      finishClaim(state);
      if (create) stateDoc.update(indexKey(config), previous => {
        const rows = new Map(previous?.rows), recentCreates = new Map(previous?.recentCreates);
        for (const [i, { id }] of records.entries()) {
          const recordId = returned[i].record_id;
          if (isManualCustomerId(id) && deletions.bind(id, key, recordId)) {
            removed.add(id);
            rows.delete(id);
            recentCreates.delete(id);
            continue;
          }
          rows.set(id, recordId);
          recentCreates.set(id, { recordId, at: now() });
        }
        return { rows: [...rows], recentCreates: [...recentCreates] };
      });
      const marks = state.fingerprintTarget === key ? state.fingerprints || {} : {};
      for (const [i, record] of records.entries()) {
        if (!create && isManualCustomerId(record.id) && deletions.get(record.id, key)) removed.add(record.id);
        if (markFields && !removed.has(record.id)) marks[record.id] = fingerprint(record.record_id || returned[i].record_id, record.mark);
        else delete marks[record.id]; // basics 只写了部分字段，下轮重新核对整行。
      }
      release(state, pending, customerIds);
      Object.assign(state, { fingerprintTarget: key, fingerprints: marks,
        lastWriteTarget: targetKey(config), lastWrite: new Date(now()).toISOString() });
    });
    if (create) for (const [i, { id }] of records.entries()) {
      if (removed.has(id)) {
        // Queue behind this withRows job. Awaiting it here would deadlock.
        void deleteRow(id, stopped)?.catch(() => logger.warn?.('[sales-inbox] 迟到建行回执待补偿'));
      } else recordIds.rows.set(id, returned[i].record_id);
    }
    return returned.length;
  }

  async function run({ reason = 'schedule', stopped = () => false, onlyIds } = {}) {
    while (running) await running.catch(() => {});
    running = Promise.resolve().then(async () => {
      const config = settings();
      if (!config) return unconfigured;
      const app = feishu();
      if (!app) return unconfigured;
      const cancelled = guard(app, config, stopped);
      const started = now();
      const analysisOnly = reason === 'schedule';
      const writeOptions = { markFields: true, manual: reason === 'manual' && Boolean(onlyIds) };
      const report = { reason, ...(analysisOnly && { mode: 'analysis-only' }),
        startedAt: new Date(started).toISOString(), analyzed: 0, written: 0, skipped: 0, failed: [] };
      const leads = analysisOnly && hasModel?.() === false ? [] :
        load().filter(lead => onlyIds ? onlyIds.includes(lead.id) : !deferred(lead));
      const prepared = [];
      const docs = analysisOnly ? null : followupUrls();
      for (const [index, lead] of leads.entries()) {
        if (index && index % 20 === 0) await yieldTurn();
        if (cancelled()) break;
        let messages;
        try { messages = readMessages(lead).filter(item => item.kind !== 'placeholder'); } catch { messages = null; }
        if (!messages?.some(item => item.text?.trim()) &&
            !readRecordings(lead).some(recording => !recording.revokedAt && recording.state === 'ready' && (recording.transcript?.text?.trim() || recording.transcript?.segments?.some(part => part.text?.trim())))) {
          // 尚无可用沟通内容，只更新基本信息。
          report.skipped++;
          // 没聊天的客户也刷新等级：没采到聊天显示「待评估」，不再停在导入时的「还没定」
          if (!analysisOnly) prepared.push({ lead, id: lead.id, updateOnly: true, fields: { 客户: customerName(lead), 负责销售: clip(lead.owner?.name, 50),
            ...(gradeView && { 等级: basicGrade(lead) }),
            移交记录: transferText(lead), ...messageTimes(messages), ...statusFields(lead) } });
          continue;
        }
        let result = analysis.latest(lead);
        // 旧画像没有「客户态度」判断的，客户说过话就补跑一次，用来识别「明确不要 / 以后再说」
        const needsCard = !result?.portrait?.card || (!result.portrait.card.outcome && messages?.some(item => item.direction !== 'outgoing'));
        const stale = result && analysis.signature(lead) !== result.signature;
        if (hasModel() && (!result || stale || needsCard)) {
          try {
            result = await analysis.analyze(lead, undefined, { force: needsCard && !stale });
            report.analyzed++;
          } catch (error) {
            report.failed.push({ id: lead.id, name: lead.name, issue: clip(error.message, 120) });
            if (!analysisOnly) result = analysis.latest(lead) || result;
          }
          await yieldTurn();
        }
        if (analysisOnly) continue;
        const fields = row(lead, result, messages, analysis.rating?.(lead), docs.get(lead.id));
        prepared.push({ lead, id: lead.id, fields });
      }
      const updates = [];
      if (prepared.length) await withRows(async () => {
        if (cancelled()) return;
        const rows = await existingRows(app, config, cancelled);
        const creates = [];
        for (const { lead, id, fields, updateOnly } of prepared) {
          const recordId = rows.get(id);
          if (recordId) updates.push({ id, record_id: recordId, fields });
          else if (mayCreate(lead, config, docs, updateOnly)) {
            creates.push({ fields: { ...fields, 客户编号: id } });
          }
        }
        for (let index = 0; index < creates.length && !cancelled(); index += 100) {
          report.written += await writeBatch(app, config, 'batch_create', creates.slice(index, index + 100), cancelled, writeOptions);
        }
      });
      for (let index = 0; index < updates.length && !cancelled(); index += 100) {
        await withRows(async () => {
          if (cancelled()) return;
          const batch = updates.slice(index, index + 100);
          const current = new Map(load().map(lead => [lead.id, lead]));
          for (const record of batch) {
            const lead = current.get(record.id);
            if (lead) Object.assign(record.fields, { 负责销售: clip(lead.owner?.name, 50), 移交记录: transferText(lead) });
          }
          report.written += await writeBatch(app, config, 'batch_update', batch, cancelled, writeOptions);
        });
      }
      report.finishedAt = new Date(now()).toISOString();
      report.stopped = cancelled();
      updateState(state => Object.assign(state, {
        ...(reason === 'schedule' && !report.stopped && { lastRunDate: dateFor(started), lastTarget: targetKey(config) }),
        last: report, lastReportTarget: targetKey(config) }));
      if (report.failed.length) logger.warn?.('[sales-inbox] 客户跟进总表分析失败', report.failed.length, '位，写入', report.written, '行');
      else if (report.written) logger.info?.('[sales-inbox] 客户跟进总表已更新', report.written, '行');
      return report;
    }).finally(() => { running = null; });
    return running;
  }

  let syncTarget, syncFailures = 0, retrySyncAt = 0, resumeId;
  function sync(stopped = () => false) {
    if (running || stopped()) return;
    running = withRows(async () => {
      const config = settings(), app = config && feishu();
      if (!app) return unconfigured;
      const key = fingerprintTarget(config);
      if (syncTarget !== key) {
        syncTarget = key;
        syncFailures = retrySyncAt = 0;
        resumeId = undefined;
      }
      const cancelled = guard(app, config, stopped);
      if (cancelled() || now() < retrySyncAt) return;
      const saved = readState();
      const marks = saved.fingerprintTarget === key ? saved.fingerprints || {} : {};
      const report = { ...emptyIncremental(), lastRunAt: new Date(now()).toISOString() };
      if (saved.fingerprintTarget !== key) updateState(state => {
        if (state.fingerprintTarget !== key) Object.assign(state, { fingerprintTarget: key, fingerprints: {} });
      });
      try {
        const docs = followupUrls(), leads = load(), prepared = [];
        const start = Math.max(0, leads.findIndex(lead => lead.id === resumeId));
        let sliceStarted = performance.now();
        for (let index = 0; index < leads.length; index++) {
          if (index % 20 === 0 && cancelled()) break;
          const lead = leads[(start + index) % leads.length];
          if (!deferred(lead)) {
            report.scanned++;
            // 单个客户读取失败只跳过这一位，不让整轮同步失败。
            try {
              const messages = readMessages(lead).filter(item => item.kind !== 'placeholder');
              const fields = row(lead, analysis.latest(lead), messages, analysis.rating?.(lead), docs.get(lead.id));
              prepared.push({ id: lead.id, fields });
            } catch (error) {
              report.skipped = (report.skipped || 0) + 1;
              report.lastSkip ??= lead.id + '：' + clip(error.message, 80);
            }
          }
          // 单个客户的同步读取也可能较慢，花完本段时间就提前让出。
          if ((index + 1) % 20 === 0 || performance.now() - sliceStarted >= 8) {
            await yieldTurn();
            sliceStarted = performance.now();
          }
        }
        if (prepared.length && !cancelled()) {
          const rows = await cachedRows(app, config, cancelled, prepared);
          const updates = [];
          const columns = prepared.some(record => rows.has(record.id)) ? await tableColumns(app, config) : new Set();
          const current = new Map(leads.map(lead => [lead.id, lead]));
          const held = new Set(saved.pendingWrites?.[pendingKey(config)]);
          let nextId;
          for (const [index, record] of prepared.entries()) {
            if (index % 20 === 0 && cancelled()) break;
            const recordId = rows.get(record.id);
            if (held.has(record.id)) {
              report.pending++;
              report.lastError = '上次写入未获完整确认，请核对后按客户手动刷新';
            } else if (recordId) {
              const fields = aiTableUpdateFields(record.fields, config.fieldMap, columns, protectedRow(current.get(record.id), config));
              if (Object.keys(fields).length && fingerprint(recordId, fields) !== marks[record.id]) {
                report.pending++;
                if (updates.length < 300) updates.push({ ...record, record_id: recordId });
                else nextId ??= record.id;
              }
            }
            if ((index + 1) % 20 === 0) await yieldTurn();
          }
          for (let index = 0; index < updates.length && !cancelled(); index += 100) {
            const count = await writeBatch(app, config, 'batch_update', updates.slice(index, index + 100), cancelled,
              { markFields: true, skipDeferred: true });
            report.written += count;
            report.pending -= count;
          }
          resumeId = nextId;
        }
        syncFailures = retrySyncAt = 0;
      } catch (error) {
        syncFailures = Math.min(syncFailures + 1, 4);
        retrySyncAt = syncFailures === 1 ? 0 : now() + Math.min(10, 2 ** syncFailures) * 60000;
        report.lastError = clip(error.message, 160);
      }
      report.durationMs = Math.round(now() - Date.parse(report.lastRunAt));
      updateState(state => Object.assign(state, { incrementalTarget: key, incremental: report }));
      if (report.lastError) logger.warn?.('[sales-inbox] 客户跟进总表增量同步失败', report.lastError, '已写入', report.written, '行');
      else if (report.written) logger.info?.('[sales-inbox] 客户跟进总表增量同步', report.written, '行，待写', report.pending, '行');
      return report;
    }).finally(() => { running = null; });
    return running;
  }

  // 客户一进来就先建一行基本信息，后续由增量同步补全。
  let knownTarget;
  // 客户被移交后，不等 18:30，马上把总表里的「负责销售」「移交记录」改过来
  let ownerMarks = null;
  const ownerMark = lead => (lead.owner?.id || '') + '|' + transferText(lead);
  function basics(stopped = () => false, onlyId) {
    if (stopped()) return;
    return withRows(async () => {
      const config = settings();
      if (!config) return unconfigured;
      const app = feishu();
      if (!app) return unconfigured;
      const key = targetKey(config);
      if (knownTarget !== key) {
        knownTarget = key;
        ownerMarks = null;
        retryBasicsAt = readFailures = 0;
      }
      if (now() < retryBasicsAt) return;
      const cancelled = guard(app, config, stopped);
      const leads = load().filter(lead => !onlyId || lead.id === onlyId);
      if (!leads.length) return;
      const marks = new Map(leads.map(lead => [lead.id, ownerMark(lead)]));
      const moved = ownerMarks ? leads.filter(lead => ownerMarks.has(lead.id) && ownerMarks.get(lead.id) !== marks.get(lead.id)) : [];
      if (!moved.length && !rowsByIntake && leads.every(lead => !isManualCustomer(lead) && isManagedByIntakeMaster(lead, config))) {
        ownerMarks = onlyId ? new Map([...(ownerMarks || []), ...marks]) : marks;
        return;
      }
      if (ownerMarks && recordIds.key === key && !moved.length && leads.every(lead =>
        ownerMarks.has(lead.id) && recordIds.rows.has(lead.id))) return;
      const docs = rowsByIntake ? followupUrls() : null;
      let rows;
      try {
        const force = leads.some(lead => !recordIds.rows.has(lead.id) && mayCreate(lead, config, docs));
        rows = await cachedRows(app, config, cancelled, leads, moved.length > 0 || force);
        readFailures = 0;
        retryBasicsAt = 0;
      } catch (error) {
        readFailures = Math.min(readFailures + 1, 4);
        retryBasicsAt = now() + Math.min(10, 2 ** readFailures) * 60000;
        throw error;
      }
      if (cancelled()) return;
      const ownerUpdates = moved.filter(lead => rows.has(lead.id)).map(lead => ({ id: lead.id, record_id: rows.get(lead.id),
        fields: { 负责销售: clip(lead.owner?.name, 50), 移交记录: transferText(lead) } }));
      let written = 0;
      for (let index = 0; index < ownerUpdates.length && !cancelled(); index += 100) {
        const batch = ownerUpdates.slice(index, index + 100);
        written += await writeBatch(app, config, 'batch_update', batch, cancelled);
      }
      const missing = leads.filter(lead => !rows.has(lead.id) && mayCreate(lead, config, docs));
      for (let index = 0; index < missing.length && !cancelled(); index += 100) {
        const batch = missing.slice(index, index + 100);
        const records = batch.map(lead => ({ fields: Object.fromEntries(Object.entries({
          客户: customerName(lead), 负责销售: clip(lead.owner?.name, 50), 等级: basicGrade(lead),
          从哪来: isManualCustomer(lead) ? manualSource(lead) : clip(lead.source, 120),
          ...(isManualCustomer(lead) && { 跟进状态: statusFields(lead).跟进状态 || followStatusLabels.first }),
          客户编号: lead.id, 加好友时间: stamp(lead.enteredAt),
          移交记录: transferText(lead),
        }).filter(([, value]) => value !== null && value !== '')) }));
        written += await writeBatch(app, config, 'batch_create', records, cancelled);
      }
      if (!cancelled()) ownerMarks = onlyId ? new Map([...(ownerMarks || []), ...marks]) : marks;
      if (written) logger.info?.('[sales-inbox] 客户跟进总表基本信息写入', written, '行');
    });
  }

  // 每分钟看一次：到了设定时间、今天还没跑过，就跑一次。
  // 每日分析任务异常退出后，30 分钟再试。
  let retryAfter = 0;
  async function tick(stopped) {
    const config = settings();
    if (!config) return unconfigured;
    if (now() < retryAfter) return;
    const today = dateFor(now());
    const saved = readState();
    if (saved.lastRunDate === today && (saved.lastTarget === targetKey(config) || (!saved.lastTarget && config === aiTableDefaults))) return;
    if (timezoneClock(now()) < config.at) return;
    try { await run({ reason: 'schedule', stopped }); }
    catch (error) { retryAfter = now() + 30 * 60_000; throw error; }
  }

  async function lookupUrl(id) {
    return withRows(async () => {
      const config = settings(), app = feishu();
      if (!config || !app) return '';
      await existingRows(app, config, guard(app, config, () => false));
      return recordUrl(id);
    });
  }

  function clearRowIndex(row) {
    const id = row.customer_id, key = 'rows:' + row.target_fingerprint;
    const pending = pendingKey({ tenantKey: row.tenant_key, base: row.base_id, table: row.table_id });
    storage.transaction(() => {
      stateDoc.update(key, index => {
        if (!index) return;
        return { ...index, rows: (index.rows ?? []).filter(([customer]) => customer !== id),
          recentCreates: (index.recentCreates ?? []).filter(([customer]) => customer !== id) };
      });
      updateState(state => {
        if (state.fingerprints) delete state.fingerprints[id];
        if (state.pendingWrites) release(state, pending, [id]);
        if (state.activeWrites) delete state.activeWrites[JSON.stringify([pending, id])];
      });
    });
    recordIds.rows.delete(id);
    recordIds.missing.delete(id);
    ownerMarks?.delete(id);
  }

  async function compensate(row, stopped) {
    const id = row.customer_id, key = row.target_fingerprint;
    const backoff = Math.min(300_000, 5000 * 2 ** Math.min(row.attempts - 1, 6));
    const graceUntil = row.row_created_at == null ? 0 : row.row_created_at + replicationGrace;
    let deleting = false;
    function review(error, code = null) {
      if (deletions.finish(row, 'manual_review', { error, code })) {
        logger.warn?.('[sales-inbox] 手动客资总表删行待人工核对', {
          customerId: id, targetFingerprint: key, reason: error, feishuCode: code,
        });
      }
    }
    function retry(status, error, code, earliest = 0) {
      deletions.finish(row, status, { error, code, next: Math.max(now() + backoff, earliest) });
    }
    try {
      const config = { tenantKey: row.tenant_key, base: row.base_id, table: row.table_id,
        fieldMap: JSON.parse(row.field_map_json) };
      const app = feishu?.();
      if (fingerprintTarget(config) !== key) return review('删除目标与租户指纹不一致');
      function verify() {
        const current = settings();
        if (!current || current.enabled === false || current.tenantKey !== row.tenant_key ||
            fingerprintTarget(current) !== key || typeof app?.authorized !== 'function' || app !== feishu() ||
            (app.tenantKey && app.tenantKey !== row.tenant_key)) {
          throw Object.assign(new Error('目标表、租户或飞书授权已变更'), { code: 'TARGET_CHANGED' });
        }
        if (!isManualCustomerId(id) || storage.getCustomer(id)) {
          throw Object.assign(new Error('本地客户状态异常'), { code: 'CUSTOMER_CHANGED' });
        }
        const lease = deletions.get(id, key);
        if (stopped() || lease.lease_token !== row.lease_token || lease.lease_until <= now()) {
          throw new Error('删行任务已停止或租约过期');
        }
      }
      // Even a cached id must not bypass duplicate detection. Only a confirmed
      // fresh create can be ahead of the search replica.
      const rows = await existingRows(app, config, stopped, null, verify);
      verify();
      const found = rows.get(id);
      if (found) {
        if (row.status === 'pending_delete' && row.record_id && row.record_id !== found && now() < graceUntil) {
          return review('新建行回执与检索行号冲突，禁止自动删行');
        }
        if (row.record_id !== found && !deletions.located(row, found)) return;
        row.record_id = found;
      } else if (row.status !== 'pending_delete' || !row.record_id || now() >= graceUntil) {
        if (now() < graceUntil) return retry('pending_locate', '等待建行索引同步', row.last_feishu_code, graceUntil);
        return deletions.finish(row, 'deleted', { code: row.last_feishu_code });
      } else if ([...rows.values()].includes(row.record_id)) {
        return review('建行回执与客户编号不一致');
      }
      deleting = true;
      const result = await app.authorized(`/bitable/v1/apps/${config.base}/tables/${config.table}/records/${encodeURIComponent(row.record_id)}`,
        { method: 'DELETE', retryLimit: 0, retryInvalidToken: false, preSend: verify });
      if (result?.code || result?.status >= 400 || result?.data?.deleted !== true) throw result;
      deletions.finish(row, 'deleted');
    } catch (error) {
      const http = Number(error?.httpStatus ?? error?.diagnostic?.httpStatus ?? error?.status ?? error?.statusCode);
      const code = Number(error?.code) || ([400, 401, 403, 404, 429].includes(http) ? http : null);
      if (error?.code === 'DUPLICATE_CUSTOMER_ID') return review('客户编号重复，禁止自动删行');
      if (['TARGET_CHANGED', 'CUSTOMER_CHANGED'].includes(error?.code)) return review(error.message);
      if (http === 429 || [429, 99991400, 1254290].includes(code)) {
        return retry(deleting ? 'pending_delete' : 'pending_locate', '飞书限流', code,
          now() + (Number(error?.retrySeconds) || 0) * 1000);
      }
      if (isFeishuPermissionDenied(error) || error?.invalidToken || [401, 403].includes(http)) {
        return review('飞书授权失效或权限不足', code);
      }
      if (deleting && code === 1254043) {
        // A not-found response alone is never proof. Re-scan on the next pass.
        return retry('pending_locate', '飞书记录不存在，待按编号复核', code, graceUntil);
      }
      if ([400, 404].includes(http) ||
          [400, 401, 403, 1254040, 1254041, 1254006, 99991663, 99991665, 99991677].includes(code)) {
        return review('请核对飞书授权、表及字段配置', code);
      }
      retry('unknown', '飞书操作结果未确认，待按编号复核', code);
    } finally {
      clearRowIndex(row);
    }
  }

  function processDeletions(stopped, id) {
    if (storage.readOnly || stopped()) return;
    return withRows(async () => {
      for (const candidate of deletions.due(id)) {
        if (stopped()) break;
        const row = deletions.claim(candidate);
        if (row) await compensate(row, stopped);
      }
    });
  }
  function deleteRow(id, stopped = () => false) {
    if (isManualCustomerId(id)) return processDeletions(stopped, id);
  }
  const tickDeletions = (stopped = () => false) => processDeletions(stopped);

  function status() {
    const config = settings();
    if (!config) return { ...unconfigured, running: false, incremental: emptyIncremental() };
    const { last, lastReportTarget, lastRunDate, lastTarget, lastWrite, lastWriteTarget, incremental, incrementalTarget } = readState();
    const key = targetKey(config);
    const legacy = config === aiTableDefaults;
    return { ...config, running: Boolean(running), ...(lastWriteTarget === key && { lastWrite }),
      incremental: incrementalTarget === fingerprintTarget(config) ? incremental : emptyIncremental(),
      ...((lastReportTarget === key || legacy && !lastReportTarget) && { last }),
      ...((lastTarget === key || legacy && !lastTarget) && { lastRunDate }) };
  }
  return { tick, basics, sync, run, recordUrl, lookupUrl, status,
    enqueueDeletion, deleteRow, tickDeletions, deletionStatus: deletions.summary };
}
