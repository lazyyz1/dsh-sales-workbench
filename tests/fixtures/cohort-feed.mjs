import { prefixHash } from '../../sales-inbox/modules/intake-master/schema.mjs';

export function feed(keys=['mine','mine2','peer','restricted']) {
  const entry='2026-12-23T06:00:00Z';
  const events = [];
  for (const externalId of ['begin',...keys,'end']) {
    const seq=events.length+1, eventKey='evt-'+externalId;
    const occurredAt=externalId==='begin'?'2026-12-21T07:00:00Z':externalId==='end'?'2026-12-24T13:55:00Z':entry;
    events.push({seq,eventKey,eventVersion:2,corpId:'wwSynthetic',externalId,followUserId:externalId==='peer'?'peer':'seller',
      occurredAt,createdAt:occurredAt,enteredAt:occurredAt,relationEpoch:1,addWay:1,timeProvisional:false,
      type:occurredAt===entry?'added':'profile_updated',stateChanged:occurredAt===entry,
      prefixHash:prefixHash(events.at(-1)?.prefixHash??'',seq,eventKey)});
  }
  return {ownedCorpIds:['wwSynthetic'], fetchEvents:async ({afterSeq})=>({
    instanceEpoch:'fixture',watermark:events.length,checkpointSeq:afterSeq,checkpointEventKey:events[afterSeq-1]?.eventKey,
    checkpointPrefixHash:events[afterSeq-1]?.prefixHash,events:events.slice(afterSeq),
  })};
}
