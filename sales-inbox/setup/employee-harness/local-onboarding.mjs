import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectedBatches, digest, latestArchiveSources, matchedArchiveSource } from './archive-onboarding.mjs';

class OnboardingError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const fields = ['newCustomers', 'updatedCustomers', 'newMessages', 'existingMessages', 'revisedMessages'];

export function conversationFields(source, chat) {
  return { source: source.key, conversation: chat.conversation, legacy: chat.legacy, name: chat.name,
    ...(chat.externalId ? { externalId: chat.externalId } : {}),
    ...(chat.displayName ? { displayName: chat.displayName } : {}),
    ...(chat.participantId ? { participantId: chat.participantId, metadata: chat.metadata } : {}),
    ...(chat.firstAt ? { firstAt: chat.firstAt } : {}),
    ...(chat.addedAt ? { addedAt: chat.addedAt } : {}) };
}

export function messageBatches(prefix, messages, batchKey) {
  const batches = [];
  let rows = [];
  const push = () => {
    if (!rows.length) return;
    batches.push({ ...prefix, batch: batchKey(batches.length, rows), messages: rows });
    rows = [];
  };
  for (const row of messages) {
    if (rows.length >= 100 || Buffer.byteLength(JSON.stringify([...rows, row])) > 57000) push();
    rows.push(row);
  }
  push();
  return batches;
}

function uploadBatches(source, job, selected) {
  return source.conversations.flatMap(chat => {
    if (chat.kind !== 'external' && !selected.has(chat.conversation)) return [];
    const { source: key, conversation, legacy, name, ...clues } = conversationFields(source, chat);
    const prefix = { action: 'batch', source: key, conversation, legacy, name,
      kind: chat.kind === 'external' ? 'external' : 'confirmed-external', ...clues };
    return messageBatches(prefix, chat.messages, ordinal => digest([job.id, key, conversation, ordinal]));
  });
}

export function readOnboardingState(file) {
  return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
}

