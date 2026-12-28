import { contextHash } from '../../customer-ai-context.mjs';
import { reply } from '../../core/http.mjs';
import { filterFinancial } from '../../customer-finance.mjs';
import { authorizeWrite, boundedText, fields, invalid, jsonBody, missing, versionConflict, wrongMethod } from './shared.mjs';
import { recordView, viewSnapshot } from './view-audit.mjs';

export function createProfileRoute({storage,dossiers,now,gradeView,recordingLinks}) {
  const facts=dossiers?.customerFacts;
  return async function profile(request,identity,id,review,query={}) {
    if (request.method!==(review?'POST':'GET')) throw wrongMethod();
    let input;
    if (review) {
      authorizeWrite(storage.getCustomer(id)?.body,identity);
      const body=await jsonBody(request);
      fields(body,['version','id','decision','requestId',...(body.decision==='correct'?['value']:[])]);
      if (!['accept','reject','correct'].includes(body.decision)) throw invalid();
      input={actor:identity.actor.realActorId,decision:body.decision};
      if (body.decision==='correct') input.value=boundedText(body.value,240,true);
      for (const key of ['version','id','requestId']) input[key]=boundedText(body[key],128);
    }
    return viewSnapshot(storage,()=>{
      identity.actor.assertCurrent();
      const lead=storage.getCustomer(id)?.body;
      const access=identity.customerAccess.snapshot(identity).access(lead);
      if (!access || !facts?.enabled(lead)) throw missing();
      if (review) {
        authorizeWrite(lead,identity);
        const receipts=storage.doc('profile-correction-receipts');
        const key=contextHash([identity.actor.tenantId,id,input.actor,input.requestId]);
        if (input.decision==='correct') {
          const current=dossiers.view(lead);
          if (facts.reviewedRequest(lead,input)) return versionConflict(current.version);
          const signature=contextHash([input.version,input.id,input.value]);
          const receipt=receipts.get(key);
          if (receipt && receipt.signature!==signature) return versionConflict(current.version);
          if (!receipt) {
            if (input.version!==current.version) return versionConflict(current.version);
            const fact=current.evidence.find(item=>item.id===input.id);
            if (!fact || current.fields[fact.field]?.manual || fact.legacy || fact.field==='contact' || fact.action || fact.visit) throw invalid();
            // Use the existing audited manual override so subsequent extraction cannot overwrite it.
            const values=[...new Set(current.fields[fact.field].items.filter(i=>i.value!==fact.value).map(i=>i.interpretation||i.value))];
            if (input.value) values.push(input.value);
            const value=values.join('；');
            if (value.length>800) throw invalid();
            dossiers.edit(lead,input.actor,{version:current.version,changes:{[fact.field]:{value}}});
            receipts.set(key,{customerId:id,signature});
          }
        } else if (receipts.get(key) || !facts.review(lead,input,dossiers.view)) return versionConflict(dossiers.view(lead).version);
      } else recordView(storage,identity,id,access,'detail','',now());
      const {fields:values,version,progress,changes}=dossiers.view(lead);
      if (query.evidenceId===undefined && Object.keys(query).length) throw invalid();
      if (query.evidenceId!==undefined) {
        const offset=Number(query.offset??0);
        if (!Number.isSafeInteger(offset) || Math.abs(offset)>50000 || offset%5) throw invalid();
        if (query.version!==version) return versionConflict(version);
        const turns=facts.turnsFor(lead);
        const target=turns.find(t=>t.evidenceId===query.evidenceId);
        if (!target) throw missing();
        const linked=Object.values(values).some(field=>[...field.items,...field.candidates,field.withdrawn]
          .some(row=>row?.evidenceId===target.evidenceId));
        // The coach can also cite a verified customer turn with no portrait entry.
        if (!linked && !target.confirmed && gradeView?.(lead)?.reviewHint?.evidenceId!==target.evidenceId) throw missing();
        const same=turns.filter(t=>t.kind===target.kind && (t.kind==='chat' || t.sourceId===target.sourceId));
        const index=same.indexOf(target), center=index+offset;
        const rows=same.slice(Math.max(0,center-2),Math.max(0,center+3)).map(t=>({
          text:t.text, speaker:t.location.name || t.role || t.speaker, hit:t===target, at:t.at
        }));
        const audio=target.kind==='recording' && recordingLinks?.list(lead,identity).find(r=>r.recordingId===target.sourceId);
        return reply(200,filterFinancial({rows,before:center>2,after:center+3<same.length,
          ...(audio && {audio:{id:target.sourceId,url:audio.mediaUrl,start:target.location.startSec||0,end:target.location.endSec}})},access));
      }
      const groups=Object.fromEntries(Object.entries(facts.groups).map(([name,keys])=>[name,
        Object.fromEntries(keys.map(key=>[key,values[key]]))]));
      const grade=gradeView?.(lead);
      return reply(200,filterFinancial({id,version,groups,progress,changes,grade},access));
    });
  };
}
