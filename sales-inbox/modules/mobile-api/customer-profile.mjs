import { reply } from '../../core/http.mjs';
import { filterFinancial } from '../../customer-finance.mjs';
import { authorizeWrite, boundedText, fields, invalid, jsonBody, missing, versionConflict, wrongMethod } from './shared.mjs';
import { recordView, viewSnapshot } from './view-audit.mjs';

export function createProfileRoute({storage,dossiers,now,gradeView}) {
  const facts=dossiers?.customerFacts;
  return async function profile(request,identity,id,review) {
    if (request.method!==(review?'POST':'GET')) throw wrongMethod();
    let input;
    if (review) {
      authorizeWrite(storage.getCustomer(id)?.body,identity);
      const body=await jsonBody(request);
      fields(body,['version','id','decision','requestId']);
      if (!['accept','reject'].includes(body.decision)) throw invalid();
      input={actor:identity.actor.realActorId,decision:body.decision};
      for (const key of ['version','id','requestId']) input[key]=boundedText(body[key],128);
    }
    return viewSnapshot(storage,()=>{
      identity.actor.assertCurrent();
      const lead=storage.getCustomer(id)?.body;
      const access=identity.customerAccess.snapshot(identity).access(lead);
      if (!access || !facts?.enabled(lead)) throw missing();
      if (review) {
        authorizeWrite(lead,identity);
        if (!facts.review(lead,input,dossiers.view)) return versionConflict(dossiers.view(lead).version);
      } else recordView(storage,identity,id,access,'detail','',now());
      const {fields:values,version,progress,changes}=dossiers.view(lead);
      const groups=Object.fromEntries(Object.entries(facts.groups).map(([name,keys])=>[name,
        Object.fromEntries(keys.map(key=>[key,values[key]]))]));
      const grade=gradeView?.(lead);
      return reply(200,filterFinancial({id,version,groups,progress,changes,grade},access));
    });
  };
}
