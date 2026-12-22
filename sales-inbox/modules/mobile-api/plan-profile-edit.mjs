import { RequestError } from '../../core/request-error.mjs';
import { DossierError } from '../../customer-dossier.mjs';
import { brief } from '../../customer-fact-materials.mjs';
import { redactFollowupText } from '../../sales-grading.mjs';
import { fingerprint } from './followup-plan-store.mjs';
import { customerProfile } from './followup-plan-profile.mjs';
import { authorizeWrite, boundedText, containsContact, fields, invalid } from './shared.mjs';

// Company, city and three business fields use the existing dossier and its
// correction log. A preferred contact window is separate from permission to
// contact a customer. It never edits or suppresses a formal restriction.
const keys = { city:'region', org:'company', need:'focus', worry:'concerns', buyer:'decision' };
const periods = ['上午方便联系','午休后方便联系','下午方便联系','晚上方便联系','工作日方便联系','周末方便联系'];
const preferenceStore = storage => storage.doc('a-followup-preferences-v1');
const keyFor = (tenant,lead) => JSON.stringify([tenant,lead.wecom.corpId,lead.id]);
const conflict = () => new RequestError(409, '画像刚被更新，请核对最新内容。', { code:'PROFILE_CHANGED' });

export function correctedOrganizations(db, ids) {
  if (!ids.length) return new Map();
  const entries = db.prepare(`SELECT key,body->>'$.overrides.company.value' AS org
    FROM documents WHERE namespace='customer-dossiers' AND key IN (SELECT value FROM json_each(?))
    AND body->>'$.overrides.company.value' IS NOT NULL`).all(JSON.stringify(ids));
  return new Map(entries.map(row => [row.key,redactFollowupText(row.org,120)]));
}

function snapshot(storage, tenant, lead, dossiers, restriction) {
  const key = keyFor(tenant,lead);
  const manual = preferenceStore(storage).get(key);
  let view;
  try { view = dossiers?.view(lead); } catch { /* Continue to show the verified parts of this profile. */ }
  const result = customerProfile(lead, view && { view: () => view });
  const { profile, profileSources } = result;
  if (view?.fields) result.profileTopics = [brief(view.fields.business),brief(view.fields.scale,'scale')]
    .filter(Boolean).map(value => redactFollowupText(value,80));
  const official = profile.preference;
  const blocked = restriction && restriction !== 'text';
  const textOnly = restriction === 'text' || /只.*(?:微信|文字|短信)|(?:不要|不接|别打).*电话/.test(official);
  const channels = textOnly ? ['微信文字优先'] : ['微信文字优先','电话优先'];
  const selected = manual?.value;
  if (selected && !blocked && !(textOnly && selected.channel === '电话优先')) {
    profile.preference = [selected.channel,selected.period].filter(Boolean).join(' · ');
    profileSources.preference = { source:'销售手动确认', at:manual.at, excerpt:'', underlying:official };
  }
  const version = fingerprint([tenant, lead.id, lead.owner?.id, view?.version, official, profile.org, manual?.revision, restriction]);
  const editable = view?.version ? Object.keys(keys) : [];
  if (!blocked) editable.push('preference');
  const profileEdit = { version, editable, periods, channels,
    manual: [...Object.entries(keys).filter(([,source]) => view?.fields?.[source]?.manual).map(([field]) => field),
      ...(selected ? ['preference'] : [])],
    ...(selected && { selected }) };
  return { result, profileEdit, key, view };
}

export function workbenchProfile(storage,tenant,lead,dossiers,restriction,canEdit) {
  const { result, profileEdit } = snapshot(storage,tenant,lead,dossiers,restriction);
  return canEdit ? { ...result,profileEdit } : result;
}

export function editWorkbenchProfile({ storage, identity, lead, dossiers, queueDossier, restriction, body, at }) {
  const { actor } = identity;
  const authorize = row => authorizeWrite(row,identity,'/followups');
  authorize(lead);
  fields(body,['version','field','value','restore']);
  const { field,version,restore,value } = body;
  if (typeof field !== 'string' || typeof version !== 'string' || !version ||
      (restore !== undefined && restore !== true) || (restore === true) === (value !== undefined)) throw invalid();
  const { profileEdit, key, view } = snapshot(storage,actor.tenantId,lead,dossiers,restriction);
  if (version !== profileEdit.version) throw conflict();
  if (!profileEdit.editable.includes(field) || restore && !profileEdit.manual.includes(field)) throw invalid();
  storage.doc('portrait-edit-rate').update(actor.realActorId,(times=[]) => {
    const recent = times.filter(t => t > at - 60000);
    if (recent.length >= 30) throw new RequestError(429,'画像修改过于频繁',{code:'RATE_LIMITED'});
    return [...recent,at];
  });
  if (field === 'preference') {
    if (!restore) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
      fields(value,['channel','period']);
      if (!(value.channel || value.period) || value.channel !== '' && !profileEdit.channels.includes(value.channel) ||
          value.period !== '' && !periods.includes(value.period)) throw invalid();
    }
    preferenceStore(storage).update(key,(old={}) => {
      const next = { revision:(old.revision || 0)+1, actor:actor.realActorId, at:new Date(at).toISOString(),
        value:restore ? null : { channel:value.channel, period:value.period } };
      return { ...next, changes:[...(old.changes || []),next].slice(-50) };
    });
  } else {
    const correction = restore ? { restore:true } : { value:boundedText(value,60) };
    if (!restore && (containsContact(correction.value) || /[\r\n]/.test(correction.value))) throw invalid();
    try {
      dossiers.edit(lead,actor.realActorId,{version:view.version,changes:{ [keys[field]]:correction }},authorize);
    } catch (error) {
      if (error instanceof DossierError && error.status === 409) throw conflict();
      throw error;
    }
    if (queueDossier) storage.read(db => queueDossier(lead.id,db));
  }
  return workbenchProfile(storage,actor.tenantId,lead,dossiers,restriction,true);
}
