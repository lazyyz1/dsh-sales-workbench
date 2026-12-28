import { factContext } from './coach-facts.mjs';
import { coachSequence } from '../../call-context.mjs';
import { portraitDossierKey, projectPortrait } from '../crm-v2/portrait.mjs';
import { reviewCoachKnowledge } from '../../feishu-reply-knowledge.mjs';
import { fingerprint } from './coach-conversations.mjs';
import { messageQuotes } from './coach-basis.mjs';

// 记录本轮实际送入模型的范围。复核时在全部有效材料中找原件，不能再取一次“最近 30 条”作比较。
export function coachTimeline(history, recordings) {
  const sequence = coachSequence(history, recordings);
  const recent = sequence.messages.slice(-30);
  const earlier = sequence.messages.slice(0,-30);
  const centres = earlier.flatMap((m,i) => m.direction === 'system' ? [i] : []).slice(-3);
  const nearby = earlier.filter((_,i) => centres.some(n => Math.abs(i-n)<=2));
  const selected = [...nearby,...recent];
  const messages = selected.map(({ at, direction, text }) => ({ at, direction, text }));
  return { messages, sequence, selected };
}

function transcriptSummary(row) {
  if (row?.revokedAt || row?.state === 'revoked' || !row?.transcript) return;
  const { text } = row.transcript;
  const keyPoints = row.transcript.keyPoints ?? row.keyPoints;
  const source = [row.transcript.summary, row.summary,
    Array.isArray(keyPoints) ? keyPoints.filter(point => typeof point === 'string').join('\n') : keyPoints, text]
    .find(value => typeof value === 'string' && value.trim());
  if (source) return { occurredAt:row.occurredAt, duration:row.duration, summary:[...source.trim()].slice(0,600).join('') };
}

export function latestTranscript(rows) {
  for (const row of rows ?? []) {
    const summary = transcriptSummary(row);
    if (summary) return summary;
  }
}

function recordingStamp(row) {
  return fingerprint([row.id, row.kind, row.occurredAt, row.duration, row.transcriptVersion,
    row.speakerReviewPending, row.transcript, row.summary, row.keyPoints]);
}

function messageStamp(row, positions, audio) {
  const { id, at, direction, text } = row;
  if (direction !== 'system') return fingerprint(['message', id, at, direction, text, row.kind, row.senderOwnerId]);
  const slot = positions.get(id);
  const links = slot?.recordingIds ?? [id];
  return fingerprint(['call', id, at, text, slot?.anchor, slot?.side, slot?.version, slot?.channel,
    links.map(key => [key, audio.get(key)])]);
}

function portraitSources(view, available, used) {
  if (!view?.fields) return;
  const portrait = {};
  const factStamp = item => fingerprint(['fact', item.field, item.id, item.evidenceId, item.version, item.value]);
  // 新证据可能让投影改选更新的事实。只要原依据仍在，就不使旧轮失效。
  for (const item of view.evidence ?? []) available.add(factStamp(item));
  for (const [key,{ value,state,legacy }] of Object.entries(projectPortrait(view).fields)) {
    portrait[key] = { value, state, ...(legacy && {legacy:true}) };
    if (!value) continue;
    let field = view.fields[portraitDossierKey(key)];
    if (key === 'needDirection' && (!field || field.state === 'unknown')) field = view.fields.needs;
    const stamps = field?.items?.length && !field.manual ? field.items.map(factStamp) :
      [fingerprint(['portrait', key, state, value])];
    for (const stamp of stamps) { available.add(stamp); used.add(stamp); }
  }
  return portrait;
}

export function chatMaterials(lead, options, question='') {
  const {chatWorkspace, readRecordings, dossiers, customerFacts}=options;
  const history = chatWorkspace.readMessages(lead).filter(row => !row.revokedAt && !row.revoked && row.state !== 'revoked');
  const recordings = (readRecordings?.(lead) ?? []).filter(row => !row.revokedAt && row.state !== 'revoked')
    .map(row => row.speakerReviewPending ? { ...row, transcript:null } : row);
  if (customerFacts?.enabled(lead)) {
    const available=new Set(), used=new Set();
    const view=dossiers.view(lead);
    const portrait=portraitSources(view,available,used);
    const facts=factContext(lead,options,view,question,available,used);
    return {history,recordings,portrait,...facts,available,materialStamps:[...used]};
  }
  const { messages, selected, sequence } = coachTimeline(history, recordings);
  const positions = new Map();
  for (const row of history) for (const slot of row.positions ?? []) {
    positions.set(slot.id, { ...slot, anchor:slot.anchor ?? row.id });
  }
  const audio = new Map(recordings.map(row => [row.id, recordingStamp(row)]));
  const stamps = new Map(sequence.messages.map(row => [row, messageStamp(row, positions, audio)]));
  const available = new Set(stamps.values());
  const used = new Set(selected.map(row => stamps.get(row)));
  let latestCall;
  for (const row of recordings) {
    if (sequence.linked.has(row.id)) continue;
    const summary = transcriptSummary(row);
    if (!summary) continue;
    const stamp = audio.get(row.id);
    available.add(stamp);
    if (!latestCall) {
      used.add(stamp);
      latestCall = { ...summary, backgroundOnly:true };
    }
  }
  const portrait = portraitSources(dossiers?.view(lead), available, used);
  return { history, recordings, messages, signalMessages:selected, quotable:messageQuotes(selected), portrait, latestCall, available, materialStamps:[...used] };
}

export function materialsCurrent(row, source) {
  if (!source) return true;
  // 早期开发版回执没有逐项证明，无法安全复用。
  return Array.isArray(row.materialStamps) && row.materialStamps.every(stamp => source.available.has(stamp));
}

export async function reviewReferences(rows, load, wait, options) {
  const urls = new Set();
  for (const row of rows) {
    const refs = new Map(row.references);
    for (const { ref,url } of row.meta.knowledge) if (refs.has(ref) && url) urls.add(url);
  }
  if (!urls.size) return new Map();
  try { return await wait(() => reviewCoachKnowledge(load, urls, options)); }
  catch { return new Map(); }
}

export function referencesCurrent(row, index) {
  if (!row.references) return !row.meta.knowledge.length;
  return row.references.every(([,stamp]) => index.has(stamp));
}

export function batchStampsCurrent(row, versions) {
  for (const [id, stamp] of row.batchVersions) if (versions.get(id) !== stamp) return false;
  return true;
}
