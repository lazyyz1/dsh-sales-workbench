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
      coverage:fields(s?.coverage,['pipeline','customerPool','workItems','materials','callSlots','gradeBlockingLongAudio',
        'plans','ownership','compliance','accountHealth'],status),
    },
  };
}

function numbersMatch(text, input) {
  const values = new Set(), percentages = new Set();
  let unknown = false;
  function collect(row) {
    if (row == null) unknown = true;
    else for (const [key,value] of Object.entries(row)) {
      if (typeof value === 'number' && Number.isFinite(value)) {
        if (key === 'fullPoolUploadRate' || key === 'activePoolUploadRate') {
          const percent = (value * 100).toFixed(1);
          percentages.add(percent);
          percentages.add(percent.replace(/\.0$/, ''));
        } else values.add(String(value));
      } else if (typeof value === 'object' && key !== 'coverage') collect(value);
    }
  }
  collect(input);
  // Only valid standalone dates and the actual cutoff are exempt. Reject malformed fragments below.
  const body = text.replace(/(?<![\d.])(?:\d{4}-)?\d{2}-\d{2}(?![\d.%]|\s*[户单通元人次笔])/g,
    date => validBusinessDate(date.length === 5 ? '2000-'+date : date) ? ' ' : date)
    .replace(/(?<![\d.])22[:：]00(?![\d.%])/g,' ');
  const compact = body.replaceAll(' ','');
  if (unknown && /(?:无|没有|未有|未产生|未发生|未形成)(?:任何)?(?:新增|进线|成交|预约|电话|有效沟通|上传|逾期|跟进)|为无/.test(compact))
    return false;
  if (/\d\s*[万亿千百十]|\d[ ,]+\d|[零〇壹贰叁肆伍陆柒捌玖拾佰仟]|百分之/.test(body) ||
      /[一二三四五六七八九十百千万亿两][一二三四五六七八九十百千万亿户单通元人次笔成个点]/.test(compact)) return false;
  let valid = true;
  const rest = body.replace(/(\d+(?:\.\d+)?)(%?)/g, (_,n,percent) => {
    // A zero elsewhere does not prove an unknown metric was zero.
    if ((unknown && Number(n) === 0) || !(percent ? percentages : values).has(n)) valid = false;
    return ' ';
  });
  return valid && !/[.%\-]/.test(rest);
}

// Reject likely names without consulting a private roster. Exempt common business phrases first.
function possibleIdentity(text) {
  const compact = text.replaceAll(' ','');
  if (/编号|交办|微信|飞书|手机号|联系方式|姓名|先生|女士|老师|经理|老板|同学|同事|主管|专员|某某|欧阳|司马|上官|诸葛/.test(compact) ||
      /由[\u4e00-\u9fff]{2,3}(?:负责|核实|跟进|处理)/.test(compact)) return true;
  const other = compact
    .replace(/金额|周期|本周|上周|安排|安全|方法|方案|方式|任务|责任|范围|流程|程度|过程|阶段|时钟|分钟|任何|如何|允许|严格|历史|严重|(?<=\d)张/g,'')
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

const instruction = '仅依据全公司经营汇总写一至两句简体中文短评，10至180字，优先建议核实事项。' +
  '禁止人名、个人信息、编号、标记和链接。经营数字用阿拉伯数字原值，上传率按百分比保留一位小数。' +
  '未知不能作零，有缺项时避免报零。不得推算或比较趋势，未上传不代表未联系。仅输出短评正文。';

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
      const comment = finishReason === 'stop' && verifyPublicBriefComment(message.content,input);
      if (!comment) {
        receipt.tripCircuit = false;
        receipt.failureKind = 'parse_rejected';
        return null;
      }
      receipt.success = true;
      return comment;
    } catch (error) {
      receipt.status = error?.status;
      receipt.tripCircuit = !(error instanceof SyntaxError);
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
      if (existing) return { cached:verifyPublicBriefComment(existing.comment,input) };
      const used = usage.get(dailyKey)?.used ?? 0;
      if (count(used) === null || used >= dailyLimit(sourceEnv.DSH_BOSS_DAILY_BRIEF_AI_DAILY_LIMIT) ||
          !makeRoom(cache,tenantKey,day)) return { cached:null };
      const id = ai.admit('boss-daily-brief-ai');
      usage.set(dailyKey,{ used:used+1 });
      cache.set(key,{ businessDate:day, comment:null });
      return { id };
    });
    if ('cached' in claim) return claim.cached;
    const task = request(claim.id,json,input,signal);
    pending.set(key,task);
    try {
      const comment = await task;
      if (comment && !signal.aborted) cache.set(key,{ businessDate:day, comment });
      return comment;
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
