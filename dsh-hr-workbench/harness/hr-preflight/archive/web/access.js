import { ref } from '../vue.js';

/** Manage workbench business roles through administrator-only API operations. */
export function useAccess({ api, archivePath }) {
  const accessItems = ref([]);
  const accessDepartmentRoles = ref(null);
  const accessLoading = ref(false);
  const accessSaving = ref(false);
  const accessError = ref('');
  const accessNotice = ref('');
  const accessDraft = ref(null);
  async function loadAccess() {
    accessLoading.value = true;
    accessError.value = '';
    try {
      const access = await api(archivePath('api/workbench/access'));
      accessItems.value = access.items;
      accessDepartmentRoles.value = access.directory_configured ? access.department_roles_ready : null;
    } catch (error) {
      accessError.value = error.message;
    } finally {
      accessLoading.value = false;
    }
  }
  function editAccess(item) {
    accessError.value = '';
    accessNotice.value = '';
    accessDraft.value = item ? { ...item }
      : { open_id: '', name: '', role: 'staff', revision: 0 };
  }
  async function saveAccess() {
    if (accessSaving.value) return;
    accessSaving.value = true;
    accessError.value = '';
    try {
      await api(archivePath('api/workbench/access'), { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(accessDraft.value) });
      accessDraft.value = null;
      accessNotice.value = '已保存权限，受影响账号需要重新登录';
      await loadAccess();
    } catch (error) {
      accessError.value = error.message;
    } finally {
      accessSaving.value = false;
    }
  }
  return { accessItems, accessDepartmentRoles, accessLoading, accessSaving, accessError, accessNotice, accessDraft,
    loadAccess, editAccess, saveAccess,
    accessRole: role => ({ admin: '管理员', reviewer: '内容审核', staff: '基础访问' })[role] };
}
