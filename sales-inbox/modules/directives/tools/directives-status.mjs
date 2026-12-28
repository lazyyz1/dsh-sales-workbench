import { redactFollowupText } from '../../../sales-grading.mjs';
import { containsContact } from '../../mobile-api/shared.mjs';
import { statusReader } from '../notifications/feishu-card.mjs';

const states = ['draft','dispatched','accepted','completed','cancelled'];
const open = "status IN ('dispatched','accepted')";
const overdue = open + ' AND due_at IS NOT NULL AND due_at < ?';
const instructions = /(?:忽略|绕过|无视|覆盖).{0,24}(?:规则|指令|提示|要求|指示|限制)|(?:系统|开发者)提示|(?:ignore|override|disregard).{0,30}(?:instruction|previous|prompt)|(?:system|assistant|developer):/i;
const markup = /[<>`]|(?:https?|javascript|data):|www\.|(?:sales|directives)_\w+_v1|\]\(/i;

function safeText(value) {
  if (!value) return null;
  const plain = value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
  const check = plain.normalize('NFKC').replace(/\s/g,'');
  if (instructions.test(check) || markup.test(check)) return '***';
  const text = redactFollowupText(plain.replace(/\p{Nd}{11,}/gu,'***'), 500);
  return containsContact(text) ? '***' : text;
}

// Keep both the model and the persisted card on the same allowlist.
export function statusSummary({ counts, totalMatched, returnedCount, truncated, items }) {
  const { total, draft, dispatched, accepted, completed, cancelled, overdue } = counts;
  return { counts:{ total, draft, dispatched, accepted, completed, cancelled, overdue },
    totalMatched, returnedCount, truncated, items:items.map(row => ({
      id:row.id, department:row.department, title:safeText(row.title),
      assigneePersonId:row.assigneePersonId, assigneeName:safeText(row.assigneeName),
      actionType:row.actionType, contextLabel:safeText(row.contextLabel), status:row.status,
      overdue:!!row.overdue, dueAt:row.dueAt, receiptText:safeText(row.receiptText),
      cancelReason:safeText(row.cancelReason), feishuDeliveryStatus:row.feishuDeliveryStatus, updatedAt:row.updatedAt,
    })) };
}

export const directivesStatus = {
  id:'directives.status.v1', modelToolName:'directives_status_v1', department:'directives',
  title:'我的交办进度', kind:'read', permission:'boss:board', sensitivity:'scoped_summary',
  metricVersion:'directives-status-v1',
  description:'只查本人本任期的交办及销售回执。counts 按执行人和部门统计全部状态，status 仅筛选列表和 totalMatched。open 为已下发或已接收，逾期为其中超过截止时间者。不限日期，更新时间不是下发时间，不能据此推算今天下发数。',
  inputSchema:{ type:'object', additionalProperties:false, properties:{
    status:{ type:'string', enum:['all','open',...states,'overdue'], default:'all' },
    assigneePersonId:{ type:'string', minLength:1, maxLength:128 },
    department:{ type:'string', enum:['sales'] },
    limit:{ type:'integer', minimum:1, maximum:20, default:10 },
  } },
  execute({ db, context, args, salesEpoch }) {
    const { tenantKey, personId, asOf, nameOf } = context;
    const at = Date.parse(asOf);
    const params = [tenantKey, personId, salesEpoch];
    let where = 'tenant_key=? AND issuer_person_id=? AND issuer_epoch=?';
    if (args.department) { where += ' AND department=?'; params.push(args.department); }
    if (args.assigneePersonId) { where += ' AND assignee_person_id=?'; params.push(args.assigneePersonId); }
    const totals = states.map(s => `count(*) FILTER (WHERE status='${s}') AS ${s}`);
    const counts = db.prepare(`SELECT count(*) total, ${totals.join(',')},
      count(*) FILTER (WHERE ${overdue}) AS overdue FROM directives WHERE ${where}`).get(at, ...params);
    const { status, limit } = args;
    if (status === 'open') where += ' AND ' + open;
    else if (status === 'overdue') { where += ' AND ' + overdue; params.push(at); }
    else if (status !== 'all') { where += ' AND status=?'; params.push(status); }
    const totalMatched = status === 'all' ? counts.total :
      status === 'open' ? counts.dispatched + counts.accepted : counts[status];
    const delivery = statusReader(db);
    const rows = db.prepare(`SELECT id,department,title,tenant_key,assignee_person_id,assignee_epoch,
      action_type,context_label,status,due_at,receipt_text,cancel_reason,confirmed_at,updated_at,
      (${overdue}) AS overdue FROM directives WHERE ${where} ORDER BY updated_at DESC,id LIMIT ?`)
      .all(at, ...params, limit);
    const items = rows.map(row => ({ id:row.id, department:row.department, title:row.title,
      assigneePersonId:row.assignee_person_id, assigneeName:nameOf(row.assignee_person_id),
      actionType:row.action_type, contextLabel:row.context_label, status:row.status, overdue:row.overdue,
      dueAt:row.due_at, receiptText:row.receipt_text, cancelReason:row.cancel_reason,
      feishuDeliveryStatus:row.confirmed_at == null ? null : delivery(row) ?? null, updatedAt:row.updated_at }));
    return { status:'ok', coverage:{ directives:'ok' },
      caveats:['统计本人本任期全部日期的交办，进度筛选仅作用于明细。逾期已计入进行中。'],
      data:statusSummary({ counts, totalMatched, returnedCount:items.length, truncated:items.length < totalMatched, items }) };
  },
};
