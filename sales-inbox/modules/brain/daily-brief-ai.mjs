import { createHash } from 'node:crypto';
import { withinSignal } from '../../ai-shadow.mjs';
import { shiftBusinessDate, validBusinessDate } from '../../business-clock.mjs';
import { containsContact } from '../mobile-api/shared.mjs';
import { createBrainAdapter } from './model-adapter.mjs';

const count = n => Number.isSafeInteger(n) && n >= 0 ? n : null;
const rate = n => Number.isFinite(n) && n >= 0 && n <= 1 ? n : null;
const status = value => ['ok','partial','unavailable','disabled'].includes(value) ? value : 'unavailable';
const fields = (row, keys, read = count) => Object.fromEntries(keys.map(key => [key,read(row?.[key])]));
const workFields = {
  materialPending:['pendingScreenshots','highRiskScreenshots','recognizingScreenshots','multiSpeakerAudioReviews',
    'mdPrimarySpeakerReviews','pendingCallSlots','gradeBlockingLongAudioReviews'],
  scheduledPlans:['overduePlans','dueTodayPlans'],
  ownershipAndIntake:['takeoverHeld','unclaimedHeld','conflictHeld','pendingAcquisitions'],
  complianceAndRisk:['redlineOpen','p0RedlineOpen','riskyWecomAccounts'],
};

// No pass-through objects, even for coverage or work items. Keep the key order stable for hashing.
export function sanitizePublicBriefInput(brief) {
  const { meta, periodFlow:f, cohortSection:c, currentStock:s } = brief;
  const pool = s?.customerPool, work = s?.workItems;
  const coverage = fields(s?.coverage,['pipeline','customerPool','workItems','materials','callSlots',
    'gradeBlockingLongAudio','plans','ownership','compliance','accountHealth'],status);
  // Active readers publish individual sources. Honor any explicit veto on the entire group.
  if (work && s.coverage?.workItems === undefined) {
    const sources = ['materials','callSlots','gradeBlockingLongAudio','plans','ownership','compliance','accountHealth'];
    if (sources.some(key => usable(coverage[key])))
      coverage.workItems = sources.every(key => coverage[key] === 'ok') ? 'ok' : 'partial';
  }
  return {
    businessDate:validBusinessDate(meta?.businessDate) ? meta.businessDate : null,
    scopeLevel:'ALL',
    periodFlow:{
      ...fields(f,['newCustomers','effectiveComm','phoneCalls','appointments','dealsConfirmed']),
      saleAmount:Number.isFinite(f?.saleAmount) && f.saleAmount >= 0 ? f.saleAmount : null,
      coverage:fields(f?.coverage,['acquisitions','communications','calls','appointments','deals'],status),
    },
    cohortSection:{
      batchDate:validBusinessDate(c?.batchDate) ? c.batchDate : null, status:status(c?.status),
      ...fields(c,['total','followed','timePending','attemptOnly','noEvidence','uploaded','unuploaded','waived','unassigned']),
    },
    currentStock:{
      ...fields(s,['saPipeline','saOverdue']),
      customerPool:{
        ...fields(pool,['total','activePool','historicalHold','unclaimedOrFormer','uploadedTotal','unuploadedTotal',
          'uploadedActivePool','unuploadedActivePool','waived','explicitOverduePlans']),
        ...fields(pool,['fullPoolUploadRate','activePoolUploadRate'],rate),
      },
      workItems:work ? Object.fromEntries(Object.entries(workFields).map(([key,keys]) =>
        [key,work[key] ? fields(work[key],keys) : null])) : null,
      coverage,
    },
  };
}

