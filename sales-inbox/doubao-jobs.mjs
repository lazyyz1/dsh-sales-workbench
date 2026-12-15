import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { asrSourcePath } from './doubao-asr.mjs';
import { recordingMedia } from './recording-media.mjs';

const sourceLifetime = 15 * 60_000;
const jobLifetime = 3 * 60 * 60_000 + 5 * 60_000;
const digest = token => createHash('sha256').update(token).digest('hex');
const failure = code => Object.assign(new Error(code), { code });

// Store only the capability hash. Restarting Core can resume a query without
// resubmitting a billable task or minting another URL for the same recording.
export function createDoubaoJobs({ provider, storage, now, canWrite, resolveTask, getLead, tenantFor, fileFor }) {
  if (!provider) return;
  if (!storage.readOnly) storage.transaction(() => storage.read(db => db.exec(`
    CREATE TABLE IF NOT EXISTS audio_doubao_tasks (
      recording_id TEXT PRIMARY KEY, version INTEGER NOT NULL, request_id TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE, started_at INTEGER NOT NULL, errors INTEGER NOT NULL DEFAULT 0
    )`)));
  function forget(db, recordingId) {
    db.prepare('DELETE FROM audio_doubao_tasks WHERE recording_id = ?').run(recordingId);
  }
  function source(request) {
    const url = new URL(request.url);
    if (!canWrite() || storage.readOnly || url.origin !== provider.origin || url.pathname !== asrSourcePath ||
        !['GET', 'HEAD'].includes(request.method) || !/^\?token=[A-Za-z0-9_-]{43}$/.test(url.search)) return null;
    const row = storage.read(db => {
      const match = db.prepare(`SELECT r.body, t.version, r.customer_id, r.tenant FROM audio_doubao_tasks t
        JOIN audio_transcription_jobs j ON j.recording_id=t.recording_id AND j.version=t.version
        JOIN phone_recordings r ON r.recording_id=j.recording_id AND r.customer_id=j.customer_id
        WHERE t.token_hash=? AND t.started_at>? AND j.state='running'`)
        .get(digest(url.searchParams.get('token')), now() - sourceLifetime);
      if (!match) return;
      const record = JSON.parse(match.body);
      const lead = getLead(match.customer_id);
      if (!lead?.owner?.id || record.customerId !== lead.id || match.tenant !== tenantFor(lead) ||
          record.tenant !== match.tenant || record.revokedAt || record.state !== 'running' ||
          record.transcriptVersion + 1 !== match.version) return;
      return record;
    });
    if (!row || !existsSync(fileFor(row))) return null;
    return recordingMedia(fileFor(row), row, request);
  }
  async function step(task, signal) {
    // One network operation per tick. Clear the lease between polls so the
    // scheduler can work on other calls, even when a recording takes hours.
    const state = storage.transaction(() => storage.read(db => {
      const { row } = resolveTask(db, task);
      const existing = db.prepare('SELECT * FROM audio_doubao_tasks WHERE recording_id=? AND version=?')
        .get(row.id, task.version);
      if (existing) return existing;
      if (!existsSync(fileFor(row))) throw failure('MEDIA_UNAVAILABLE');
      const token = randomBytes(32).toString('base64url');
      const requestId = randomUUID();
      const started = now();
      db.prepare(`INSERT INTO audio_doubao_tasks(recording_id,version,request_id,token_hash,started_at)
        VALUES(?,?,?,?,?)`).run(row.id, task.version, requestId, digest(token), started);
      return { token, format: row.extension, request_id: requestId, started_at: started, errors: 0 };
    }));
    if (now() - state.started_at >= jobLifetime) throw failure('TIMEOUT');
    let errors = 0;
    try {
      if (state.token) await provider.submit(state.request_id, state.token, state.format, signal);
      else {
        const result = await provider.query(state.request_id, signal);
        if (result) return result;
      }
    } catch (error) {
      // A lost submit response may still mean the provider accepted the job.
      // Query with the saved ID, never submit again automatically.
      if (error.code !== 'ASR_UNREACHABLE' || state.errors >= 4) throw error;
      errors = state.errors + 1;
    }
    if (signal.aborted || !canWrite()) return;
    const delay = errors ? 5000 * 2 ** (errors - 1) : now() - state.started_at < 60000 ? 4000 : 20000;
    storage.transaction(() => storage.read(db => {
      resolveTask(db, task);
      db.prepare('UPDATE audio_doubao_tasks SET errors=? WHERE recording_id=?').run(errors, task.recordingId);
      db.prepare(`UPDATE audio_transcription_jobs SET lease=NULL, expires=?
        WHERE recording_id=? AND version=? AND lease=?`).run(now() + delay, task.recordingId, task.version, task.handle);
    }));
    return null;
  }
  return { step, source, forget };
}
