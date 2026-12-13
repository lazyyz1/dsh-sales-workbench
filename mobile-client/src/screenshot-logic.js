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

export function savedText(result) {
  const dedup = Number(result?.dedupSkippedCount ?? result?.dedupedCount) || 0;
  const skipped = dedup ? '，重复的 ' + dedup + ' 条已跳过' : '';
  const status = { counted: '，已计入有效沟通', already_counted: '，本业务日已计过', not_eligible: '，未新增有效沟通', pending: '，有效沟通待核对' };
  return (result?.replayed ? '已读取原回执，未重复入档。' : '') + '已保存 ' + (result?.insertedCount || 0) + ' 条到聊天记录' + skipped + (status[result?.metricStatus] || '');
}
