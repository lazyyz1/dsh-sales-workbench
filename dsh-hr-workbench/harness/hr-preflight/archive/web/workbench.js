import { computed, nextTick, ref } from '../vue.js';

const auditLabels = {
  'roster.settings': '修改飞书同步设置', 'roster.read': '读取飞书花名册', 'roster.failed': '飞书同步失败',
  'roster.applied': '确认飞书同步', 'roster.cancelled': '取消同步预览',
  'roster.sync': '同步样例花名册', 'file.upload': '上传资料', 'file.category': '修改资料分类', 'file.void': '作废资料',
  'task.add': '新增待办', 'task.edit': '修改待办', 'task.complete': '完成待办',
  'template.add': '新增模板', 'template.replace': '替换模板版本', 'template.removeSample': '移除测试模板',
  'employee.add': '新增员工', 'employee.edit': '编辑员工档案',
  'employee_import.submit': '提交员工导入', 'employee_import.edit': '修正待审核员工导入', 'employee_import.approved': '通过员工导入', 'employee_import.rejected': '驳回员工导入',
  'employment_proof.issue': '开具在职证明',
  'departure_proof.issue': '开具离职证明',
  'auth.login': '账号登录', 'auth.logout': '退出登录',
  'access.update': '修改账号权限',
  'employee.export': '导出员工档案', 'employee.export_sensitive': '导出含敏感字段档案',
  'reminder.add': '生成自动提醒', 'reminder.update': '更新自动提醒', 'reminder.close': '解除自动提醒', 'reminder.reopen': '重新启用自动提醒',
};
const auditFields = {
  category: '分类', employee_id: '关联员工', reason: '原因', owner_id: '负责人', due_date: '截止日', title: '事项名称',
  version: '版本', created: '新增', updated: '更新', unchanged: '无变更',
  number: '工号', department: '部门', job: '岗位', status: '在职状态', details: '详细档案',
  manager: '直属上级', email: '工作邮箱', work_location: '工作地点', hire_date: '入职日期', employment_type: '用工类型',
  create: '新增', update: '修改', name: '姓名', issued_on: '出具日期', last_day: '离职日期',
  classification: '导出范围', rows: '员工数', purpose: '用途',
  role: '账号角色', enabled: '启用状态', scope: '同步范围', schedule_enabled: '定时同步', link: '关联档案',
};

