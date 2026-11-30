import { computed, createApp, nextTick, onMounted, onUnmounted, ref } from '../vue.js';
import { useWorkbench } from './workbench.js';
import { useLibrary } from './library.js';
import { useEmployeeImports } from './employee-imports.js';
import { useEmploymentProof } from './employment-proof.js';
import { useAccess } from './access.js';
import { useRosterSync } from './roster-sync.js';

const root = new URL(document.baseURI);
const embedded = root.pathname !== '/';
const archivePath = path => new URL(path, root).pathname;
document.documentElement.classList.toggle('embedded', embedded);

const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Singapore',
});

const syncWarnings = {
  missing_work_number: count => `${count} 位员工没有工号，已跳过`,
  missing_name: count => `${count} 位员工缺少姓名，已跳过`,
  employee_not_returned: count => `飞书未返回 ${count} 位试点员工，已保留原档案`,
  department_unavailable: count => `${count} 位员工的部门名称未读取，已有部门值已保留`,
  attachments_unavailable: count => `${count} 位员工的部分飞书人事附件暂不可读，人员信息可继续同步`,
};

const onRoll = person => ['在职', '试用期', '待离职'].includes(person.status);
const feishuLoginErrors = {
  state: '登录请求已失效，请重新登录', cancelled: '飞书授权已取消',
  provider: '飞书登录未完成，请重试', denied: '请使用公司飞书账号，并联系管理员核对应用可用范围',
};

async function api(path, options) {
  const response = await fetch(path, options);
  if (response.status === 204) return null;
  if (response.ok) return response.json();
  const body = await response.json().catch(() => ({}));
  throw new Error(typeof body.detail === 'string' ? body.detail : '请求失败，请重试。');
}