const usable = value => value === 'ok' || value === 'partial';
const percentage = n => (n*100).toFixed(1);
function metrics(path, covered, definitions) {
  const keys = path.split('.');
  return definitions.map(([key,name,unit,source,aliases = []]) => Object.freeze({
    id:path+'.'+key, name, unit, aliases:Object.freeze(aliases),
    read:input => keys.reduce((row,k) => row?.[k],input)?.[key],
    format:unit === '%' ? percentage : String,
    covered:input => covered(input,source),
  }));
}
const stockCovered = (input,key) => usable(input.currentStock?.coverage?.[key]);
const workMetrics = (group,definitions) => metrics('currentStock.workItems.'+group,
  (input,key) => stockCovered(input,'workItems') && stockCovered(input,key),definitions);

export const BRIEF_AI_METRICS = Object.freeze([
  ...metrics('periodFlow',(input,key) => usable(input.periodFlow?.coverage?.[key]),[
    ['newCustomers','新增好友','户','acquisitions',['新增','新增客户','进线']],
    ['effectiveComm','有效沟通','户','communications'],
    ['phoneCalls','电话','通','calls',['打电话']],
    ['appointments','预约','次','appointments'],
    ['dealsConfirmed','成交','单','deals',['确认成交']],
    ['saleAmount','成交金额','元','deals'],
  ]),
  ...metrics('cohortSection',input => usable(input.cohortSection?.status),[
    ['total','同批进线','户'],['followed','同批已跟进','户'],['timePending','同批时间待核','户'],
    ['attemptOnly','同批仅尝试','户'],['noEvidence','同批暂无依据','户'],['uploaded','同批已上传','户'],
    ['unuploaded','同批未上传','户'],['waived','同批无需上传','户'],['unassigned','同批未分配','户'],
  ]),
  ...metrics('currentStock',input => stockCovered(input,'pipeline'),[
    ['saPipeline','重点客户','户'],['saOverdue','重点客户逾期','户',null,['逾期']],
  ]),
  ...metrics('currentStock.customerPool',input => stockCovered(input,'customerPool'),[
    ['total','全池','户'],['activePool','在池','户'],['historicalHold','历史暂存','户'],
    ['unclaimedOrFormer','待认领或原归属','户'],['uploadedTotal','全池已上传','户'],
    ['unuploadedTotal','全池未上传','户'],['uploadedActivePool','在池已上传','户'],
    ['unuploadedActivePool','在池未上传','户'],['waived','全池免上传','户'],
    ['explicitOverduePlans','明确计划逾期','项'],['fullPoolUploadRate','全池上传率','%'],
    ['activePoolUploadRate','在池上传率','%'],
  ]),
  ...workMetrics('materialPending',[
    ['pendingScreenshots','待核截图','张','materials'],['highRiskScreenshots','高风险截图','张','materials'],
    ['recognizingScreenshots','识别中截图','张','materials'],['multiSpeakerAudioReviews','待核多人录音','条','materials'],
    ['mdPrimarySpeakerReviews','待核转录主讲人','项','materials'],['pendingCallSlots','待核通话时段','项','callSlots'],
    ['gradeBlockingLongAudioReviews','评级待核长录音','条','gradeBlockingLongAudio'],
  ]),
  ...workMetrics('scheduledPlans',[
    ['overduePlans','逾期跟进计划','项','plans',['逾期计划']],['dueTodayPlans','今日到期计划','项','plans'],
  ]),
  ...workMetrics('ownershipAndIntake',[
    ['takeoverHeld','待接管','户','ownership'],['unclaimedHeld','待认领','户','ownership'],
    ['conflictHeld','归属冲突','户','ownership'],['pendingAcquisitions','待核进线','户','ownership'],
  ]),
  ...workMetrics('complianceAndRisk',[
    ['redlineOpen','未结红线','项','compliance'],['p0RedlineOpen','最高优先级未结红线','项','compliance'],
    ['riskyWecomAccounts','风险企微账号','个','accountHealth'],
  ]),
]);
const byId = new Map(BRIEF_AI_METRICS.map(metric => [metric.id,metric]));
const labels = BRIEF_AI_METRICS.flatMap(metric => [metric.name,...metric.aliases].map(name => [name,metric]))
  .sort(([a],[b]) => b.length-a.length);
