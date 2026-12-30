import { createHash, randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { RequestError } from '../../core/request-error.mjs';
import { label, maskedIdentity } from '../brain/tools/sales-roster.mjs';
import { boundedText, fields, invalid, readSnapshot } from '../mobile-api/shared.mjs';

const notFound = () => new RequestError(404, '找不到此交办', { code:'DIRECTIVE_NOT_FOUND' });
const conflict = () => new RequestError(409, '交办已更新，请刷新', { code:'DIRECTIVE_VERSION_CONFLICT' });
const invalidState = () => new RequestError(409, '当前状态不允许此操作', { code:'DIRECTIVE_INVALID_STATE' });
const assigneeChanged = () => new RequestError(409, '执行人任期已变化', { code:'DIRECTIVE_ASSIGNEE_INVALID' });
const editable = ['assigneePersonId','title','instruction','priority','actionType','channel','purchaseItemId',
  'dueAt','contextKind','contextId'];
const actions = {
  draft:{ fields:['department','conversationId', ...editable], status:'draft', event:'created' },
  edit:{ from:['draft'], fields:editable, status:'draft', event:'edited' },
  confirm:{ from:['draft'], fields:['ackContactRestricted'], status:'dispatched' },
  cancel:{ from:['draft','dispatched','accepted'], status:'cancelled' },
  accept:{ from:['dispatched'], status:'accepted', sales:true },
  complete:{ from:['dispatched','accepted'], fields:['receiptText'], status:'completed', sales:true },
};
const ownerScope = 'tenant_key=? AND issuer_person_id=? AND issuer_epoch=?';
const salesScope = `tenant_key=? AND department='sales' AND assignee_person_id=? AND assignee_epoch=?
  AND confirmed_at IS NOT NULL AND status IN ('dispatched','accepted','completed','cancelled')`;
const scope = sales => sales ? salesScope : ownerScope;
const keys = ({ tenantKey, personId, salesEpoch }) => [tenantKey,personId,salesEpoch];
function normalizeRestriction(snapshot) {
  if (!snapshot) return null;
  return { ...snapshot, fullDnd:!!snapshot.fullDnd, contactRestricted:!!snapshot.contactRestricted,
    blockedChannels:[...new Set(snapshot.blockedChannels ?? [])].sort(),
    warnings:[...(snapshot.warnings ?? [])].sort((a,b) => a.code.localeCompare(b.code)) };
}
export const draftGuardMessages = Object.freeze({
  RATE_LIMITED:'起草交办过于频繁，请稍后再试',
  DIRECTIVE_DRAFT_BACKLOG_LIMIT:'待确认交办草稿已达上限，请先确认下发或取消旧草稿',
});

function text(value, max) {
  if (typeof value !== 'string' || value.includes('\0')) throw invalid();
  return boundedText(value,max);
}

function draftFields(input) {
  const { actionType, priority='normal', channel=null, dueAt=null } = input;
  if (!['internal_check','customer_followup'].includes(actionType) || !['normal','high'].includes(priority) ||
      ![null,'wechat','phone','any'].includes(channel) ||
      (dueAt !== null && (!Number.isSafeInteger(dueAt) || dueAt <= 0))) throw invalid();
  const optional = key => input[key] == null ? null : text(input[key],128);
  return { assigneePersonId:text(input.assigneePersonId,128), title:text(input.title,120),
    instruction:text(input.instruction,2000), priority, dueAt, actionType, channel,
    contextKind:optional('contextKind'), contextId:optional('contextId'), purchaseItemId:optional('purchaseItemId') };
}

function values(row) {
  return { assigneePersonId:row.assignee_person_id, title:row.title, instruction:row.instruction, priority:row.priority,
    dueAt:row.due_at, actionType:row.action_type, channel:row.channel, contextKind:row.context_kind,
    contextId:row.context_id, purchaseItemId:row.purchase_item_id };
}

function changes(op, input, at) {
  if (op === 'cancel') return { cancel_reason:'boss_cancelled', cancelled_at:at };
  if (op === 'confirm') return { confirmed_at:at };
  if (op === 'accept') return { accepted_at:at };
  if (op !== 'complete') return {};
  const receipt = typeof input.receiptText === 'string' ? input.receiptText.trim() : '';
  if (receipt.includes('\0') || [...receipt].length < 5 || [...receipt].length > 500)
    throw new RequestError(400, '请填写 5 至 500 字的办理回执', { code:'DIRECTIVE_RECEIPT_REQUIRED' });
  return { completed_at:at, receipt_text:receipt };
}

function positiveInteger(value, fallback) {
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) value = Number(value);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

// One registry per Core, never share adapters or identity dependencies across workspaces.
export function createDirectiveBus({ storage, now, notifications, accounts, limits = {}, sourceEnv = {} }) {
  const draftRateLimit = positiveInteger(limits.draftRateLimit ?? sourceEnv.DSH_BOSS_DIRECTIVES_DRAFT_RATE_LIMIT, 20);
  const draftWindowMs = positiveInteger(limits.draftWindowMs ?? sourceEnv.DSH_BOSS_DIRECTIVES_DRAFT_WINDOW_MS, 600_000);
  const maxPendingDrafts = positiveInteger(limits.maxPendingDrafts ?? sourceEnv.DSH_BOSS_DIRECTIVES_DRAFT_BACKLOG_LIMIT, 30);
  const adapters = new Map();
  function registerDepartmentAdapter(adapter) {
    if (!adapter.department || adapters.has(adapter.department)) throw new Error('重复或缺失交办部门');
    adapters.set(adapter.department, adapter);
  }
  function department(name) {
    const adapter = adapters.get(name);
    if (!adapter) throw invalid();
    return adapter;
  }

  function principal(db, caller, sales) {
    if (!sales) return caller.reverify({ snapshot:true });
    caller.actor.assertCurrent();
    const tenantKey = caller.actor.tenantId;
    const person = department('sales').validateAssignee(db, tenantKey, caller.actor.realActorId);
    if (person.salesEpoch !== caller.session.salesEpoch) throw assigneeChanged();
    return { tenantKey, personId:person.id, salesEpoch:person.salesEpoch };
  }

  function project(row, sales, at, names = new Map()) {
    function name(id) {
      if (!names.has(id)) names.set(id, label(accounts?.directory.get(id)?.name) || null);
      return names.get(id);
    }
    const item = { id:row.id, department:row.department, issuerPersonId:row.issuer_person_id,
      issuerName:name(row.issuer_person_id), assigneeName:name(row.assignee_person_id),
      ...(!sales && { conversationId:row.conversation_id }), ...values(row), contextLabel:row.context_label,
      restrictionSnapshot:JSON.parse(row.restriction_snapshot_json), status:row.status, cancelReason:row.cancel_reason,
      receiptText:row.receipt_text, version:row.version, cardVersion:row.card_version, createdAt:row.created_at,
      confirmedAt:row.confirmed_at, acceptedAt:row.accepted_at, completedAt:row.completed_at,
      cancelledAt:row.cancelled_at, updatedAt:row.updated_at,
      overdue:['dispatched','accepted'].includes(row.status) && row.due_at != null && row.due_at < at };
    item.actionLinks = department(row.department).buildActionLinks(item);
    return item;
  }

  function context(adapter, db, tenant, data, identity, snapshot) {
    return adapter.validateContext(db, tenant, data.assigneePersonId, data.contextKind, data.contextId,
      data.actionType, data.channel, data, identity, snapshot);
  }

  function list(caller, sales, filters = {}) {
    fields(filters, sales ? ['status','id'] : ['status','id','department','assigneePersonId']);
    const conditions = [scope(sales)];
    const args = [];
    for (const [key, value] of Object.entries(filters)) {
      if (key === 'status' && !['draft','dispatched','accepted','completed','cancelled'].includes(value)) throw invalid();
      conditions.push((key === 'assigneePersonId' ? 'assignee_person_id' : key) + '=?');
      args.push(text(value,128));
    }
    return readSnapshot(storage, () => storage.read(db => {
      const actor = principal(db, caller, sales);
      if (actor.channel === 'feishu_directive') throw invalidState();
      const rows = db.prepare(`SELECT * FROM directives WHERE ${conditions.join(' AND ')} ORDER BY updated_at DESC,id`)
        .all(...keys(actor), ...args);
      const at = now();
      const items = [];
      const names = new Map();
      const delivery = !sales && notifications?.statusReader?.(db);
      const snapshot = {};
      for (const row of rows) {
        const item = project(row, sales, at, names);
        if (delivery && row.confirmed_at != null) item.deliveryStatus = delivery(row);
        if (sales && row.context_id) {
          // A previous owner must not retain a customer link or private task text through history.
          try {
            const live = context(department(row.department), db, actor.tenantKey, item, caller, snapshot);
            item.restrictionSnapshot = live.restrictionSnapshot;
          } catch (error) {
            if (!(error instanceof RequestError) || !['DIRECTIVE_CONTEXT_INVALID',
              'DIRECTIVE_DND_BLOCKS_FOLLOWUP','DIRECTIVE_CHANNEL_BLOCKED'].includes(error.code)) throw error;
            continue;
          }
        }
        items.push(item);
      }
      return { items };
    }));
  }

  function identityRedacted(row, live) {
    const name = accounts?.directory.get(row.assignee_person_id)?.name;
    return !name || label(name) !== name || maskedIdentity(name) || maskedIdentity(row.context_label) ||
      !!row.context_id && (!row.context_label || live.identityRedacted === true || maskedIdentity(live.label) || live.label !== row.context_label);
  }

  function inspectDraftForBoss(caller, id) {
    return readSnapshot(storage, () => storage.read(db => {
      const actor = principal(db,caller,false);
      if (actor.channel === 'feishu_directive' || (actor.channel === 'feishu_dm' && !actor.directivesDraftAllowed))
        throw invalidState();
      const row = db.prepare(`SELECT * FROM directives WHERE id=? AND ${ownerScope}
        AND status='draft' AND confirmed_at IS NULL`).get(id,...keys(actor));
      if (!row) throw invalidState();
      const directive = project(row,false,now());
      const saved = normalizeRestriction(directive.restrictionSnapshot);
      const adapter = department(row.department);
      try {
        const person = adapter.validateAssignee(db,actor.tenantKey,row.assignee_person_id);
        if (person.salesEpoch !== row.assignee_epoch) throw assigneeChanged();
        const live = context(adapter,db,actor.tenantKey,values(row));
        const liveRestriction = normalizeRestriction(live.restrictionSnapshot);
        return { directive, valid:true, identityRedacted:identityRedacted(row,live), liveRestriction, fullDnd:!!(saved?.fullDnd || liveRestriction?.fullDnd),
          restrictionChanged:!isDeepStrictEqual(saved,liveRestriction) };
      } catch (error) {
        if (!(error instanceof RequestError) || !['DIRECTIVE_CONTEXT_INVALID','DIRECTIVE_ASSIGNEE_INVALID',
          'DIRECTIVE_DND_BLOCKS_FOLLOWUP','DIRECTIVE_CHANNEL_BLOCKED'].includes(error.code)) throw error;
        return { directive, valid:false, identityRedacted:true, reason:error.code, liveRestriction:null, restrictionChanged:true,
          fullDnd:!!saved?.fullDnd || error.code === 'DIRECTIVE_DND_BLOCKS_FOLLOWUP' };
      }
    }));
  }

  function write(op, caller, id, input, lease, fromCard = false) {
    const action = actions[op], sales = Boolean(action.sales);
    fields(input, ['idempotencyKey', ...(action.from ? ['expectedVersion'] : []), ...(action.fields ?? [])]);
    const key = text(input.idempotencyKey,fromCard ? 512 : 128);
    if (op === 'draft' && key.startsWith('brain-draft:') && !lease) throw invalid();
    if (key !== input.idempotencyKey || Object.values(input).some(v => v !== null && typeof v === 'object')) throw invalid();
    if (action.from && (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1)) throw invalid();
    if ('ackContactRestricted' in input && typeof input.ackContactRestricted !== 'boolean') throw invalid();
    const hash = createHash('sha256').update(JSON.stringify([id,Object.keys(input).sort().map(k => [k,input[k]])])).digest('hex');

    return storage.transaction(() => storage.read(db => {
      const actor = principal(db, caller, sales);
      const { tenantKey, personId, salesEpoch } = actor;
      if ((actor.channel === 'feishu_directive') !== fromCard ||
          (actor.channel === 'feishu_dm' && (op !== 'draft' || !lease || !actor.directivesDraftAllowed)))
        throw new RequestError(403, '当前渠道不能执行此操作', { code:'FORBIDDEN_SCOPE' });
      const at = now();
      if (lease && !db.prepare(`SELECT 1 FROM brain_requests WHERE id=? AND lease_token=?
        AND conversation_id=? AND tenant_key=? AND person_id=? AND status='running' AND lease_until>?`)
        .get(lease.requestId, lease.token, input.conversationId, tenantKey, personId, at)) throw invalidState();
      const find = db.prepare(`SELECT * FROM directives WHERE id=? AND ${scope(sales)}`);
      const row = action.from && find.get(id,...keys(actor));
      if (action.from && !row) throw fromCard ? invalidState() : notFound();
      // Card clicks are draft-only, even on a replay of an old idempotency key.
      // The ownerScope lookup pins both the issuing person and their current epoch.
      if (fromCard) {
        if (row.status !== 'draft' || row.confirmed_at !== null) throw invalidState();
        if (row.version !== input.expectedVersion) throw conflict();
      }
      const name = row ? row.department : input.department ?? 'sales';
      const adapter = department(name);
      const operation = [tenantKey,name,personId,op,key];
      const previous = db.prepare(`SELECT * FROM directive_idempotency WHERE tenant_key=? AND department=?
        AND actor_person_id=? AND op_type=? AND request_key=?`).get(...operation);
      if (previous) {
        if (previous.input_hash !== hash) throw new RequestError(409, '该请求标识已用于其他操作', { code:'IDEMPOTENCY_CONFLICT' });
        const current = find.get(previous.directive_id,...keys(actor));
        if (!current) throw notFound();
        if (lease && (current.status !== 'draft' || current.confirmed_at != null)) throw invalidState();
        if (sales) context(adapter, db, tenantKey, values(current), caller);
        return JSON.parse(previous.response_json);
      }
      if (op === 'draft') {
        const recent = db.prepare(`SELECT count(*) AS n FROM directive_draft_rate_events
          WHERE tenant_key=? AND issuer_person_id=? AND created_at>?`).get(tenantKey,personId,at-draftWindowMs);
        if (recent.n >= draftRateLimit)
          throw new RequestError(429, draftGuardMessages.RATE_LIMITED, { code:'RATE_LIMITED' });
        const pending = db.prepare(`SELECT count(*) AS n FROM directives WHERE ${ownerScope}
          AND status='draft' AND confirmed_at IS NULL`).get(...keys(actor));
        if (pending.n >= maxPendingDrafts)
          throw new RequestError(429, draftGuardMessages.DIRECTIVE_DRAFT_BACKLOG_LIMIT, { code:'DIRECTIVE_DRAFT_BACKLOG_LIMIT' });
      }
      if (row && row.version !== input.expectedVersion) throw conflict();
      if (row && !action.from.includes(row.status)) throw invalidState();

      const patch = { status:action.status, updated_at:at, ...changes(op, input, at) };
      if (op !== 'cancel') {
        const draft = op === 'draft' || op === 'edit';
        const data = draft ? draftFields({ ...(row && values(row)), ...input }) : values(row);
        const person = sales ? actor : adapter.validateAssignee(db, tenantKey, data.assigneePersonId);
        if (!draft && row.assignee_epoch !== person.salesEpoch) throw assigneeChanged();
        const live = context(adapter, db, tenantKey, data, sales ? caller : undefined);
        const { label, restrictionSnapshot } = live;
        if (fromCard && op === 'confirm' && (restrictionSnapshot?.fullDnd || JSON.parse(row.restriction_snapshot_json)?.fullDnd))
          throw new RequestError(409, '全面勿扰客户仅支持在网页端二次确认，飞书卡片不可直接下发',
            { code:'DIRECTIVE_DND_ACK_REQUIRED' });
        if (fromCard && op === 'confirm' && identityRedacted(row,live)) throw invalidState();
        if (fromCard && 'ackContactRestricted' in input) throw invalid();
        if (op === 'confirm' && restrictionSnapshot?.fullDnd && input.ackContactRestricted !== true)
          throw new RequestError(409, '请确认仅作内部核查', { code:'DIRECTIVE_DND_ACK_REQUIRED' });
        if (draft) Object.assign(patch, {
          assignee_person_id:person.id, assignee_epoch:person.salesEpoch, title:data.title, instruction:data.instruction,
          priority:data.priority, due_at:data.dueAt, action_type:data.actionType, channel:data.channel,
          context_kind:data.contextKind, context_id:data.contextId, purchase_item_id:data.purchaseItemId,
        });
        if (!sales) Object.assign(patch, { context_label:label, restriction_snapshot_json:JSON.stringify(restrictionSnapshot) });
      }
      if (!row) {
        const conversation = input.conversationId == null ? null : text(input.conversationId,128);
        if (conversation && !db.prepare(`SELECT 1 FROM brain_conversations WHERE id=? AND tenant_key=? AND person_id=?
          AND sales_epoch=? AND expires_at>?`).get(conversation, ...keys(actor), at)) throw notFound();
        id = 'DIR-' + randomBytes(12).toString('hex');
        Object.assign(patch, { id, tenant_key:tenantKey, department:name, issuer_person_id:personId,
          issuer_epoch:salesEpoch, conversation_id:conversation, created_at:at });
        const columns = Object.keys(patch);
        db.prepare(`INSERT INTO directives(${columns}) VALUES(${columns.map(() => '?')})`).run(...Object.values(patch));
        db.prepare(`INSERT INTO directive_draft_rate_events(tenant_key,issuer_person_id,directive_id,created_at)
          VALUES(?,?,?,?)`).run(tenantKey,personId,id,at);
        db.prepare('DELETE FROM directive_draft_rate_events WHERE created_at<=?').run(at-draftWindowMs);
      } else {
        patch.card_version = op === 'confirm' ? 1 : row.card_version + Number(row.confirmed_at != null);
        const set = Object.keys(patch).map(k => k + '=?');
        const guard = fromCard ? " AND status='draft' AND confirmed_at IS NULL" : '';
        const result = db.prepare(`UPDATE directives SET ${set},version=version+1 WHERE id=? AND version=? AND ${scope(sales)}${guard}`)
          .run(...Object.values(patch),id,input.expectedVersion,...keys(actor));
        if (result.changes !== 1) throw conflict();
      }
      const updated = find.get(id,...keys(actor));
      const response = { directive:project(updated,sales,at) };
      const detail = { version:updated.version, reason:updated.cancel_reason, ackContactRestricted:input.ackContactRestricted };
      db.prepare(`INSERT INTO directive_events(directive_id,tenant_key,actor_type,actor_person_id,event_type,detail_json,created_at)
        VALUES(?,?,?,?,?,?,?)`).run(id,tenantKey,sales ? 'sales' : 'boss',personId,action.event ?? action.status,JSON.stringify(detail),at);
      // Synchronous local outbox only. Delivery runs outside this transaction.
      if (op === 'confirm') notifications?.enqueue(db, updated);
      if (!sales && updated.confirmed_at != null && notifications?.statusReader)
        response.directive.deliveryStatus = notifications.statusReader(db)(updated);
      db.prepare(`INSERT INTO directive_idempotency(tenant_key,department,actor_person_id,op_type,request_key,
        input_hash,directive_id,response_json,created_at) VALUES(?,?,?,?,?,?,?,?,?)`)
        .run(...operation,hash,id,JSON.stringify(response),at);
      if (sales) caller.actor.assertCurrent();
      else actor.reverify({ snapshot:true });
      return response;
    }));
  }
  function validateDelivery(db, row) {
    const adapter = department(row.department);
    try {
      const person = adapter.validateAssignee(db,row.tenant_key,row.assignee_person_id);
      if (person.salesEpoch !== row.assignee_epoch) return false;
      context(adapter,db,row.tenant_key,{ ...values(row), status:row.status });
      return true;
    } catch (error) {
      if (error instanceof RequestError && error.status < 500) return false;
      throw error;
    }
  }

  return { registerDepartmentAdapter, validateDelivery, inspectDraftForBoss,
    listForBoss:(actor,filters) => list(actor,false,filters),
    createDraft:(actor,input,lease) => write('draft',actor,null,input,lease),
    editDraft:(actor,id,input) => write('edit',actor,id,input),
    confirmDraft:(actor,id,input) => write('confirm',actor,id,input),
    confirmDraftFromCard:(actor,id,input) => write('confirm',actor,id,input,null,true),
    cancelDraftFromCard:(actor,id,input) => write('cancel',actor,id,input,null,true),
    cancelByBoss:(actor,id,input) => write('cancel',actor,id,input),
    listForSales:(identity,filters) => list(identity,true,filters),
    acceptBySales:(identity,id,input) => write('accept',identity,id,input),
    completeBySales:(identity,id,input) => write('complete',identity,id,input),
  };
}