createApp({
  setup() {
    const mode = ref('');
    const independent = computed(() => mode.value === 'local' && !embedded);
    const directorySource = ref('');
    const workbenchAvailable = ref(false);
    const accounts = ref([]);
    const actor = ref(null);
    const choosingAccount = ref(false);
    const choosing = ref(false);
    const authLoading = ref(true);
    const authError = ref('');
    const authMode = ref('mock');
    const accountNotice = ref('');
    const view = ref('roster');
    const employees = ref([]);
    const selected = ref(null);
    const categories = ref([]);
    const materials = ref([]);
    const ehrFiles = ref([]);
    const rosterLoading = ref(true);
    const rosterLoaded = ref(false);
    const lastSyncedAt = ref(null);
    const materialsLoading = ref(false);
    const ehrLoading = ref(false);
    const syncing = ref(false);
    const pageError = ref('');
    const syncNotice = ref('');
    const syncIssues = ref([]);
    const materialError = ref('');
    const ehrError = ref('');
    const ehrIncomplete = ref(false);
    const notice = ref('');
    const search = ref('');
    const departmentFilter = ref('');
    const statusFilter = ref('');
    const employeeOptions = ref(null);
    const employeeDialog = ref(null);
    const employeeDraft = ref(null);
    const employeeFormRecord = ref(null);
    const employeeFormError = ref('');
    const employeeSaving = ref(false);
    const employeeNotice = ref('');
    const uploadDialog = ref(null);
    const uploadTarget = ref(null);
    const uploadError = ref('');
    const category = ref('');
    const pdf = ref(null);
    const saving = ref(false);
    const previewDialog = ref(null);
    const preview = ref(null);
    let detailRequest = 0;

    const employeePath = id => archivePath(`employees/${encodeURIComponent(id)}`);
    const homePath = root.pathname;
    const rosterPath = archivePath('employees');
    const activePath = `${rosterPath}?status=on-roll`;
    const templatesPath = archivePath('templates');
    const libraryPath = archivePath('library');
    const activityPath = archivePath('activity');
    const importsPath = archivePath('employee-imports');
    const accessPath = archivePath('access');
    const syncPath = archivePath('roster-sync');
    const rosterSync = useRosterSync({ api, archivePath });
    const access = useAccess({ api, archivePath });
    const workbench = useWorkbench({ api, archivePath, employees, accounts, actor, employeePath });
    const library = useLibrary({ api, archivePath, categories });
    const employeeImports = useEmployeeImports({ api, archivePath });
    const endpoint = (employee, subresource) => archivePath(`api/employees/${encodeURIComponent(employee.id)}/${subresource}`);
    const employmentProof = useEmploymentProof({ api, endpoint, onIssued(employee, duplicate, title) {
      if (selected.value?.id !== employee.id) return;
      notice.value = duplicate ? `同一份${title}已归档` : `${title}已归档`;
      return loadSection(employee, 'materials', materials, materialsLoading, materialError, detailRequest);
    } });
    const onRollCount = computed(() => employees.value.filter(onRoll).length);
    const departments = computed(() => [...new Set(employees.value.map(person => person.department).filter(Boolean))].sort());
    const statuses = computed(() => [...new Set(employees.value.map(person => person.status).filter(Boolean))]);
    const canViewMobile = computed(() => independent.value && actor.value?.view_sensitive);
    const rosterFields = computed(() => [
      ...(canViewMobile.value ? [['手机号码', 'mobile']] : []),
      ['工号', 'number'], ['人员类型', 'employment_type'], ['部门', 'department'], ['职务', 'job'],
    ]);
    const profileFields = computed(() => [
      ...rosterFields.value, ['入职日期', 'hire_date'], ['直属上级', 'manager'], ['工作地点', 'work_location'], ['工作邮箱', 'email'],
    ]);
    const profileDetailGroups = computed(() => (employeeOptions.value?.detail_groups ?? []).map(group => ({
      ...group, fields: group.fields.filter(field => field.key !== 'mobile'),
    })).filter(group => group.fields.length));
    const lockedDetailFields = computed(() => employeeFormRecord.value?.source === 'feishu'
      ? (employeeOptions.value?.feishu_detail_fields ?? []) : []);
    const employeeFieldValue = (person, key) => key === 'mobile' ? person.details?.mobile : person[key];
    const filtered = computed(() => {
      const needle = search.value.trim().toLocaleLowerCase();
      return employees.value.filter(person =>
        (!departmentFilter.value || person.department === departmentFilter.value)
        && (!statusFilter.value || (statusFilter.value === 'on-roll' ? onRoll(person) : person.status === statusFilter.value))
        && [person.name, person.number, person.job, person.department, person.email, canViewMobile.value ? person.details?.mobile : null]
          .some(value => value?.toLocaleLowerCase().includes(needle)));
    });
    const workFields = [
      ['manager', '直属上级', 'text'], ['email', '工作邮箱', 'email'], ['work_location', '工作地点', 'text'],
    ];

    async function loadSection(employee, resource, items, busy, errorText, requestId) {
      busy.value = true;
      errorText.value = '';
      try {
        const result = await api(endpoint(employee, resource));
        if (requestId !== detailRequest) return;
        if (resource === 'ehr-attachments') {
          items.value = result.items;
          ehrIncomplete.value = result.incomplete;
        } else {
          items.value = result;
        }
      } catch (error) {
        if (requestId === detailRequest) errorText.value = error.message;
      } finally {
        if (requestId === detailRequest) busy.value = false;
      }
    }

    function selectEmployee(person, updateHistory = true) {
      if (person.id === selected.value?.id) return;
      view.value = 'employee';
      selected.value = person;
      materials.value = [];
      ehrFiles.value = [];
      ehrIncomplete.value = false;
      notice.value = '';
      employeeNotice.value = '';
      pageError.value = '';
      if (updateHistory) history.pushState(null, '', employeePath(person.id));
      const requestId = ++detailRequest;
      return Promise.all([
        loadSection(person, 'materials', materials, materialsLoading, materialError, requestId),
        loadSection(person, 'ehr-attachments', ehrFiles, ehrLoading, ehrError, requestId),
      ]);
    }

    function showRoster() {
      detailRequest++;
      selected.value = null;
      view.value = 'roster';
      pageError.value = '';
      employeeNotice.value = '';
      history.pushState(null, '', statusFilter.value === 'on-roll' ? activePath : rosterPath);
    }

    function readLocation() {
      const [section, id] = location.pathname.slice(root.pathname.length).split('/');
      const person = id ? employees.value.find(employee => employee.id === id) : null;
      if (person) return selectEmployee(person, false);
      detailRequest++;
      selected.value = null;
      view.value = workbenchAvailable.value && !section ? 'home'
        : workbenchAvailable.value && ['templates', 'library', 'activity', 'employee-imports', 'access', 'roster-sync'].includes(section) ? section : 'roster';
      if (new URLSearchParams(location.search).get('status') === 'on-roll') statusFilter.value = 'on-roll';
      pageError.value = id && rosterLoaded.value ? '未找到对应员工档案' : '';
    }

    async function refreshRoster() {
      const result = await api(archivePath('api/employees'));
      mode.value = result.mode;
      directorySource.value = result.directory_source;
      employees.value = result.employees;
      categories.value = result.categories;
      lastSyncedAt.value = result.last_synced_at;
      employeeOptions.value = result.employee_options;
      rosterLoaded.value = true;
    }

    onMounted(async () => {
      window.addEventListener('popstate', readLocation);
      try {
        const session = await api(archivePath('api/workbench/session'));
        workbenchAvailable.value = session.available;
        authMode.value = session.auth_mode ?? 'mock';
        accounts.value = session.accounts ?? [];
        actor.value = session.actor ?? null;
        if (authMode.value === 'feishu' && !actor.value) {
          accountNotice.value = feishuLoginErrors[new URLSearchParams(location.search).get('login')] ?? '';
        }
      } catch (error) {
        authError.value = error.message;
        return;
      } finally {
        authLoading.value = false;
      }
      if (workbenchAvailable.value && !actor.value) return;
      void readLocation();
      if (view.value === 'library') void library.loadLibrary();
      if (view.value === 'home' || view.value === 'templates') void workbench.loadWorkbench();
      if (view.value === 'activity') void workbench.loadActivity();
      if (view.value === 'access') void access.loadAccess();
      if (view.value === 'roster-sync') void rosterSync.loadSync();
      if (view.value === 'employee-imports') void employeeImports.loadImports(true);
      try {
        await refreshRoster();
        void readLocation();
      } catch (error) {
        pageError.value = error.message;
      } finally {
        rosterLoading.value = false;
      }
    });
    onUnmounted(() => window.removeEventListener('popstate', readLocation));

    async function chooseAccount(account) {
      choosing.value = true;
      authError.value = '';
      try {
        await api(archivePath('api/workbench/session'), {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ account }),
        });
        location.reload();
      } catch (error) {
        authError.value = error.message;
        choosing.value = false;
      }
    }

    async function logout() {
      choosing.value = true;
      accountNotice.value = '';
      try {
        await api(archivePath('api/workbench/auth/feishu/logout'), { method: 'POST' });
        location.replace(homePath);
      } catch (error) {
        accountNotice.value = error.message;
        choosing.value = false;
      }
    }

    async function syncRoster() {
      syncing.value = true;
      pageError.value = '';
      syncNotice.value = '';
      syncIssues.value = [];
      try {
        const result = await api(archivePath('api/roster/sync'), { method: 'POST' });
        await refreshRoster();
        syncIssues.value = Object.entries(result.warnings ?? {}).map(([code, count]) => syncWarnings[code]?.(count)).filter(Boolean);
        const processed = result.created + result.updated + result.unchanged;
        const status = result.skipped ? (processed ? '部分员工已同步' : '没有可同步的员工') : '同步完成';
        syncNotice.value = `${status} · 新增 ${result.created} 人 · 更新 ${result.updated} 人 · 无变更 ${result.unchanged} 人`;
      } catch (error) {
        pageError.value = error.message;
      } finally {
        syncing.value = false;
      }
    }

    async function beginEmployeeForm(person = null) {
      employeeFormRecord.value = person;
      const details = Object.fromEntries((employeeOptions.value.detail_groups ?? []).flatMap(group =>
        group.fields.map(field => [field.key, person?.details?.[field.key] ?? ''])));
      const work = { hire_date: person?.hire_date ?? '', last_day: person?.last_day ?? '', employment_type: person?.employment_type ?? '' };
      for (const [key] of workFields) work[key] = person?.[key] ?? '';
      employeeDraft.value = person
        ? { department: person.department, job: person.job, status: person.status, revision: person.revision, ...work, details }
        : { name: '', number: '', department: '', job: '', status: '在职', ...work, details };
      employeeFormError.value = '';
      employeeNotice.value = '';
      await nextTick();
      employeeDialog.value.showModal();
    }

    async function saveEmployee() {
      if (employeeSaving.value) return;
      employeeSaving.value = true;
      employeeFormError.value = '';
      const editing = employeeFormRecord.value;
      const draft = employeeDraft.value;
      const form = { ...draft, hire_date: draft.hire_date || null, last_day: draft.last_day || null,
        details: Object.fromEntries(Object.entries(draft.details)
          .filter(([key]) => !lockedDetailFields.value.includes(key))
          .map(([key, value]) => [key, value === '' ? null : value])) };
      if (editing?.source === 'feishu') {
        for (const key of Object.keys(form)) if (!['revision', 'details'].includes(key)) delete form[key];
      }
      try {
        const path = editing ? endpoint(editing, 'edit') : archivePath('api/employees');
        const person = await api(path, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form),
        });
        if (editing?.source === 'feishu') { person.source = editing.source; person.synced_at = editing.synced_at; }
        employees.value = editing ? employees.value.map(item => item.id === person.id ? person : item)
          : [...employees.value, person].sort((left, right) => left.number.localeCompare(right.number));
        if (selected.value?.id === person.id) selected.value = person;
        employeeDialog.value.close();
        if (!editing) void selectEmployee(person);
        employeeNotice.value = editing ? '员工档案已更新' : `已新增 ${person.name} · ${person.number}`;
      } catch (error) {
        employeeFormError.value = error.message;
      } finally {
        employeeSaving.value = false;
      }
    }

    async function beginUpload() {
      uploadTarget.value = selected.value ?? employees.value.find(person => person.id === library.libraryEmployee.value) ?? null;
      category.value = categories.value[0];
      pdf.value = null;
      uploadError.value = '';
      await nextTick();
      uploadDialog.value.querySelector('input[type=file]').value = '';
      uploadDialog.value.showModal();
    }

    async function save() {
      if (saving.value || !pdf.value || !uploadTarget.value) return;
      const target = uploadTarget.value;
      const form = new FormData();
      form.set('category', category.value);
      form.set('pdf', pdf.value);
      saving.value = true;
      uploadError.value = '';
      try {
        const result = await api(endpoint(target, 'materials'), { method: 'POST', body: form });
        uploadDialog.value.close();
        if (selected.value?.id === target.id) {
          notice.value = result.duplicate ? '该文件已归档，保留原记录。' : '已归档到当前员工。';
          await loadSection(target, 'materials', materials, materialsLoading, materialError, detailRequest);
        } else if (view.value === 'library') {
          library.libraryNotice.value = result.duplicate ? '这份资料已关联到该员工' : `已归档到 ${target.name} · ${target.number}`;
          library.libraryQuery.value = '';
          library.libraryCategory.value = '';
          library.libraryEmployee.value = target.id;
          await library.loadLibrary();
        }
      } catch (error) {
        uploadError.value = error.message;
      } finally {
        saving.value = false;
      }
    }

    async function openDocument(item) {
      preview.value = { title: item.title, url: filePath(item.file_url ?? item.pdf_url) };
      await nextTick();
      previewDialog.value.showModal();
    }

    return {
      mode, embedded, independent, directorySource, employees, selected, categories, materials, ehrFiles, rosterLoading, syncing,
      view, workbenchAvailable, accounts, actor, choosingAccount, choosing, authLoading, authError, chooseAccount,
      authMode, accountNotice, logout, feishuLoginPath: archivePath('api/workbench/auth/feishu/login'),
      homePath, rosterPath, activePath, templatesPath, libraryPath, activityPath, importsPath, onRollCount, rosterLoaded, lastSyncedAt,
      materialsLoading, ehrLoading, pageError, materialError, ehrError, ehrIncomplete, notice, syncNotice, syncIssues, uploadDialog,
      search, departmentFilter, statusFilter, departments, statuses, filtered, canViewMobile, rosterFields, profileFields,
      profileDetailGroups, employeeFieldValue, lockedDetailFields,
      employeeOptions, employeeDialog, employeeDraft, employeeFormRecord, employeeFormError, employeeSaving, employeeNotice,
      beginEmployeeForm, saveEmployee, workFields,
      protectEmployeeDialog: event => { if (employeeSaving.value) event.preventDefault(); },
      uploadTarget, uploadError, category, pdf, saving, previewDialog, preview, selectEmployee,
      beginUpload, save, openDocument, employeePath, showRoster, syncRoster, filePath,
      downloadPath: path => `${filePath(path)}?download=1`,
      chooseUploadEmployee: event => { uploadTarget.value = employees.value.find(person => person.id === event.target.value) ?? null; },
      selectFile: event => { pdf.value = event.target.files[0] ?? null; },
      protectUpload: event => { if (saving.value) event.preventDefault(); },
      timeText: value => dateFormat.format(new Date(value)),
      sizeText: bytes => `${(bytes / 1024).toFixed(1)} KB`,
      ...workbench,
      ...library,
      ...employeeImports,
      ...employmentProof,
      ...access, accessPath,
      ...rosterSync, syncPath,
      canIssueProof: computed(() => selected.value && onRoll(selected.value)),
      proofTemplatePath: template => archivePath(`api/workbench/${template}-proof/template`),
    };
  },
}).mount('#archive');

function filePath(path) {
  const { pathname, search } = new URL(path.slice(1), root);
  return pathname + search;
}
