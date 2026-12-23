// 客户四组事实画像的共享纯逻辑（电脑端、手机 H5、企微侧栏共用，不依赖 DOM）。

export const profileGroupOrder = Object.freeze([
  ['identity', '他是谁'],
  ['needs', '他要什么'],
  ['obstacles', '卡在哪'],
  ['followup', '怎么跟'],
]);

export const profileFieldFallbackLabels = Object.freeze({
  customerName: '客户自报姓名',
  role: '职务',
  company: '公司／机构',
  region: '机构所在地',
  business: '客户业务场景',
  scale: '机构规模',
  annualRevenue: '年流水',
  needs: '核心需求',
  focus: '关注方向',
  inquiry: '咨询重点',
  material: '资料跟进',
  purchaseClue: '购买线索',
  concerns: '关键顾虑',
  budget: '预算',
  decision: '决策关系',
  competitor: '正在用的竞品',
  contact: '联系限制',
  agreement: '沟通约定线索',
  salesAction: '销售待办',
  customerAction: '客户待办',
  missing: '待补信息',
});

// 与后端 sales-inbox/modules/crm-v2/portrait.mjs 的 6 项可编辑字段精确对应。
export const profilePortraitKeyMap = Object.freeze({
  region: 'city',
  business: 'subject',
  scale: 'scale',
  focus: 'needDirection',
  concerns: 'blocker',
  decision: 'decision',
});

export const profileOriginLabels = Object.freeze({
  chat: '聊天',
  recording: '录音',
  markdown: '文档',
  note: '速记',
});

export function profilePortraitKeyFor(fieldKey) {
  return Object.prototype.hasOwnProperty.call(profilePortraitKeyMap, fieldKey) ? profilePortraitKeyMap[fieldKey] : null;
}

export function profileFieldLabel(fieldKey, field) {
  if (field && typeof field.label === 'string' && field.label.trim()) return field.label.trim();
  return profileFieldFallbackLabels[fieldKey] || fieldKey;
}

export function profileOriginLabel(origin) {
  return profileOriginLabels[origin] || '其他来源';
}

export function profileValidTranscriptVersion(version) {
  if (Number.isSafeInteger(version) && version >= 0) return version;
  if (typeof version === 'string' && /^\d{1,10}$/.test(version)) return Number(version);
  return null;
}

export function profileIsReadOnly({ detail = null, profile = null, bossViewer = false, canEdit = true } = {}) {
  if (bossViewer || canEdit === false) return true;
  if (profile && (profile.readOnly === true || profile.canEdit === false)) return true;
  if (detail && (detail.readOnly === true || detail.canEdit === false)) return true;
  const customer = detail?.customer;
  if (customer && (customer.readOnly === true || customer.canEdit === false)) return true;
  return false;
}

export function profileCanEditPortrait(options) {
  if (profileIsReadOnly(options)) return false;
  if (options?.detail?.access?.actions?.portrait === false) return false;
  return true;
}

function profileTimeValue(at) {
  const parsed = Date.parse(at);
  return Number.isFinite(parsed) ? parsed : -Infinity;
}

export function profileFieldIsEmpty(field) {
  if (!field || typeof field !== 'object') return true;
  if (field.restricted === true) return false;
  if (field.manual === true) return false;
  if (typeof field.value === 'string' && field.value.trim()) return false;
  if (Array.isArray(field.items) && field.items.length > 0) return false;
  if (Array.isArray(field.candidates) && field.candidates.length > 0) return false;
  if (field.withdrawn && typeof field.withdrawn === 'object') return false;
  return true;
}

// 后端标为次要的待核内容默认收起，排在后面，仍可展开逐条处理。
function profileIsMinor(entry) {
  return entry.kind === 'candidate' && entry.item?.minor === true;
}

export function profileSourcePath(profile,item,offset=0) {
  const query=new URLSearchParams({evidenceId:item.evidenceId,version:profile.version,offset});
  return '/customers/'+encodeURIComponent(profile.id)+'/profile?'+query;
}

export function profileCanCorrect(item) {
  return !!item?.id && !!item.field && item.field!=='contact' && !item.action && !item.visit && !item.legacy;
}

export function profileVisibleCount(entries) {
  return Math.max(1, Math.min(2, entries.filter(entry => !profileIsMinor(entry)).length));
}

