import { dateInTimezone, validBusinessDate, validClockTime } from '../../business-clock.mjs';
import { sameText } from '../../customer-fact-materials.mjs';
import { legacyArchiveActor } from '../../followup-events.mjs';
import { purchaseProjection } from '../../purchase-grading.mjs';
import { fingerprint, planInputs } from '../mobile-api/followup-plan-store.mjs';
import { projectPlans } from '../mobile-api/followup-plan-logic.mjs';

const missed = /^(?:对方)?(?:电话|语音通话|视频通话|通话)?(?:未接通|未接听|已取消|无应答|已拒绝|已挂断)$/;

function screenshots(db, scope, refs) {
  const batches = new Set(), messages = new Set();
  const rows = db.prepare(`SELECT b.batch_id, b.committed_at, e.id, e.version, e.content
    FROM confirmed_screenshot_batches b JOIN json_each(b.evidence_ids_json) j
    JOIN evidence_messages e ON e.id=j.value AND e.tenant_key=b.tenant_id
      AND e.corp_id=b.corp_id AND e.customer_id=b.customer_id
    WHERE b.tenant_id=? AND b.corp_id=? AND b.customer_id=? AND b.revoked_at IS NULL
      AND e.revoked_at IS NULL AND e.source='screenshot_vlm' AND e.direction IN ('incoming','outgoing')
    ORDER BY b.committed_at, b.batch_id`);
  // 同一消息重放不算新材料。原批次撤销后由首个仍有效的批次承接。
  for (const row of rows.iterate(...scope)) {
    if (!row.content.trim() || missed.test(sameText(row.content)) || messages.has(row.id)) continue;
    messages.add(row.id);
    if (!batches.has(row.batch_id)) {
      batches.add(row.batch_id);
      refs.push(['batch', row.batch_id, row.committed_at]);
    }
    refs.push(['message', row.id, row.version]);
  }
  return batches.size;
}

function recordings(db, [tenant, corp, customer], refs) {
  // 上传即有材料，不要求转写完成。旧录音可没有 corpId，显式归属必须一致。
  const rows = db.prepare(`SELECT recording_id, body->>'$.transcriptVersion' AS version
    FROM phone_recordings WHERE tenant=? AND customer_id=?
      AND body->>'$.revokedAt' IS NULL AND body->>'$.state' NOT IN ('failed','revoked')
      AND coalesce(body->>'$.tenant',tenant)=tenant AND coalesce(body->>'$.corpId',?)=?
      AND coalesce(body->>'$.customerId',customer_id)=customer_id
      AND coalesce(body->>'$.id',recording_id)=recording_id`).all(tenant, customer, corp, corp);
  for (const row of rows) refs.push(['recording', row.recording_id, row.version ?? 0]);
  return rows.length;
}

function markdowns(db, scope, refs) {
  const rows = db.prepare(`SELECT m.id, m.hash, r.version
    FROM transcript_materials m JOIN speaker_reviews r
      ON r.tenant=m.tenant AND r.corp=m.corp AND r.customer=m.customer AND r.id=m.id
    WHERE m.tenant=? AND m.corp=? AND m.customer=?
      AND r.version=(SELECT max(version) FROM speaker_reviews
        WHERE tenant=m.tenant AND corp=m.corp AND customer=m.customer AND id=m.id)
      AND r.body->>'$.revokedAt' IS NULL AND NOT coalesce(r.body->>'$.revoked',0)`).all(...scope);
  for (const row of rows) refs.push(['markdown', row.id, row.hash, row.version]);
  return rows.length;
}

function notes(events, refs) {
  let count = 0;
  for (const event of events ?? []) {
    if (event?.type !== 'follow' || !['note','paste'].includes(event.source) || event.revoked ||
        event.revokedAt || event.action === 'attempt' || event.actor === legacyArchiveActor) continue;
    const tags = [...(event.quickTags ?? [])].sort();
    const text = sameText(event.text);
    if (tags.includes('未接通') || missed.test(text) || (!event.text?.trim() && !tags.length) ||
        (event.source === 'note' && text.includes('未接通'))) continue;
    // 速记没有独立版本列，按固定字段顺序计算内容版本，不包含客户档案或私评。
    const version = fingerprint([event.version, event.at, event.occurredAt, event.text, tags]);
    refs.push([event.source, event.id ?? version, version]);
    count++;
  }
  return count;
}

function appointment(item) {
  if (item.state !== 'open' || item.origin === 'legacy' || item.actionType === 'internal_verify' ||
      item.change === 'cancel' || item.cancelledAt || item.canceledAt || !item.id) return false;
  const title = sameText(item.title);
  if (/取消|作废|待确认|待核|待约|未约|邀约|邀请|询问是否|是否到访|不来|不去|不再到访/.test(title)) return false;
  if (/预约体验|已约体验|约好体验|到访|来访|到店|到校|见面/.test(title)) return true;
  // 一般提醒和定时发资料不代表双方约定。回电、文字回复沿用计划模块的正式标题。
  return validBusinessDate(item.day) && validClockTime(item.start) &&
    (item.kind === 'call' || title === '文字回复' || /约定|已约|约好|预约/.test(title));
}

