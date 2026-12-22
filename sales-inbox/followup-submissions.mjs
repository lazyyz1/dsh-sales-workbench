import { legacyArchiveActor } from './followup-events.mjs';

// Store only a reference to the latest change. Original submissions remain in the
// evidence, recording, transcript and customer event stores in this transaction.
export function recordArchiveChange(storage, id, source, ref, at, { revision, refresh = false } = {}) {
  const files = storage.doc('customer-followup');
  files.update(id, previous => {
    if (!previous && refresh) return;
    const file = previous || { notes: {}, corrections: {}, actions: [] };
    const submitted = { source, ref, at, revision };
    const last = file.submission;
    if (last && last.source === source && last.ref === ref && last.revision === revision && last.at === at) return;
    return { ...file, enrolled: true, submission: submitted, pendingSince: file.pendingSince || at, retrySubmissionAt:null, submissionIssue:null };
  });
}

export function submittedNote(event, since = -Infinity) {
  if (!['follow','attempt'].includes(event.type) || event.revokedAt || event.actor === legacyArchiveActor) return false;
  const stamp = event.recordedAt || event.at;
  return (since === -Infinity || Date.parse(stamp) >= since) &&
    Boolean(event.type === 'attempt' || event.text?.trim() || event.quickTags?.length);
}

export function submissionFacts(lead, screenshot, recordings, since = -Infinity) {
  const active = recordings.filter(row => !row.revokedAt);
  const stamps = [screenshot, ...active.map(row => Date.parse(row.uploadedAt))].filter(Number.isFinite);
  const note = (lead.events || []).some(event => submittedNote(event, since));
  return { confirmedEvidence: note || stamps.some(at => at >= since) || (since === -Infinity && active.length > 0),
    lastUploadedAt: stamps.length ? new Date(Math.max(...stamps)).toISOString() : null,
    asrFailed: active.some(row => row.kind !== 'markdown' && !row.transcript && row.state === 'failed'),
    transcribing: active.some(row => row.kind !== 'markdown' && !row.transcript && ['queued','running','processing'].includes(row.state)) };
}