/** Manage pending tasks and template versions inside the archive panel. */
export function useWorkbench({ api, archivePath, employees, accounts, actor, employeePath }) {
  const workbenchLoading = ref(true);
  const workbenchError = ref('');
  const today = ref('');
  const syncAttention = ref(null);
  const tasks = ref([]);
  const taskFilter = ref('pending');
  const taskOwner = ref('');
  const taskNotice = ref('');
  const taskError = ref('');
  const taskHeading = ref(null);
  const taskDialog = ref(null);
  const taskDraft = ref(null);
  const creatingTask = ref(false);
  const taskDraftError = ref('');
  const completingTask = ref('');
  const templates = ref([]);
  const templateSearch = ref('');
  const templateCategory = ref('');
  const templateNotice = ref('');
  const templateDialog = ref(null);
  const templateTarget = ref(null);
  const templateFile = ref(null);
  const replacingTemplate = ref(false);
  const templateError = ref('');
  const historyDialog = ref(null);
  const historyTarget = ref(null);
  const historyItems = ref([]);
  const historyLoading = ref(false);
  const historyError = ref('');
  const activityItems = ref([]);
  const activitySearch = ref('');
  const activityLoading = ref(true);
  const activityError = ref('');
  let historyRequest = 0;

  const taskStatus = task => task.completed_at ? 'done' : 'pending';
  const pendingCount = computed(() => tasks.value.filter(task => taskStatus(task) === 'pending').length);
  const visibleTasks = computed(() => tasks.value.filter(task =>
    (!taskFilter.value || taskStatus(task) === taskFilter.value) && (!taskOwner.value || task.owner_id === taskOwner.value))
    .sort((a, b) => Number(Boolean(a.completed_at)) - Number(Boolean(b.completed_at))
      || a.due_date.localeCompare(b.due_date) || b.created_at.localeCompare(a.created_at)));
  const templateCategories = computed(() => [...new Set(templates.value.map(item => item.category))]);
  const visibleTemplates = computed(() => {
    const query = templateSearch.value.trim().toLocaleLowerCase();
    return templates.value.filter(item => (!templateCategory.value || item.category === templateCategory.value)
      && item.title.toLocaleLowerCase().includes(query));
  });
  const employeeById = computed(() => new Map(employees.value.map(person => [person.id, person])));
  const ownerName = id => accounts.value.find(person => person.id === id)?.name ?? '负责人未找到';
  const taskEmployee = task => employeeById.value.get(task.employee_id);

  function dueLabel(task) {
    if (task.completed_at) return task.reminder_kind ? '已解除' : '已完成';
    if (task.due_date < today.value) return '已逾期';
    if (task.due_date === today.value) return '今日到期';
    return '待处理';
  }

  async function loadWorkbench() {
    workbenchLoading.value = true;
    workbenchError.value = '';
    try {
      const result = await api(archivePath('api/workbench/data'));
      today.value = result.today;
      syncAttention.value = result.sync_attention;
      tasks.value = result.tasks;
      templates.value = result.templates;
    } catch (error) {
      workbenchError.value = error.message;
    } finally {
      workbenchLoading.value = false;
    }
  }

  async function showPendingTasks() {
    taskFilter.value = 'pending';
    taskOwner.value = '';
    await nextTick();
    taskHeading.value?.focus();
    taskHeading.value?.scrollIntoView({ block: 'nearest' });
  }

  async function beginTask(task = null) {
    taskDraft.value = task ? { id: task.id, revision: task.revision, title: task.title, employee_id: task.employee_id ?? '',
      owner_id: task.owner_id, due_date: task.due_date }
      : { id: crypto.randomUUID(), title: '', employee_id: '', owner_id: actor.value.id, due_date: today.value };
    taskDraftError.value = '';
    await nextTick();
    taskDialog.value.showModal();
  }

  async function saveTask() {
    if (creatingTask.value) return;
    creatingTask.value = true;
    taskDraftError.value = '';
    try {
      const draft = taskDraft.value;
      const editing = draft.revision !== undefined;
      const resource = editing ? `api/workbench/tasks/${draft.id}/edit` : 'api/workbench/tasks';
      const task = await api(archivePath(resource), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...draft, title: draft.title.trim(), employee_id: draft.employee_id || null }),
      });
      tasks.value = [...tasks.value.filter(item => item.id !== task.id), task];
      taskDialog.value.close();
      taskNotice.value = editing ? '已保存待办修改' : '已新增待办';
      await showPendingTasks();
    } catch (error) {
      taskDraftError.value = error.message;
    } finally {
      creatingTask.value = false;
    }
  }

  async function finishTask(task) {
    if (completingTask.value) return;
    completingTask.value = task.id;
    taskError.value = '';
    taskNotice.value = '';
    try {
      const completed = await api(archivePath(`api/workbench/tasks/${task.id}/complete`), { method: 'POST' });
      tasks.value = tasks.value.map(item => item.id === completed.id ? completed : item);
      taskNotice.value = `已完成「${completed.title}」`;
      await nextTick();
      taskHeading.value?.focus();
    } catch (error) {
      taskError.value = error.message;
    } finally {
      completingTask.value = '';
    }
  }

  async function beginReplacement(item) {
    templateTarget.value = item;
    templateFile.value = null;
    templateError.value = '';
    await nextTick();
    templateDialog.value.querySelector('input[type=file]').value = '';
    templateDialog.value.showModal();
  }

  async function saveReplacement() {
    if (replacingTemplate.value || !templateFile.value) return;
    replacingTemplate.value = true;
    templateError.value = '';
    try {
      const target = templateTarget.value;
      const body = new FormData();
      body.set('version', target.version);
      body.set('file', templateFile.value);
      const updated = await api(archivePath(`api/workbench/templates/${target.id}/replace`), { method: 'POST', body });
      templates.value = templates.value.map(item => item.id === updated.id ? updated : item);
      templateNotice.value = `「${updated.title}」已换为第 ${updated.version} 版`;
      templateDialog.value.close();
    } catch (error) {
      templateError.value = error.message;
    } finally {
      replacingTemplate.value = false;
    }
  }

  async function showTemplateHistory(item) {
    const request = ++historyRequest;
    historyTarget.value = item;
    historyItems.value = [];
    historyError.value = '';
    historyLoading.value = true;
    await nextTick();
    if (!historyDialog.value.open) historyDialog.value.showModal();
    try {
      const result = await api(archivePath(`api/workbench/templates/${item.id}/versions`));
      if (request === historyRequest) historyItems.value = result.items;
    } catch (error) {
      if (request === historyRequest) historyError.value = error.message;
    } finally {
      if (request === historyRequest) historyLoading.value = false;
    }
  }

  async function loadActivity() {
    activityLoading.value = true;
    activityError.value = '';
    try {
      const query = encodeURIComponent(activitySearch.value.trim());
      const result = await api(`${archivePath('api/workbench/audit')}?q=${query}`);
      activityItems.value = result.items;
    } catch (error) {
      activityError.value = error.message;
    } finally {
      activityLoading.value = false;
    }
  }

  function activityDetails(details) {
    const display = (key, value) => {
      if (key === 'role') return { admin: '管理员', reviewer: '审核人事', staff: '经办人事' }[value] ?? value;
      if (key === 'enabled') return value ? '启用' : '停用';
      if (value == null) return '未关联';
      if (key === 'owner_id') return ownerName(value);
      if (key === 'employee_id') {
        const employee = employeeById.value.get(value);
        return employee ? `${employee.name} ${employee.number}` : '员工档案';
      }
      return value;
    };
    return Object.entries(details).map(([key, value]) => ({
      name: auditFields[key] ?? key,
      value: value && typeof value === 'object'
        ? `${display(key, value.before)} → ${display(key, value.after)}` : display(key, value),
    }));
  }

  return {
    workbenchLoading, workbenchError, loadWorkbench, syncAttention,
    pendingCount, visibleTasks, taskFilter, taskOwner, taskHeading, showPendingTasks, dueLabel, ownerName, taskEmployee,
    taskNotice, taskError, taskDialog, taskDraft, taskDraftError, beginTask, saveTask, creatingTask, completingTask, finishTask,
    taskEmployeePath: task => employeePath(task.employee_id),
    templateSearch, templateCategory, templateCategories, visibleTemplates, templateNotice, templateDialog, templateTarget,
    templateFile, templateError, replacingTemplate, beginReplacement, saveReplacement,
    historyDialog, historyTarget, historyItems, historyLoading, historyError, showTemplateHistory,
    activityItems, activitySearch, activityLoading, activityError, loadActivity, activityDetails,
    activityAction: action => auditLabels[action] ?? action,
    selectTemplateFile: event => { templateFile.value = event.target.files[0] ?? null; },
    protectTaskDialog: event => { if (creatingTask.value) event.preventDefault(); },
    protectTemplateDialog: event => { if (replacingTemplate.value) event.preventDefault(); },
  };
}
