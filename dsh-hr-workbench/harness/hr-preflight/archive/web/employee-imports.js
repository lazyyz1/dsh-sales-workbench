import { computed, nextTick, ref } from '../vue.js';

const statuses = { pending: '待审核', approved: '已通过', rejected: '已驳回' };
const actions = { create: '新增', update: '修改', unchanged: '无变化', invalid: '待修正' };

/** Coordinate Excel staging and review in the independent employee archive. */
export function useEmployeeImports({ api, archivePath }) {
  const endpoint = archivePath('api/employees/imports');
  const importBatches = ref([]);
  const importBatch = ref(null);
  const importLoading = ref(true);
  const importDetailLoading = ref(false);
  const importError = ref('');
  const importNotice = ref('');
  const importFile = ref(null);
  const importFileInput = ref(null);
  const importSubmitting = ref(false);
  const importReviewing = ref(false);
  const importNote = ref('');
  const importPage = ref(1);
  const importLine = ref(null);
  const importCorrection = ref(null);
  const sensitiveExportDialog = ref(null);
  const exportPurpose = ref('');
  const exportingSensitive = ref(false);
  const sensitiveExportError = ref('');
  let requestIndex = 0;

  const importPageCount = computed(() => importBatch.value ? Math.max(1, Math.ceil(importBatch.value.total / importBatch.value.page_size)) : 1);

  async function loadImportBatch(batch, page = 1) {
    const request = ++requestIndex;
    importDetailLoading.value = true;
    importError.value = '';
    try {
      const result = await api(`${endpoint}/${batch.id}?page=${page}`);
      if (request !== requestIndex) return;
      if (importBatch.value?.id !== batch.id) importNote.value = '';
      importBatch.value = result;
      importPage.value = page;
      importLine.value = null;
      importCorrection.value = null;
    } catch (error) {
      if (request === requestIndex) importError.value = error.message;
    } finally {
      if (request === requestIndex) importDetailLoading.value = false;
    }
  }

  async function loadImports(selectLatest = false) {
    importLoading.value = true;
    importError.value = '';
    try {
      importBatches.value = (await api(endpoint)).items;
      if (selectLatest && importBatches.value.length) await loadImportBatch(importBatches.value[0]);
    } catch (error) {
      importError.value = error.message;
    } finally {
      importLoading.value = false;
    }
  }

  async function stageImport() {
    if (!importFile.value || importSubmitting.value) return;
    importSubmitting.value = true;
    importNotice.value = '';
    importError.value = '';
    const body = new FormData();
    body.set('file', importFile.value);
    try {
      const batch = await api(endpoint, { method: 'POST', body });
      importBatches.value = [batch, ...importBatches.value];
      importFile.value = null;
      importFileInput.value.value = '';
      importNotice.value = '审核单已生成，员工档案将在审核通过后更新';
      await loadImportBatch(batch);
    } catch (error) {
      importError.value = error.message;
    } finally {
      importSubmitting.value = false;
    }
  }

  async function decideImport(decision) {
    if (importReviewing.value || !importBatch.value || importCorrection.value) return;
    const batch = importBatch.value;
    importReviewing.value = true;
    importNotice.value = '';
    importError.value = '';
    try {
      const result = await api(`${endpoint}/${batch.id}/review`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision, note: importNote.value.trim(), revision: batch.revision,
          skip_invalid: decision === 'approved' && Boolean(batch.counts.invalid) }),
      });
      importBatches.value = importBatches.value.map(item => item.id === result.id ? result : item);
      importBatch.value = { ...batch, ...result };
      importNotice.value = decision === 'approved' ? '审核已通过，员工档案已更新' : '审核单已驳回';
    } catch (error) {
      importError.value = error.message;
    } finally {
      importReviewing.value = false;
    }
  }

  async function saveImportCorrection() {
    const batch = importBatch.value;
    const correction = importCorrection.value;
    if (!batch || !correction || importReviewing.value) return;
    importReviewing.value = true;
    importError.value = '';
    try {
      await api(`${endpoint}/${batch.id}/rows/${correction.line}/edit`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: batch.revision, field: correction.field, value: correction.value }),
      });
      await loadImportBatch(batch, importPage.value);
    } catch (error) {
      importError.value = error.message;
    } finally {
      importReviewing.value = false;
    }
  }

  async function beginSensitiveExport() {
    exportPurpose.value = '';
    sensitiveExportError.value = '';
    await nextTick();
    sensitiveExportDialog.value.showModal();
  }

  async function downloadSensitiveExport() {
    if (exportingSensitive.value) return;
    exportingSensitive.value = true;
    sensitiveExportError.value = '';
    try {
      const result = await fetch(archivePath('api/employees/excel/export-sensitive'), {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmed: true, purpose: exportPurpose.value.trim() }),
      });
      if (!result.ok) {
        const body = await result.json().catch(() => ({}));
        throw new Error(typeof body.detail === 'string' ? body.detail : '导出失败，请重试');
      }
      const url = URL.createObjectURL(await result.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = '员工档案导出-含敏感字段.xlsx';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      sensitiveExportDialog.value.close();
    } catch (error) {
      sensitiveExportError.value = error.message;
    } finally {
      exportingSensitive.value = false;
    }
  }

  return {
    importBatches, importBatch, importLoading, importDetailLoading, importError, importNotice, importFile, importFileInput,
    importSubmitting, importReviewing, importNote, importPage, importPageCount, importLine, importCorrection,
    loadImports, loadImportBatch, stageImport, decideImport, saveImportCorrection,
    selectImportFile: event => { importFile.value = event.target.files[0] ?? null; },
    importStatus: status => statuses[status] ?? status,
    importAction: action => actions[action] ?? action,
    importCounts: ({ counts, status }) => `新增 ${counts.create} · 修改 ${counts.update} · 无变化 ${counts.unchanged}`
      + (counts.invalid ? ` · ${status === 'approved' ? '已跳过' : '待修正'} ${counts.invalid} 行` : ''),
    excelTemplatePath: archivePath('api/employees/excel/template'),
    excelSamplePath: archivePath('api/employees/excel/sample'),
    excelExportPath: archivePath('api/employees/excel/export'),
    sensitiveExportDialog, exportPurpose, exportingSensitive, sensitiveExportError, beginSensitiveExport, downloadSensitiveExport,
    protectSensitiveExportDialog: event => { if (exportingSensitive.value) event.preventDefault(); },
  };
}
