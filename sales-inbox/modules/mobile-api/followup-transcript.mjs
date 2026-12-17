import { materialRows, reviewVersion } from '../merge/speaker-store.mjs';
import { reply } from '../../core/http.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { redactFollowupText } from '../../sales-grading.mjs';
import { authorizeWrite, fields, invalid, jsonBody, missing, parameters, readOnly, wrongMethod } from './shared.mjs';
import { mayReadPlans } from './followup-plan-board.mjs';
import { recordView, viewSnapshot } from './view-audit.mjs';

const PAGE = 24;
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id);

// Do not deliver raw ASR bodies in the customer list or the evidence feed.
// Each explicit read is re-authorized and scoped to a recording revision.
export function createFollowupTranscript({ storage, now, recordings }) {
  return async (request,identity,params,customerId) => {
    const { actor } = identity;
    const tenant = actor.tenantId;
    function access(lead) {
      actor.assertCurrent();
      const scope = identity.customerAccess.snapshot(identity).access(lead);
      if (!mayReadPlans(actor,lead,scope)) throw missing();
      return scope;
    }
    function writable(lead,scope) {
      return scope.canEdit && !scope.readOnly && lead.owner?.id === actor.realActorId;
    }
    if (request.method === 'POST') {
      parameters(params,[]);
      const body = await jsonBody(request);
      fields(body,['recordingId','version','action']);
      const { recordingId, version } = body;
      if (!validId(recordingId) || body.action !== 'retry' || !Number.isSafeInteger(version) || version < 0) throw invalid();
      const authorize = lead => {
        if (!writable(lead,access(lead))) throw readOnly();
        authorizeWrite(lead,identity,'/recordings');
      };
      authorize(storage.getCustomer(customerId)?.body);
      return reply(200,recordings.retryForCustomer({customerId,recordingId,version,actor,tenant,authorize}));
    }
    if (request.method !== 'GET') throw wrongMethod();
    const { recordingId, offset='0', version } = parameters(params,['recordingId','offset','version']);
    if (!validId(recordingId) || !/^(0|[1-9]\d{0,4})$/.test(offset) || +offset > 20000 ||
        (version !== undefined && !/^\d{1,10}$/.test(version)) || (+offset && version === undefined)) throw invalid();
    return viewSnapshot(storage,()=>{
      const lead = storage.getCustomer(customerId)?.body;
      const permission = access(lead);
      const raw = storage.read(db=>db.prepare('SELECT body FROM phone_recordings WHERE tenant=? AND customer_id=? AND recording_id=?')
        .get(tenant,customerId,recordingId));
      const scope={tenantId:tenant,corpId:lead.wecom?.corpId,customerId};
      const row = raw ? JSON.parse(raw.body) : recordingId.startsWith('md-') &&
        storage.read(db=>materialRows(db,scope,true).find(doc=>doc.id===recordingId));
      if (!row || row.id !== recordingId || row.customerId !== customerId || row.revokedAt || (row.tenant && row.tenant !== tenant)) throw missing();
      const current = row.transcriptVersion ?? 0;
      if (version !== undefined && +version !== current) {
        throw new RequestError(409,'转写已更新，请重新打开。',{code:'TRANSCRIPT_CHANGED'});
      }
      const review=row.state==='ready' && storage.read(db=>reviewVersion(db,scope,recordingId,current));
      const rawLines = review ? review.lines : row.state === 'ready' ? (row.transcript?.segments?.length ? row.transcript.segments :
        row.transcript?.text ? [{text:row.transcript.text}] : []) : [];
      const lines = rawLines.slice(+offset,+offset+PAGE).map((segment,i)=>{
        const text = redactFollowupText(segment.text,review ? 12000 : 900);
        return {index:i+(+offset), text, truncated:String(segment.text || '').length>900,
          ...(row.speakerReviewPending && {name:'发言人'+(segment.speakerId??'待确认'),side:'待确认'}),
          ...(review && {name:segment.name,side:segment.side,job:segment.job,scene:segment.scene,label:segment.label,primary:segment.primary}),
          speaker:row.speakerReviewPending?'说话人待核对':review ? (segment.side==='我方'?'销售':segment.side==='客户方'?'客户':'说话人待核对') :
            ['客户','销售'].includes(segment.speaker) ? segment.speaker : '说话人待核对',
          startSec:Number.isFinite(segment.startSec) ? segment.startSec : null,
          endSec:Number.isFinite(segment.endSec) ? segment.endSec : null};
      });
      // Only page boundaries travel with the text. Seeking across a long call
      // costs one authorized page read instead of walking every prior page.
      const pageStarts = [];
      for (let i=0; i<rawLines.length; i+=PAGE) pageStarts.push(rawLines[i].startSec ?? null);
      const next = +offset + lines.length;
      recordView(storage,identity,customerId,permission,'recording',recordingId,now());
      return reply(200,{ recordingId, state:row.state, version:current,
        ...(row.speakerReviewPending && {speakerReviewPending:true}),
        ...(row.state==='ready' && writable(lead,permission) && {canReview:true}),
        ...(review && {reviewed:true,kind:row.kind || 'audio',title:review.title}), occurredAt:row.occurredAt, lines, total:rawLines.length,
        pageStarts, pageSize:PAGE, duration:Number.isFinite(row.duration) ? row.duration : null,
        nextOffset:next<rawLines.length ? next : null, asrConfigured:Boolean(recordings.asrConfigured),
        canRetry:row.state === 'failed' && Boolean(recordings.asrConfigured) && writable(lead,permission) });
    });
  };
}
