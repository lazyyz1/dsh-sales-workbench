import { businessTimezone, crmBusinessDate, dateInTimezone, shiftBusinessDate, validBusinessDate } from '../../sales-inbox/business-clock.mjs';

export const bucketLabels = Object.freeze({ P0_URGENT: '等我回', P1_OVERDUE: '已逾期', P1_DUE: '今天跟进', P2_WAITING: '等客户', P3_CLOSED: '已结案', GRADE_UPDATE: '今日待更新' });
export const stageLabels = Object.freeze({ new: '新客户', contacting: '跟进中', proposal: '方案沟通', appointed: '已预约', sleeping: '休眠', lost: '已结束', won: '已成交' });
export const gradeLabels = Object.freeze({ S: 'S', A: 'A', B: 'B', C: 'C', pending: '待评估' });
export const endReasons = Object.freeze({ refused: '明确拒绝', budget: '预算不符', irrelevant: '同行或广告', customer_deleted: '客户删好友' });
export const tagKinds = Object.freeze({ need: '需求', budget: '预算', decision: '决策人', other: '其他' });
export function tagCaption(kind) {
  return tagKinds[kind] || ({ channel: '渠道', product: '产品' })[kind] || kind;
}
export const bucketReasons = Object.freeze({ terminal_closed: '已结案', sleeping_waiting: '等待唤醒', sleeping_overdue: '唤醒日已过',
  sleeping_due: '今天需唤醒', never_contacted: '尚未首联', returning: '回流待联系', contact_restricted: '客户已设勿扰',
  touched_today: '今日已跟进', follow_overdue: '跟进已逾期', follow_due: '今天需跟进', waiting: '等待客户回复' });

const sourceLabels = Object.freeze({ wecom: '企业微信', '企微存量导入': '企微存量导入', '企微扫码': '企微扫码',
  '视频号添加': '视频号添加', '企微客户联系': '企微客户联系', '企微本机会话认领': '企微本机会话认领' });

export function sourceLabel(value) {
  if (value == null || !String(value).trim()) return '未记录';
  return Object.hasOwn(sourceLabels, value) ? sourceLabels[value] : value;
}

export function customerListLines(card, now = Date.now()) {
  const { reason, dueDate } = card.actionBucket;
  const reasonText = bucketReasons[reason] || reason;
  const lines = [validBusinessDate(dueDate) ? reasonText + ' · 到期日 ' + dueText(dueDate, now) : reasonText];
  if (card.nextStep?.trim()) lines.push('下一步 · ' + card.nextStep);
  return lines;
}

export function detailFieldText(field, value) {
  if (field === 'source') return sourceLabel(value);
  if (value == null || !String(value).trim()) return field === 'nextStep' || field === 'nextFollowAt' ? '未安排' : '—';
  return field === 'enteredAt' ? businessTimestamp(value) : value;
}

export const customerPlanLabels = Object.freeze({ all:'全部', late:'逾期', today:'今天', wait:'等待', done:'完成', stop:'勿扰' });

export function readFilters(search) {
  const p = new URLSearchParams(search);
  const option = (key, labels) => Object.hasOwn(labels, p.get(key)) ? p.get(key) : '';
  const result = {
    bucket: option('bucket', bucketLabels),
    stage: option('stage', stageLabels),
    grade: option('grade', gradeLabels),
    q: Array.from(p.get('q') || '').slice(0, 40).join(''),
  };
  for (const key of ['wecomAccount', 'ownerId', 'tag']) {
    const val = (p.get(key) || '').trim();
    if (val) result[key] = Array.from(val).slice(0, 80).join('');
  }
  if (!result.bucket && !result.ownerId && Object.hasOwn(customerPlanLabels,p.get('planBucket'))) {
    result.planBucket = p.get('planBucket');
    if (p.get('scope') === 'mine') result.scope = 'mine';
  }
  if (p.get('scope') === 'all') result.scope = 'all';
  if (p.get('focus') === 'saPipeline') result.focus = 'saPipeline';
  return result;
}

export function filterParams(filters) {
  const query = new URLSearchParams();
  for (const key of ['bucket', 'stage', 'grade', 'q', 'wecomAccount', 'ownerId', 'tag']) {
    if (filters[key]) query.set(key, filters[key]);
  }
  if (filters.planBucket && !filters.bucket) {
    query.set('planBucket',filters.planBucket);
    if (filters.scope === 'mine') query.set('scope','mine');
  }
  if (filters.scope === 'all') query.set('scope','all');
  if (filters.focus === 'saPipeline') query.set('focus',filters.focus);
  return query;
}

export function defaultBucket(counts) {
  return Object.keys(bucketLabels).find(key => counts[key] > 0) || 'P0_URGENT';
}

