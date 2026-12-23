import { redactConversationText } from './sales-grading.mjs';

export function callBackground(slot) {
  const state = { failed:'转写失败', processing:'等待转写', none:'无录音', noted:'仅有销售速记' }[slot.status] || '待补录音';
  return slot.channel + (slot.status === 'ready' ? '' : '（' + state + '，通话原话未知，不推断约定）') +
    (slot.note ? '。销售转述，不能作为客户原话：' + redactConversationText(slot.note) : '');
}

// Put links at the anchor without changing timestamps or the attribution of a call.
export function callSequence(chats, message, call) {
  const rows = [];
  for (const [index,chat] of chats.entries()) {
    const positions = chat.positions || [];
    const append = slot => rows.push(...call(slot,chat,index));
    positions.filter(s => s.side === 'before').forEach(append);
    if (chat.kind !== 'call') rows.push(...message(chat,index));
    positions.filter(s => s.side !== 'before').forEach(append);
  }
  return rows;
}

export function coachSequence(chats, recordings) {
  const linked = new Set(chats.flatMap(m => (m.positions || []).flatMap(s => s.recordingIds)));
  const available = new Map(recordings.filter(r => r.state === 'ready' && !r.revokedAt && !r.speakerReviewPending).map(r => [r.id,r]));
  const timeline=chats.slice();
  for(const rec of [...available.values()].reverse()) {
    if(!rec.transcript?.reviewed || linked.has(rec.id))continue;
    linked.add(rec.id);
    const i=timeline.findIndex(m=>Date.parse(m.at)>Date.parse(rec.occurredAt));
    timeline.splice(i<0?timeline.length:i,0,{kind:'call',at:rec.occurredAt,positions:[{
      side:'at',id:rec.id,at:rec.occurredAt,channel:rec.kind==='markdown'?'转写文档':'通话录音',status:'ready',recordingIds:[rec.id]}]});
  }
  const messages = callSequence(timeline, row => [row], slot => {
    const excerpts = slot.recordingIds.flatMap(id => {
      const rec = available.get(id);
      if (!rec) return [];
      const transcript = rec.transcript || {};
      const turns = (transcript.segments || []).filter(t => t?.text?.trim()).map(t => {
        const speaker = /^(客户|customer)$/i.test(t.speaker) ? '客户' : /^(销售|sales|agent)$/i.test(t.speaker) ? '销售' : '身份未知';
        const person=t.name?[t.name,t.side,t.job,t.primary?'客户本人':''].filter(Boolean).join(' · '):speaker;
        return person + '：' + t.text;
      });
      const text = turns.join(' / ') || '身份未知：' + (transcript.text || transcript.summary || '');
      if(transcript.reviewed && !turns.length)return [];
      const provenance=rec.kind==='markdown'?'MD 导入，只有核对过的客户本人原话可用于评级。':'';
      return [provenance+redactConversationText(text.length > 1500 ? text.slice(0,650) + '…节选…' + text.slice(-800) : text)];
    });
    return [{ at:slot.at, direction:'system', id:slot.id, text:'【' + callBackground(slot) + '】' +
      (excerpts.join(' / ').slice(0,2500) || (slot.status === 'ready' ? '未取得转写，不推断内容' : '')) }];
  });
  return { messages, linked };
}