// 同一句话反复提到时只显示最近一条，并注明次数；依据本身仍各自保存，撤销材料互不影响。
function profileMergeRepeats(entries) {
  const same = entry => String(entry.value).normalize('NFKC').replace(/[\s\p{P}\p{Cf}]/gu, '') + '|' + (entry.item?.action || '');
  const known = new Set(entries.filter(entry => entry.kind === 'confirmed').map(same));
  const merged = new Map();
  for (const entry of entries) {
    const text = same(entry);
    if (entry.kind === 'candidate' && known.has(text)) continue;
    const key = entry.kind + '|' + (entry.kind === 'candidate' ? entry.item?.group || (entry.item?.actor || '') + '|' + text : text);
    const first = merged.get(key);
    if (first) first.mentions += 1;
    else merged.set(key, { ...entry, mentions: 1 });
  }
  return [...merged.values()];
}

export function profileEntriesFor(field) {
  if (!field || typeof field !== 'object' || field.restricted === true) return [];
  const entries = [];
  const manualCleared = field.manual === true && field.state === 'cleared';
  if (field.manual === true) {
    entries.push({
      id: 'manual',
      kind: 'manual',
      badge: '人工',
      value: manualCleared ? '已人工清空' : (field.value || ''),
      at: field.at || null,
      manual: true,
      legacy: false,
      item: null,
    });
  }
  const confirmed = Array.isArray(field.items) ? field.items.filter(item => item && typeof item === 'object' && !item.restricted) : [];
  const candidates = Array.isArray(field.candidates) ? field.candidates.filter(item => item && typeof item === 'object' && !item.restricted) : [];
  const dynamic = [];
  for (const item of confirmed) {
    dynamic.push({
      id: item.id || ('c:' + (item.evidenceId || '') + ':' + (item.value || '')),
      kind: 'confirmed',
      badge: item.decision==='accept' ? '已确认' : 'AI 整理',
      value: item.interpretation || item.value || item.excerpt || '',
      at: item.at || null,
      manual: false,
      legacy: Boolean(item.legacy || field.legacy),
      item,
    });
  }
  for (const item of candidates) {
    dynamic.push({
      id: item.id || ('p:' + (item.evidenceId || '') + ':' + (item.value || '')),
      kind: 'candidate',
      badge: item.tentative ? '待证实' : '待核',
      value: item.interpretation || item.value || item.excerpt || '',
      at: item.at || null,
      manual: false,
      legacy: Boolean(item.legacy),
      item,
    });
  }
  dynamic.sort((a, b) => profileTimeValue(b.at) - profileTimeValue(a.at));
  const merged = profileMergeRepeats(dynamic);
  entries.push(...merged.filter(entry => !profileIsMinor(entry)), ...merged.filter(profileIsMinor));
  if (!entries.length && field.state === 'value' && typeof field.value === 'string' && field.value.trim()) {
    entries.push({
      id: 'value',
      kind: 'confirmed',
      badge: '已确认',
      value: field.value.trim(),
      at: field.at || field.source?.at || null,
      manual: false,
      legacy: Boolean(field.legacy),
      item: field.source || null,
    });
  }
  if (!entries.length && field.withdrawn && typeof field.withdrawn === 'object') {
    entries.push({
      id: field.withdrawn.id || 'withdrawn',
      kind: 'withdrawn',
      badge: '已失效',
      value: field.withdrawn.value || field.withdrawn.excerpt || '已撤回',
      at: field.withdrawn.at || null,
      manual: false,
      legacy: false,
      item: field.withdrawn,
    });
  }
  return entries;
}

export function profilePartitionGroups(groups) {
  const source = groups && typeof groups === 'object' ? groups : {};
  const knownKeys = new Set(profileGroupOrder.map(([key]) => key));
  const extraKeys = Object.keys(source).filter(key => !knownKeys.has(key));
  const ordered = [
    ...profileGroupOrder,
    ...extraKeys.map(key => [key, key]),
  ];
  const filledGroups = [];
  const missing = [];
  let totalFilled = 0;
  for (const [groupKey, groupTitle] of ordered) {
    const rawGroup = source[groupKey];
    if (!rawGroup || typeof rawGroup !== 'object') continue;
    const fields = [];
    for (const [fieldKey, rawField] of Object.entries(rawGroup)) {
      const field = rawField && typeof rawField === 'object' ? rawField : {};
      const label = profileFieldLabel(fieldKey, field);
      const portraitKey = profilePortraitKeyFor(fieldKey);
      if (profileFieldIsEmpty(field)) {
        missing.push({ groupKey, groupTitle, key: fieldKey, label, portraitKey });
      } else {
        totalFilled += 1;
        fields.push({
          groupKey,
          groupTitle,
          key: fieldKey,
          label,
          portraitKey,
          restricted: field.restricted === true,
          field,
          entries: field.restricted === true ? [] : profileEntriesFor(field),
        });
      }
    }
    if (fields.length > 0) {
      filledGroups.push({ key: groupKey, title: groupTitle, fields });
    }
  }
  return { groups: filledGroups, missing, totalFilled, totalMissing: missing.length };
}

