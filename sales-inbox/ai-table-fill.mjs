// 每天固定时间（默认 18:30，按公司时区）由 DeepSeek Harness 把「客户跟进总表」填完整：
// 1. 有新聊天、或还没有新版画像卡的客户，先让 AI 重新看一遍聊天（客户分析 / 画像）；
// 2. 按客户编号把画像、等级、热度、问过的问题、最近动态等写进飞书表（只写这张表自己的字段，不碰其他表）。
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { transferText } from './customer-transfers.mjs';
import { followStatusLabels } from './follow-status.mjs';

export const aiTableDefaults = { base: 'UIX5bxioGa3d70sz3hqc1Sw0n6g', table: 'tblmR9Nnw69fpwK4', at: '18:30' };
export const aiTableOutputColumns = Object.freeze([
  '客户编号', '客户', '负责销售', '等级', '从哪来', '加好友时间', '第一次回复', '移交记录',
  '热度', '一句话画像', '客户身份', '教学科目', '所在城市', '学员规模', '想要什么', '感兴趣的',
  '还没回答的问题', '问过的问题', '客户担心什么', '下次顺口问', 'AI建议下一步', '销售定的下一步',
  '客户最近说的话', '聊天条数', '客户说了几句', '跟进档案', 'AI更新时间', '下次跟进日期',
  '客户最后回复', '几天没回', '我们最后发消息', '跟进状态', '状态理由', '成交日期', '成交金额',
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

const firstReplyText = response => !response ? '' : response.state === 'replied' ? (Number.isFinite(response.minutes) ? response.minutes + ' 分钟后回复' : '已回复') :
  response.state === 'waiting' ? '还没回复' : response.state === 'not-tracked' ? '不计时（下班后加的或老客户）' : '还没确认';

export function createAiTableFill({ folder, load, analysis, readMessages, readRecordings = () => [], feishu, hasModel, now = Date.now, dateFor, timezoneClock, followupUrls = () => new Map(), firstResponses = () => new Map(), followStatusOf = () => null, deals = null,
  logger = console, settings = () => aiTableDefaults, gradeView = null }) {
  const statePath = join(folder, 'ai-table-fill.json');
  const readState = () => { try { return existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : {}; } catch { return {}; } };
  const writeState = value => writeFileSync(statePath, JSON.stringify(value, null, 2));
  let running = null;
  let readFailures = 0;
  let retryBasicsAt = 0;
  const exclusive = task => {
    running = Promise.resolve().then(task).finally(() => { running = null; });
    return running;
  };
  const omitNulls = fields => Object.fromEntries(Object.entries(fields).filter(([, value]) => value != null));

  function statusFields(lead) {
    let follow = null;
    try { follow = followStatusOf(lead); } catch { follow = null; }
    const deal = deals?.latestConfirmed(lead.id);
    return { ...(follow ? { 跟进状态: followStatusLabels[follow.queueStatus], 状态理由: clip(follow.reason + (follow.uncertain ? '（' + follow.uncertain + '）' : ''), 120) } : {}),
      成交日期: deal ? Date.parse(deal.date + 'T00:00:00+08:00') : null, 成交金额: deal?.amount ?? null };
  }

  function row(lead, result, messages, rating, docUrl, response) {
    const portrait = result?.portrait || {};
    const card = portrait.card || {};
    const incoming = messages.filter(item => item.direction === 'incoming' && item.text?.trim());
    const meaningful = incoming.filter(item => !smallTalk.test(item.text.trim()));
    const outgoing = messages.filter(item => item.direction === 'outgoing' && item.text?.trim());
    const lastIn = incoming.at(-1), lastOut = outgoing.at(-1);
    const days = lastIn ? Math.floor((now() - Date.parse(lastIn.at)) / 86400000) : null;
    const asked = meaningful.filter(item => askLike.test(item.text)).length;
    const heat = !meaningful.length || days > 7 ? '冷' : days <= 2 && (asked >= 2 || meaningful.length >= 4) ? '热' : '温';
    const deal = rating?.active || (rating?.items?.length === 1 ? rating.items[0] : null);
    // 等级统一用「只看聊天记录」的 SABC（AI 优先、人工可改）；没接入时沿用旧逻辑
    let view = null;
    try { view = gradeView?.(lead) || null; } catch { view = null; }
    const grade = view ? view.grade : (deal?.effective && !deal.effective.cleared && deal.effective.grade) ||
      (rating?.legacy && !rating.legacy.cleared && rating.legacy.grade) || lead.effectiveGrade || lead.grade || '';
    const questions = Array.isArray(card.questions) ? card.questions : [];
    const interestText = [...(card.interests || []), card.want || ''].join(' ');
    const interests = products.filter(([, pattern]) => pattern.test(interestText)).map(([name]) => name);
    const concerns = (portrait.objections || []).map(item => typeof item === 'string' ? item : item?.text).filter(Boolean);
    const fields = {
      客户: clip(lead.name, 100) || lead.id,
      负责销售: clip(lead.owner?.name, 50),
      等级: /^[SABC]$/.test(grade) || ['待回复', '待评估'].includes(grade) ? grade : '还没定',
      热度: heat,
      一句话画像: clip(card.headline || result?.summary, 200),
      客户身份: roles.has(card.role) ? card.role : '还不清楚',
      教学科目: clip(card.subject, 50),
      所在城市: clip(card.city, 50),
      学员规模: clip(card.students, 50),
      从哪来: clip(card.source, 120),
      想要什么: clip(card.want, 300),
      感兴趣的: interests,
      还没回答的问题: questions.filter(item => !item.answered).map(item => '· ' + clip(item.q, 120)).join('\n'),
      问过的问题: questions.map(item => (item.answered ? '✓ ' : '✗ ') + clip(item.q, 120)).join('\n'),
      客户担心什么: concerns.slice(0, 4).map(item => '· ' + clip(item, 120)).join('\n'),
      下次顺口问: (card.unknowns || []).slice(0, 4).join('、'),
      AI建议下一步: clip(({ '先确认当前要推进的购买事项。': '先问清楚客户最想要哪个产品。', '暂停主动联系，先核对客户许可。': '先别主动联系，等客户来找你。' })[result?.approach] || result?.approach, 300),
      销售定的下一步: clip(lead.nextStep, 200),
      客户最近说的话: lastIn ? clip(lastIn.text, 200) : '',
      聊天条数: messages.filter(item => item.text?.trim()).length,
      客户说了几句: incoming.length,
      客户编号: lead.id,
      第一次回复: firstReplyText(response),
      移交记录: transferText(lead),
      ...(docUrl && { 跟进档案: { link: docUrl, text: '打开跟进档案' } }),
      AI更新时间: stamp(result?.at) || now(),
      ...(view && {
        评级依据: clip(view.reason, 300),
        评级来源: view.source === '人工' ? '人工调整' : view.source === '规则' ? '规则判定' : view.source ? 'AI 评定' : '',
        ...(stamp(view.at) && { 评级时间: stamp(view.at) }),
        等级变化: clip(view.change, 120),
      }),
    };
    const nextAt = stamp(lead.nextAt);
    if (nextAt) fields.下次跟进日期 = nextAt;
    if (lastIn) { fields.客户最后回复 = stamp(lastIn.at); fields.几天没回 = days; }
    if (lastOut) fields.我们最后发消息 = stamp(lastOut.at);
    const entered = stamp(lead.enteredAt);
    if (entered) fields.加好友时间 = entered;
    return { ...omitNulls(fields), ...statusFields(lead) };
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
  let recordIds = { key: '', rows: new Map() };
  function remember(config, entries) {
    const key = targetKey(config);
    if (recordIds.key !== key) recordIds = { key, rows: new Map() };
    for (const [id, recordId] of entries) recordIds.rows.set(id, recordId);
  }
  function recordUrl(id) {
    const config = settings();
    const recordId = config && recordIds.key === targetKey(config) && recordIds.rows.get(id);
    if (!recordId) return '';
    const url = new URL('https://feishu.cn/base/' + config.base);
    url.searchParams.set('table', config.table);
    url.searchParams.set('record', recordId);
    return url.href;
  }

  async function existingRows(app, config, stopped) {
    const { base, table } = config;
    const idField = aiTableColumn(config.fieldMap, '客户编号');
    const rows = new Map();
    const cursors = new Set();
    let pageToken = '';
    do {
      if (stopped()) return rows;
      const query = new URLSearchParams({ page_size: '500', ...(pageToken && { page_token: pageToken }) });
      const { data } = await app.authorized(`/bitable/v1/apps/${base}/tables/${table}/records/search?${query}`,
        { method: 'POST', payload: { field_names: [idField] } }) ?? {};
      const items = data?.items ?? (data?.total === 0 && data.has_more === false ? [] : undefined);
      if (!Array.isArray(items) || typeof data.has_more !== 'boolean') throw new Error('客户跟进总表索引响应缺少有效的 data/items');
      for (const item of items) {
        const key = item?.fields?.[idField];
        const id = Array.isArray(key) ? key.map(part => part?.text || '').join('') : key;
        if (!id) continue;
        if (typeof id !== 'string' || typeof item.record_id !== 'string' || !item.record_id) {
          throw new Error('客户跟进总表索引包含无效记录');
        }
        if (rows.has(id)) throw new Error('客户跟进总表有重复客户编号，请处理后重试');
        rows.set(id, item.record_id);
      }
      remember(config, rows);
      pageToken = data.has_more ? data.page_token : '';
      if (data.has_more && (typeof pageToken !== 'string' || !pageToken.trim() || cursors.has(pageToken))) {
        throw new Error('客户跟进总表分页游标缺失或重复');
      }
      cursors.add(pageToken);
    } while (pageToken);
    return rows;
  }

  function basicGrade(lead) {
    if (!gradeView) return '还没定';
    try { return gradeView(lead)?.grade || '待评估'; } catch { return '待评估'; }
  }

  // 只写表里真有的列：旧表少了新加的列也不会整批写失败
  const columnCache = new Map();
  async function tableColumns(app, config) {
    const key = config.base + '/' + config.table;
    const hit = columnCache.get(key);
    if (hit && now() - hit.at < 10 * 60000) return hit.names;
    const names = new Set();
    let pageToken = '';
    try {
      do {
        const query = new URLSearchParams({ page_size: '100', ...(pageToken && { page_token: pageToken }) });
        const { data } = await app.authorized(`/bitable/v1/apps/${config.base}/tables/${config.table}/fields?${query}`) ?? {};
        if (!Array.isArray(data?.items)) return null;
        for (const field of data.items) if (typeof field?.field_name === 'string') names.add(field.field_name);
        pageToken = data.has_more ? data.page_token : '';
      } while (pageToken);
    } catch { return null; }
    columnCache.set(key, { at: now(), names });
    return names;
  }

  async function writeBatch(app, config, action, records) {
    const columns = await tableColumns(app, config);
    const body = await app.authorized(`/bitable/v1/apps/${config.base}/tables/${config.table}/records/${action}`,
      { method: 'POST', payload: { records: records.map(record => ({ ...record,
        fields: Object.fromEntries(Object.entries(record.fields).map(([name, value]) => [aiTableColumn(config.fieldMap, name), value])
          .filter(([name]) => !columns || columns.has(name))),
      })) } });
    const returned = body?.data?.records;
    if (!Array.isArray(returned) || returned.length !== records.length ||
        returned.some(item => typeof item?.record_id !== 'string' || !item.record_id)) {
      throw new Error('客户跟进总表写入批次未获完整确认');
    }
    const ids = new Set(returned.map(item => item.record_id));
    if (ids.size !== records.length || (action === 'batch_update' && records.some(item => !ids.has(item.record_id)))) {
      throw new Error('客户跟进总表写入批次返回的记录编号有误');
    }
    if (action === 'batch_create') {
      remember(config, records.map((record, index) => [record.fields.客户编号, returned[index].record_id]).filter(([id]) => id));
    }
    return returned.length;
  }

  async function run({ reason = 'schedule', stopped = () => false, onlyIds } = {}) {
    while (running) await running.catch(() => {});
    return exclusive(async () => {
      const config = settings();
      if (!config) return unconfigured;
      const app = feishu();
      if (!app) return unconfigured;
      const cancelled = guard(app, config, stopped);
      const started = now();
      const report = { reason, startedAt: new Date(started).toISOString(), analyzed: 0, written: 0, skipped: 0, failed: [] };
      const leads = load().filter(lead => !onlyIds || onlyIds.includes(lead.id));
      const rows = await existingRows(app, config, cancelled);
      const creates = [], updates = [];
      const docs = followupUrls();
      let responses = new Map();
      try { responses = firstResponses(leads); } catch { /* 首响算不出来就先空着 */ }
      for (const lead of leads) {
        if (cancelled()) break;
        let messages = [];
        try { messages = readMessages(lead).filter(item => item.kind !== 'placeholder'); } catch { messages = []; }
        if (!messages.some(item => item.text?.trim()) &&
            !readRecordings(lead).some(recording => !recording.revokedAt && recording.state === 'ready' && recording.transcript?.text?.trim())) {
          // 尚无可用沟通内容，只更新基本信息。
          report.skipped++;
          const recordId = rows.get(lead.id);
          // 没聊天的客户也刷新等级：没采到聊天显示「待评估」，不再停在导入时的「还没定」
          if (recordId) updates.push({ record_id: recordId, fields: { 客户: clip(lead.name, 100) || lead.id, 负责销售: clip(lead.owner?.name, 50),
            ...(gradeView && { 等级: basicGrade(lead) }),
            第一次回复: firstReplyText(responses.get(lead.id)), 移交记录: transferText(lead), ...statusFields(lead) } });
          continue;
        }
        let result = analysis.latest(lead);
        // 旧画像没有「客户态度」判断的，客户说过话就补跑一次，用来识别「明确不要 / 以后再说」
        const needsCard = !result?.portrait?.card || (!result.portrait.card.outcome && messages.some(item => item.direction !== 'outgoing'));
        const stale = result && analysis.signature(lead) !== result.signature;
        if (hasModel() && (!result || stale || needsCard)) {
          try {
            result = await analysis.analyze(lead, undefined, { force: needsCard && !stale });
            report.analyzed++;
          } catch (error) {
            report.failed.push({ id: lead.id, name: lead.name, issue: clip(error.message, 120) });
            result = analysis.latest(lead) || result;
          }
        }
        const fields = row(lead, result, messages, analysis.rating?.(lead), docs.get(lead.id), responses.get(lead.id));
        const recordId = rows.get(lead.id);
        if (recordId) updates.push({ record_id: recordId, fields }); else creates.push({ fields });
      }
      // 写入前重新核对新建行，避免其他表格编辑者已建同一客户行。
      const fresh = creates.length && !cancelled() ? await existingRows(app, config, cancelled) : rows;
      for (const item of creates.splice(0)) {
        const recordId = fresh.get(item.fields.客户编号);
        if (recordId) updates.push({ record_id: recordId, fields: item.fields }); else creates.push({ fields: omitNulls(item.fields) });
      }
      for (const [path, list] of [['batch_create', creates], ['batch_update', updates]]) {
        for (let index = 0; index < list.length && !cancelled(); index += 100) {
          report.written += await writeBatch(app, config, path, list.slice(index, index + 100));
        }
      }
      report.finishedAt = new Date(now()).toISOString();
      report.stopped = cancelled();
      writeState({ ...readState(), ...(reason === 'schedule' && !report.stopped && { lastRunDate: dateFor(started), lastTarget: targetKey(config) }), last: report, lastReportTarget: targetKey(config) });
      logger.info?.('[sales-inbox] 客户跟进总表已更新', report.written, '行，AI 重新分析', report.analyzed, '位，失败', report.failed.length);
      return report;
    });
  }

  // 客户一进来就先建一行基本信息（不调 AI），后面的内容等每天的定时任务补；下班后进来的，第二天补。
  let knownIds = null;
  let knownTarget;
  // 客户被移交后，不等 18:30，马上把总表里的「负责销售」「移交记录」改过来
  let ownerMarks = null;
  const ownerMark = lead => (lead.owner?.id || '') + '|' + transferText(lead);
  function basics(stopped = () => false) {
    if (running || stopped()) return;
    return exclusive(async () => {
      const config = settings();
      if (!config) return unconfigured;
      const app = feishu();
      if (!app) return unconfigured;
      const key = targetKey(config);
      if (knownTarget !== key) {
        knownTarget = key;
        knownIds = ownerMarks = null;
        retryBasicsAt = readFailures = 0;
      }
      if (now() < retryBasicsAt) return;
      const cancelled = guard(app, config, stopped);
      const leads = load();
      const marks = new Map(leads.map(lead => [lead.id, ownerMark(lead)]));
      const moved = ownerMarks ? leads.filter(lead => ownerMarks.has(lead.id) && ownerMarks.get(lead.id) !== marks.get(lead.id)) : [];
      if (knownIds && !moved.length && leads.every(lead => knownIds.has(lead.id))) return;
      let rows;
      try {
        rows = await existingRows(app, config, cancelled);
        readFailures = 0;
        retryBasicsAt = 0;
      } catch (error) {
        readFailures = Math.min(readFailures + 1, 4);
        retryBasicsAt = now() + Math.min(10, 2 ** readFailures) * 60000;
        throw error;
      }
      if (cancelled()) return;
      const ownerUpdates = moved.filter(lead => rows.has(lead.id)).map(lead => ({ record_id: rows.get(lead.id),
        fields: { 负责销售: clip(lead.owner?.name, 50), 移交记录: transferText(lead) } }));
      for (let index = 0; index < ownerUpdates.length && !cancelled(); index += 100) {
        const batch = ownerUpdates.slice(index, index + 100);
        await writeBatch(app, config, 'batch_update', batch);
        logger.info?.('[sales-inbox] 客户跟进总表更新移交', batch.length);
      }
      knownIds = new Set(rows.keys());
      const missing = leads.filter(lead => !knownIds.has(lead.id));
      let responses = new Map();
      try { responses = firstResponses(missing); } catch { /* 首响算不出来就先空着 */ }
      for (let index = 0; index < missing.length && !cancelled(); index += 100) {
        const batch = missing.slice(index, index + 100);
        const records = batch.map(lead => ({ fields: Object.fromEntries(Object.entries({
          客户: clip(lead.name, 100) || lead.id, 负责销售: clip(lead.owner?.name, 50), 等级: basicGrade(lead),
          从哪来: clip(lead.source, 120), 客户编号: lead.id, 加好友时间: stamp(lead.enteredAt), 第一次回复: firstReplyText(responses.get(lead.id)),
          移交记录: transferText(lead),
        }).filter(([, value]) => value !== null && value !== '')) }));
        await writeBatch(app, config, 'batch_create', records);
        for (const lead of batch) knownIds.add(lead.id);
        logger.info?.('[sales-inbox] 客户跟进总表新建基本行', records.length);
      }
      if (!cancelled()) ownerMarks = marks;
    });
  }

  // 每分钟看一次：到了设定时间、今天还没跑过，就跑一次。
  async function tick(stopped) {
    const config = settings();
    if (!config) return unconfigured;
    const today = dateFor(now());
    const saved = readState();
    if (saved.lastRunDate === today && (saved.lastTarget === targetKey(config) || (!saved.lastTarget && config === aiTableDefaults))) return;
    if (timezoneClock(now()) < config.at) return;
    await run({ reason: 'schedule', stopped });
  }

  return { tick, basics, run, recordUrl, status: () => {
    const config = settings();
    if (!config) return { ...unconfigured, running: false };
    const { last, lastReportTarget, lastRunDate, lastTarget } = readState();
    const key = targetKey(config);
    const legacy = config === aiTableDefaults;
    return { ...config, running: Boolean(running),
      ...((lastReportTarget === key || legacy && !lastReportTarget) && { last }),
      ...((lastTarget === key || legacy && !lastTarget) && { lastRunDate }) };
  } };
}
