import { randomUUID } from 'node:crypto';
import { businessTimezone, dateInTimezone, instantForDate, shiftBusinessDate, validBusinessDate } from './business-clock.mjs';
import { collectorStatuses } from './collector/protocol.mjs';
import { RequestError } from './core/request-error.mjs';

const key = (tenant, person, account) => JSON.stringify(account?.corpId && account?.userId ? [tenant, person, account.corpId, account.userId] : [tenant, person]);
const finished = state => state === 'done' || state === 'accepted-with-exceptions';
const stages = ['grade', 'portrait', 'table', 'followup'];
const classified = { collected: '已采到聊天', claim: '待认领', absent: '本机无会话', denied: '无权读取', transferred: '已转接给他人', silent: '无回复' };
const conflict = message => new RequestError(409, message, { code: 'BACKFILL_CHANGED' });

const exceptionClasses = ['absent', 'claim', 'transferred', 'denied'];
const rowReasons = row => [...(exceptionClasses.includes(row.classification) ? [classified[row.classification]] : []),
  ...Object.values(row.steps || {}).map(step => step.reason).filter(Boolean)];
function hasExceptions(batch) {
  return Boolean(batch.claims?.length || batch.collectionIssue || batch.lastScanAt && batch.reason || batch.rows.some(row => rowReasons(row).length));
}
const reportText = value => String(value || '').replace(/(?:\+?\d[\d ()-]{5,}\d)/g, '〔号码已隐藏〕')
  .trim().slice(0, 160);

