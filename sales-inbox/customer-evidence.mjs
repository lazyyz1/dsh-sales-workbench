import { callBackground, callSequence } from './call-context.mjs';
import { legacyArchiveActor } from './followup-events.mjs';
import { factEvidence } from './business-facts.mjs';
import { contextHash } from './customer-ai-context.mjs';
import { redactConversationText } from './sales-grading.mjs';
import { projectionValue } from './store/projection.mjs';

const noRecordings = Object.freeze([]);
const occurredAt = event => event.occurredAt || event.at;
const minute = at => Math.floor(Date.parse(at) / 60000);
const callKey = event => event.callId || event.id || contextHash([occurredAt(event), event.actor, event.text]);
const isManual = event => event.type === 'follow' && !event.revokedAt && event.actor !== legacyArchiveActor;
const speakerRole = speaker => {
  if (/^(?:客户|customer)$/i.test(speaker)) return '客户';
  if (/^(?:销售|sales|agent)$/i.test(speaker)) return '销售';
  return '未知';
};

/** Raw source adapters and a conservative cross-source projection for one customer. */
export function customerEvidence(lead, readMessages, readRecordings) {
  const chats = readMessages?.(lead) ?? lead.profile?.chats ?? [];
  const recordings = readRecordings?.(lead) ?? noRecordings;
  return projectionValue([customerEvidence, lead, chats, recordings], () => projectEvidence(lead, chats, recordings));
}

function projectEvidence(lead, chats, recordings) {
  const manual = (lead.events || []).filter(isManual);
  const manualCalls = manual.filter(event => event.channel === '电话');
  const byManualId = new Map(manualCalls.filter(row => row.id).map(row => [row.id, row]));
  const originals = manualCalls.filter(row => !row.sourceEventId || !byManualId.has(row.sourceEventId));
  const manualByMinute = Map.groupBy(originals, row => minute(occurredAt(row)));
  const active = recordings.filter(row => !row.revokedAt && row.kind!=='markdown');
  const calls = [];
  const recordingsByCall = Map.groupBy(active, row => row.callId);
  const byMinute = Map.groupBy([...recordingsByCall.values()], rows => minute(rows[0].occurredAt));
  const linked = new Set();
  for (const [callId, rows] of recordingsByCall) {
    const first = rows[0];
    const time = minute(first.occurredAt);
    const candidates = manualByMinute.get(time) || [];
    // Explicit links can resolve ambiguous minutes. Infer a link only when it is one-to-one.
    const manualCallId = rows.find(row => row.manualCallId)?.manualCallId;
    const explicit = manualCallId && manualCalls.find(row => callKey(row) === manualCallId || row.id === manualCallId);
    const match = explicit || (candidates.length === 1 && byMinute.get(time).length === 1 ? candidates[0] : null);
    const root = match && (byManualId.get(match.sourceEventId) || match);
    const notes = root ? manualCalls.filter(row => row === root || root.id && row.sourceEventId === root.id) : [];
    for (const item of notes) linked.add(item);
    calls.push({ callId, occurredAt: first.occurredAt, businessOwner: first.businessOwner, recordings: rows, notes });
  }
  for (const row of originals) {
    if (!linked.has(row)) calls.push({ callId: callKey(row), occurredAt: occurredAt(row), businessOwner: row.businessOwner,
      recordings: [], notes: manualCalls.filter(item => item === row || row.id && item.sourceEventId === row.id) });
  }
  const recordingSources = transcriptSources(recordings);
  return { chats, manual, calls, recordings:recordings.filter(row=>row.kind!=='markdown'), recordingSources };
}

export function transcriptSources(recordings = []) {
  return recordings.filter(row => row.state === 'ready' && !row.revokedAt && !row.speakerReviewPending).flatMap(recording => {
    const segments = recording.transcript?.segments;
    const lines = Array.isArray(segments) && segments.some(part => part?.text?.trim()) ? segments :
      recording.transcript?.text?.trim() ? [{ text: recording.transcript.text }] : [];
    return lines.flatMap((part, index) => part?.text?.trim() ? [{
      evidenceId: 'recording:' + recording.id + ':' + index,
      evidenceVersion: contextHash([recording.transcriptVersion, part]),
      recordingId: recording.id, callId: recording.callId, transcriptVersion: recording.transcriptVersion,
      at: recording.occurredAt, startSec: part.startSec, endSec: part.endSec, speaker: part.speaker,
      from: recording.kind==='markdown'?'人工记录':speakerRole(part.speaker),
      source: (recording.kind==='markdown'?'MD 转写（仅背景）':'电话转写')+
        (part.name ? ' · '+redactConversationText([part.name,part.side,part.job,part.primary?'客户本人':''].filter(Boolean).join(' · ')) : ''),
      ...(part.name && {speakerName:part.name,side:part.side,job:part.job}),
      ...(recording.kind==='markdown' && {document:true,turnIndex:index,primaryVerified:recording.transcript.reviewed===true && part.side==='客户方' && part.primary===true && !part.excluded && (!part.scene || part.scene==='客户沟通')}), text: redactConversationText(part.text),
      recorder: recording.uploadedBy, recordedAt: recording.uploadedAt, businessOwner: recording.businessOwner,
    }] : []);
  });
}

