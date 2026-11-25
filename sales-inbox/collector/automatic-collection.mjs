import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { archiveSource, collectedBatches, digest } from './archive-onboarding.mjs';
import { collectionIssues, collectionWindow, defaultCollectionHours, validCollectionHours } from './collection-hours.mjs';
import { conversationFields, messageBatches, readOnboardingState } from './batches.mjs';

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
  const retry = new Set(checkpoint?.attempt?.messages);
  const anchor = checkpoint?.cursor && rows.find(row => row.id === checkpoint.cursor.stable_message_id);
  const fallback = recover || !checkpoint?.versions || Array.isArray(checkpoint.versions) || typeof checkpoint.versions !== 'object' ||
    (checkpoint.cursor && (!anchor || !Number.isFinite(Date.parse(checkpoint.cursor.sent_at))));
  let cursor = fallback ? null : checkpoint.cursor;
  const changes = [];
  for (const { id: stableId, at, version } of rows) {
    if (!stableId || !Number.isFinite(Date.parse(at))) continue;
    const id = hashId(stableId);
    versions[id] = version;
    if (!retry.has(id) && (fallback ? Date.parse(at) < cutoff : checkpoint.versions[id] === version)) continue;
    const message = loadMessage(stableId);
    if (!message) continue;
    changes.push(message);
    const time = Date.parse(at);
    if (!cursor || stableId === cursor.stable_message_id || time > Date.parse(cursor.sent_at) ||
      (time === Date.parse(cursor.sent_at) && stableId > cursor.stable_message_id)) {
      cursor = { sent_at: at, stable_message_id: stableId };
    }
  }
  return { messages: changes, cursor, versions, times: rows };
}

function readDelta(filename, source, installation, externalIds, checkpoint, reset, cutoff) {
  const db = new DatabaseSync(filename, { readOnly: true });
  try {
    db.exec('BEGIN');
    return archiveSource(db, source, installation, externalIds, (key, rows, loadMessage, hashId) =>
      selectChanges(rows, loadMessage, hashId, checkpoint.chats[key], reset, cutoff));
  } finally { db.close(); }
}

const skipped = reason => ({ outcome: 'skipped', reason });
const failed = reason => ({ outcome: 'failed', reason });