function metricValue(metric,input) {
  if (!metric?.covered(input)) return null;
  const value = metric.read(input);
  return Number.isFinite(value) ? metric.format(value) : null;
}

function numbersMatch(text, input) {
  const dates = new Set();
  for (const date of [input.businessDate,input.cohortSection?.batchDate]) {
    if (validBusinessDate(date)) { dates.add(date); dates.add(date.slice(5)); }
  }
  let valid = true;
  const body = text.replace(/(?<![\d.])(?:\d{4}-)?\d{2}-\d{2}(?![\d.%]|\s*[户单通元人次笔])/g,date => {
    if (!dates.has(date)) valid = false;
    return ' ';
  }).replace(/(?<![\d.])22[:：]00(?![\d.%])/g,' ');
  const compact = body.replaceAll(' ','');
  if (!valid || /(?:无|没有|未有|未产生|未发生|未形成)(?:任何)?(?:新增|进线|成交|预约|电话|有效沟通|上传|逾期|跟进)|为无/.test(compact))
    return false;
  if (/\d\s*[万亿千百十年月日]|\d[ ,]+\d|[零〇壹贰叁肆伍陆柒捌玖拾佰仟]|百分之/.test(body) ||
      /[一二三四五六七八九十百千万亿两][一二三四五六七八九十百千万亿户单通元人次笔成个点]/.test(compact)) return false;
  const rest = compact.replace(/(\d+(?:\.\d+)?)([%户单通元人次笔项张条个]?)/g, (_,n,unit,offset) => {
    const prefix = compact.slice(0,offset).replace(/(?:数量|户数|次数|数)?(?:为|共计|共|有|[:：])?$/,'');
    const metric = labels.find(([label]) => prefix.endsWith(label))?.[1];
    const expected = metricValue(metric,input);
    if (expected === null || (unit && unit !== metric.unit) ||
        (metric.unit === '%' ? unit !== '%' || (n !== expected && n !== expected.replace(/\.0$/,'')) : n !== expected))
      valid = false;
    return ' ';
  });
  return valid && !/[.%\-]/.test(rest);
}

// Reject likely names without consulting a private roster. Exempt common business phrases first.
function possibleIdentity(text) {
  const compact = text.replaceAll(' ','');
  if (/[小老阿][\u4e00-\u9fff]|编号|交办|微信|飞书|手机号|联系方式|姓名|先生|女士|老师|经理|老板|同学|同事|主管|专员|某某|欧阳|司马|上官|诸葛/.test(compact) ||
      /由[\u4e00-\u9fff]{2,3}(?:负责|核实|跟进|处理)/.test(compact)) return true;
  const other = compact
    .replace(/金额|周期|本周|上周|安排|安全|方法|方案|方式|任务|责任|范围|流程|程度|过程|阶段|通话时段|时钟|分钟|任何|如何|允许|严格|历史|严重|(?<=\d)张/g,'')
    .replace(/提高|较高|偏高|升高|过高|高于|高风险|高意向|高优先级|高度|高效|空白|明确|顾客|回顾|关注|支付|付款|交付/g,'');
  return /[赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦许何吕施张曹严华金魏陶姜谢邹苏潘彭鲁韦马苗方俞袁柳鲍史唐薛雷贺倪汤罗郝安汪戴宋董梁杜阮蓝闵贾江郭林钟徐邱骆蔡田樊胡霍卢莫丁邓洪崔姚陆任邵尹黄萧肖刘曾叶范程傅龚赖段侯邢廖谭熊白高顾付]/.test(other);
}

export function verifyPublicBriefComment(rawText, sanitizedInput) {
  if (typeof rawText !== 'string' || !sanitizedInput || /[\p{Cc}\p{Cf}]/u.test(rawText)) return null;
  const text = rawText.trim();
  if (text.length < 10 || text.length > 180 || !/[\u4e00-\u9fff]/.test(text)) return null;
  if (!/^[\u4e00-\u9fff0-9 ，。、；：！？（）,;:!?.%\-]+$/.test(text)) return null;
  if (text.split(/[。！？!?]/).filter(part => part.trim()).length > 2 || containsContact(text)) return null;
  return !possibleIdentity(text) && numbersMatch(text,sanitizedInput) ? text : null;
}