export function profileMissingSummary(missing, maxShown = 4) {
  if (!Array.isArray(missing) || !missing.length) return '';
  const shown = missing.slice(0, maxShown).map(item => item.label);
  return '还缺：' + shown.join('、') + (missing.length > maxShown ? '…' : '');
}

export function profileProgressSummary(progress) {
  if (!progress || typeof progress !== 'object') {
    return { organizeText: '', failedText: '', reviewText: '', complete: false };
  }
  const complete = progress.complete === true;
  const total = Number.isFinite(progress.total) ? progress.total : 0;
  const done = Number.isFinite(progress.done) ? progress.done : 0;
  const failed = Number.isFinite(progress.failed) ? progress.failed : 0;
  const review = Number.isFinite(progress.review) ? progress.review : 0;
  // complete 为 false 时严禁出现「已整理完」
  const organizeText = complete
    ? (total > 0 ? '已整理完 ' + done + '/' + total + ' 段' : '已整理完')
    : (total > 0 ? '已整理 ' + done + '/' + total + ' 段' : '正在整理中');
  const failedText = failed > 0 ? failed + ' 段没整理成功' : '';
  const more = Number.isFinite(progress.reviewMore) ? progress.reviewMore : 0;
  const reviewText = more > 0 ? '重点待核 ' + review + ' 条，还有 ' + more + ' 条'
    : review > 0 ? '待核 ' + review + ' 条' : '';
  return { organizeText, failedText, reviewText, complete };
}

function profileFindLabelInGroups(fieldKey, groups) {
  if (groups && typeof groups === 'object') {
    for (const group of Object.values(groups)) {
      if (group && typeof group === 'object' && Object.prototype.hasOwnProperty.call(group, fieldKey)) {
        const label = group[fieldKey]?.label;
        if (typeof label === 'string' && label.trim()) return label.trim();
      }
    }
  }
  return profileFieldFallbackLabels[fieldKey] || fieldKey;
}

export function profileChangeList(changes, groups) {
  if (!Array.isArray(changes) || !changes.length) return [];
  const clean = changes.filter(item => item && typeof item === 'object' && !item.restricted && typeof item.field === 'string');
  if (!clean.length) return [];

  const droppedByField = new Map();
  const addedByField = new Map();
  for (let i = 0; i < clean.length; i++) {
    const row = clean[i];
    if (row.manual) continue;
    if (row.before === 'confirmed' && row.after == null) {
      const list = droppedByField.get(row.field) || [];
      list.push(i);
      droppedByField.set(row.field, list);
    } else if ((row.before == null || row.before === 'candidate') && row.after === 'confirmed') {
      const list = addedByField.get(row.field) || [];
      list.push(i);
      addedByField.set(row.field, list);
    }
  }

  const consumed = new Set();
  const result = [];
  for (const [field, dropped] of droppedByField.entries()) {
    const added = addedByField.get(field) || [];
    const pairs = Math.min(dropped.length, added.length);
    for (let p = 0; p < pairs; p++) {
      const oldRow = clean[dropped[p]];
      const newRow = clean[added[p]];
      consumed.add(dropped[p]);
      consumed.add(added[p]);
      const label = profileFindLabelInGroups(field, groups);
      const fromText = oldRow.value ? String(oldRow.value) : '旧值';
      const toText = newRow.value ? String(newRow.value) : '新值';
      result.push({
        key: 'change:' + field + ':' + (newRow.id || added[p]),
        kind: '改口',
        field,
        label,
        text: label + '：' + fromText + ' → ' + toText,
        manual: false,
      });
    }
  }

  for (let i = 0; i < clean.length; i++) {
    if (consumed.has(i)) continue;
    const row = clean[i];
    const label = profileFindLabelInGroups(row.field, groups);
    const val = typeof row.value === 'string' ? row.value.trim() : '';
    if (row.manual) {
      if (row.after === 'cleared') {
        result.push({ key: 'm:' + i + ':' + row.field, kind: '失效', field: row.field, label, text: label + '：人工清空', manual: true });
      } else if (!row.before || row.before === 'unknown' || row.before === 'cleared') {
        result.push({ key: 'm:' + i + ':' + row.field, kind: '新增', field: row.field, label, text: label + '：' + (val || '人工填写') + '（人工）', manual: true });
      } else {
        result.push({ key: 'm:' + i + ':' + row.field, kind: '改口', field: row.field, label, text: label + '：改为 ' + (val || '人工值') + '（人工）', manual: true });
      }
      continue;
    }
    if (row.after == null) {
      result.push({
        key: 'r:' + (row.id || i),
        kind: '失效',
        field: row.field,
        label,
        text: label + '：' + (val || '原依据') + (row.before === 'candidate' ? '（待核取消）' : '（已失效）'),
        manual: false,
      });
    } else if (row.before == null && row.after === 'candidate') {
      result.push({
        key: 'p:' + (row.id || i),
        kind: '新增',
        field: row.field,
        label,
        text: label + '：' + (val || '新线索') + '（待核）',
        manual: false,
      });
    } else if (row.before === 'candidate' && row.after === 'confirmed') {
      result.push({
        key: 'c:' + (row.id || i),
        kind: '确认',
        field: row.field,
        label,
        text: label + '：' + (val || '已确认'),
        manual: false,
      });
    } else {
      result.push({
        key: 'a:' + (row.id || i),
        kind: row.before ? '改口' : '新增',
        field: row.field,
        label,
        text: label + '：' + (val || '已更新'),
        manual: false,
      });
    }
  }
  return result;
}

