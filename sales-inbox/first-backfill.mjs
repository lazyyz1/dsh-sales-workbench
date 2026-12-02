import { randomUUID } from 'node:crypto';
import { businessTimezone, dateInTimezone, instantForDate, shiftBusinessDate, validBusinessDate } from './business-clock.mjs';
import { collectorStatuses } from './collector/protocol.mjs';
import { RequestError } from './core/request-error.mjs';

const key = (tenant, person) => JSON.stringify([tenant, person]);
const finished = state => state === 'done' || state === 'accepted-with-exceptions';
const stages = ['grade', 'portrait', 'table', 'followup'];
const classified = { collected: '已采到聊天', claim: '待认领', absent: '本机无会话', denied: '无权读取', transferred: '已转接给他人', silent: '无回复' };
const conflict = message => new RequestError(409, message, { code: 'BACKFILL_CHANGED' });

// One frozen roster per verified company identity. All transitions, including the receipt
// and the device report, use the workbench transaction. Never store message bodies here.
export function createFirstBackfill({ storage, now, reconcile, getLead, processStep, canOrganise = () => true,
  timezone = () => businessTimezone, config }) {
  if (config !== undefined && (!config || typeof config !== 'object' || Array.isArray(config) ||
      Object.hasOwn(config, 'cutoffDate') && !validBusinessDate(config.cutoffDate))) {
    throw new Error('firstBackfill.cutoffDate 必须是有效日期，格式为 YYYY-MM-DD');
  }
  const batches = storage.doc('first-backfill');
  const receipts = storage.doc('first-backfill-receipts');
  const audit = storage.doc('first-backfill-audit');
  const claimWork = storage.doc('collector-claim-uploads');
  const claimKey = (tenant, person, source) => JSON.stringify([tenant, person, source]);
  function scheduleClaim(tenant, person, source, conversation, needsUpload) {
    const id = claimKey(tenant, person, source);
    const conversations = new Set(claimWork.get(id)?.conversations);
    if (needsUpload) conversations.add(conversation);
    else conversations.delete(conversation);
    if (conversations.size) claimWork.set(id, { conversations: [...conversations], due: 0 });
    else claimWork.delete(id);
  }
  const get = (tenant, person) => batches.get(key(tenant, person));
  const save = batch => batches.set(key(batch.tenant, batch.person), batch);
  const active = batch => Boolean(batch && !finished(batch.state));
  const owns = (batch, auth, source) => batch.device === auth.id && batch.source === source;
  const sameAccount = (batch, row) => batch.corpId === row.corpId && batch.userId === row.userId;
  const token = batch => ({ id: batch.id, generation: batch.generation, cutoff: batch.cutoff,
    ...(batch.cutoffDate && { cutoffDate: batch.cutoffDate }) });
  function start(auth, source, leads) {
    return storage.transaction(() => {
      let batch = get(auth.row.tenant, auth.person.id);
      if (batch && !sameAccount(batch, auth.row)) {
        audit.set(randomUUID(), { action: 'account-changed', at: now(), by: auth.person.id, snapshot: batch });
        batch = null;
      }
      if (!batch) {
        // The verified archive time proves coverage. The business calendar defines the requested history.
        const startedAt = now();
        const zone = timezone();
        const today = dateInTimezone(startedAt, zone);
        const cutoffDate = config?.cutoffDate ?? shiftBusinessDate(today, -1);
        if (cutoffDate >= today) throw new RequestError(400, '首次整理截止日期必须早于接入当天', { code: 'INVALID_BACKFILL_CUTOFF' });
        const cutoff = instantForDate(shiftBusinessDate(cutoffDate, 1), '00:00', zone) - 1;
        batch = { id: randomUUID(), tenant: auth.row.tenant, person: auth.person.id, name: auth.person.name,
          device: auth.id, source, corpId: auth.row.corpId, userId: auth.row.userId, startedAt, cutoff, cutoffDate, generation: 1, state: 'collecting',
          rows: leads.filter(lead => !lead.wecom?.removed && lead.owner?.id === auth.person.id)
            .map(lead => ({ id: lead.id, name: lead.name, steps: {} })), claims: [], reason: '等待采集助手回传' };
        save(batch);
      }
      if (!active(batch)) return null;
      if (!owns(batch, auth, source)) throw conflict('请在开始首次整理的配对电脑上继续采集');
      return token(batch);
    });
  }
  // A persisted successful receipt can be replayed even after the verification lease expires.
  const receiptKey = (auth, final) => JSON.stringify([auth.row.tenant, auth.person.id, auth.id, final?.id, final?.generation, final?.receiptId]);
  const finalSignature = body => JSON.stringify([body.state, body.uploaded, body.pendingClaim, body.pendingRepair || 0,
    body.reviewRequired || false, body.evidenceCutoffAt, body.firstBackfill.cutoff]);
  function replay(auth, body) {
    const final = body.firstBackfill;
    const saved = final?.receiptId && receipts.get(receiptKey(auth, final));
    if (!saved) return null;
    if (saved.signature !== finalSignature(body)) throw conflict('最终回执内容已变化，请重新核对');
    return saved.receipt;
  }
  function report(auth, body) {
    const batch = get(auth.row.tenant, auth.person.id);
    if (!batch && body.state === 'ok') throw conflict('请先核对首次整理的归档来源');
    if (!active(batch)) {
      const source = auth.row.verifiedSource;
      const id = claimKey(auth.row.tenant, auth.person.id, source);
      const work = body.state === 'ok' && claimWork.get(id);
      if (work) {
        const proof = reconcile({ ...batch, source, cutoff: now() });
        const remaining = work.conversations.filter(conversation => !proof.acknowledged?.has(conversation));
        if (remaining.length) claimWork.set(id, { conversations: remaining, due: now() + 60000 });
        else claimWork.delete(id);
        return { dailyReady: true, outstandingClaims: remaining.length };
      }
      return { dailyReady: Boolean(batch) };
    }
    if (body.state !== 'ok' && body.state !== 'pending-repair') {
      if (batch.state === 'collecting' && batch.device === auth.id && body.state !== 'busy' && collectorStatuses[body.state]) {
        batch.reason = collectorStatuses[body.state][1];
        save(batch);
      }
      return { dailyReady: false };
    }
    const final = body.firstBackfill;
    if (!owns(batch, auth, auth.row.verifiedSource) || final?.id !== batch.id || final.cutoff !== batch.cutoff || final.generation !== batch.generation ||
        !/^[\da-f-]{36}$/.test(final.receiptId || '')) throw conflict('首次整理批次已更新，请重新扫描');
    if (batch.state !== 'collecting') throw conflict('首次采集已经确认');
    const evidence = reconcile(batch);
    batch.claims = evidence.claims;
    batch.claimUploads = (batch.claimUploads || []).filter(id => !evidence.acknowledged?.has(id));
    const proposed = new Set(batch.claims.flatMap(claim => claim.candidates));
    batch.rows = batch.rows.map(row => {
      const lead = getLead(row.id);
      const messages = evidence.messages.get(row.id);
      const classification = !lead || lead.wecom?.removed ? 'denied' : lead.owner?.id !== batch.person ? 'transferred' :
        messages?.count ? (messages.incoming ? 'collected' : 'silent') : proposed.has(row.id) ? 'claim' : 'absent';
      return { ...row, classification };
    });
    const coversCutoff = body.evidenceCutoffAt === batch.cutoff && auth.row.verifiedArchiveCutoffAt >= batch.cutoff;
    batch.reason = '';
    if (batch.claims.length || body.pendingClaim) batch.reason = '请认领待核对的会话';
    else if (body.reviewRequired) batch.reason = '会话身份存在冲突，请核对';
    else if (batch.claimUploads.length) batch.reason = '等待已认领会话补传';
    else if (body.pendingRepair || body.state !== 'ok') batch.reason = '部分消息待补传';
    else if (!coversCutoff) batch.reason = '采集回执尚未覆盖归档截点';
    batch.scanRequested = false;
    batch.lastScanAt = now();
    if (!batch.reason) {
      batch.state = batch.rows.length ? 'organising' : 'done';
      if (!batch.rows.length) batch.switchedAt = now();
    }
    const receipt = { firstBackfill: token(batch), collectionConfirmed: batch.state !== 'collecting', dailyReady: finished(batch.state) };
    save(batch);
    receipts.set(receiptKey(auth, final), { signature: finalSignature(body), receipt: { ok: true, ...receipt } });
    return receipt;
  }
  function rescan(batch, by, retryHistory = false) {
    batch.generation++;
    batch.state = 'collecting';
    batch.scanRequested = true;
    batch.reason = '等待配对电脑重新扫描';
    batch.rows = batch.rows.map(row => ({ id: row.id, name: row.name, classification: row.classification, steps: {}, retryHistory }));
    save(batch);
    audit.set(randomUUID(), { batch: batch.id, action: 'rescan', by, at: now() });
  }
  // Called inside the same database transaction as the claim. An offline PC observes
  // this durable request on its next policy poll; a stale final cannot consume it.
  function claimChanged(tenant, person, source, conversation, needsUpload) {
    const batch = get(tenant, person);
    if (!active(batch) || batch.source !== source) {
      scheduleClaim(tenant, person, source, conversation, needsUpload);
      return;
    }
    if (needsUpload) batch.claimUploads = [...new Set([...(batch.claimUploads || []), conversation])];
    else batch.claimUploads = (batch.claimUploads || []).filter(id => id !== conversation);
    rescan(batch, person);
  }
  function policy(auth) {
    const batch = get(auth.row.tenant, auth.person.id);
    if (!batch || !sameAccount(batch, auth.row)) return { firstState: 'new' };
    const blocked = active(batch) && batch.device !== auth.id;
    const source = auth.row.verifiedSource;
    const claims = !active(batch) && claimWork.get(claimKey(batch.tenant, batch.person, source));
    return { firstState: blocked ? 'other-device' : batch.state, firstGeneration: batch.generation,
      awaitingClaims: batch.state === 'collecting' && batch.claims.length > 0,
      ...(batch.state === 'collecting' && { firstCutoff: batch.cutoff }),
      ...(batch.scanRequested && !blocked && { syncNow: true, replaySource: batch.claimUploads?.length ? batch.source : undefined }),
      ...(claims && claims.due <= now() && { syncNow: true, replaySource: source }),
      ...(batch.switchedAt && { switchedAt: batch.switchedAt }),
      ...(finished(batch.state) && batch.cutoffDate && { dailyAfter: batch.cutoff, lastHistoryDay: batch.cutoffDate }) };
  }
  function view(batch, details = true) {
    if (!batch) return null;
    const rows = batch.rows.map(row => ({ ...row, label: classified[row.classification] || '等待采集' }));
    const exceptions = rows.filter(row => ['denied', 'claim', 'transferred', 'absent'].includes(row.classification) ||
      Object.values(row.steps).some(step => step.reason));
    return { id: batch.id, legacy: batch.legacy === true, person: batch.person, name: batch.name, state: batch.state, reason: batch.reason, total: rows.length,
      collected: rows.filter(row => ['collected', 'silent'].includes(row.classification)).length, pending: batch.claims.length,
      graded: rows.filter(row => row.steps.grade?.status === 'done').length,
      published: rows.filter(row => row.steps.followup?.status === 'done').length,
      ...(details && { exceptions, claims: batch.claims, rows }), switchedAt: batch.switchedAt,
      ...(!batch.legacy && { cutoffDate: batch.cutoffDate ?? dateInTimezone(batch.cutoff, timezone()) }) };
  }
  function manage(tenant, person, batchId, action, by) {
    return storage.transaction(() => {
      const batch = get(tenant, person);
      if (!batch || batch.id !== batchId || !active(batch)) throw conflict('当前批次已变化，请刷新');
      if (action === 'rescan') rescan(batch, by, true);
      else if (action === 'accept') {
        audit.set(randomUUID(), { action, by, at: now(), snapshot: batch });
        for (const conversation of batch.claimUploads || []) scheduleClaim(batch.tenant, batch.person, batch.source, conversation, true);
        batch.scanRequested = false;
        batch.state = 'accepted-with-exceptions';
        batch.switchedAt = now();
        save(batch);
      } else throw new RequestError(400, '请选择有效操作');
      return view(batch);
    });
  }
  let running = false;
  async function tick(stopped = () => false) {
    if (running || stopped() || storage.readOnly) return;
    running = true;
    try {
      // At most one customer stage per tick, round-robin across owners and due customers.
      const work = batches.entries().map(([, batch]) => batch).filter(batch => batch.state === 'organising' && canOrganise(batch))
        .sort((a, b) => (a.workAt || 0) - (b.workAt || 0));
      for (const batch of work) {
        const row = batch.rows.filter(row => !row.complete && !(row.retryAt > now()))
          .sort((a, b) => (a.workAt || 0) - (b.workAt || 0))[0];
        if (!row) continue;
        const stage = stages.find(name => !['done', 'skipped'].includes(row.steps[name]?.status));
        const current = () => {
          const saved = get(batch.tenant, batch.person);
          return !stopped() && saved?.state === 'organising' && saved.generation === batch.generation && canOrganise(saved);
        };
        const lead = getLead(row.id);
        let result;
        try {
          if (!lead || lead.owner?.id !== batch.person || lead.wecom?.removed || ['denied', 'transferred'].includes(row.classification)) {
            row.classification = lead && lead.owner?.id !== batch.person ? 'transferred' : 'denied';
            result = { status: row.classification === 'transferred' ? 'skipped' : 'blocked', reason: classified[row.classification] };
          } else result = await processStep(stage, lead, row, () => !current() || getLead(row.id)?.owner?.id !== batch.person);
        } catch (error) { result = { status: 'retry', reason: String(error.message || '稍后重试').slice(0, 200) }; }
        storage.transaction(() => {
          if (!current()) return;
          if (stage === 'portrait' && result.status !== 'waiting-model') row.retryHistory = false;
          row.steps[stage] = { ...result, at: now() };
          row.workAt = batch.workAt = now();
          row.retryAt = ['done', 'skipped'].includes(result.status) ? 0 : now() + (result.retryMs || 60000);
          row.complete = stages.every(name => ['done', 'skipped'].includes(row.steps[name]?.status));
          if (batch.rows.every(row => row.complete)) { batch.state = 'done'; batch.switchedAt = now(); }
          save(batch);
        });
        return;
      }
    } finally { running = false; }
  }
  function migrate(devices, nameFor = () => null) {
    if (storage.readOnly) return;
    storage.transaction(() => {
      for (const [id, row] of devices) {
        if (!(row.firstSuccessAt || row.lastSuccessAt) || row.revokedAt || row.reviewRequired || row.pendingClaim || row.pendingRepair ||
            !row.verifiedSource || get(row.tenant, row.personId)) continue;
        save({ id: randomUUID(), tenant: row.tenant, person: row.personId, device: id, source: row.verifiedSource,
          state: 'done', corpId: row.corpId, userId: row.userId, legacy: true, reason: '沿用升级前已完成的首次同步', name: nameFor(row.personId) || row.personId, rows: [], claims: [], generation: 0,
          startedAt: row.firstSuccessAt || row.lastSuccessAt, cutoff: row.evidenceCutoffAt, switchedAt: row.firstSuccessAt || row.lastSuccessAt });
      }
    });
  }
  function dailyAllowed(tenant, person, date, dateFor, unmanaged) {
    const batch = get(tenant, person);
    if (!batch) return unmanaged;
    if (batch.cutoffDate) return date > batch.cutoffDate && canOrganise(batch);
    return finished(batch.state) && canOrganise(batch) && date >= dateFor(batch.switchedAt);
  }
  function timeoutAllowed(tenant, person, since, unmanaged) {
    const batch = get(tenant, person);
    return batch ? finished(batch.state) && canOrganise(batch) && (batch.cutoffDate ? since > batch.cutoff : since >= batch.startedAt) : unmanaged;
  }
  return { get, start, report, replay, dailyAllowed, timeoutAllowed, claimChanged, policy, view, manage, tick, migrate, active,
    deferredIds: () => batches.entries().flatMap(([, batch]) => active(batch) ? batch.rows.map(row => row.id) : []),
    list: tenant => batches.entries().map(([, batch]) => batch).filter(batch => batch.tenant === tenant).map(batch => view(batch)) };
}
