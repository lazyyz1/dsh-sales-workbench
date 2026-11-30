import { computed, ref } from '../vue.js';

const HISTORY_SIZE = 10;

/** Read and review complete source snapshots before committing employee changes. */
export function useRosterSync({ api, archivePath }) {
  const syncSettings = ref(null);
  const syncDraft = ref(null);
  const syncRun = ref(null);
  const syncBusy = ref(false);
  const syncError = ref('');
  const syncNotice = ref('');
  const syncHistory = ref([]);
  const syncHistoryPage = ref(1);
  const syncHistoryPages = ref(1);
  const syncSettingsDirty = computed(() => {
    if (!syncDraft.value || !syncSettings.value) return false;
    const draft = syncDraft.value, saved = syncSettings.value;
    const entries = Object.entries(saved.pilot_employees);
    return draft.scope !== saved.scope || draft.schedule_enabled !== saved.schedule_enabled
      || Number(draft.schedule_hour) !== saved.schedule_hour || Number(draft.max_auto_changes) !== saved.max_auto_changes
      || (draft.scope === 'pilot' && [draft.firstId, draft.firstNumber, draft.secondId, draft.secondNumber].join('\n')
        !== [entries[0]?.[0] ?? '', entries[0]?.[1] ?? '', entries[1]?.[0] ?? '', entries[1]?.[1] ?? ''].join('\n'));
  });
  async function readHistory(page) {
    const path = wanted => archivePath(`api/roster/runs?page=${wanted}&size=${HISTORY_SIZE}`);
    let result = await api(path(page));
    const last = Math.max(1, Math.ceil(result.total / HISTORY_SIZE));
    if (page > last) result = await api(path(last));
    syncHistory.value = result.items;
    syncHistoryPage.value = Math.min(page, last);
    syncHistoryPages.value = last;
  }
  async function refreshPendingRun() {
    if (syncRun.value?.status === 'preview') {
      syncRun.value = await api(archivePath(`api/roster/runs/${syncRun.value.id}`));
    }
  }
  async function loadSync() {
    syncError.value = '';
    try {
      syncSettings.value = await api(archivePath('api/roster/settings'));
      const entries = Object.entries(syncSettings.value.pilot_employees);
      syncDraft.value = { ...syncSettings.value, confirm_all: false,
        firstId: entries[0]?.[0] ?? '', firstNumber: entries[0]?.[1] ?? '',
        secondId: entries[1]?.[0] ?? '', secondNumber: entries[1]?.[1] ?? '' };
      await Promise.all([readHistory(syncHistoryPage.value), refreshPendingRun()]);
    } catch (error) { syncError.value = error.message; }
  }
  function changeSyncHistoryPage(page) {
    return action(() => Promise.all([readHistory(page), refreshPendingRun()]));
  }
  async function action(operation) {
    if (syncBusy.value) return;
    syncBusy.value = true;
    syncError.value = '';
    syncNotice.value = '';
    try { await operation(); } catch (error) { syncError.value = error.message; }
    finally { syncBusy.value = false; }
  }
  function saveSyncSettings() {
    return action(async () => {
      const draft = syncDraft.value;
      const pilot = {};
      if (draft.scope === 'pilot') {
        if (draft.firstId.trim()) pilot[draft.firstId.trim()] = draft.firstNumber.trim();
        if (draft.secondId.trim()) {
          if (draft.secondId.trim() === draft.firstId.trim()) throw new Error('两位试点员工的 Open ID 不能相同');
          pilot[draft.secondId.trim()] = draft.secondNumber.trim();
        }
      }
      await api(archivePath('api/roster/settings'), { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: draft.revision, scope: draft.scope, pilot_employees: pilot,
          confirm_all: draft.confirm_all, schedule_enabled: draft.schedule_enabled,
          schedule_hour: Number(draft.schedule_hour), max_auto_changes: Number(draft.max_auto_changes) }) });
      syncRun.value = null;
      await loadSync();
      syncNotice.value = '同步设置已保存';
    });
  }
  function useOwnIdentity() {
    return action(async () => {
      const result = await api(archivePath('api/roster/me'));
      syncDraft.value.firstId = result.open_id;
      syncNotice.value = '已填入当前登录账号的 Open ID，请填写这位员工在飞书人事中的工号';
    });
  }
  function prepareSync(check = false) {
    return action(async () => {
      syncRun.value = await api(archivePath(check ? 'api/roster/check' : 'api/roster/previews'), { method: 'POST' });
      syncHistoryPage.value = 1;
      await loadSync();
      syncNotice.value = check && syncRun.value.status === 'applied' ? '飞书读取已完成，尚未写入员工档案，请核对检查结果' : '';
    });
  }
  function openSyncRun(id) {
    return action(async () => { syncRun.value = await api(archivePath(`api/roster/runs/${id}`)); });
  }
  function confirmSync() {
    return action(async () => {
      try {
        syncRun.value = await api(archivePath(`api/roster/runs/${syncRun.value.id}/confirm`), {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmed: true }),
        });
      } catch (error) {
        await loadSync();
        throw error;
      }
      await loadSync();
      syncNotice.value = '飞书数据已写入档案，本地补充资料和附件关联已保留';
    });
  }
  function cancelSync() {
    return action(async () => {
      await api(archivePath(`api/roster/runs/${syncRun.value.id}/cancel`), { method: 'POST' });
      syncRun.value = null;
      await loadSync();
      syncNotice.value = '已取消预览，员工档案未改变';
    });
  }
  return { syncSettings, syncDraft, syncRun, syncBusy, syncError, syncNotice, syncSettingsDirty, loadSync, saveSyncSettings,
    prepareSync, openSyncRun, confirmSync, cancelSync, useOwnIdentity, syncHistory, syncHistoryPage, syncHistoryPages, changeSyncHistoryPage,
    syncAction: name => ({ create: '新增', link: '关联本地档案', update: '更新', unchanged: '无变化' })[name] ?? name,
    syncState: name => ({ reading: '读取中', preview: '待确认', applied: '已完成', failed: '失败', cancelled: '已取消', superseded: '已被新预览替代', expired: '已过期' })[name] ?? name,
  };
}
