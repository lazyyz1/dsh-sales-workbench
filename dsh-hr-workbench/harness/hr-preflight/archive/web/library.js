import { computed, nextTick, ref } from '../vue.js';

/** Keep library filters and office uploads local to the unified document view. */
export function useLibrary({ api, archivePath, categories }) {
  const libraryItems = ref([]);
  const libraryQuery = ref('');
  const libraryCategory = ref('');
  const libraryEmployee = ref('');
  const libraryLoading = ref(true);
  const libraryError = ref('');
  const libraryNotice = ref('');
  const libraryIncomplete = ref(false);
  const officeCategories = ref([]);
  const officeDialog = ref(null);
  const officeCategory = ref('');
  const officeFile = ref(null);
  const officeSaving = ref(false);
  const officeError = ref('');
  const documentDialog = ref(null);
  const documentTarget = ref(null);
  const documentCategory = ref('');
  const documentVoiding = ref(false);
  const documentReason = ref('');
  const documentBusy = ref(false);
  const documentError = ref('');

  const documentCategories = computed(() => documentTarget.value?.employee_id ? categories.value : officeCategories.value);

  const libraryCategories = computed(() => [...new Set(libraryItems.value.map(item => item.category))]
    .sort((a, b) => a.localeCompare(b, 'zh-CN')));
  const visibleLibrary = computed(() => {
    const query = libraryQuery.value.trim().toLowerCase();
    return libraryItems.value.filter(item => (!libraryCategory.value || item.category === libraryCategory.value)
      && (!libraryEmployee.value || item.employee_id === libraryEmployee.value)
      && [item.title, item.employee_name, item.employee_number].some(value => value?.toLowerCase().includes(query)))
      .sort((a, b) => Number(!a.employee_id) - Number(!b.employee_id)
        || (b.saved_at ?? '').localeCompare(a.saved_at ?? ''));
  });

  async function loadLibrary() {
    libraryLoading.value = true;
    libraryError.value = '';
    try {
      const result = await api(archivePath('api/workbench/library'));
      libraryItems.value = result.items;
      officeCategories.value = result.office_categories;
      libraryIncomplete.value = result.incomplete;
    } catch (error) {
      libraryError.value = error.message;
    } finally {
      libraryLoading.value = false;
    }
  }

  async function beginOfficeUpload() {
    officeCategory.value = officeCategories.value[0] ?? '';
    officeFile.value = null;
    officeError.value = '';
    await nextTick();
    officeDialog.value.querySelector('input[type=file]').value = '';
    officeDialog.value.showModal();
  }

  async function saveOfficeFile() {
    if (officeSaving.value || !officeFile.value) return;
    officeSaving.value = true;
    officeError.value = '';
    try {
      const body = new FormData();
      body.set('category', officeCategory.value);
      body.set('file', officeFile.value);
      const { item, duplicate } = await api(archivePath('api/workbench/library/office'), { method: 'POST', body });
      officeDialog.value.close();
      libraryNotice.value = duplicate ? '这份办公资料已在库中' : `已上传「${item.title}」`;
      libraryQuery.value = '';
      libraryEmployee.value = '';
      libraryCategory.value = item.category;
      await loadLibrary();
    } catch (error) {
      officeError.value = error.message;
    } finally {
      officeSaving.value = false;
    }
  }

  async function beginDocumentManagement(item) {
    documentTarget.value = item;
    documentCategory.value = item.category;
    documentError.value = '';
    documentReason.value = '';
    documentVoiding.value = false;
    await nextTick();
    documentDialog.value.showModal();
  }

  async function changeDocument() {
    if (documentBusy.value) return;
    const item = documentTarget.value;
    const voiding = documentVoiding.value;
    const action = voiding ? 'void' : 'category';
    const payload = voiding ? { reason: documentReason.value.trim() } : { category: documentCategory.value };
    documentBusy.value = true;
    documentError.value = '';
    try {
      await api(archivePath(`api/workbench/library/documents/${item.id}/${action}`), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ revision: item.revision, ...payload }),
      });
      documentDialog.value.close();
      libraryNotice.value = voiding ? `已作废「${item.title}」` : `已将「${item.title}」移至${payload.category}`;
      if (!voiding && libraryCategory.value) libraryCategory.value = payload.category;
      await loadLibrary();
    } catch (error) {
      documentError.value = error.message;
    } finally {
      documentBusy.value = false;
    }
  }

  function setDocumentVoiding(value) {
    documentVoiding.value = value;
    documentError.value = '';
    void nextTick(() => documentDialog.value.querySelector(value ? 'textarea' : 'select').focus());
  }

  return {
    libraryQuery, libraryCategory, libraryEmployee, libraryLoading, libraryError, libraryNotice, libraryIncomplete,
    libraryCategories, visibleLibrary, loadLibrary, officeCategories, officeDialog, officeCategory, officeFile,
    officeSaving, officeError, beginOfficeUpload, saveOfficeFile,
    documentDialog, documentTarget, documentCategory, documentCategories, documentVoiding, documentReason, documentBusy,
    documentError, beginDocumentManagement, changeDocument, setDocumentVoiding,
    protectDocumentDialog: event => { if (documentBusy.value) event.preventDefault(); },
    selectOfficeFile: event => { officeFile.value = event.target.files[0] ?? null; },
    protectOfficeDialog: event => { if (officeSaving.value) event.preventDefault(); },
  };
}
