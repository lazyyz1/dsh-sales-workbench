import { readFileSync } from 'node:fs';
import { readStandaloneRollout } from './standalone-rollout-file.mjs';
import { normalizeStandaloneRollout } from './standalone-rollout.mjs';

// The visual roster has no authority over roles, business flags or host selection.
// No roster (including a failed update) means the pre-V10 layout.
export function officeUiSelector(env, source) {
  const roster = source ?? readStandaloneRollout({
    DSH_OFFICE_STANDALONE_ROLLOUT:env.DSH_OFFICE_V10_ROLLOUT,
    DSH_OFFICE_STANDALONE_ROLLOUT_FILE:env.DSH_OFFICE_V10_ROLLOUT_FILE,
  });
  function selected(identity, surface) {
    if (!roster || !identity?.tenantId || !identity.personId) return false;
    try {
      const list = normalizeStandaloneRollout(typeof roster === 'function' ? roster() : roster);
      return list.tenantId === identity.tenantId && list[surface].includes(identity.personId);
    } catch { return false; }
  }
  return { configured: Boolean(roster), selected };
}

const read = path => readFileSync(new URL(path,import.meta.url),'utf8');
export function classicDocument(html, css) {
  return html.replace(/<style>[\s\S]*?<\/style>/, () => '<style>\n' + read(css) + '</style>');
}

// A single document selects both the CSS and the component tree. Never
// replace the document in a live iframe while a draft or upload is in flight.
let salesPages;
export function salesDocument(v10) {
  if (!salesPages) {
    const page = read('../../sales-inbox/sales-team.html');
    salesPages = {
      classic:classicDocument(page, '../../sales-inbox/sales-team-classic.css'),
      modern:page.replace('<html ', '<html data-office-ui="v10" '),
    };
  }
  return v10 ? salesPages.modern : salesPages.classic;
}