const directions = Object.freeze({ attention:'请关注', verify:'请核实', highlight:'重点留意' });
const suggestions = Object.freeze({ review:'建议核对相关记录', progress:'建议核实后续进展', coverage:'建议核实材料覆盖情况' });
const instruction = '仅输出严格 JSON，格式为 {"items":[{"metricId":"periodFlow.newCustomers","direction":"verify","suggestionType":"review"}]}。' +
  '选择一至两个不同的可用指标。禁止额外字段、自由文本、自填数字或日期。不得选择空值或覆盖为 unavailable、disabled 的指标。' +
  'direction 可选 '+JSON.stringify(directions)+'，suggestionType 可选 '+JSON.stringify(suggestions)+
  '。metricId 可选 '+BRIEF_AI_METRICS.map(m => m.id+'（'+m.name+'）').join('、');

const exact = (item,keys) => item && typeof item === 'object' && !Array.isArray(item) &&
  Object.keys(item).length === keys.length && keys.every(key => Object.hasOwn(item,key));

function renderSelection(selection,input) {
  if (!exact(selection,['items']) || !Array.isArray(selection.items) ||
      selection.items.length < 1 || selection.items.length > 2) return null;
  const seen = new Set(), sentences = [];
  for (const item of selection.items) {
    if (!exact(item,['metricId','direction','suggestionType'])) return null;
    const { metricId,direction,suggestionType } = item;
    if (seen.has(metricId) || typeof direction !== 'string' || !Object.hasOwn(directions,direction) ||
        typeof suggestionType !== 'string' || !Object.hasOwn(suggestions,suggestionType)) return null;
    const metric = byId.get(metricId);
    const value = metricValue(metric,input);
    if (value === null) return null;
    seen.add(metricId);
    sentences.push(`${input.businessDate}，${directions[direction]}${metric.name}${value}${metric.unit}，${suggestions[suggestionType]}。`);
  }
  return verifyPublicBriefComment(sentences.join(''),input);
}