export function createDesktopOnboarding({ archiveHome, collect, discoverAccounts, checkClient, collectionProgress, checkDevice, openClient,
  file = join(archiveHome, 'onboarding-state.json') }) {
  let running = null;

  function read() {
    return readOnboardingState(file) ?? { installation: randomUUID(), users: {} };
  }

  function save(state) {
    const tmp = file + '.tmp';
    writeFileSync(tmp, JSON.stringify(state), { encoding: 'utf8', mode: 0o600 });
    renameSync(tmp, file);
  }

  function project(job, active, ongoing) {
    const receipts = Object.values(job?.receipts || {});
    const counters = Object.fromEntries(fields.map(key => [key, receipts.reduce((total, item) => total + (item[key] || 0), 0)]));
    counters.pendingClaim = new Set(receipts.filter(item => item.pendingClaim).map(item => item.claimId).filter(Boolean)).size;
    const sources = (job?.sources || []).map(source => ({
      key: source.key, code: source.code, label: source.label, organization: source.organization, lastAt: source.lastAt,
      needsIdentity: Boolean(job.accountId && (source.hasName === false || !source.organization)),
      hasName: source.hasName !== false,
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
    const previous = user.job;
    let job = previous?.selected || previous?.account ? previous : null;
    let waiting = null;
    const collection = typeof user.collectorPending === 'object' && user.collectorPending;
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
      const ready = collection && !collection.cancelled;
      const ended = !running && !waiting && user.collectorPending
        ? { phase: ready ? 'collector-ready' : 'collector-ended',
          stage: ready ? '本机读取已结束，正在核对所选账号。' : '本机读取已结束，可以重新连接。' } : null;
      return project(job, existing.source, (running?.employee === employee ? running : null) || waiting || ended);
    }
    if (command === 'cancel') {
      if (running?.employee === employee) running.cancelled = true;
      if (!running && collection && !collection.cancelled) {
        collection.cancelled = true;
        save(state);
      }
      return project(job, existing.source, (running?.employee === employee ? running : null) || waiting);
    }
    if (running) return project(job, existing.source, running.employee === employee ? running : null);
    if (waiting) return project(job, existing.source, waiting);
    function accountList(accounts) {
      return accounts.map(({ id, code, label, organization, lastAt }) => {
        const linked = digest([state.installation, id]) === existing.source?.source;
        const saved = user.accountProfiles?.[id];
        const recordedName = label === '本机企微账号' ? '' : label;
        const name = recordedName || saved?.name || '';
        const company = organization || saved?.company || '';
        const incomplete = !name || !company;
        return { id, code, label: name || '待识别企微账号', organization: company, lastAt, linked,
          hasName: Boolean(name), needsIdentity: incomplete,
          canName: incomplete && user.identityCheck === id,
          userNamed: Boolean(saved && (!recordedName || !organization)) };
      });
    }
    if (command === 'list-accounts') {
      return { ...project(job, existing.source, null), availableAccounts: accountList(await discoverAccounts()) };
    }
    if (!['connect', 'open-client', 'finish-read', 'read-account', 'identify-account', 'name-account', 'sync', 'confirm', 'resume', 'recognize'].includes(command)) {
      throw new OnboardingError(400, '找不到此操作');
    }
    if (['connect', 'read-account'].includes(command) && job?.incomplete) {
      throw new OnboardingError(409, '请先完成上次同步，再更换账号。');
    }
    if (command === 'sync' && job?.incomplete) command = 'resume';
    const continuing = command === 'finish-read';
    if (continuing) {
      if (!collection || collection.cancelled) return project(job, existing.source, null);
      command = collection.command === 'identify-account' ? 'identify-account' : 'read-account';
      params = { accountId: collection.accountId };
    }
    const identifying = command === 'identify-account';
    const reads = identifying || ['connect', 'read-account', 'sync'].includes(command);
    running = { employee, phase: reads ? 'collecting' : 'uploading',
      stage: identifying ? '正在核对本机账号资料' : reads ? '正在读取本机记录' : '正在准备同步' };
    try {
      if (command === 'open-client') {
        await openClient();
        return { ...project(job, existing.source, null), clientOpened: true };
      }
      if (command === 'name-account') {
        const { accountId, name, company } = params || {};
        const accounts = await discoverAccounts();
        const item = accountList(accounts).find(account => account.id === accountId);
        if (!item?.canName) throw new OnboardingError(409, '请先识别这个账号的本机资料。');
        const displayName = item.hasName ? item.label : typeof name === 'string' ? name.trim() : '';
        const organization = item.organization || (typeof company === 'string' ? company.trim() : '');
        if (!displayName || !organization || displayName.length > 100 || organization.length > 100) {
          throw new OnboardingError(400, '请填写姓名和公司，每项最多 100 个字。');
        }
        user.accountProfiles ||= {};
        user.accountProfiles[accountId] = { name: displayName, company: organization };
        delete user.identityCheck;
        state.users[employee] = user;
        save(state);
        return { ...project(job, existing.source, null), availableAccounts: accountList(accounts),
          accountNotice: '账号资料已保存在这台电脑。' };
      }
      if (reads) {
        if (command === 'connect') {
          const device = await checkDevice();
          if (!device.running) return { ...project(job, existing.source, null), device };
        }
        const accounts = await discoverAccounts();
        if (command === 'connect') {
          if (accounts.length !== 1) return { ...project(job, existing.source, null), availableAccounts: accountList(accounts) };
          command = 'read-account';
          params = { accountId: accounts[0].id };
        }
        const choice = accounts.find(item => command === 'sync'
          ? digest([state.installation, item.id]) === existing.source?.source : item.id === params?.accountId);
        if (!choice) {
          if (continuing) {
            user.collectorPending = false;
            save(state);
          }
          if (command !== 'sync') throw new OnboardingError(409, '所选账号已找不到，请重新识别本机账号。');
          return { ...project(job, existing.source, null), availableAccounts: accountList(accounts),
            accountNotice: '暂时找不到已关联的企微账号，请重新选择本机工作账号。' };
        }
        const prepared = command === 'read-account' && user.prepared?.accountId === choice.id &&
          Date.now() - user.prepared.at < 600000 && matchedArchiveSource(archiveHome, user.prepared.initial, choice.id)
          ? user.prepared : null;
        const task = continuing ? collection : prepared || { command, accountId: choice.id, initial: collectedBatches(archiveHome) };
        if (!continuing && !prepared) {
          await checkClient();
          state.users[employee] = user;
          if (identifying) delete user.identityCheck;
          user.collectorPending = task;
          save(state);
          try { await collect(choice.directory); }
          catch (error) {
            // The collector can continue after a local request times out.
            if (error.code !== 'COLLECTION_TIMEOUT') {
              user.collectorPending = false;
              save(state);
              throw error;
            }
            if (running.cancelled) {
              task.cancelled = true;
              save(state);
            }
            return project(job, existing.source, {
              phase: 'collector-unknown', stage: error.message,
            });
          }
        }
        user.collectorPending = false;
        state.users[employee] = user;
        save(state);
        if (running.cancelled) return project(job, existing.source, null);
        if (identifying) {
          if (!matchedArchiveSource(archiveHome, task.initial, choice.id)) {
            throw new OnboardingError(409, '未能核对该账号。请在电脑企微切到要识别的账号，再试一次。');
          }
          const accounts = await discoverAccounts();
          if (!accounts.some(item => item.id === choice.id)) {
            throw new OnboardingError(409, '所选账号已找不到，请重新识别本机账号。');
          }
          user.identityCheck = choice.id;
          user.prepared = { accountId: choice.id, initial: task.initial, at: Date.now() };
          save(state);
          const list = accountList(accounts);
          return { ...project(job, existing.source, null), availableAccounts: list,
            accountNotice: list.find(item => item.id === choice.id)?.needsIdentity
              ? '企微返回的资料不完整，可根据企微个人资料补全。' : '已识别账号姓名和公司。' };
        }
        const known = new Set((account.leads || []).map(lead => lead.wecom?.externalId).filter(Boolean));
        const sources = latestArchiveSources(archiveHome, task.initial, state.installation, { externalIds: known, expectedSource: choice.id });
        if (!sources.length) throw new OnboardingError(409, '未能核对本次读取的账号，未同步。请在企业微信切到所选账号再重试。');
        const profile = accountList([choice])[0];
        if (!sources[0].hasName && profile.hasName) {
          sources[0].label = profile.label;
          sources[0].hasName = true;
        }
        if (!sources[0].organization) sources[0].organization = profile.organization;
        sources[0].code = choice.code;
        job = { id: randomUUID(), account: sources[0].key, accountId: choice.id, sources, receipts: {}, failures: {} };
        user.job = job;
        delete user.prepared;
        save(state);
        if (command !== 'sync' || sources[0].hasName === false || !sources[0].organization) {
          return project(job, existing.source, null);
        }
        command = 'confirm';
        params = { source: sources[0].key };
        running.phase = 'uploading';
        running.stage = '正在准备同步';
      }
      const requested = command === 'resume' || command === 'recognize' ? job?.selected : params?.source;
      const source = job?.sources.find(item => item.key === requested);
      if (!source) throw new OnboardingError(409, '请先读取并选择本机企微来源');
      if (command === 'confirm' && job.account !== source.key) throw new OnboardingError(409, '请重新选择并读取本机企微账号');
      if (command === 'confirm' && job.accountId && (source.hasName === false || !source.organization)) {
        const name = source.hasName === false ? (typeof params?.name === 'string' ? params.name.trim() : '') : source.label;
        const company = source.organization || (typeof params?.company === 'string' ? params.company.trim() : '');
        if (!name || !company || name.length > 100 || company.length > 100) {
          throw new OnboardingError(400, '请核对企微个人资料并补齐姓名和公司。');
        }
        source.label = name;
        source.hasName = true;
        source.organization = company;
        user.accountProfiles ||= {};
        user.accountProfiles[job.accountId] = { name, company };
      }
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