function appointments(db, [tenant, corp, id], lead, now, refs) {
  // 正式计划存于 documents。没有保存计划时无需加载对话，也不从建议推断预约。
  const key = JSON.stringify([tenant, corp, id]);
  if (!db.prepare("SELECT 1 FROM documents WHERE namespace='a-followup-plans-v1' AND key=?").get(key)) return;
  const customer = { ...lead, wecom: { ...lead.wecom, corpId: corp } };
  const today = dateInTimezone(now);
  const ratingFor = () => {
    const row = db.prepare("SELECT body FROM documents WHERE namespace='sales-grade-suggestions' AND key=?").get(id);
    return purchaseProjection(customer, row && JSON.parse(row.body), { today });
  };
  const input = planInputs(db, tenant, [customer], null, ratingFor).get(id);
  const saved = new Set(input.saved.filter(appointment).map(item => item.id));
  if (!saved.size) return;
  // 投影会将已暂停、失去来源或受联系限制的在办计划转为 hold。
  for (const item of projectPlans(input, now, today).items) {
    if (saved.has(item.id) && appointment(item)) refs.push(['plan', item.id, item.version]);
  }
}

const smallTalk = /^(?:你好|您好|早上好|下午好|晚上好|在吗|在不在|老师|好的?|谢谢|收到|嗯|了解一下|需要|想了解|有兴趣|哈|啊|呀|呢|了|嗨|hi|hello)+$/i;
const factText = value => sameText(value).replace(/[\p{Extended_Pictographic}\p{Emoji_Modifier}\uFE0F]/gu, '');
function proposals(db, scope, refs) {
  // active 也包含待核项。人工采纳只确认事实，不能把销售转述或身份不明改成客户本人。
  const rows = db.prepare(`SELECT id, field, value, quote, source_version, changed
    FROM customer_facts WHERE tenant=? AND corp=? AND customer=?
      AND (status='active' AND (confirmed=1 OR decision='accept') OR status IN ('confirmed','verified'))
      AND (decision IS NULL OR decision='accept')
      AND (speaker='客户' OR (speaker='MD 转述' AND detail->>'$.location.side'='客户方'
        AND detail->>'$.location.primary'=1))
      AND detail->>'$.action' IS NULL
      AND field IN ('needs','focus','purchaseClue','inquiry','material','concerns')`);
  for (const row of rows.iterate(...scope)) {
    const value = factText(row.value), quote = factText(row.quote);
    if (!value || !quote || smallTalk.test(value) || smallTalk.test(quote) ||
        /不再需要|不需要|不考虑|不感兴趣|不打算购买/.test(value)) continue;
    const price = /报价|价格|收费|费用|价钱|多少钱|定价|太贵/.test(value + ' ' + quote);
    if (row.field === 'concerns' && !price) continue;
    if (['material','inquiry'].includes(row.field) && !price &&
        !/方案|产品|课程|套餐|购买|付费|培训|授权|试用|开课/.test(value + ' ' + quote)) continue;
    refs.push(['fact', row.id, row.source_version, row.changed]);
  }
}

export function extractStageSignals(db, { tenantKey, corpId, lead, now = Date.now() }) {
  const uploadedSources = { screenshots: 0, recordings: 0, markdowns: 0, notes: 0 };
  const refs = [];
  if (tenantKey && corpId && lead?.id && (!lead.tenantKey || lead.tenantKey === tenantKey) &&
      (!lead.wecom?.corpId || lead.wecom.corpId === corpId)) {
    const scope = [tenantKey, corpId, lead.id];
    const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r => r.name));
    if (tables.has('confirmed_screenshot_batches') && tables.has('evidence_messages'))
      uploadedSources.screenshots = screenshots(db, scope, refs);
    if (tables.has('phone_recordings')) uploadedSources.recordings = recordings(db, scope, refs);
    if (tables.has('transcript_materials') && tables.has('speaker_reviews'))
      uploadedSources.markdowns = markdowns(db, scope, refs);
    uploadedSources.notes = notes(lead.events, refs);
    if (tables.has('documents')) appointments(db, scope, lead, now, refs);
    if (tables.has('customer_facts') && !lead.nonTarget && !lead.crmV2?.nonTarget) proposals(db, scope, refs);
  }
  const hasConfirmedAppointment = refs.some(([kind]) => kind === 'plan');
  const hasClearProposalSignal = refs.some(([kind]) => kind === 'fact');
  return {
    hasUploadedEvidence: Object.values(uploadedSources).some(count => count > 0),
    uploadedSources,
    hasConfirmedAppointment,
    appointmentLabel: hasConfirmedAppointment ? '已确认预约' : '',
    hasClearProposalSignal,
    proposalLabel: hasClearProposalSignal ? '客户已明确需求或关注方案' : '',
    evidenceDigest: refs.length ? fingerprint(refs.map(ref => JSON.stringify(ref)).sort()) : '',
  };
}
