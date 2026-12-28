import { RequestError } from '../../core/request-error.mjs';
import { materialRows, reviewVersion } from '../merge/speaker-store.mjs';
import { fields, invalid, object } from './shared.mjs';

const present = value => typeof value === 'string' && Boolean(value.trim());
const hasTable = (db, name) => db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
function revoked() {
  throw new RequestError(409, '定级依据已撤销，请重新选择', { code: 'EVIDENCE_REVOKED' });
}

// 审计只记录原文位置。证据撤销后不能从客户记录直接取回原话。
function anchor(source, evidenceId, text, quote, version) {
  if (!present(text)) throw invalid();
  const start = quote === undefined ? 0 : text.indexOf(quote);
  if (start < 0) throw invalid();
  return { source, evidenceId, version, start, length: (quote ?? text).length };
}

function screenshot(db, scope, input) {
  if (!hasTable(db, 'evidence_messages')) return;
  const row = db.prepare('SELECT id,version,direction,content,revoked_at FROM evidence_messages ' +
    "WHERE tenant_key=? AND corp_id=? AND customer_id=? AND source='screenshot_vlm' AND " +
    (input ? 'id=?' : "direction='incoming' AND revoked_at IS NULL AND trim(content)<>'' ORDER BY occurred_at DESC,id DESC LIMIT 1"))
    .get(scope.tenantId, scope.corpId, scope.customerId, ...(input ? [input.evidenceId] : []));
  if (!row) return;
  // 撤销由证据存储按所有共享该消息的批次计算，以消息最终状态为准。
  if (row.revoked_at != null) revoked();
  if (row.direction !== 'incoming') throw invalid();
  return anchor('screenshot', row.id, row.content, input?.quote, row.version);
}

function recording(db, scope, input) {
  const match = input && /^recording:([\w-]{1,128}):(0|[1-9]\d*)$/.exec(input.evidenceId);
  if (input && (!match || input.recordingId !== undefined && input.recordingId !== match[1] ||
      input.segmentId !== undefined && input.segmentId !== match[2] && input.segmentId !== Number(match[2]))) throw invalid();
  if (input && (input.source==='markdown')!==match[1].startsWith('md-')) throw invalid();
  if (!input || match[1].startsWith('md-')) {
    for (const row of materialRows(db,scope)) {
      if (input && (match[1]!==row.id || input.transcriptVersion!==undefined && input.transcriptVersion!==row.transcriptVersion)) continue;
      for (const [i,p] of row.transcript.segments.entries()) {
        if (input && Number(match[2])!==i || p.excluded || p.side!=='客户方' || p.primary!==true || !present(p.text)) continue;
        return anchor('markdown','recording:'+row.id+':'+i,p.text,input?.quote,row.transcriptVersion);
      }
    }
    if (input) return;
  }
  if (!hasTable(db, 'phone_recordings') || input?.source==='markdown') return;
  const rows = db.prepare('SELECT recording_id,body FROM phone_recordings WHERE tenant=? AND customer_id=? ' +
    (input ? 'AND recording_id=?' : 'ORDER BY occurred_at DESC,rowid DESC'))
    .iterate(scope.tenantId, scope.customerId, ...(input ? [match[1]] : []));
  for (const { recording_id: id, body } of rows) {
    const row = JSON.parse(body), version = row.transcriptVersion;
    if (row.id !== id || row.customerId !== scope.customerId || row.tenant && row.tenant !== scope.tenantId ||
        row.corpId && row.corpId !== scope.corpId || row.kind === 'markdown' || id.startsWith('md-')) continue;
    if (row.revokedAt != null) {
      if (input) revoked();
      continue;
    }
    if (row.state !== 'ready' || row.speakerReviewPending || !Number.isSafeInteger(version) ||
        input?.transcriptVersion !== undefined && input.transcriptVersion !== version) continue;
    const review = reviewVersion(db, scope, id, version);
    // 旧版双人录音允许人工修订的客户标签，自动转写的推测不算核验。
    if (!review) {
      if (!hasTable(db, 'audio_transcript_versions')) continue;
      const editor = db.prepare("SELECT body->>'$.editor' AS editor FROM audio_transcript_versions WHERE recording_id=? AND version=?")
        .get(id, version)?.editor;
      if (!present(editor) || editor === 'system') continue;
    }
    const parts = row.transcript?.segments;
    if (!Array.isArray(parts)) continue;
    for (const [i, part] of parts.entries()) {
      if (input && String(i) !== match[2]) continue;
      if (part?.speaker !== '客户' || part.excluded || part.primary === false || !present(part.text) ||
          part.scene && part.scene !== '客户沟通' || part.side && part.side !== '客户方') continue;
      const line = review?.lines?.[i];
      if (review && (line?.scene !== '客户沟通' || line.side !== '客户方' || line.primary !== true || line.text !== part.text)) continue;
      return anchor('recording', 'recording:' + id + ':' + i, part.text, input?.quote, version);
    }
  }
}

// 与正式定级共用原话资格，材料聚焦只需要知道是否已有可用依据。
export function hasGradeEvidence(db, scope) {
  return Boolean(screenshot(db, scope) || recording(db, scope));
}

// 重读人工定级时只认审计里原来的消息或转写段及版本，不能用同户另一条发言补位。
export function currentGradeAnchor(db, scope, saved) {
  if (!saved?.evidenceId || !scope.tenantId || !scope.corpId) return false;
  const input = { source:saved.source, evidenceId:saved.evidenceId, transcriptVersion:saved.version };
  try {
    const live = saved.source === 'screenshot' ? screenshot(db, scope, input) : recording(db, scope, input);
    return Boolean(live && live.version === saved.version && live.length >= saved.start + saved.length);
  } catch (error) {
    if (error instanceof RequestError) return false;
    throw error;
  }
}

// 在验权和版本检查之后、同一写事务里执行。显式引用错误时绝不回退到其他证据。
export function gradeAnchor(db, scope, grade, input) {
  if (input !== undefined) {
    if (!object(input) || !present(input.evidenceId) || !present(input.quote) || !['S','A','B','C'].includes(grade)) throw invalid();
    const keys = ['source', 'evidenceId', 'quote'];
    if (['recording','markdown'].includes(input.source)) keys.push('recordingId', 'transcriptVersion', 'segmentId');
    else if (input.source !== 'screenshot') throw invalid();
    fields(input, keys);
  } else if (!['S','A','B'].includes(grade)) return;
  const evidence = ((!input || input.source==='screenshot') && screenshot(db, scope, input)) ||
    (input?.source !== 'screenshot' && recording(db, scope, input));
  if (!evidence) throw invalid();
  return evidence;
}