export function profileFindEvidenceById(profile, evidenceId) {
  if (!profile?.groups || !evidenceId) return null;
  const target = String(evidenceId);
  for (const group of Object.values(profile.groups)) {
    if (!group || typeof group !== 'object') continue;
    for (const field of Object.values(group)) {
      if (!field || typeof field !== 'object' || field.restricted) continue;
      for (const list of [field.items, field.candidates, field.withdrawn ? [field.withdrawn] : []]) {
        if (!Array.isArray(list)) continue;
        for (const item of list) {
          if (item && String(item.evidenceId) === target) return item;
        }
      }
    }
  }
  return null;
}

export function profileResolveEvidence(source, profile = null) {
  if (!source || typeof source !== 'object') return null;
  let item = source;
  // grade.reviewHint 只有 { label, reason, evidenceId }，优先从当前 profile 匹配完整依据信息
  if (!item.origin && !item.location && item.evidenceId && profile) {
    const matched = profileFindEvidenceById(profile, item.evidenceId);
    if (matched) item = matched;
  }
  const evidenceId = item.evidenceId != null ? String(item.evidenceId) : '';
  const loc = item.location && typeof item.location === 'object' ? item.location : {};
  const recMatch = /^recording:(.+):(\d+)$/.exec(evidenceId);
  const origin = item.origin || (loc.recordingId || recMatch ? 'recording' : loc.eventId ? 'note' : loc.messageId ? 'chat' : 'unknown');

  if (origin === 'recording' || origin === 'markdown') {
    const recordingId = loc.recordingId || recMatch?.[1] || (item.sourceId != null ? String(item.sourceId) : '');
    const turnIndex = Number.isInteger(loc.turnIndex) ? loc.turnIndex : (recMatch ? Number(recMatch[2]) : 0);
    if (!recordingId) return null;
    return {
      origin,
      recordingId,
      turnIndex: Math.max(0, turnIndex),
      transcriptVersion: profileValidTranscriptVersion(item.sourceVersion),
      excerpt: item.excerpt || '',
      at: item.at || null,
      evidenceId,
    };
  }
  if (origin === 'chat') {
    const messageId = loc.messageId ?? (evidenceId || item.sourceId);
    if (messageId == null || messageId === '') return null;
    return {
      origin: 'chat',
      messageId: String(messageId),
      excerpt: item.excerpt || '',
      at: item.at || null,
      evidenceId: evidenceId || String(messageId),
    };
  }
  if (origin === 'note') {
    const eventId = loc.eventId ?? (evidenceId || item.sourceId);
    return {
      origin: 'note',
      eventId: eventId != null ? String(eventId) : '',
      excerpt: item.excerpt || '',
      at: item.at || null,
      evidenceId,
    };
  }
  if (evidenceId) {
    return {
      origin: 'unknown',
      evidenceId,
      messageId: evidenceId,
      eventId: evidenceId,
      excerpt: item.excerpt || item.reason || '',
      at: item.at || null,
    };
  }
  return null;
}

// 画像引用的聊天编号可能带截图前缀，旧采集记录则用来源编号；证据接口返回的是入库编号。
export function profileMessageMatches(message, id) {
  if (message?.id == null || id == null || id === '') return false;
  const wanted = String(id);
  return String(message.id) === wanted || 'shot-' + message.id === wanted ||
    (message.nativeId != null && String(message.nativeId) === wanted);
}