export function communicationSourcesByDate(lead, dateFor, readMessages, readRecordings) {
  const evidence = customerEvidence(lead, readMessages, readRecordings);
  return projectionValue([communicationSourcesByDate, dateFor, evidence], () => groupSourcesByDate(evidence, dateFor));
}

function groupSourcesByDate({ chats, manual, calls, recordingSources }, dateFor) {
  const days = new Map();
  function add(item) {
    const day = item.at && dateFor(item.at);
    if (!day || !item.text) return;
    if (!days.has(day)) days.set(day, []);
    days.get(day).push(item);
  }
  for (const [index, message] of chats.entries()) {
    if (!['我', '客户'].includes(message.from) || typeof message.text !== 'string' ||
        /通过了你的联系人验证请求|已添加你为联系人|已添加了.+现在可以开始聊天/.test(message.text)) continue;
    add(factEvidence({ ref: 'M' + (index + 1), at: message.at, text: redactConversationText(message.text),
      from: message.from === '我' ? '销售' : '客户', source: '企微聊天' },
    message.source === 'legacy' || /^legacy-\d+$/.test(message.id || '') ? null : message.id, message.text));
  }
  // Keep the M/R numbering used by the independent grade validator stable.
  let audioCount=0,docCount=0;
  const refs = new Map(recordingSources.map(s=>[s,s.document?'D'+(++docCount):'R'+(++audioCount)]));
  const placed = new Set();
  if (chats.some(chat => chat.positions)) {
    const byRecording = Map.groupBy(recordingSources, source => source.recordingId);
    const messages = new Map([...days.values()].flat().map(row => [row.ref,row]));
    days.clear();
    const ordered = callSequence(chats, (_,i) => [messages.get('M'+(i+1))].filter(Boolean), slot => {
      const sources = slot.recordingIds.flatMap(id => byRecording.get(id) || []);
      const rows = sources.map(source => {
        placed.add(source);
        return { ...source, ref:refs.get(source), positionId:slot.id, positionVersion:slot.version };
      });
      if (slot.note || slot.status !== 'ready' || !sources.length) {
        const text = callBackground(slot);
        rows.unshift(factEvidence({ ref:'P'+slot.id, at:slot.at, from:'人工记录', source:'通话背景', text },
          'position:'+slot.id, [slot.version,text]));
      }
      return rows;
    });
    for (const [i,item] of ordered.entries()) {
      item.timelineOrder = i;
      add(item);
    }
  }
  const noteNumbers = new Map();
  const callForNote = new Map(calls.filter(call => call.recordings.length).flatMap(call => call.notes.map(note => [note, call.callId])));
  for (const event of manual) {
    if (typeof event.text !== 'string' || !event.text.trim() ||
        /^(?:【测试】|\[测试\]|（测试）|测试[:：])/.test(event.text.trim())) continue;
    const at = occurredAt(event);
    const day = at && dateFor(at);
    if (!day) continue;
    const ordinal = (noteNumbers.get(day) || 0) + 1;
    noteNumbers.set(day, ordinal);
    add({ ...factEvidence({ ref: 'F' + ordinal, at, text: redactConversationText(event.text),
      from: '人工记录', source: event.channel ? event.channel + '跟进' : '跟进记录' }, event.id, event.text),
      ...(callForNote.has(event) && { callId: callForNote.get(event) }),
      recorder: event.recordedBy || event.employeeId || event.actor });
  }
  for (const source of recordingSources) if (!placed.has(source)) add({ ...source, ref:refs.get(source) });
  for (const records of days.values()) {
    records.sort((a,b) => Date.parse(a.at) - Date.parse(b.at));
    const ordered = records.filter(item => item.timelineOrder != null).sort((a,b) => a.timelineOrder - b.timelineOrder);
    let index = 0;
    for (const [i,row] of records.entries()) if (row.timelineOrder != null) records[i] = ordered[index++];
  }
  return days;
}