function parseSelection(raw) {
  try {
    const selection = JSON.parse(raw);
    // JSON.parse keeps only the last duplicate. The closed schema has exactly 1 + 3n keys.
    if (raw.match(/"\s*:/g)?.length !== 1+3*selection?.items?.length) return null;
    return selection;
  } catch { return null; }
}

function dailyLimit(value) {
  return /^\d+$/.test(value) && Number.isSafeInteger(Number(value)) ? Number(value) : 10;
}

// Keep the current day's reservations even at capacity. Evicting one would permit a second call.
function makeRoom(cache, tenantKey, day) {
  const cutoff = shiftBusinessDate(day,-14);
  const older = [];
  let size = 0;
  for (const [key] of cache.entries()) {
    const [tenant,date] = JSON.parse(key);
    if (tenant !== tenantKey) continue;
    if (date < cutoff) cache.delete(key);
    else {
      size++;
      if (date < day) older.push({ date,key });
    }
  }
  older.sort((a,b) => a.date.localeCompare(b.date));
  for (const { key } of older) {
    if (size < 256) break;
    cache.delete(key);
    size--;
  }
  return size < 256;
}

export function createBossDailyBriefAi({ storage, sourceEnv = {}, ai, sandbox, pauseAi, hasModel,
  modelOptions, fetchImpl, generateBrainTurn, timeoutMs = 10_000 }) {
  const generate = createBrainAdapter({ sourceEnv, modelOptions, fetchImpl, generateBrainTurn });
  const enabled = () => sourceEnv.DSH_BOSS_DAILY_BRIEF_AI === '1' && !storage.readOnly &&
    sourceEnv.DSH_SALES_PAUSE_AI !== '1' && sourceEnv.DSH_SALES_SANDBOX_LOCAL !== '1' &&
    sourceEnv.DSH_SALES_SANDBOX !== '1' && !sandbox?.settings?.()?.enabled && !pauseAi() &&
    hasModel() && !ai.isPaused?.() && !storage.read(db => db.isTransaction);

  const pending = new Map();

  async function request(id, json, input, signal) {
    const receipt = { success:false };
    try {
      signal.throwIfAborted();
      const messages = [{ role:'system', content:instruction },{ role:'user', content:json }];
      const result = await withinSignal(generate({ messages, signal }),signal);
      const { model, usage, finishReason, message } = result;
      Object.assign(receipt,{ model, usage, finishReason });
      const selection = finishReason === 'stop' && parseSelection(message.content);
      const comment = renderSelection(selection,input);
      if (!comment) {
        receipt.tripCircuit = false;
        receipt.failureKind = 'parse_rejected';
        return null;
      }
      receipt.success = true;
      return { comment,selection };
    } catch (error) {
      receipt.status = error?.status;
      receipt.tripCircuit = !(error instanceof SyntaxError);
      if (error instanceof SyntaxError) receipt.failureKind = 'parse_rejected';
      if (signal.aborted) {
        receipt.cancelled = signal.reason?.name !== 'TimeoutError';
        if (!receipt.cancelled) receipt.failureKind = 'timeout';
      }
      return null;
    } finally {
      ai.settle(id,receipt);
    }
  }

  async function sharedComment(tenantKey, input, parent) {
    const json = JSON.stringify(input);
    const aggregateHash = createHash('sha256').update(json).digest('hex');
    const day = input.businessDate;
    const key = JSON.stringify([tenantKey,day,'ALL',aggregateHash]);
    if (pending.has(key)) return pending.get(key);
    const dailyKey = JSON.stringify([tenantKey,day]);
    const cache = storage.doc('boss-daily-brief-ai-cache');
    const usage = storage.doc('boss-daily-brief-ai-usage');
    const timeout = AbortSignal.timeout(Math.min(timeoutMs,10_000));
    const signal = parent ? AbortSignal.any([parent,timeout]) : timeout;
    // Claim the version durably before any I/O. Keep the null marker on failure or crash.
    const claim = storage.transaction(() => {
      const existing = cache.get(key);
      if (existing) {
        const rebuilt = renderSelection(existing.selection,input);
        return { cached:rebuilt === existing.comment ? rebuilt : null };
      }
      const used = usage.get(dailyKey)?.used ?? 0;
      if (count(used) === null || used >= dailyLimit(sourceEnv.DSH_BOSS_DAILY_BRIEF_AI_DAILY_LIMIT) ||
          !makeRoom(cache,tenantKey,day)) return { cached:null };
      const id = ai.admit('boss-daily-brief-ai');
      usage.set(dailyKey,{ used:used+1 });
      cache.set(key,{ businessDate:day, comment:null });
      return { id };
    });
    if ('cached' in claim) return claim.cached;
    const task = request(claim.id,json,input,signal).then(result => {
      if (!result || signal.aborted) return null;
      cache.set(key,{ businessDate:day, ...result });
      return result.comment;
    });
    pending.set(key,task);
    try {
      return await task;
    } finally {
      pending.delete(key);
    }
  }

  async function buildAiComment(brief, { signal } = {}) {
    try {
      if (!enabled() || signal?.aborted) return null;
      if ([brief.scopeLevel,brief.meta?.scopeLevel].some(scope => scope !== undefined && scope !== 'ALL')) return null;
      const input = sanitizePublicBriefInput(brief);
      const tenantKey = brief.meta.tenantKey;
      if (!input.businessDate || typeof tenantKey !== 'string' || !tenantKey.trim()) return null;
      const comment = await sharedComment(tenantKey,input,signal);
      return comment && !signal?.aborted && enabled() ? comment : null;
    } catch {
      return null;
    }
  }
  return { buildAiComment };
}