export const shanghaiDay = (now = Date.now()) => dateInTimezone(now);
export const nextBusinessDay = (now = Date.now()) => shiftBusinessDate(shanghaiDay(now), 1);
export function addBusinessDays(dateStr, workdays = 1) {
  let cursor = validBusinessDate(dateStr) ? dateStr : shanghaiDay();
  let left = Math.max(0, Math.floor(workdays));
  while (left > 0) {
    cursor = shiftBusinessDate(cursor, 1);
    const weekday = new Date(cursor + 'T00:00:00Z').getUTCDay();
    if (weekday !== 0 && weekday !== 6) left--;
  }
  return cursor;
}
export function extractTagGroups(customer) {
  const hasStructured = Array.isArray(customer?.customTags) || Array.isArray(customer?.productTags) || Array.isArray(customer?.systemTags);
  const systemTags = [];
  const productTags = [];
  const customTags = [];
  if (hasStructured) {
    for (const val of customer.systemTags || []) {
      const text = typeof val === 'string' ? val.trim() : String(val?.value || '').trim();
      if (text && !systemTags.includes(text)) systemTags.push(text);
    }
    for (const val of customer.productTags || []) {
      const text = typeof val === 'string' ? val.trim() : String(val?.value || '').trim();
      if (text && !productTags.includes(text)) productTags.push(text);
    }
    for (const val of customer.customTags || []) {
      const text = typeof val === 'string' ? val.trim() : String(val?.value || '').trim();
      if (text && !customTags.includes(text)) customTags.push(text);
    }
  }
  for (const tag of customer?.tags || []) {
    const val = String(tag?.value || '').trim();
    if (!val) continue;
    if (tag.kind === 'custom') {
      if (!customTags.includes(val)) customTags.push(val);
    } else if (tag.kind === 'product') {
      if (!productTags.includes(val)) productTags.push(val);
    } else if (!hasStructured || !Array.isArray(customer?.systemTags)) {
      const caption = tagCaption(tag.kind);
      const label = caption && caption !== val ? caption + ' · ' + val : val;
      if (!systemTags.includes(label)) systemTags.push(label);
    }
  }
  return { systemTags, productTags, customTags };
}
export function lastUploadHint(customer, now = Date.now()) {
  const raw = customer?.lastUploadedAt;
  if (!raw) return null;
  const uploadDay = crmBusinessDate(raw) || dateInTimezone(raw);
  if (!validBusinessDate(uploadDay)) return null;
  const today = shanghaiDay(now);
  const days = Math.max(0, Math.round((Date.parse(today + 'T00:00:00Z') - Date.parse(uploadDay + 'T00:00:00Z')) / 86400000));
  return {
    days,
    stale: days >= 7,
    text: days === 0 ? '今日已传图' : days + ' 天未传图',
  };
}
export function dueText(date, now = Date.now()) {
  if (!validBusinessDate(date)) return '未设置';
  if (date === shanghaiDay(now)) return '今天';
  if (date === nextBusinessDay(now)) return '明天';
  return Number(date.slice(5, 7)) + '月' + Number(date.slice(8)) + '日';
}

