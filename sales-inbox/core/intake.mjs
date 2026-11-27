import { createWeComCallback, wecomEventPath } from '../wecom-callback.mjs';
import { contactImport, createWeComContactApi, matchingClues } from '../wecom-contact-api.mjs';
import { validWeComId, weComCustomerId } from '../wecom-leads.mjs';
import { auditPerson } from '../people.mjs';

export function createIntake({ storage, readSyncConfig, leads, directory, fetchImpl, now }) {
  const queue = storage.doc('wecom-callback-events');
  let busy = false;
  let client;
  const callback = createWeComCallback({ readConfig: readSyncConfig, now, enqueue(event) {
    storage.transaction(() => {
      if (!queue.get(event.id)) queue.set(event.id, { event, next: now(), attempts: 0 });
    });
  } });

  async function process(event, api) {
    const { id, corpId, type, externalId, memberId } = event;
    const at = new Date(event.occurred * 1000).toISOString();
    if (!externalId) {
      storage.transaction(() => storage.read(db => {
        const person = type === 'delete_user' ? directory.bindingOwner(corpId, memberId)
          : directory.forWeCom(corpId, memberId, event.name || memberId);
        const detail = { type, memberId, eventId: id, occurredAt: at,
          ...(validWeComId(event.newMemberId) ? { newMemberId: event.newMemberId } : {}) };
        if (person && type === 'delete_user') {
          directory.offboard(person.id, null, 'wecom-directory', detail);
        } else if (person) {
          if (type === 'update_user' && event.name && person.status === 'pending-login') {
          db.prepare('UPDATE people SET name = ?, updated_at = ? WHERE id = ?').run(event.name.slice(0, 200), at, person.id);
          }
          auditPerson(db, person.id, null, 'wecom-directory', at, detail);
        }
        queue.set(id, { event, doneAt: now() });
      }));
      return;
    }

    const existing = leads.getLead(weComCustomerId(corpId, externalId));
    const lifecycle = (kind, extra = {}) => leads.applyLifecycle(
      { corpId, externalId, kind, operationId: id + '-' + kind, ...extra }, at,
      { observedByCallback: ['restored', 'matching-clues', 'owner-changed'].includes(kind) });
    if (type === 'transfer_fail') {
      if (existing) await lifecycle('transfer-failed', { memberId, reason: event.reason });
      return;
    }
    const removal = type === 'del_external_contact' || type === 'del_follow_user';
    if (!existing && type !== 'add_external_contact') return;
    let contact;
    try { contact = await api.detail(externalId); }
    catch (error) {
      // A signed deletion can arrive after the detail has ceased to be visible.
      if (!removal || ![60136, 84061].includes(error.code)) throw error;
      if (existing.wecom.memberId === memberId) await lifecycle('removed');
      return;
    }
    const earliest = contact.follows.find(follow => Number(follow.createtime) > 0);
    async function knownName(user) {
      const person = directory.resolvePerson({ wecomCorpId: corpId, wecomUserId: user });
      if (person) return person.name;
      try { return await api.memberName(user); }
      catch (error) {
        if (Number.isInteger(error.code) && ![-1, 45009, 45011].includes(error.code)) return user;
        throw error;
      }
    }
    if (!existing) {
      if (!earliest) throw new Error('企微尚未返回有效的添加时间');
      const result = await leads.ingestNewCustomer(contactImport(corpId, externalId, contact, earliest, await knownName(earliest.userid)),
        at, { observedByCallback: true });
      if (!result.created) await lifecycle('restored');
      return;
    }
    const current = contact.follows.find(follow => follow.userid === existing.wecom.memberId);
    if (removal && current && current.userid === memberId) {
      throw new Error('企微客户详情尚未反映删除事件');
    }
    const next = current || earliest;
    if (!next) {
      if (removal && existing.wecom.memberId === memberId) await lifecycle('removed');
      return;
    }
    if (type === 'add_external_contact') await lifecycle('restored');
    const changes = { memberId: next.userid, matchingClues: matchingClues(contact, next) };
    if (current) await lifecycle('matching-clues', changes);
    else await lifecycle('owner-changed', { ...changes, ownerName: await knownName(next.userid) });
  }

  async function tick(stopped) {
    if (busy || stopped() || readSyncConfig().intake?.callback?.enabled !== true) return;
    busy = true;
    try {
      const config = readSyncConfig();
      const key = JSON.stringify([config.corpId, config.secret, config.callGapMs]);
      if (client?.key !== key) client = { key, api: createWeComContactApi(config, { fetchImpl, now }) };
      const failed = new Set();
      const jobs = queue.entries().sort(([, a], [, b]) => a.event.occurred - b.event.occurred);
      for (const [id, job] of jobs) {
        if (stopped()) break;
        if (job.doneAt && job.doneAt < now() - 86400000) queue.delete(id);
      }
      let processed = 0;
      for (const [id, job] of jobs) {
        if (stopped() || processed >= 20) break;
        const subject = job.event.externalId || job.event.memberId;
        if (job.doneAt || job.event.corpId !== config.corpId || failed.has(subject)) continue;
        if (job.next > now()) { failed.add(subject); continue; }
        processed++;
        try {
          if (!validWeComId(config.corpId) || !config.secret) throw new Error('企微客户联系凭证未配置');
          await process(job.event, client.api);
          if (job.event.externalId) queue.set(id, { event: job.event, doneAt: now() });
        } catch (error) {
          failed.add(subject);
          queue.set(id, { ...job, attempts: job.attempts + 1, issue: error.message.slice(0, 250),
            next: now() + Math.min(3600000, 15000 * 2 ** Math.min(job.attempts, 8)) });
        }
      }
    } finally { busy = false; }
  }

  function status() {
    const pending = queue.entries().map(([, job]) => job).filter(job => !job.doneAt);
    return { pending: pending.length, recent: pending.slice(-20).map(({ event, attempts, issue, next }) =>
      ({ type: event.type, attempts, issue, next })) };
  }

  return { status, tick, route(path) {
    if (path === wecomEventPath && readSyncConfig().intake?.callback?.enabled === true) {
      return { methods: ['GET', 'POST'], fetch: callback };
    }
  } };
}