export function createAutomaticCollection({ archiveHome, stateFile, config = defaults, lock, sessionFor, checkOffice,
  checkClient, checkCollector, discoverAccounts, collect, desktop, now = Date.now, log = console.info }) {
  const archiveFile = join(archiveHome, 'serverData', 'archive.db');
  const onboardingFile = join(archiveHome, 'onboarding-state.json');
  let ticking = false;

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
  }

  function logOnce(state, reason) {
    const last = state.logged[reason];
    if (last !== undefined && now() - last < quietWindow) return;
    state.logged[reason] = now();
    save(state);
    log('[sales-inbox] 自动采集：' + collectionIssues[reason]);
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
        return skipped([401, 403, 428].includes(error.status) ? 'team-session' : 'office-offline');
      }
      onboarding = readOnboardingState(onboardingFile);
      if (!activeSource || !onboarding?.installation) return skipped('source-unconfirmed');
      user = onboarding.users[account.person.id];
      if (user?.job?.incomplete || Object.values(onboarding.users).some(row => row.collectorPending && !row.collectorPending.cancelled)) {
        return skipped('manual-busy');
      }
    }
    const ready = await checkClient();
    if (!ready.running) return skipped('wecom-closed');
    // A running desktop client can hide its workspace while resident in the tray.
    // The collector still has to discover a local source and verify it before upload.
    if (!ready.loggedIn && !(desktop && ready.loggedIn === null)) return skipped('wecom-login');
    const collector = await checkCollector();
    if (collector !== 'idle') return skipped(collector === 'busy' ? 'collector-busy' : 'collector-unavailable');
    const accounts = await discoverAccounts();
    choice = desktop ? accounts[0] : accounts.find(row => digest([onboarding.installation, row.id]) === activeSource);
    if (desktop && choice) {
      onboarding = { installation: desktop.installation };
      activeSource = digest([onboarding.installation, choice.id]);
      account = { person: { id: desktop.installation } };
    }
    if (!choice) return skipped(desktop ? 'account-identify' : 'source-unconfirmed');
    if (!session.isCurrent()) return skipped('team-session');
    const previous = collectedBatches(archiveHome);
    await collect(choice.directory);
    const completed = collectedBatches(archiveHome);
    const before = new Map(previous.map(row => [row.id, row.at]));
    const changed = completed.filter(row => before.get(row.id) !== row.at);
    if (!changed.length || changed.some(row => row.source !== choice.id)) return skipped('source-unconfirmed');

    const employee = account.person.id;
    const scope = digest([employee, activeSource]);
    const checkpoint = state.sources[scope] ??= { chats: {} };
    const identity = archiveIdentity(archiveFile);
    const recovery = Boolean(checkpoint.identity && (checkpoint.identity !== identity ||
      !completed.some(row => row.source === choice.id && row.id === checkpoint.batch?.id && row.at === checkpoint.batch.at)));
    const externalIds = new Set((account.leads || []).map(lead => lead.wecom?.externalId).filter(Boolean));
    // Installed assistants backfill the full readable history once. Older checkpoints
    // included hashes for messages skipped by the seven-day cutoff.
    const repairHistory = Boolean(desktop && !checkpoint.historyComplete);
    const cutoff = desktop ? -Infinity : now() - recoveryWindow;
    const source = readDelta(archiveFile, choice.id, onboarding.installation, externalIds, checkpoint, recovery || repairHistory, cutoff);
    if (desktop) {
      const proof = await desktop.verify(session, source);
      if (proof.state !== 'ok') return skipped(proof.state);
      for (const external of proof.externalIds) externalIds.add(external);
      await session.onboard({ action: 'confirm', source: activeSource, label: source.label });
    }
    const accepted = new Set(user?.accepted?.[activeSource] || []);
    let uploadFailed = false;
    for (const chat of source.conversations) {
      if (!session.isCurrent()) return skipped('team-session');
      const { conversation, cursor, versions, messages } = chat;
      const fields = conversationFields(source, chat);
      const clues = desktop ? digest(fields) : undefined;
      const previousClues = checkpoint.chats[conversation]?.clues;
      const kind = chat.kind === 'external' || externalIds.has(chat.participantId) ? 'external' : accepted.has(conversation) ? 'confirmed-external' : 'unclassified';
      if (desktop && externalIds.has(chat.participantId)) fields.externalId = chat.participantId;
      try {
        if (!messages.length) {
          if (desktop && previousClues !== clues && (chat.participantId || chat.addedAt)) {
            const receipt = await session.onboard({ ...fields, action: 'observe' });
            if (receipt.pendingClaim) counts.pending.add(receipt.claimId);
          }
          checkpoint.chats[conversation] = { cursor, versions, clues };
          continue;
        }
        // Numeric participant IDs carry no external flag. Ask using match clues before sending any chat body.
        if (kind === 'unclassified' && !(await session.onboard({ action: 'identify', ...fields })).eligible) {
          if (desktop && chat.participantId && previousClues !== clues) {
            const receipt = await session.onboard({ action: 'observe', ...fields });
            if (receipt.pendingClaim) counts.pending.add(receipt.claimId);
          }
          if (desktop) checkpoint.chats[conversation] = { clues };
          continue;
        }
        const prefix = { action: 'batch', ...fields, kind };
        const version = digest([prefix, messages]);
        const retry = checkpoint.chats[conversation]?.attempt;
        const attempt = retry?.version === version ? retry : { id: randomUUID(), version, messages: messages.map(row => row.id) };
        checkpoint.chats[conversation] = { ...checkpoint.chats[conversation], attempt };
        save(state);
        const batches = messageBatches(prefix, messages, ordinal => digest([attempt.id, ordinal]));
        let reviewRequired = false;
        for (const batch of batches) {
          if (!session.isCurrent()) return skipped('team-session');
          const receipt = await session.onboard(batch);
          if (receipt.reviewRequired) { reviewRequired = true; break; }
          if (receipt.pendingClaim && receipt.claimId) counts.pending.add(receipt.claimId);
          if (!receipt.ignored) counts.uploaded += batch.messages.length;
        }
        if (reviewRequired) continue;
        checkpoint.chats[conversation] = { cursor, versions, clues };
        save(state);
      } catch (error) {
        if ([401, 403, 428].includes(error.status)) return skipped('team-session');
        uploadFailed = true;
      }
    }
    // Keep the old generation until every failed upload can be replayed safely.
    if (uploadFailed) return failed('upload-failed');
    checkpoint.identity = identity;
    checkpoint.batch = changed.at(-1);
    if (desktop) checkpoint.historyComplete = true;
    save(state);
    return { outcome: 'success', reason: '' };
  }

  async function tick(mode = 'automatic') {
    if (ticking || !config.enabled || (!desktop && !collectionWindow(now(), config.workHours).working)) return;
    ticking = true;
    try {
      const state = readState();
      const session = sessionFor();
      const counts = { uploaded: 0, pending: new Set() };
      let result;
      try {
        result = lock.active ? skipped('manual-busy') : await lock.run(mode, () => collectRound(session, state, counts));
      } catch (error) {
        result = ['COLLECTION_TIMEOUT', 'COLLECTOR_BUSY'].includes(error.code) ? skipped('collector-busy') : failed('collect-failed');
      }
      if (result.reason && (!desktop || Object.hasOwn(collectionIssues, result.reason))) logOnce(state, result.reason);
      const report = { ...result, uploaded: counts.uploaded, pendingClaim: counts.pending.size, workHours: config.workHours };
      if (session?.isCurrent()) {
        try { await session.report(report); }
        catch { logOnce(state, 'report-failed'); }
      }
      return report;
    } finally { ticking = false; }
  }

  return { tick };
}
