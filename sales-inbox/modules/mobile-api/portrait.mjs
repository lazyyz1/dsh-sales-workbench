import { filterFinancial } from '../../customer-finance.mjs';
import { DossierError } from '../../customer-dossier.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { reply } from '../../core/http.mjs';
import { portraitDossierKey, projectPortrait } from '../crm-v2/portrait.mjs';
import { authorizeWrite, boundedText, fields, invalid, jsonBody, missing, object, wrongMethod } from './shared.mjs';
import { recordView, viewSnapshot } from './view-audit.mjs';

function editInput(body) {
  fields(body, ['version', 'changes']);
  if (typeof body.version !== 'string' || !body.version || !object(body.changes) || !Object.keys(body.changes).length) throw invalid();
  const changes = {};
  for (const [key, item] of Object.entries(body.changes)) {
    const source = portraitDossierKey(key);
    if (!source || !object(item) || Object.keys(item).length !== 1) throw invalid();
    if (item.restore === true) changes[source] = { restore: true };
    else if (typeof item.value === 'string') changes[source] = { value: boundedText(item.value.trim(), 60) };
    else throw invalid();
  }
  return { version: body.version, changes };
}

export function createPortraitRoute({ storage, dossiers, queueDossier, now }) {
  function requireDossiers() {
    if (!dossiers) throw new RequestError(404, '客户档案尚未启用', { code: 'DOSSIER_DISABLED' });
    return dossiers;
  }
  return async (request, identity, id) => {
    if (request.method === 'GET') return viewSnapshot(storage, () => {
      identity.actor.assertCurrent();
      const lead = storage.getCustomer(id)?.body;
      const access = identity.customerAccess.snapshot(identity).access(lead);
      if (!access) throw missing();
      const portrait = projectPortrait(requireDossiers().view(lead));
      recordView(storage, identity, id, access, 'detail', '', now());
      return reply(200, filterFinancial(portrait,access));
    });
    if (request.method !== 'POST') throw wrongMethod();
    const authorize = lead => {
      authorizeWrite(lead, identity);
    };
    storage.transaction(() => {
      authorize(storage.getCustomer(id)?.body);
      requireDossiers();
      const time = now();
      storage.doc('portrait-edit-rate').update(identity.actor.realActorId, (times = []) => {
        const recent = times.filter(at => at > time - 60_000);
        if (recent.length >= 30) throw new RequestError(429, '画像修改过于频繁', { code: 'RATE_LIMITED' });
        return [...recent, time];
      });
    });
    const input = editInput(await jsonBody(request));
    return storage.transaction(() => {
      const lead = storage.getCustomer(id)?.body;
      const actor = identity.actor.realActorId;
      let edited;
      try {
        edited = dossiers.edit(lead, actor, input, authorize);
      } catch (error) {
        if (error instanceof DossierError && error.status === 409) {
          throw new RequestError(409, error.message, { code: 'VERSION_CONFLICT' });
        }
        throw error;
      }
      storage.read(db => queueDossier(id, db));
      return reply(200, projectPortrait(edited));
    });
  };
}