export function profileFindNoteEvent(events, target) {
  if (!Array.isArray(events) || !target) return null;
  const id = target.eventId || target.evidenceId;
  if (id) {
    const exact = events.find(ev => ev && ev.id != null && String(ev.id) === String(id));
    if (exact) return exact;
  }
  const targetTime = Date.parse(target.at);
  const excerpt = typeof target.excerpt === 'string' ? target.excerpt.trim() : '';
  const followEvents = events.filter(ev => ev && ev.type === 'follow' && !ev.revokedAt);
  if (Number.isFinite(targetTime)) {
    const sameTime = followEvents.filter(ev => {
      const evTime = Date.parse(ev.occurredAt || ev.at);
      return Number.isFinite(evTime) && Math.abs(evTime - targetTime) <= 2000;
    });
    if (sameTime.length === 1) return sameTime[0];
    if (sameTime.length > 1 && excerpt) {
      const hit = sameTime.find(ev => {
        const joined = [ev.text, ...(ev.quickTags || [])].filter(Boolean).join('、');
        return joined.includes(excerpt);
      });
      if (hit) return hit;
    }
  }
  if (excerpt) {
    const textHits = followEvents.filter(ev => {
      const joined = [ev.text, ...(ev.quickTags || [])].filter(Boolean).join('、');
      return joined.includes(excerpt);
    });
    if (textHits.length === 1) return textHits[0];
  }
  return null;
}

export function profileNextRequestId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  return 'req-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

// 为每次待核确认/不对生成唯一 requestId；网络/5xx/超时重试复用同一个 requestId，成功或 409 后清理。
export function createProfileReviewTracker(idFactory = profileNextRequestId) {
  const pending = new Map();
  const keyOf = (version, candidateId, decision) => String(version || '') + '|' + String(candidateId || '') + '|' + String(decision || '');
  return {
    requestIdFor(version, candidateId, decision) {
      const key = keyOf(version, candidateId, decision);
      let reqId = pending.get(key);
      if (!reqId) {
        reqId = idFactory();
        pending.set(key, reqId);
      }
      return reqId;
    },
    complete(version, candidateId, decision) {
      pending.delete(keyOf(version, candidateId, decision));
    },
    clearCandidate(candidateId) {
      const token = '|' + String(candidateId || '') + '|';
      for (const key of pending.keys()) {
        if (key.includes(token)) pending.delete(key);
      }
    },
    reset() {
      pending.clear();
    },
  };
}

export function profileIsRetryableError(error) {
  if (!error) return false;
  if (error.code === 'NETWORK_ERROR' || error.code === 'REQUEST_TIMEOUT') return true;
  if (!error.status || error.status >= 500) return true;
  return false;
}

// 灰度读取：先 GET /customers/:id/profile；404 时静默回退到旧 6 维 /portrait；5xx/网络错误不回退并暴露可重试错误。
export async function loadCustomerProfileWithFallback({ id, request, signal, loadLegacyPortrait = true }) {
  if (!id || signal?.aborted) return { mode: 'aborted' };
  const base = '/customers/' + encodeURIComponent(id);
  try {
    const data = await request(base + '/profile', { signal });
    if (signal?.aborted) return { mode: 'aborted' };
    if (data && typeof data === 'object' && data.groups && typeof data.groups === 'object') {
      if (data.id && String(data.id) !== String(id)) return { mode: 'aborted' };
      return { mode: 'facts', profile: data };
    }
    // 兼容未注册 /profile 路由、对未知路径默认返回空对象或客户对象的旧测试桩
    if (data && typeof data === 'object' && !Array.isArray(data) && (!Object.keys(data).length || (data.customer && !data.groups))) {
      return await loadLegacyFallback();
    }
    return { mode: 'error', error: new Error('画像数据格式异常，请重试。') };
  } catch (error) {
    if (signal?.aborted || error?.code === 'PAGE_LEFT') return { mode: 'aborted' };
    if (error?.status === 404) {
      return await loadLegacyFallback();
    }
    return { mode: 'error', error };
  }

  async function loadLegacyFallback() {
    if (!loadLegacyPortrait) return { mode: 'legacy', portrait: null };
    try {
      const portrait = await request(base + '/portrait', { signal });
      if (signal?.aborted) return { mode: 'aborted' };
      return { mode: 'legacy', portrait: portrait?.fields ? portrait : null };
    } catch (portraitError) {
      if (signal?.aborted || portraitError?.code === 'PAGE_LEFT') return { mode: 'aborted' };
      // 沿用旧行为：/portrait 未启用或降级时静默保留基础页面
      return { mode: 'legacy', portrait: null };
    }
  }
}
