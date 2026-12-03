import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { archiveSource, collectedBatches, digest } from './archive-onboarding.mjs';
import { collectionIssues, collectionWindow, defaultCollectionHours, validCollectionHours } from './collection-hours.mjs';
import { conversationFields, messageBatches, readOnboardingState } from './batches.mjs';
import { collectorProtocolVersion, maxAccountSample } from './protocol.mjs';

const minute = 60000;
const recoveryWindow = 7 * 24 * 60 * minute;
const quietWindow = 60 * minute;
const defaults = { enabled: true, intervalMinutes: 10, workHours: defaultCollectionHours };

export function readCollectionConfig(file) {
  if (!existsSync(file)) return { ...defaults };
  const settings = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (!settings || typeof settings !== 'object' || Array.isArray(settings) ||
      (settings.enabled !== undefined && typeof settings.enabled !== 'boolean') ||
      (settings.workHours !== undefined && !validCollectionHours(settings.workHours)) ||
      (settings.intervalMinutes !== undefined && (!Number.isInteger(settings.intervalMinutes) ||
        settings.intervalMinutes < 1 || settings.intervalMinutes > 1440))) {
    throw new Error('collection.config.json 的自动采集配置有误');
  }
  return { ...defaults, ...settings };
}

export function createCollectionLock() {
  let active;
  return {
    get active() { return active; },
    async run(mode, action) {
      if (active) throw Object.assign(new Error(active === 'automatic' ? '自动采集中' : '本机正在采集或同步'),
        { status: 409 });
      active = mode;
      try { return await action(); } finally { active = undefined; }
    },
  };
}

function archiveIdentity(filename) {
  if (!existsSync(filename)) return '';
  const stat = statSync(filename, { bigint: true });
  return [stat.dev, stat.ino, stat.birthtimeNs].join(':');
}

function selectChanges(rows, loadMessage, hashId, checkpoint, recover, cutoff) {
  const versions = Object.create(null);
  const repair = [];
  const previouslyRejected = new Set(checkpoint?.repair);
  const rowsToSend = [];
  const anchor = checkpoint?.cursor && rows.find(row => row.id === checkpoint.cursor.stable_message_id);
  const fallback = recover || !checkpoint?.versions || !anchor && Boolean(checkpoint.cursor);
  let cursor = fallback ? null : checkpoint.cursor;
  for (const { id: stableId, at, version } of rows) {
    const id = hashId(stableId || version);
    const time = Date.parse(at);
    if (time < cutoff) continue;
    if (!stableId || !Number.isFinite(time)) { repair.push(id); continue; }
    if (!fallback && !previouslyRejected.has(id) && checkpoint.versions[id] === version) {
      versions[id] = version;
      continue;
    }
    const message = loadMessage(stableId);
    if (!message) { repair.push(id); continue; }
    versions[id] = version;
    rowsToSend.push(message);
    if (!cursor || stableId === cursor.stable_message_id || time > Date.parse(cursor.sent_at) ||
      (time === Date.parse(cursor.sent_at) && stableId > cursor.stable_message_id)) {
      cursor = { sent_at: at, stable_message_id: stableId };
    }
  }
  return { messages: rowsToSend, cursor, versions, repair, times: rows };
}

function readDelta(filename, source, installation, externalIds, checkpoint, reset, cutoff, only, through = Infinity) {
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    db.exec('BEGIN');
    return archiveSource(db, source, installation, externalIds, (key, rows, loadMessage, hashId) =>
      selectChanges(through === Infinity ? rows : rows.filter(row => !(Date.parse(row.at) > through)), loadMessage, hashId, checkpoint.chats[key], reset, cutoff), only);
  } finally { db.close(); }
}

const skipped = reason => ({ outcome: 'skipped', reason });
const failed = reason => ({ outcome: 'failed', reason });
const hasUploadAttempt = chat => Boolean(chat.attempt?.batches);
const batchesAfter = (completed, baseline) => {
  const before = new Map(baseline.map(row => [row.id, row.at]));
  return completed.filter(row => before.get(row.id) !== row.at);
};
const completedChat = (admission, startAt, attempt) => ({
  admission, startAt, historyThrough: attempt.historyThrough, cursor: attempt.cursor, watermark: attempt.watermark, versions: attempt.versions, repair: [...new Set(attempt.repair)],
});