const eventClock = new Intl.DateTimeFormat('zh-CN', { timeZone: businessTimezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export function businessTimestamp(value) {
  if (!value) return '未记录';
  if (validBusinessDate(value)) return value;
  // 旧数据中没有偏移量的时间也按上海业务时间读取。
  let instant = value;
  if (typeof value === 'string') {
    if (/^\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d(?:\.\d+)?)?$/.test(value)) instant = value.replace(' ', 'T') + '+08:00';
    else if (!/(?:Z|[+-]\d\d:?\d\d)$/i.test(value)) return '未记录';
  }
  const at = new Date(instant);
  return Number.isFinite(+at) ? shanghaiDay(at) + ' ' + eventClock.format(at) : '未记录';
}

export function stageRequirement(stage) {
  if (stage === 'lost') return 'terminalReason';
  if (stage === 'sleeping') return 'wakeAt';
  if (stage === 'won') return 'deal';
  return null;
}

export function stagePatch(stage, value, current, now = Date.now()) {
  if (!Object.hasOwn(stageLabels, stage)) throw new Error('请选择阶段。');
  const patch = { stage };
  switch (stageRequirement(stage)) {
    case 'terminalReason':
      if (!Object.hasOwn(endReasons, value)) throw new Error('请选择结束原因。');
      patch.terminalReason = value;
      break;
    case 'wakeAt':
      if (!validBusinessDate(value) || value < nextBusinessDay(now)) throw new Error('唤醒日最早为明天。');
      patch.wakeAt = value;
      break;
    case 'deal': throw new Error('请先登记成交。');
  }
  if (current.stage === 'sleeping' && stage !== 'sleeping') patch.wakeAt = null;
  return patch;
}

export function customerErrorAction({ status, code }) {
  if (status === 404) return 'missing';
  if (code === 'CURSOR_INVALID') return 'firstPage';
  if (status === 409 && ['VERSION_CONFLICT', 'NO_SUGGESTION', 'SUGGESTION_CHANGED'].includes(code)) return 'refreshDetail';
  return 'message';
}

export function planRestriction(customer) {
  if (customer.contactRestricted) return '客户限制联系，无法安排跟进计划。';
  return customer.terminalType ? '客户已结案，重新激活后才能安排跟进。' : '';
}

export function createCustomerList(request, criteria, signal) {
  const filters = { ...criteria };
  let groupingUnavailable = false;
  let page;
  let pageCount = 0;
  async function fetchPage(cursor) {
    const params = filterParams(filters);
    if (cursor) {
      params.set('asOf', page.asOf);
      params.set('cursor', cursor);
    }
    return request('/customers?' + params, { signal });
  }
  async function first() {
    page = undefined;
    pageCount = 0;
    if (filters.focus || (filters.scope === 'all' && !filters.planBucket && !filters.bucket)) {
      // A board count must not acquire a default CRM bucket or lose its authorization filter.
      page = await fetchPage();
      if (!Array.isArray(page?.items)) throw new Error('客户名单暂时不可用。');
      pageCount = 1;
      return page;
    }
    if (filters.planBucket) {
      const all = filters.scope === 'all';
      try {
        let planned;
        try { planned = await fetchPage(); }
        catch (failure) {
          if (!all || signal?.aborted || failure.status !== 400 || failure.code !== 'INVALID_ARGUMENT') throw failure;
          filters.scope = '';
          planned = await fetchPage();
        }
        if (!Array.isArray(planned?.items)) throw new Error('客户列表暂时不可用。');
        if (Number.isSafeInteger(planned.planCounts?.[filters.planBucket])) {
          page = planned;
          pageCount = 1;
          return page;
        }
      } catch (error) {
        // Only an unsupported query can fall back. Never retry an authorization failure.
        if (signal?.aborted || error.status !== 400 || error.code !== 'INVALID_ARGUMENT') throw error;
      }
      if (signal?.aborted) return;
      groupingUnavailable = true;
      filters.planBucket = '';
      filters.scope = all ? 'all' : '';
    }
    const auto = !filters.bucket;
    filters.bucket ||= 'P0_URGENT';
    try {
      let data = await fetchPage();
      if (auto && defaultBucket(data.counts) !== filters.bucket) {
        filters.bucket = defaultBucket(data.counts);
        data = await fetchPage();
      }
      page = data;
      pageCount = 1;
      return page;
    } catch (error) {
      if (auto) filters.bucket = '';
      throw error;
    }
  }
  async function more() {
    if (!page?.nextCursor) return page;
    try {
      const data = await fetchPage(page.nextCursor);
      if (!Array.isArray(data?.items) || (filters.planBucket && !Number.isSafeInteger(data.planCounts?.[filters.planBucket])))
        throw new Error('客户列表分组已变化，请重新读取。');
      const cards = new Map(page.items.map(card => [card.id, card]));
      for (const card of data.items) cards.set(card.id, card);
      page = { ...data, items: [...cards.values()] };
      pageCount++;
      return page;
    } catch (error) {
      if (customerErrorAction(error) === 'firstPage') return first();
      throw error;
    }
  }
  return { first, more, filters, get page() { return page; }, get pageCount() { return pageCount; },
    get groupingUnavailable() { return groupingUnavailable; } };
}

export function createCustomerDetail(request, id, signal) {
  const path = '/customers/' + encodeURIComponent(id);
  let detail;
  async function load() {
    detail = await request(path, { signal });
    return detail;
  }
  async function write(endpoint, fields) {
    const version = detail.version;
    try {
      const result = await request(path + '/' + endpoint, { method: 'POST', json: { ...fields, version }, signal });
      detail = { ...detail, version: result.version, customer: { ...detail.customer, ...result.customer },
        evidenceCoverage: result.customer.actionBucket?.evidenceCoverage ?? detail.evidenceCoverage };
      return result;
    } catch (error) {
      const action = customerErrorAction(error);
      if (action === 'missing' || action === 'refreshDetail') detail = null;
      if (action === 'refreshDetail') await load();
      throw error;
    }
  }
  function syncVersion(nextVersion) {
    if (detail && Number.isSafeInteger(nextVersion) && nextVersion > (detail.version || 0)) {
      detail = { ...detail, version: nextVersion };
    }
  }
  return { load, write, syncVersion, get detail() { return detail; } };
}

export const gradeMarks = grade => [grade?.reviewDue && '待复核 · 今日待更新', grade?.scale === 'chain' && '连锁',
  grade?.scale === 'small' && '小校区(封顶B)', grade?.nonTarget && '非目标', grade?.returning && '回流客户'].filter(Boolean);
