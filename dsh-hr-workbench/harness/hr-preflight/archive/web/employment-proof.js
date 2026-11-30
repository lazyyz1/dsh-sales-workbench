import { computed, nextTick, ref } from '../vue.js';

const proofLabels = { 'employment-proof': '在职证明', 'departure-proof': '离职证明' };

/** Preview and archive a Word proof for the selected employee. */
export function useEmploymentProof({ api, endpoint, onIssued }) {
  const proofDialog = ref(null);
  const proofTarget = ref(null);
  const proofCompany = ref('');
  const proofPreview = ref(null);
  const proofDocument = ref(null);
  const proofError = ref('');
  const proofBusy = ref(false);
  const proofKind = ref('employment-proof');
  const proofTitle = computed(() => proofLabels[proofKind.value]);

  async function beginProof(employee, kind = 'employment-proof') {
    proofTarget.value = employee;
    proofKind.value = kind;
    proofCompany.value = employee.details?.company ?? '';
    proofPreview.value = null;
    proofDocument.value = null;
    proofError.value = '';
    await nextTick();
    proofDialog.value.showModal();
  }

  async function requestProof() {
    if (proofBusy.value || proofDocument.value) return;
    proofBusy.value = true;
    proofError.value = '';
    const employee = proofTarget.value;
    const snapshot = proofPreview.value;
    const step = snapshot ? 'confirm' : 'preview';
    const payload = snapshot ? {
      company: snapshot.company, issued_on: snapshot.issued_on, employee_revision: snapshot.employee_revision,
      template_version: snapshot.template_version, confirmation: snapshot.confirmation,
    } : { company: proofCompany.value.trim() };
    try {
      const response = await api(endpoint(employee, `${proofKind.value}/${step}`), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      });
      if (snapshot) {
        proofDocument.value = response.document;
        void onIssued(employee, response.duplicate, proofTitle.value);
      } else {
        proofPreview.value = response;
      }
      await nextTick();
      proofDialog.value.querySelector(snapshot ? '[data-proof-download]' : '[data-proof-preview]')?.focus();
    } catch (error) {
      proofError.value = error.message;
    } finally {
      proofBusy.value = false;
    }
  }

  async function backToProofForm() {
    proofPreview.value = null;
    proofError.value = '';
    await nextTick();
    proofDialog.value.querySelector('input')?.focus();
  }

  return { proofDialog, proofTarget, proofCompany, proofPreview, proofDocument, proofError, proofBusy, proofTitle,
    beginProof, requestProof, backToProofForm, protectProofDialog: event => { if (proofBusy.value) event.preventDefault(); } };
}