export function createAutomaticCollection({ archiveHome, stateFile, config = defaults, lock, sessionFor, checkOffice,
  checkClient, checkCollector, discoverAccounts, collect, desktop, now = Date.now, log = console.info }) {
  const archiveFile = join(archiveHome, 'serverData', 'archive.db');
  const onboardingFile = join(archiveHome, 'onboarding-state.json');
  let ticking = false;
  let finalPending;

  function readState() {
    try {
      if (existsSync(stateFile)) {
        const state = JSON.parse(readFileSync(stateFile, 'utf8'));
        if (state?.logged && state?.sources) return state;
      }
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
    return { logged: {}, sources: {} };
  }

  function save(state) {
    const temp = stateFile + '.tmp';
    writeFileSync(temp, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 });
    renameSync(temp, stateFile);
    finalPending = Boolean(state.pendingFinal);
  }

  function logOnce(state, reason) {
    const last = state.logged[reason];
    if (last !== undefined && now() - last < quietWindow) return;
    state.logged[reason] = now();
    save(state);
    log('[sales-inbox] 自动采集：' + collectionIssues[reason]);
  }

  async function replayFinal(session, state) {
    // Replay a final after transport loss before touching the archive again.
    if (desktop && state.pendingFinal) {
      try {
        const saved = state.pendingFinal;
        const receipt = await session.report({ ...saved.report, manualRunId: saved.report.manualRunId ?? null });
        if (!receipt?.ok) throw new Error('等待工作台回执');
        state.sources[saved.scope].historyComplete = receipt.collectionConfirmed === true;
        delete state.pendingFinal;
        save(state);
        return { ...saved.report, replayed: true, dailyReady: receipt.dailyReady };
      } catch (error) {
        if (!['VERIFICATION_EXPIRED', 'SOURCE_UNCONFIRMED', 'BACKFILL_CHANGED'].includes(error.code)) {
          return { ...failed('upload-failed'), replayed: true };
        }
        delete state.pendingFinal;
        save(state);
      }
    }
  }

  async function collectRound(session, state, counts) {
    if (!session?.isCurrent()) return skipped('team-session');
    if (!await checkOffice()) return skipped('office-offline');
    let account;
    let activeSource;
    let onboarding;
    let user;
    let choice;
    if (!desktop) {
      try {
        account = await session.account();
        activeSource = (await session.onboard()).source?.source;
      } catch (error) {
        if (error.code === 'COLLECTOR_UPGRADE_REQUIRED') return skipped('upgrade-required');
        if (error.code === 'CIRCUIT_OPEN') return skipped('circuit-open');
        return skipped([401, 403, 428].includes(error.status) ? 'team-session' : 'office-offline');
      }
      onboarding = readOnboardingState(onboardingFile);
      if (!activeSource || !onboarding?.installation) return skipped('source-unconfirmed');
      user = onboarding.users[account.person.id];
      if (user?.job?.incomplete || Object.values(onboarding.users).some(row => row.collectorPending && !row.collectorPending.cancelled)) {
        return skipped('manual-busy');
      }
    }
    if (desktop) {
      onboarding = { installation: desktop.installation };
      account = { person: { id: desktop.installation } };
    }
    const replayed = await replayFinal(session, state);
    if (replayed) return replayed;
    const employee = account.person.id;
    let completed;
    const sourceKey = id => digest([onboarding.installation, id]);
    // Recover older checkpoints by matching the archive batch's source to the scoped key.
    for (const [key, saved] of Object.entries(state.sources)) {
      // An administrator can accept exceptions while a historical upload is offline.
      // Leave the archive intact and retire only attempts from the closed historical range.
      if (counts.dailyFloor != null && saved.sourceId && digest([employee, sourceKey(saved.sourceId)]) === key) {
        if (saved.collection?.historical) delete saved.collection;
        for (const chat of Object.values(saved.chats)) {
          if (chat.attempt?.historyThrough < counts.dailyFloor) delete chat.attempt;
        }
      }
      const pending = Object.values(saved.chats).some(hasUploadAttempt);
      if (!saved.collection && !pending) continue;
      completed ??= collectedBatches(archiveHome);
      const changed = saved.collection ? batchesAfter(completed, saved.collection.before) : [];
      if (!changed.length && !pending) continue;
      const candidates = [saved.sourceId, ...changed.map(row => row.source), saved.batch?.source, ...completed.map(row => row.source)];
      const id = candidates.find(id => id && digest([employee, sourceKey(id)]) === key && (desktop || sourceKey(id) === activeSource));
      if (id && (pending || changed.some(row => row.source === id))) {
        choice = { id };
        break;
      }
    }
    // A claim only needs the already-produced archive. Check both its identity and
    // its source-scoped checkpoint before bypassing a new native collection.
    if (!choice && desktop && counts.replaySource) {
      const saved = state.sources[digest([employee, counts.replaySource])];
      if (saved?.sourceId && sourceKey(saved.sourceId) === counts.replaySource && saved.identity &&
          saved.identity === archiveIdentity(archiveFile)) {
        completed ??= collectedBatches(archiveHome);
        if (completed.some(row => row.source === saved.sourceId && row.id === saved.batch?.id && row.at === saved.batch.at)) {
          choice = { id: saved.sourceId, archiveOnly: true };
        }
      }
    }
    if (!choice) {
      const ready = await checkClient();
      if (!ready.running) return skipped('wecom-closed');
      // A running client can hide its workspace while resident in the tray.
      if (!ready.loggedIn && !(desktop && ready.loggedIn === null)) return skipped('wecom-login');
      const collector = await checkCollector();
      if (collector !== 'idle') return skipped(collector === 'busy' ? 'collector-busy' : 'collector-unavailable');
      const accounts = await discoverAccounts();
      choice = desktop ? accounts[0] : accounts.find(row => sourceKey(row.id) === activeSource);
    }
    if (!choice) return skipped(desktop ? 'account-identify' : 'source-unconfirmed');
    if (!session.isCurrent()) return skipped('team-session');
    if (desktop) activeSource = sourceKey(choice.id);
    completed ??= collectedBatches(archiveHome);
    const scope = digest([employee, activeSource]);
    const checkpoint = state.sources[scope] ??= { chats: {} };
    checkpoint.sourceId = choice.id;
    const sameBatch = (a, b) => a.id === b?.id && a.at === b.at;
    const previousAttempt = checkpoint.collection;
    const pendingUploads = Object.values(checkpoint.chats).some(hasUploadAttempt);
    let changed = previousAttempt ? batchesAfter(completed, previousAttempt.before) : [];
    if (!changed.length && counts.replaySource === activeSource && checkpoint.identity === archiveIdentity(archiveFile)) {
      changed = completed.filter(row => row.source === choice.id && sameBatch(row, checkpoint.batch));
    }
    if (!changed.length && !pendingUploads) {
      if (choice.archiveOnly) return skipped('source-unconfirmed');
      checkpoint.collection = { before: completed, historical: ['new', 'collecting'].includes(counts.firstState) };
      save(state);
      await collect(choice.directory);
      completed = collectedBatches(archiveHome);
      changed = batchesAfter(completed, checkpoint.collection.before);
    }
    if ((!changed.length && !pendingUploads) || changed.some(row => row.source !== choice.id)) {
      delete checkpoint.collection;
      save(state);
      return skipped('source-unconfirmed');
    }
    const batch = changed.sort((a, b) => Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id)).at(-1) ||
      previousAttempt?.batch || checkpoint.batch || completed.filter(row => row.source === choice.id).sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).at(-1);
    if (checkpoint.collection && batch) checkpoint.collection.batch = batch;
    const identity = archiveIdentity(archiveFile);
    const recovery = Boolean(checkpoint.identity && (checkpoint.identity !== identity ||
      !completed.some(row => row.source === choice.id && sameBatch(row, checkpoint.batch))));
    const externalIds = new Set((account.leads || []).map(lead => lead.wecom?.externalId).filter(Boolean));
    // Installed assistants backfill the full readable history once.
    const cutoff = desktop ? counts.dailyFloor ?? -Infinity : now() - recoveryWindow;
    const candidateCutoff = Date.parse(batch?.at);
    let through = counts.firstCutoff || (counts.firstState === 'new' && candidateCutoff) || Infinity;
    const historicalScan = ['new', 'collecting'].includes(counts.firstState);
    const reset = recovery || Boolean(desktop && (historicalScan || !checkpoint.historyComplete) && counts.replaySource !== activeSource);
    const fromArchive = () => readDelta(archiveFile, choice.id, onboarding.installation, externalIds, checkpoint, reset, cutoff, undefined, through);
    let source = identity ? fromArchive() : checkpoint.sourceProof;
    if (!source) return failed('upload-failed');
    if (desktop && identity) {
      const { conversations, ...proof } = source;
      const samples = new Map();
      for (const { name, participantId } of conversations) {
        if (name && participantId) samples.set(name, { name, participantId });
        if (samples.size === maxAccountSample) break;
      }
      checkpoint.sourceProof = { ...proof, conversations: [...samples.values()] };
    }
    let verifiedRound = false;
    async function confirmSource() {
      if (desktop) {
        const proof = await desktop.verify(session, source, candidateCutoff);
        if (proof.state !== 'ok') {
          if (['account-identify', 'wrong-account'].includes(proof.state)) {
            // A subsequent read can pick up the first outgoing message or an account switch.
            delete checkpoint.collection;
            save(state);
          }
          throw Object.assign(new Error(proof.state), { collectionReason: proof.state });
        }
        if (verifiedRound && (counts.firstBackfill?.id !== proof.firstBackfill?.id ||
            counts.firstBackfill?.generation !== proof.firstBackfill?.generation)) throw Object.assign(new Error('批次已更新'), { code: 'BACKFILL_CHANGED' });
        verifiedRound = true;
        counts.firstBackfill = proof.firstBackfill;
        for (const external of proof.externalIds || []) externalIds.add(external);
      }
      await session.onboard({ action: 'confirm', collectorProtocolVersion, source: activeSource, label: source.label });
    }
    async function submit(payload) {
      try { return await session.onboard(payload); }
      catch (error) {
        if (!desktop || !['VERIFICATION_EXPIRED', 'SOURCE_UNCONFIRMED'].includes(error.code)) throw error;
        await confirmSource();
        return session.onboard(payload);
      }
    }
    if (desktop) {
      await confirmSource();
      counts.renew = confirmSource;
      if (identity && counts.firstBackfill && through !== counts.firstBackfill.cutoff) {
        through = counts.firstBackfill.cutoff;
        source = fromArchive();
      }
    }

    const accepted = new Set(user?.accepted?.[activeSource] || []);
    let uploadFailed = false;
    let needsReview = false;
    const handled = new Set();
    const conversations = new Map((identity ? source.conversations : []).map(chat => [chat.conversation, chat]));
    for (const [key, saved] of Object.entries(checkpoint.chats)) {
      if (conversations.has(key) || !hasUploadAttempt(saved)) continue;
      const attempt = saved.attempt;
      const payload = attempt.batches[attempt.next];
      if (payload) conversations.set(key, { ...payload, storedOnly: true });
      else if (attempt.next >= attempt.batches.length) checkpoint.chats[key] = completedChat(saved.admission, saved.startAt, attempt);
    }
    for (const chat of conversations.values()) {
      if (!session.isCurrent()) return skipped(desktop ? 'device-revoked' : 'team-session');
      const { conversation } = chat;
      if (counts.firstBackfill && !chat.firstAt && Date.parse(chat.addedAt) > through) continue;
      if (counts.dailyFloor != null && Date.parse(chat.lastAt) < counts.dailyFloor && !hasUploadAttempt(checkpoint.chats[conversation] || {})) continue;
      handled.add(conversation);
      const old = checkpoint.chats[conversation] || {};
      const fields = conversationFields(source, chat);
      if (Date.parse(fields.addedAt) > through) delete fields.addedAt;
      const kind = chat.kind === 'external' || externalIds.has(chat.participantId) ? 'external' :
        accepted.has(conversation) ? 'confirmed-external' : 'unclassified';
      if (externalIds.has(chat.participantId)) fields.externalId = chat.participantId;
      try {
        const admission = await submit({ action: 'identify', ...fields });
        if (!admission.eligible || !admission.admission) {
          if (admission.claimId) counts.pending.add(admission.claimId);
          if (admission.code === 'CONVERSATION_IGNORED') {
            checkpoint.chats[conversation] = { cursor: old.cursor, watermark: old.watermark, status: 'ignored' };
          } else {
            checkpoint.chats[conversation] = { cursor: old.cursor, watermark: old.watermark, status: 'review-required' };
            needsReview = true;
          }
          save(state);
          continue;
        }
        const sameAdmission = old.admission === admission.admission;
        const retry = sameAdmission && old.attempt?.batches && old.attempt.historyThrough === counts.firstBackfill?.cutoff &&
          (!counts.firstBackfill || old.attempt.firstBatch === counts.firstBackfill.id) ? old.attempt : null;
        const floor = Math.max(cutoff, admission.startAt || 0);
        const needsReplay = !retry && (!sameAdmission || old.needsReplay);
        if (!retry && chat.storedOnly) {
          checkpoint.chats[conversation] = { cursor: old.cursor, watermark: old.watermark, needsReplay: true };
          save(state);
          uploadFailed = true;
          continue;
        }
        const selected = needsReplay ? readDelta(archiveFile, choice.id, onboarding.installation, externalIds,
          checkpoint, true, floor, conversation, through).conversations[0] || chat : chat;
        const messages = (selected.messages || []).filter(message => Date.parse(message.at) >= floor);
        const confirmed = selected.cursor && Date.parse(selected.cursor.sent_at) >= floor ? selected.cursor : null;
        const pending = new Set([...(needsReplay ? [] : (old.repair || []).filter(id => Object.hasOwn(selected.versions, id))),
          ...(selected.repair || [])]);
        for (const message of messages) pending.delete(message.id);
        const prefix = { action: 'batch', ...fields, kind, admission: admission.admission };
        const batchId = randomUUID();
        const attempt = retry || {
          batches: messageBatches(prefix, messages, ordinal => digest([batchId, ordinal])), historyThrough: counts.firstBackfill?.cutoff, firstBatch: counts.firstBackfill?.id,
          next: 0, cursor: confirmed, versions: selected.versions, repair: [...pending], watermark: sameAdmission ? old.watermark : null,
        };
        if (retry && selected.versions && Object.keys(selected.versions).some(id => selected.versions[id] !== attempt.versions[id])) {
          // Keep the replay byte-for-byte. A later round sends changes made since it was prepared.
          uploadFailed = true;
        }
        checkpoint.chats[conversation] = { ...old, admission: admission.admission, startAt: admission.startAt, attempt };
        save(state);
        for (; attempt.next < attempt.batches.length;) {
          if (!session.isCurrent()) return skipped(desktop ? 'device-revoked' : 'team-session');
          const payload = attempt.batches[attempt.next];
          const receipt = await submit({ ...payload, collectorProtocolVersion, admission: admission.admission });
          if (counts.firstBackfill) {
            const acknowledged = receipt.newMessages + receipt.existingMessages + receipt.revisedMessages;
            if (receipt.firstBackfill !== counts.firstBackfill.id || !Number.isSafeInteger(acknowledged) ||
                acknowledged + receipt.beforeOwnership + receipt.rejectedMessages.length !== payload.messages.length) {
              throw new Error('消息批次尚未完整确认');
            }
          }
          for (const { index } of receipt.rejectedMessages || []) {
            const id = payload.messages[index].id;
            attempt.repair.push(id);
            delete attempt.versions[id];
          }
          const rejected = new Set((receipt.rejectedMessages || []).map(row => row.index));
          for (const [index, message] of payload.messages.entries()) {
            if (rejected.has(index) || Date.parse(message.at) < floor) continue;
            if (!attempt.watermark || Date.parse(message.at) >= Date.parse(attempt.watermark.at)) {
              attempt.watermark = { at: message.at, id: message.id };
            }
          }
          counts.uploaded += payload.messages.length - (receipt.rejectedMessages?.length || 0) - (receipt.beforeOwnership || 0);
          attempt.batches[attempt.next] = null;
          attempt.next++;
          save(state);
        }
        checkpoint.chats[conversation] = completedChat(admission.admission, admission.startAt, attempt);
        save(state);
      } catch (error) {
        switch (error.code) {
          case 'DEVICE_REVOKED': return skipped('device-revoked');
          case 'COLLECTOR_UPGRADE_REQUIRED': return skipped('upgrade-required');
          case 'ACCOUNT_MISMATCH': return skipped('wrong-account');
          case 'OWNERSHIP_CHANGED':
          case 'CONVERSATION_IGNORED':
            checkpoint.chats[conversation] = { cursor: old.cursor,
              watermark: checkpoint.chats[conversation]?.attempt?.watermark || old.watermark,
              status: error.code === 'OWNERSHIP_CHANGED' ? 'terminated' : 'ignored' };
            break;
          case 'BATCH_CHANGED':
          case 'ADMISSION_CHANGED':
          case 'ADMISSION_REQUIRED':
            checkpoint.chats[conversation] = { cursor: old.cursor, watermark: old.watermark, needsReplay: true, status: 'recalibrating' };
            uploadFailed = true;
            break;
          case 'BINDING_CONFLICT':
          case 'SOURCE_CONFLICT':
            needsReview = true;
            checkpoint.chats[conversation] = { ...checkpoint.chats[conversation], status: 'review-required' };
            break;
          default:
            if (error.collectionReason) return skipped(error.collectionReason);
            if (!desktop && [401, 403, 428].includes(error.status)) return skipped('team-session');
            uploadFailed = true;
        }
        save(state);
      }
    }
    for (const [key, chat] of Object.entries(checkpoint.chats)) {
      if (!handled.has(key) && chat.attempt?.batches) uploadFailed = true;
      if (!(chat.historyThrough < counts.dailyFloor && !handled.has(key))) {
        counts.repair += chat.repair?.length || chat.attempt?.repair?.length || 0;
      }
    }
    if (uploadFailed || desktop && counts.firstBackfill && !identity && !counts.repair) return failed('upload-failed');
    checkpoint.identity = identity;
    checkpoint.batch = batch;
    if (!needsReview && !counts.repair && Number.isFinite(candidateCutoff) && candidateCutoff <= now()) {
      checkpoint.evidenceCutoffAt = Math.max(checkpoint.evidenceCutoffAt || 0, Math.min(through, candidateCutoff));
    }
    delete checkpoint.collection;
    counts.scope = scope;
    save(state);
    if (desktop && counts.repair) return { ...failed('pending-repair'), needsReview };
    return { outcome: 'success', reason: '', ...(needsReview && { needsReview: true }),
      ...(!needsReview && !counts.repair && Number.isFinite(candidateCutoff) && candidateCutoff <= now() &&
        { evidenceCutoffAt: Math.min(through, candidateCutoff) }) };
  }

  async function tick(mode = 'automatic', policy = {}) {
    if (ticking || !config.enabled || (!desktop && !collectionWindow(now(), config.workHours).working)) return;
    ticking = true;
    try {
      const state = readState();
      const session = sessionFor();
      const counts = { dailyFloor: mode === 'automatic' && !policy.replaySource && Number.isSafeInteger(policy.dailyAfter) ? policy.dailyAfter + 1 : undefined,
        replaySource: policy.replaySource, firstState: policy.firstState, firstCutoff: policy.firstCutoff, uploaded: 0, pending: new Set(), repair: 0 };
      let result;
      try {
        result = lock.active ? skipped('manual-busy') : await lock.run(mode, () => collectRound(session, state, counts));
      } catch (error) {
        const reason = error.collectionReason || {
          DEVICE_REVOKED: 'device-revoked', COLLECTOR_UPGRADE_REQUIRED: 'upgrade-required', ACCOUNT_MISMATCH: 'wrong-account',
          SOURCE_CONFLICT: 'source-unconfirmed', COLLECTION_TIMEOUT: 'collector-busy', COLLECTOR_BUSY: 'collector-busy',
        }[error.code];
        if (reason === 'archive-start-failed') {
          result = { ...failed(reason), detail: String(error.detail || error.message || '').slice(0, 240) };
        } else result = reason ? skipped(reason) : failed('collect-failed');
      }
      if (Object.hasOwn(collectionIssues, result.reason)) logOnce(state, result.reason);
      const report = { ...result, uploaded: counts.uploaded, pendingClaim: counts.pending.size, pendingRepair: counts.repair, workHours: config.workHours };
      if (result.replayed) return result;
      if (counts.firstBackfill && counts.scope) {
        if (desktop) report.manualRunId = policy.manualRunId ?? null;
        report.firstBackfill = { ...counts.firstBackfill, receiptId: randomUUID() };
        state.pendingFinal = { report, scope: counts.scope };
        save(state);
      }
      if (desktop && !session?.isCurrent()) return skipped('device-revoked');
      if (session?.isCurrent()) {
        try {
          let receipt;
          try { receipt = await session.report(report); }
          catch (error) {
            if (!counts.renew || !['VERIFICATION_EXPIRED', 'SOURCE_UNCONFIRMED'].includes(error.code)) throw error;
            await counts.renew();
            receipt = await session.report(report);
          }
          if (desktop && (report.firstBackfill || result.outcome === 'success')) {
            if (!receipt?.ok) throw new Error('等待工作台回执');
            const confirmed = report.firstBackfill ? receipt.collectionConfirmed === true : !result.needsReview && !counts.repair;
            if (counts.scope) state.sources[counts.scope].historyComplete = confirmed;
            report.dailyReady = receipt.dailyReady ?? confirmed;
            delete state.pendingFinal;
            save(state);
          }
        } catch {
          logOnce(state, 'report-failed');
          if (desktop) return { ...report, ...failed('upload-failed') };
        }
      }
      return report;
    } finally { ticking = false; }
  }

  function replay() {
    if (finalPending === false) return;
    const state = readState();
    finalPending = Boolean(state.pendingFinal);
    return replayFinal(sessionFor(), state);
  }
  return { tick, replay };
}