export function buildFirstImportReport(batch, { now = Date.now, gradeFor = () => null, deviceName } = {}) {
  const totals = { total: batch.rows.length, collected: 0, silent: 0, absent: 0, claim: 0, transferred: 0, denied: 0 };
  const grades = { S: 0, A: 0, B: 0, C: 0, 待回复: 0, 待评估: 0 };
  const pipeline = { graded: 0, portraitDone: 0, tableWritten: 0, followupSynced: 0, followupSkipped: 0, exceptionsCount: 0 };
  const keyCustomers = [], exceptions = [];
  if (batch.collectionIssue || batch.lastScanAt && batch.reason) {
    exceptions.push({ id: batch.device, name: reportText(deviceName || batch.device), classification: 'collection',
      reason: reportText(batch.collectionIssue || batch.reason) });
    pipeline.exceptionsCount++;
  }
  for (const row of batch.rows) {
    if (Object.hasOwn(classified, row.classification)) totals[row.classification]++;
    const value = gradeFor(row);
    const grade = Object.hasOwn(grades, value?.grade) ? value.grade : '待评估';
    grades[grade]++;
    const name = reportText(row.name);
    if (grade === 'S' || grade === 'A') keyCustomers.push({ id: row.id, name, grade, source: value.source,
      reason: reportText(value.basis ?? value.reason?.split('；')[0]).replace(/[「“"][^」”"\n]*[」”"]/g, ''), lastCustomerAt: value.lastCustomerAt || null });
    const steps = row.steps || {};
    for (const [step, count] of [['grade', 'graded'], ['portrait', 'portraitDone'], ['table', 'tableWritten'], ['followup', 'followupSynced']]) {
      if (steps[step]?.status === 'done') pipeline[count]++;
    }
    if (steps.followup?.status === 'skipped') pipeline.followupSkipped++;
    const reason = [...new Set(rowReasons(row))].join('；');
    if (reason) {
      pipeline.exceptionsCount++;
      if (exceptions.length < 50) exceptions.push({ id: row.id, name, classification: row.classification || '', reason: reportText(reason) });
    }
  }
  keyCustomers.sort((a, b) => (a.grade === 'S' ? 0 : 1) - (b.grade === 'S' ? 0 : 1) || a.id.localeCompare(b.id));
  return { generatedAt: new Date(now()).toISOString(), cutoffDate: batch.cutoffDate || '', person: batch.person,
    personName: reportText(batch.name), deviceId: batch.device, deviceName: reportText(deviceName || batch.device), totals, grades, pipeline,
    keyCustomers: keyCustomers.slice(0, 50), exceptions };
}

// One frozen roster per verified company identity. All transitions, including the receipt
// and the device report, use the workbench transaction. Never store message bodies here.
export function createFirstBackfill({ storage, now, reconcile, getLead, processStep, canOrganise = () => true,
  timezone = () => businessTimezone, config, buildReport = batch => buildFirstImportReport(batch, { now }),
  onReadyForReview, onNoticeError = () => {}, deviceRecord }) {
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
  const forPerson = (tenant, person) => batches.entries().map(([, batch]) => batch).filter(batch => batch.tenant === tenant && batch.person === person);
  function get(tenant, person, account) {
    if (!account) return forPerson(tenant, person).sort((a, b) => Number(active(b)) - Number(active(a)) || b.startedAt - a.startedAt)[0];
    const saved = batches.get(key(tenant, person, account));
    if (saved) return saved;
    const legacy = batches.get(key(tenant, person));
    return legacy && sameAccount(legacy, account) ? legacy : undefined;
  }
  function save(batch) {
    const previousKey = key(batch.tenant, batch.person);
    const currentKey = key(batch.tenant, batch.person, batch);
    if (previousKey !== currentKey && batches.get(previousKey)?.id === batch.id) batches.delete(previousKey);
    batches.set(currentKey, batch);
  }
  const active = batch => Boolean(batch && !finished(batch.state));
  const owns = (batch, auth, source) => batch.device === auth.id && batch.source === source;
  const sameAccount = (batch, row) => batch.corpId === row.corpId && batch.userId === row.userId;
  const token = batch => ({ id: batch.id, generation: batch.generation, cutoff: batch.cutoff,
    ...(batch.cutoffDate && { cutoffDate: batch.cutoffDate }) });
  function newBatch({ tenant, person, name, device, source, corpId, userId, leads, cutoffDate, requested = false }) {
    const startedAt = now();
    const zone = timezone();
    const today = dateInTimezone(startedAt, zone);
    if (cutoffDate === undefined) cutoffDate = config?.cutoffDate ?? shiftBusinessDate(today, -1);
    if (!validBusinessDate(cutoffDate) || cutoffDate >= today) throw new RequestError(400, '首次整理截止日期必须为接入当天之前的有效日期', { code: 'INVALID_BACKFILL_CUTOFF' });
    return { id: randomUUID(), tenant, person, name, device, source, corpId, userId, startedAt, cutoffDate,
      cutoff: instantForDate(shiftBusinessDate(cutoffDate, 1), '00:00', zone) - 1,
      generation: 1, state: 'collecting', scanRequested: requested, boundAt: startedAt,
      rows: leads.filter(lead => !lead.wecom?.removed && lead.owner?.id === person &&
        (!lead.tenantKey || lead.tenantKey === tenant) && (!lead.wecom?.corpId || lead.wecom.corpId === corpId) &&
        (!lead.wecom?.memberId || lead.wecom.memberId === userId))
        .map(lead => ({ id: lead.id, name: lead.name, steps: {} })), claims: [], reason: '等待采集助手回传' };
  }
  function rebind(batch, device, source, by) {
    audit.set(randomUUID(), { action: 'rebind', at: now(), by, snapshot: batch });
    batch.device = device;
    batch.source = source;
    batch.boundAt = now();
    batch.claims = [];
    batch.claimUploads = [];
    rescan(batch, by);
  }
  function launch({ tenant, person, name, device, source, corpId, userId, leads, cutoffDate, by, force = false }) {
    return storage.transaction(() => {
      const prior = get(tenant, person, { corpId, userId });
      if (active(prior) && !force) {
        if (!sameAccount(prior, { corpId, userId })) throw conflict('员工企微账号已变化，请重新发起首次导入');
        if (cutoffDate !== undefined && cutoffDate !== prior.cutoffDate) throw conflict('当前批次截止日期已冻结');
        if (device !== prior.device) rebind(prior, device, source, by);
        else if (prior.state === 'collecting' && !prior.scanRequested) rescan(prior, by);
        return view(prior);
      }
      if (prior && !prior.legacy && !force) throw conflict('首次导入已结束，请确认重新发起');
      if (prior) audit.set(randomUUID(), { action: 'restart', at: now(), by, snapshot: prior });
      const batch = newBatch({ tenant, person, name, device, source, corpId, userId, leads, cutoffDate, requested: true });
      save(batch);
      audit.set(randomUUID(), { action: 'start', batch: batch.id, device, by, at: now() });
      return view(batch);
    });
  }
  function mayReplaceDevice(batch, auth) {
    if (auth.id === batch.device) return false;
    const previous = deviceRecord?.(batch.device);
    if (deviceRecord && (!previous || previous.revokedAt != null)) return true;
    return auth.row.pairedAt > Math.max(batch.boundAt || batch.startedAt || 0, previous?.pairedAt || 0);
  }
  // Called only after the collector verified this source and the current corporate account.
  function start(auth, source, leads) {
    return storage.transaction(() => {
      let batch = get(auth.row.tenant, auth.person.id, auth.row);
      if (!batch) {
        batch = newBatch({ tenant: auth.row.tenant, person: auth.person.id, name: auth.person.name,
          device: auth.id, source, corpId: auth.row.corpId, userId: auth.row.userId, leads });
        save(batch);
      }
      if (!active(batch)) return null;
      if (!batch.source && batch.device === auth.id) { batch.source = source; save(batch); }
      if (!owns(batch, auth, source)) {
        if (auth.id !== batch.device && !mayReplaceDevice(batch, auth)) throw conflict('请使用当前已核验的配对电脑');
        rebind(batch, auth.id, source, auth.person.id);
      }
      if (batch.state !== 'collecting') throw conflict('首次采集已确认，等待管理员验收');
      return token(batch);
    });
  }
  function reportSnapshot(batch) {
    return buildReport({ ...batch, cutoffDate: batch.cutoffDate ?? dateInTimezone(batch.cutoff, timezone()) });
  }
  function ready(batch) {
    batch.state = 'ready-for-review';
    batch.report = reportSnapshot(batch);
    batch.scanRequested = false;
    if (onReadyForReview) {
      const { tenant, person, id, generation } = batch;
      // Re-read after the outer transaction commits (collector receipts can be nested).
      queueMicrotask(async () => {
        try {
          const saved = get(tenant, person, batch);
          if (saved?.id === id && saved.generation === generation && saved.state === 'ready-for-review') await onReadyForReview(saved);
        } catch (error) { onNoticeError(error); }
      });
    }
  }
  // A persisted successful receipt can be replayed even after the verification lease expires.
  const receiptKey = (auth, final) => JSON.stringify([auth.row.tenant, auth.person.id, auth.id, final?.id, final?.generation, final?.receiptId]);
  const finalSignature = body => JSON.stringify([body.state, body.uploaded, body.pendingClaim, body.pendingRepair || 0,
    body.reviewRequired || false, body.evidenceCutoffAt, body.firstBackfill.cutoff]);
  function replay(auth, body) {
    const final = body.firstBackfill;
    const saved = final?.receiptId && receipts.get(receiptKey(auth, final));
    if (!saved) return null;
    const current = get(auth.row.tenant, auth.person.id, auth.row);
    if (!current || current.id !== final.id || current.generation !== final.generation || current.device !== auth.id) {
      throw conflict('首次整理批次已更新，请重新扫描');
    }
    if (saved.signature !== finalSignature(body)) throw conflict('最终回执内容已变化，请重新核对');
    return active(current) ? { ...saved.receipt, dailyReady: false } : saved.receipt;
  }
  function report(auth, body) {
    const batch = get(auth.row.tenant, auth.person.id, auth.row);
    if (!batch && body.state === 'ok') throw conflict('请先核对首次整理的归档来源');
    if (batch && !sameAccount(batch, auth.row)) throw conflict('企微账号已变化，请重新核验');
    if (!active(batch)) {
      if (body.firstBackfill) throw conflict('首次整理批次已结束，请按日常策略继续');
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
        batch.reason = batch.collectionIssue = collectorStatuses[body.state][1];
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
    delete batch.collectionIssue;
    batch.reason = '';
    if (batch.claims.length || body.pendingClaim) batch.reason = '请认领待核对的会话';
    else if (body.reviewRequired) batch.reason = '会话身份存在冲突，请核对';
    else if (batch.claimUploads.length) batch.reason = '等待已认领会话补传';
    else if (body.pendingRepair || body.state !== 'ok') batch.reason = '部分消息待补传';
    else if (!coversCutoff) batch.reason = '采集回执尚未覆盖归档截点';
    batch.scanRequested = false;
    batch.lastScanAt = now();
    if (!batch.reason) {
      if (batch.rows.length) batch.state = 'organising';
      else ready(batch);
    }
    const receipt = { firstBackfill: token(batch), collectionConfirmed: batch.state !== 'collecting', dailyReady: finished(batch.state) };
    save(batch);
    receipts.set(receiptKey(auth, final), { signature: finalSignature(body), receipt: { ok: true, ...receipt } });
    return receipt;
  }
  function rescan(batch, by, retryHistory = false) {
    delete batch.report;
    delete batch.collectionIssue;
    delete batch.lastScanAt;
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
    const batch = forPerson(tenant, person).find(row => row.source === source);
    if (!active(batch)) {
      scheduleClaim(tenant, person, source, conversation, needsUpload);
      return;
    }
    if (needsUpload) batch.claimUploads = [...new Set([...(batch.claimUploads || []), conversation])];
    else batch.claimUploads = (batch.claimUploads || []).filter(id => id !== conversation);
    rescan(batch, person);
  }
  function policy(auth) {
    const batch = get(auth.row.tenant, auth.person.id, auth.row);
    if (!batch || !sameAccount(batch, auth.row)) return { firstState: 'new' };
    if (active(batch) && mayReplaceDevice(batch, auth)) return { firstState: 'collecting', firstCutoff: batch.cutoff, syncNow: true };
    const blocked = active(batch) && batch.device !== auth.id;
    const source = auth.row.verifiedSource;
    const claims = !active(batch) && claimWork.get(claimKey(batch.tenant, batch.person, source));
    return { firstState: blocked ? 'other-device' : batch.state, firstId: batch.id, firstGeneration: batch.generation,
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
    const exceptions = rows.filter(row => rowReasons(row).length);
    return { id: batch.id, generation: batch.generation, device: batch.device, canAccept: active(batch) && hasExceptions(batch), dailyReady: finished(batch.state),
      ...(details && batch.report && { report: batch.report }), approvedAt: batch.approvedAt, approvedBy: batch.approvedBy, legacy: batch.legacy === true, person: batch.person, name: batch.name, state: batch.state, reason: batch.reason, total: rows.length,
      collected: rows.filter(row => ['collected', 'silent'].includes(row.classification)).length, pending: batch.claims.length,
      graded: rows.filter(row => row.steps.grade?.status === 'done').length,
      published: rows.filter(row => row.steps.followup?.status === 'done').length,
      ...(details && { exceptions, claims: batch.claims, rows }), switchedAt: batch.switchedAt,
      ...(!batch.legacy && { cutoffDate: batch.cutoffDate ?? dateInTimezone(batch.cutoff, timezone()) }) };
  }
  function manage(tenant, person, batchId, action, by, generation) {
    return storage.transaction(() => {
      const batch = forPerson(tenant, person).find(row => row.id === batchId);
      if (!batch || generation !== undefined && generation !== batch.generation || !active(batch)) throw conflict('当前批次已变化，请刷新');
      if (['approve', 'accept'].includes(action) && !canOrganise(batch)) throw conflict('员工身份已变化，请重新核对');
      if (action === 'rescan') rescan(batch, by, true);
      else if (action === 'approve' || action === 'accept') {
        if (action === 'approve' && batch.state !== 'ready-for-review') throw conflict('请等待首次导入完成后验收');
        if (action === 'accept' && !hasExceptions(batch)) throw conflict('当前没有可接受的例外，请等待整理完成后验收');
        audit.set(randomUUID(), { action, by, at: now(), snapshot: batch });
        for (const conversation of batch.claimUploads || []) scheduleClaim(batch.tenant, batch.person, batch.source, conversation, true);
        batch.scanRequested = false;
        batch.report ||= reportSnapshot(batch);
        batch.state = action === 'approve' ? 'done' : 'accepted-with-exceptions';
        batch.approvedBy = by;
        batch.approvedAt = batch.switchedAt = now();
        save(batch);
      } else throw new RequestError(400, '请选择有效操作');
      return view(batch);
    });
  }
  async function processNext(stopped) {
    const work = batches.entries().map(([, batch]) => batch).filter(batch => batch.state === 'organising' && canOrganise(batch))
      .sort((a, b) => (a.workAt || 0) - (b.workAt || 0));
    for (const batch of work) {
      const row = batch.rows.filter(row => !row.complete && !(row.retryAt > now()))
        .sort((a, b) => (a.workAt || 0) - (b.workAt || 0))[0];
      if (!row) continue;
      const stage = stages.find(name => !['done', 'skipped'].includes(row.steps[name]?.status));
      const current = () => {
        const saved = get(batch.tenant, batch.person, batch);
        return !stopped() && saved?.state === 'organising' && saved.id === batch.id && saved.generation === batch.generation && canOrganise(saved);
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
        const latest = getLead(row.id);
        if (!latest || latest.wecom?.removed || latest.owner?.id !== batch.person) {
          row.classification = latest && latest.owner?.id !== batch.person ? 'transferred' : 'denied';
          result = { status: row.classification === 'transferred' ? 'skipped' : 'blocked', reason: classified[row.classification] };
        }
        if (stage === 'portrait' && result.status !== 'waiting-model') row.retryHistory = false;
        row.steps[stage] = { ...result, at: now() };
        row.workAt = batch.workAt = now();
        row.retryAt = ['done', 'skipped'].includes(result.status) ? 0 : now() + (result.retryMs || 60000);
        row.complete = stages.every(name => ['done', 'skipped'].includes(row.steps[name]?.status));
        if (batch.rows.every(row => row.complete)) ready(batch);
        save(batch);
      });
      return true;
    }
    return false;
  }
  let running = false;
  async function tick(stopped = () => false, limit = 1) {
    if (running || stopped() || storage.readOnly) return;
    running = true;
    try {
      for (let count = 0; count < limit && !stopped(); count++) {
        if (!await processNext(stopped)) break;
      }
    } finally { running = false; }
  }
  function migrate(devices, nameFor = () => null) {
    if (storage.readOnly) return;
    storage.transaction(() => {
      for (const [id, row] of devices) {
        if (!(row.firstSuccessAt || row.lastSuccessAt) || row.revokedAt || row.reviewRequired || row.pendingClaim || row.pendingRepair ||
            !row.verifiedSource || get(row.tenant, row.personId, row)) continue;
        save({ id: randomUUID(), tenant: row.tenant, person: row.personId, device: id, source: row.verifiedSource,
          state: 'done', corpId: row.corpId, userId: row.userId, legacy: true, reason: '沿用升级前已完成的首次同步', name: nameFor(row.personId) || row.personId, rows: [], claims: [], generation: 0,
          startedAt: row.firstSuccessAt || row.lastSuccessAt, cutoff: row.evidenceCutoffAt, switchedAt: row.firstSuccessAt || row.lastSuccessAt });
      }
    });
  }
  function dailyAllowed(tenant, person, date, dateFor, unmanaged, hasPairedDevice = () => false) {
    const known = forPerson(tenant, person);
    if (!known.length) return unmanaged || !hasPairedDevice();
    const current = known.filter(canOrganise);
    return current.length > 0 && current.every(batch => finished(batch.state) &&
      (batch.cutoffDate ? date > batch.cutoffDate : date >= dateFor(batch.switchedAt)));
  }
  function timeoutAllowed(tenant, person, since, unmanaged) {
    const known = forPerson(tenant, person);
    if (!known.length) return unmanaged;
    const current = known.filter(canOrganise);
    return current.length > 0 && current.every(batch => finished(batch.state) &&
      (batch.cutoffDate ? since > batch.cutoff : since >= batch.startedAt));
  }
  return { get, forPerson, launch, start, report, replay, dailyAllowed, timeoutAllowed, claimChanged, policy, view, manage, tick, migrate, active,
    deferredIds: () => batches.entries().flatMap(([, batch]) => active(batch) ? batch.rows.map(row => row.id) : []),
    list: tenant => batches.entries().map(([, batch]) => batch).filter(batch => batch.tenant === tenant).map(batch => view(batch)) };
}
