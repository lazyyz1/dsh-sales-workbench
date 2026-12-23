// 聊天截图入档的纯逻辑：识别草稿 → 可编辑行 → 确认请求体。与电脑端 v2-screenshots.js 同一套规则。

const pad2 = value => String(value).padStart(2, '0');

/** ISO 时间 → <input type="datetime-local"> 的本地值（到分钟）。 */
export function localTimeValue(iso) {
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return '';
  return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate()) + 'T' + pad2(date.getHours()) + ':' + pad2(date.getMinutes());
}

/** 识别草稿里的消息 → 可编辑行；识别不出谁说的留空，必须人工选。 */
export function draftRows(messages) {
  return (messages || []).map((message, index) => ({ key: index + ':' + (message.index ?? index),
    sourceIndex: message.sourceIndex ?? message.index, position: index, imageIndex: message.imageIndex, originalTime: message.occurredAt,
    direction: message.direction === 'incoming' || message.direction === 'outgoing' ? message.direction : '',
    content: message.content || '', time: localTimeValue(message.occurredAt), timeText: message.timeText || '',
    estimated: message.timeEstimated === true, alreadyUploaded: message.alreadyUploaded === true }));
}

/** 保存前的检查：返回第一条问题，没有问题返回空串。 */
export function draftProblem(rows, draft) {
  if (!rows.length) return '没有要保存的消息';
  if (rows.some(row => !row.direction)) return '还有消息没选是谁说的';
  if (rows.some(row => !row.content.trim())) return '有消息内容是空的，删掉或补上';
  if (rows.some(row => !Number.isFinite(new Date(row.time).getTime()))) return '有消息时间不对，请补上';
  if (draft?.confirmationSchema === 2) {
    const indices = new Set(rows.map(row => row.sourceIndex));
    if (indices.size !== rows.length || rows.some(row => !Number.isSafeInteger(row.sourceIndex) ||
        row.sourceIndex < 0 || row.sourceIndex >= draft.messages.length)) return '原始消息行号异常，请重新识别。';
  } else if (draft?.multiImage && rows.some((row, i) => row.position !== i &&
      (!Number.isInteger(row.imageIndex) || row.imageIndex !== draft.messages[i]?.imageIndex))) {
    return '当前服务无法确认删行后的原图归属。请从末行删除，或分图上传。';
  }
  return '';
}

/** 确认接口的 messages：按当前顺序，整体替换识别草稿。 */
export function draftPayload(rows, schema) {
  return rows.map(row => ({ content: row.content.trim(), direction: row.direction,
    occurredAt: row.time === localTimeValue(row.originalTime) ? row.originalTime : new Date(row.time).toISOString(),
    ...(schema === 2 && { sourceIndex: row.sourceIndex }) }));
}

export const shotMismatchReasons = Object.freeze({ title_mismatch: '截图里的聊天对象和当前客户名字不一致',
  missing_title: '截图里没有识别到聊天对象的名字', ambiguous_name: '有同名客户，需要你确认是这一位' });

const uniqueIds = list => [...new Set((Array.isArray(list) ? list : []).filter(id => typeof id === 'string' && id))];

/** 上传回执：兼容旧的单个 pendingBatchId 和逐图查重的新字段。 */
export function uploadReceipt(result) {
  const items = Array.isArray(result?.items) ? result.items : [];
  return {
    allReused: result?.status === 'all_reused',
    pendingBatchIds: uniqueIds([...uniqueIds(result?.pendingBatchIds), result?.pendingBatchId]),
    contextBatchIds: result?.coachReuseEligible === false ? [] : uniqueIds(result?.coachContextBatchIds),
    // 批次是别的上传留下的时，本次选的文件和它的图号对不上，不能拿来当原图。
    ownsBatch: id => !items.length || items.some(item => item?.pendingBatchId === id && item.dedupeState === 'new'),
    warnings: [
      items.some(item => item?.crossCustomerWarning === true) && '疑似其他客户聊天截图，请核对客户对象',
      items.some(item => item?.sameBinding === false) && '有截图是用另一个企微工作号上传的，请切换到该工作号查看',
    ].filter(Boolean),
  };
}

/** 高风险说明：服务端给的中文原因直接显示，内部代码不展示。 */
export function shotRiskText(reasons) {
  const known = (Array.isArray(reasons) ? reasons : []).filter(text => typeof text === 'string' && /[一-鿿]/.test(text));
  return (known.join('；') || '这批截图可能不属于当前客户，或与已有记录冲突') + '。请逐条核对全部消息后再确认。';
}

/** 高风险批次必须带上核对标记和当时看到的风险版本。 */
export function riskConfirmation(draft) {
  return draft?.highRisk === true ? { highRiskConfirmed: true, riskVersion: draft.riskVersion, confirmationSchema: 2 } : {};
}

// 回执只说明新增和去重结果。日报按上传日去重，挖出痛点是额外标签。
export function savedText(result, { painPoint = false } = {}) {
  const dedup = Number(result?.dedupSkippedCount ?? result?.dedupedCount) || 0;
  const skipped = dedup ? '，重复的 ' + dedup + ' 条已跳过' : '';
  return (result?.replayed ? '已读取原回执，未重复入档。' : '') + '已保存 ' + (result?.insertedCount || 0) + ' 条到聊天记录' + skipped +
    (painPoint ? '，已记挖出痛点' : '');
}
