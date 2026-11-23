import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectedBatches, digest, latestArchiveSources } from './archive-onboarding.mjs';

class OnboardingError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const fields = ['newCustomers', 'updatedCustomers', 'newMessages', 'existingMessages', 'revisedMessages', 'matchNeedsReview'];

function uploadBatches(source, job, selected) {
  const result = [];
  for (const chat of source.conversations) {
    if (chat.kind !== 'external' && !selected.has(chat.conversation)) continue;
    const prefix = { action: 'batch', source: source.key, conversation: chat.conversation, legacy: chat.legacy, name: chat.name,
      kind: chat.kind === 'external' ? 'external' : 'confirmed-external',
      ...(chat.externalId ? { externalId: chat.externalId } : {}) };
    let rows = [];
    let ordinal = 0;
    const push = () => {
      if (!rows.length) return;
      result.push({ ...prefix, batch: digest([job.id, source.key, chat.conversation, ordinal++]), messages: rows });
      rows = [];
    };
    for (const row of chat.messages) {
      if (rows.length >= 100 || Buffer.byteLength(JSON.stringify([...rows, row])) > 57000) push();
      rows.push(row);
    }
    push();
  }
  return result;
}

export function createDesktopOnboarding({ archiveHome, collect, chooseDirectory, checkClient, collectionProgress,
  file = join(archiveHome, 'onboarding-state.json') }) {
  let running = null;

  function read() {
    return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { installation: randomUUID(), users: {} };
  }

  function save(state) {
    const tmp = file + '.tmp';
    writeFileSync(tmp, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, file);
  }

  function project(job, active, ongoing) {
    const receipts = Object.values(job?.receipts || {});
    const counters = Object.fromEntries(fields.map(key => [key, receipts.reduce((total, item) => total + (item[key] || 0), 0)]));
    const sources = (job?.sources || []).map(source => ({
      key: source.key, label: source.label, organization: source.organization, lastAt: source.lastAt,
      customers: source.conversations.filter(item => item.kind === 'external').length,
      messages: source.conversations.reduce((total, item) => total + item.messages.length, 0),
      unknown: source.conversations.filter(item => item.kind === 'unknown' &&
        !(job.selected === source.key && job.accepted?.includes(item.conversation)))
        .map(({ conversation, name, lastAt }) => ({ conversation, name, lastAt })),
    }));
    const waiting = sources.find(source => source.key === job?.selected)?.unknown.length ?? 0;
    const incomplete = Boolean(job?.selected && (job.paused || job.incomplete));
    const phase = ongoing?.phase || (incomplete ? (job.paused ? 'paused' : 'retry') :
      job?.selected ? (waiting ? 'review-needed' : 'complete') : sources.length ? 'awaiting-confirmation' : 'idle');
    return {
      active, sources, selected: job?.selected || null, stage: ongoing?.stage || '',
      phase, requiresReview: waiting > 0, imported: receipts.length > 0,
      receipt: job?.selected ? { ...counters, failures: Object.values(job.failures || {}), paused: Boolean(job.paused) } : null,
      resumable: incomplete && !ongoing,
    };
  }

  return async function execute({ account, command, params, callTeam }) {
    const employee = account.person.id;
    if (!employee) throw new OnboardingError(403, '请先登录公司飞书账号');
    const existing = await callTeam();
    const state = read();
    const user = Object.hasOwn(state.users, employee) ? state.users[employee] : { accepted: {} };
    let job = user.job;
    let waiting = null;
    if (!running && user.collectorPending) {
      try {
        const progress = await collectionProgress?.();
        if (progress?.running) waiting = { phase: 'collector-running', stage: '等待已超时，本机采集仍在运行。' };
        else if (!progress || typeof progress.running !== 'boolean') {
          waiting = { phase: 'collector-unknown', stage: '等待已超时，暂时无法核对本机采集状态。' };
        }
      } catch {
        waiting = { phase: 'collector-unknown', stage: '等待已超时，暂时无法核对本机采集状态。' };
      }
    }
    if (command === 'status') {
      const ended = !running && !waiting && user.collectorPending
        ? { phase: 'collector-ended', stage: '上次后台采集已结束，请重新读取并确认来源。' } : null;
      return project(job, existing.source, (running?.employee === employee ? running : null) || waiting || ended);
    }
    if (command === 'cancel') {
      if (running?.employee === employee) running.cancelled = true;
      return project(job, existing.source, (running?.employee === employee ? running : null) || waiting);
    }
    if (running) return project(job, existing.source, running.employee === employee ? running : null);
    if (waiting) return project(job, existing.source, waiting);
    if (!['read', 'select-directory', 'sync', 'confirm', 'resume', 'recognize'].includes(command)) {
      throw new OnboardingError(400, '找不到此操作');
    }
    const reads = ['read', 'select-directory', 'sync'].includes(command) && !(job?.incomplete && command === 'sync');
    running = { employee, phase: reads ? 'collecting' : 'uploading', stage: reads ? '正在读取本机记录' : '正在准备同步' };
    try {
      if (['read', 'select-directory', 'sync'].includes(command)) {
        if (job?.incomplete && command === 'sync') {
          command = 'resume';
        } else {
          await checkClient();
          const directory = command === 'select-directory' ? await chooseDirectory() : undefined;
          if (command === 'select-directory' && !directory) return project(job, existing.source, null);
          const initial = collectedBatches(archiveHome);
          state.users[employee] = user;
          user.collectorPending = true;
          save(state);
          try { await collect(directory); }
          catch (error) {
            // A caller timeout cannot establish that the native collector stopped.
            if (error.code !== 'COLLECTION_TIMEOUT') {
              user.collectorPending = false;
              save(state);
              throw error;
            }
            return project(job, existing.source, {
              phase: 'collector-unknown', stage: error.message,
            });
          }
          user.collectorPending = false;
          save(state);
          const known = new Set((account.leads || []).map(lead => lead.wecom?.externalId).filter(Boolean));
          const sources = latestArchiveSources(archiveHome, initial, state.installation, { externalIds: known });
          if (!sources.length) throw new OnboardingError(409, '没有拿到本次采集来源，请核对企微账号后重新读取。');
          if (running.cancelled) return project(job, existing.source, null);
          job = { id: randomUUID(), sources, receipts: {}, failures: {} };
          user.job = job;
          save(state);
          if (command !== 'sync' || sources.length !== 1 || sources[0].key !== existing.source?.source) {
            return project(job, existing.source, null);
          }
          command = 'confirm';
          params = { source: sources[0].key };
          running.phase = 'uploading';
          running.stage = '正在准备同步';
        }
      }
      const requested = command === 'resume' || command === 'recognize' ? job?.selected : params?.source;
      const source = job?.sources.find(item => item.key === requested);
      if (!source) throw new OnboardingError(409, '请先读取并选择本机企微来源');
      if (command !== 'confirm' && existing.source?.source !== source.key) {
        throw new OnboardingError(409, '当前来源已变化，请重新确认');
      }
      const known = new Set(user.accepted[source.key] || []);
      if (command === 'recognize') {
        const requestedKeys = Array.isArray(params?.conversations) ? new Set(params.conversations) : new Set();
        for (const chat of source.conversations) {
          if (chat.kind === 'unknown' && requestedKeys.has(chat.conversation)) known.add(chat.conversation);
        }
      }
      const batches = uploadBatches(source, job, known);
      if (command === 'confirm') await callTeam({ action: 'confirm', source: source.key, label: source.label });
      if (job.selected !== source.key) {
        job.receipts = {};
        job.failures = {};
      }
      job.selected = source.key;
      job.accepted = [...known];
      user.accepted[source.key] = job.accepted;
      job.incomplete = true;
      job.paused = false;
      save(state);
      for (const batch of batches) {
        if (running.cancelled) { job.paused = true; break; }
        if (job.receipts[batch.batch]) continue;
        running.stage = !Object.keys(job.receipts).length ? '正在导入客户' : '正在同步聊天';
        try {
          job.receipts[batch.batch] = await callTeam(batch);
          delete job.failures[batch.batch];
        } catch (error) {
          job.failures[batch.batch] = { customer: batch.name, message: error.status ? error.message : '公司服务暂时不可达' };
          if (!error.status || error.status >= 500 || error.status === 401) break;
        } finally { save(state); }
      }
      job.incomplete = batches.some(batch => !job.receipts[batch.batch]);
      save(state);
      return project(job, { source: source.key, label: source.label }, null);
    } finally { running = null; }
  };
}
