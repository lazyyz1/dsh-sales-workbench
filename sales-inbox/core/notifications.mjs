import { createEmployeeCollectionStatus } from '../employee-collection-status.mjs';
import { createWeComNotifications } from '../wecom-notify.mjs';
import { validCollectionHours } from '../setup/employee-harness/collection-hours.mjs';

export function createNotificationServices({ folder, companyIdentity, readSyncConfig, accounts, load, localWeCom, peopleFor,
  includeDailyLead, daily, readWeComSyncState, fetchImpl = fetch, now = Date.now }) {
  const collectionStatus = createEmployeeCollectionStatus(folder, { now });
  function collectionEmployees() {
    const tenant = companyIdentity()?.tenantKey;
    if (!tenant) return [];
    const config = readSyncConfig();
    const hours = config.notify?.collectionWorkHours;
    return collectionStatus.list(tenant, accounts.collectionMembers(tenant, config.corpId),
      validCollectionHours(hours) ? hours : undefined).filter(row => row.role !== 'owner');
  }
  const notices = createWeComNotifications({
    folder, fetchImpl, now, readConfig: readSyncConfig, loadLeads: load, localWeCom, peopleFor, includeDailyLead, collectionEmployees,
    dailyReviewRows: daily.reviewRows, overdueDailyRows: daily.overdueRows,
    knownMembers(corpId) {
      const state = readWeComSyncState();
      return [...(state.members || []), ...Object.values(state.seen || {}).map(row => row.owner),
        ...accounts.mappedWeComUserIds(corpId)];
    },
  });
  return { collectionStatus, collectionEmployees, notices };
}
