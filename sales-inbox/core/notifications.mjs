import { createEmployeeCollectionStatus } from '../employee-collection-status.mjs';
import { createWeComNotifications } from '../wecom-notify.mjs';
import { validCollectionHours } from '../setup/employee-harness/collection-hours.mjs';

export function createNotificationServices({ folder, companyIdentity, readSyncConfig, accounts, load, localWeCom, peopleFor,
  includeDailyLead, daily, readWeComSyncState, fetchImpl = fetch, now = Date.now }) {
  const collectionStatus = createEmployeeCollectionStatus(folder, { now });
  function collectionEmployees(includeAdmins = false) {
    const tenant = companyIdentity()?.tenantKey;
    if (!tenant) return [];
    const config = readSyncConfig();
    const hours = config.notify?.collectionWorkHours;
    const roster = accounts.collectionMembers(tenant, config.corpId);
    const active = new Set(roster.filter(row => includeAdmins || row.role !== 'owner').map(row => row.employeeId));
    return collectionStatus.list(tenant, roster, validCollectionHours(hours) ? hours : undefined)
      .filter(row => active.has(row.employeeId));
  }
  const notices = createWeComNotifications({
    folder, fetchImpl, now, readConfig: readSyncConfig, loadLeads: load, localWeCom, peopleFor, includeDailyLead, collectionEmployees,
    dailyReviewRows: daily.reviewRows, overdueDailyRows: daily.overdueRows,
    recipients: {
      byWeCom(corpId, userId) {
        return accounts.directory?.resolvePerson({ wecomCorpId: corpId, wecomUserId: userId })?.id ?? '';
      },
      forLead(lead, corpId) {
        const person = accounts.directory?.get(lead?.owner?.id ?? '');
        return person && person.wecom_corp_id === corpId && person.status !== 'disabled' ? person.id : '';
      },
      toWeCom(id, corpId) {
        const person = accounts.directory?.get(id);
        return person && person.wecom_corp_id === corpId && person.status !== 'disabled' ? person.wecom_user_id : '';
      },
    },
    knownMembers(corpId) {
      const state = readWeComSyncState();
      return [...(state.members || []), ...Object.values(state.seen || {}).map(row => row.owner),
        ...accounts.members().filter(person => person.wecom_corp_id === corpId).map(person => person.wecom_user_id)];
    },
  });
  return { collectionStatus, collectionEmployees, notices };
}
