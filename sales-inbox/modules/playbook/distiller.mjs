import { createHash, randomUUID } from 'node:crypto';
import { immediate } from '../../store/schema.mjs';
import { verifyCaseSources } from '../tactics/index.mjs';
import { assertTaskWritebackValid, canExecutePlaybookCall } from './budget.mjs';
import { compactText, normalizeContentHash, playbookContent, sanitizePlaybookSummary,
  validatePlaybookCandidate } from './guard.mjs';

export const ALGO_VERSION = 'v1';
const hash = text => createHash('sha256').update(text).digest('hex');
const stop = new Set(['的','了','呢','吗','啊','和','与','或','在','是','也','就','都','把','被','the','a','an','to','of','and','is']);
export function tokenizeForSimilarity(text) {
  const tokens = new Set();
  const parts = String(text ?? '').normalize('NFKC').toLowerCase().match(/\p{Script=Han}+|[a-z]+|\d+/gu) ?? [];
  for (const part of parts) {
    if (!/\p{Script=Han}/u.test(part)) {
      if (!stop.has(part)) tokens.add(part);
      continue;
    }
    const chars = [...part].filter(char=>!stop.has(char));
    for (let i=1;i<chars.length;i++) tokens.add(chars[i-1]+chars[i]);
  }
  return [...tokens].sort().slice(0,128);
}

export function jaccardSimilarity(tokensA,tokensB) {
  const a = new Set(tokensA), b = new Set(tokensB);
  if (!a.size || !b.size) return 0;
  let common = 0;
  for (const item of a) if (b.has(item)) common++;
  return common/(a.size+b.size-common);
}

const body = row => [row.trigger_pattern ?? row.triggerPattern,row.thinking_logic ?? row.thinkingLogic,
  row.reply_skeleton ?? row.replySkeleton].join('\n');
const tokens = row => tokenizeForSimilarity(body(row));
export const normalizedFingerprint = candidate => hash(compactText(body(candidate)));
function applicability(row) {
  const tags = row.objection_tags_json ?? row.objectionTags ?? [];
  return hash(JSON.stringify([row.scene_key ?? row.sceneKey,row.method_class ?? row.methodClass,
    (typeof tags === 'string' ? JSON.parse(tags) : tags).toSorted()]));
}

function revision(db,row,change,summary,now,options) {
  const checked = validatePlaybookCandidate(row,options);
  const snapshot = { algo_version:ALGO_VERSION, status:row.status, recall_paused:row.recall_paused,
    human_locked:row.human_locked, quarantine_reason:row.quarantine_reason };
  if (checked.safe) Object.assign(snapshot,checked.content);
  db.prepare(`INSERT INTO sales_playbook_revisions
    (tenant_key,template_id,revision_seq,content_version,policy_version,change_source,snapshot_json,summary,created_at)
    SELECT ?,?,coalesce(max(revision_seq),0)+1,?,?,?,?,?,? FROM sales_playbook_revisions
    WHERE tenant_key=? AND template_id=?`)
    .run(row.tenant_key,row.template_id,row.content_version,row.policy_version,change,JSON.stringify(snapshot),
      sanitizePlaybookSummary(summary,options),now,row.tenant_key,row.template_id);
}

export function disableTemplateWithSuppression(db,params) {
  return immediate(db,()=>disableInTransaction(db,params));
}

export function disableInTransaction(db,{ tenantKey, templateId, reason = 'human_deleted',
  disabledBy = 'feishu_editor', now = Date.now() }) {
  if (!db.isTransaction) throw new Error('Transaction required');
  const row = db.prepare(`UPDATE sales_playbook_templates SET status='human_disabled',recall_paused=1,
    policy_version=policy_version+1,updated_at=? WHERE tenant_key=? AND template_id=? AND status<>'human_disabled'
    RETURNING *`).get(now,tenantKey,templateId);
  if (!row) return { disabled:false };
  const groups = db.prepare(`SELECT DISTINCT source_group_id FROM sales_playbook_template_sources
    WHERE tenant_key=? AND template_id=? AND content_version=? ORDER BY source_group_id`)
    .all(tenantKey,templateId,row.content_version);
  // 多户融合后每个来源组都要能独立命中第二层。
  const insert = db.prepare(`INSERT INTO sales_playbook_suppressions
    (tenant_key,suppression_id,origin_template_id,scene_key,style_tag,objection_tags_json,
     normalized_fingerprint,token_set_json,source_group_fingerprint,applicability_fingerprint,reason,disabled_at,disabled_by)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const suppressionIds = [];
  const fingerprint = normalizedFingerprint(row), set = JSON.stringify(tokens(row));
  for (const group of groups.length ? groups : [null]) {
    const suppressionId = randomUUID();
    insert.run(tenantKey,suppressionId,templateId,row.scene_key,row.style_tag,row.objection_tags_json,
      fingerprint,set,group ? hash(group.source_group_id) : '',applicability(row),reason,now,disabledBy);
    suppressionIds.push(suppressionId);
  }
  revision(db,row,'feishu_human_delete','人工停用模板',now);
  return { disabled:true, suppressionIds };
}

export function checkSuppression(db,{ tenantKey, candidate, sourceGroupId }) {
  const rows = db.prepare(`SELECT * FROM sales_playbook_suppressions WHERE tenant_key=? AND restored_at IS NULL
    ORDER BY suppression_id`).all(tenantKey);
  if (!rows.length) return { action:'allow' };
  const origin = candidate.originTemplateId ?? candidate.origin_template_id ?? candidate.templateId ?? candidate.template_id;
  const fingerprint = normalizedFingerprint(candidate);
  const exact = rows.find(r=>r.origin_template_id === origin || r.normalized_fingerprint === fingerprint);
  if (exact) return { action:'suppress', tier:1, suppressionId:exact.suppression_id };
  const group = sourceGroupId && hash(sourceGroupId), method = applicability(candidate);
  const related = rows.find(r=>group && r.source_group_fingerprint === group && r.applicability_fingerprint === method);
  const scene = candidate.scene_key ?? candidate.sceneKey;
  const set = tokens(candidate);
  const hit = related ?? rows.find(r=>jaccardSimilarity(set,JSON.parse(r.token_set_json)) >= (r.scene_key===scene ? 0.50 : 0.60));
  return hit ? { action:'quarantine', tier:related ? 2 : 3, reason:'MATCHES_SUPPRESSION', suppressionId:hit.suppression_id }
    : { action:'allow' };
}

function nearest(db,tenantKey,content,status) {
  const set = tokens(content);
  let best = null, score = 0;
  // 待核材料不得成为在用模板的证据，反向也不能自动解除人工隔离。
  const rows = db.prepare(`SELECT * FROM sales_playbook_templates WHERE tenant_key=? AND scene_key=? AND status=?
    AND (status='quarantined' OR recall_paused=0) ORDER BY template_id`).iterate(tenantKey,content.scene_key,status);
  for (const row of rows) {
    const current = jaccardSimilarity(set,tokens(row));
    if (current > score) { best = row; score = current; }
  }
  return { target:score >= 0.40 ? best : null, score };
}

const sourceColumns = ['source_group_id','customer_id','corp_id','source_type','source_ref','source_version',
  'grant_revision','document_id','document_revision'];
function normalizeSources(sources,group,tenantKey) {
  if (!Array.isArray(sources) || !sources.length || typeof group !== 'string' || !group.trim()) return null;
  const rows = [];
  for (const s of sources) {
    if (!s || (s.tenantKey ?? s.tenant_key ?? tenantKey) !== tenantKey ||
        (s.sourceGroupId ?? s.source_group_id ?? group) !== group ||
        (s.sourceStatus ?? s.source_status ?? 'valid') !== 'valid') return null;
    const ref = s.sourceRef ?? s.source_ref;
    if (typeof ref !== 'string' || !ref.trim()) return null;
    rows.push([group,s.customerId ?? s.customer_id ?? null,s.corpId ?? s.corp_id ?? null,s.sourceType ?? s.source_type,
      ref,String(s.sourceVersion ?? s.source_version ?? ''),s.grantRevision ?? s.grant_revision ?? null,
      s.documentId ?? s.document_id ?? '',s.documentRevision ?? s.document_revision ?? 0]);
  }
  return rows;
}

function appendSources(db,key,rows,now) {
  const insert = db.prepare(`INSERT INTO sales_playbook_template_sources
    (tenant_key,template_id,content_version,`+sourceColumns.join(',')+`,created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(tenant_key,template_id,content_version,source_type,source_ref) DO NOTHING`);
  const get = db.prepare(`SELECT * FROM sales_playbook_template_sources WHERE tenant_key=? AND template_id=?
    AND content_version=? AND source_type=? AND source_ref=?`);
  for (const source of rows) {
    if (insert.run(...key,...source,now).changes === 1) continue;
    // 同主键却绑定至别户、不同版本或已撤销的原件，不能当作成功去重。
    const old = get.get(...key,source[3],source[4]);
    if (old?.source_status !== 'valid' || sourceColumns.some((key,i)=>old[key] !== source[i]))
      throw new Error('SOURCE_CONFLICT');
  }
}

function saveVersion(db,row,previous,sources,now) {
  const key = [row.tenant_key,row.template_id,row.content_version];
  db.prepare(`INSERT INTO sales_playbook_content_versions
    (tenant_key,template_id,content_version,content_hash,created_at) VALUES (?,?,?,?,?)`)
    .run(...key,normalizeContentHash(row),now);
  if (previous) {
    const names = sourceColumns.join(',');
    db.prepare(`INSERT INTO sales_playbook_template_sources (tenant_key,template_id,content_version,`+names+`,created_at)
      SELECT tenant_key,template_id,?,`+names+`,? FROM sales_playbook_template_sources
      WHERE tenant_key=? AND template_id=? AND content_version=? AND source_status='valid'`)
      .run(row.content_version,now,row.tenant_key,row.template_id,previous.content_version);
  }
  appendSources(db,key,sources,now);
  if (!db.prepare(`SELECT 1 FROM sales_playbook_template_sources WHERE tenant_key=? AND template_id=?
    AND content_version=? AND source_status='valid'`).get(...key)) throw new Error('SOURCE_UNVERIFIED');
}

function createTemplate(db,p,result,sources) {
  const { tenantKey, now } = p;
  const { content, status, quarantineReason, note, summary } = result;
  const seq = db.prepare(`SELECT coalesce(max(cast(substr(template_id,4) AS INTEGER)),0)+1 n
    FROM sales_playbook_templates WHERE tenant_key=?`).get(tenantKey).n;
  const templateId = 'PB-'+String(seq).padStart(4,'0');
  const keys = Object.keys(content);
  const row = db.prepare(`INSERT INTO sales_playbook_templates
    (tenant_key,template_id,status,quarantine_reason,recall_paused,last_evidenced_at,created_at,updated_at,
    ai_supplement_note,`+keys.join(',')+`) VALUES (?,?,?,?,?,?,?,?,?,`+keys.map(()=>'?').join(',')+`) RETURNING *`)
    .get(tenantKey,templateId,status,quarantineReason,Number(status!=='active'),now,now,now,
      note ? sanitizePlaybookSummary(note,p) : '',...Object.values(content));
  saveVersion(db,row,null,sources,now);
  revision(db,row,'ai_create',summary || '新增沟通方法',now,p);
  return { ok:true, action:'created', templateId, status, quarantineReason, contentVersion:1 };
}

function mergeTemplate(db,p,old,result,sources,merged) {
  const { tenantKey, sourceGroupId, now } = p;
  const id = old.template_id;
  const key = [tenantKey,id,old.content_version];
  const known = db.prepare(`SELECT 1 FROM sales_playbook_template_sources
    WHERE tenant_key=? AND template_id=? AND content_version=? AND source_group_id=? AND source_status='valid'`)
    .get(...key,sourceGroupId);
  const changed = !old.human_locked && merged && normalizeContentHash(merged.content) !== normalizeContentHash(old);
  if (changed) {
    const fields = Object.keys(merged.content).map(k=>k+'=?').join(',');
    const row = db.prepare(`UPDATE sales_playbook_templates SET `+fields+`,content_version=content_version+1,updated_at=?
      WHERE tenant_key=? AND template_id=? AND content_version=? AND human_locked=0 RETURNING *`)
      .get(...Object.values(merged.content),now,...key);
    if (!row) throw new Error('VERSION_CONFLICT');
    saveVersion(db,row,old,sources,now);
    revision(db,row,'ai_merge',merged.summary || '融合沟通方法',now,p);
  } else {
    appendSources(db,key,sources,now);
    if (old.human_locked) {
      const note = sanitizePlaybookSummary(result.note || result.summary || result.content.thinking_logic,p);
      db.prepare(`UPDATE sales_playbook_templates SET ai_supplement_note=?,updated_at=?
        WHERE tenant_key=? AND template_id=? AND content_version=? AND human_locked=1`).run(note,now,...key);
    }
  }
  if (!known) db.prepare(`UPDATE sales_playbook_templates SET evidence_count=evidence_count+1,last_evidenced_at=?,
    stats_version=stats_version+1,heat_score=heat_score+1,updated_at=? WHERE tenant_key=? AND template_id=?`)
    .run(now,now,tenantKey,id);
  return { ok:true, action:'merged', templateId:id, status:old.status, quarantineReason:old.quarantine_reason,
    evidenceAdded:!known, contentVersion:old.content_version+(changed ? 1 : 0) };
}

const reject = reason => ({ ok:false, action:'rejected', reason });
function plan(db,p,checked) {
  const suppression = checkSuppression(db,p);
  if (suppression.action === 'suppress') return { done:{ok:true,action:'suppressed'} };
  if (suppression.action === 'quarantine') return { target:null,
    result:{ ...checked, status:'quarantined', quarantineReason:suppression.reason } };
  const match = nearest(db,p.tenantKey,checked.content,checked.status);
  if (match.target && (match.target.quarantine_reason !== checked.quarantineReason ||
      (checked.status === 'quarantined' && match.score < 0.60))) match.target = null;
  return { ...match, result:checked };
}

// 只传受控内容给融合器，不传来源、租户、私评或数据库。异步融合结束后重新计算抑制和目标。
export async function applyDistilledCandidate(db,params) {
  const p = { ...params, sensitiveNames:new Set(params.sensitiveNames) };
  // 已绑定旧案例时沿用其来源核验及别名集，不把单户证明替代跨户来源证明。
  if (p.caseId) {
    const context = {};
    if (!verifyCaseSources(db,p.tenantKey,p.caseId,context)) return reject('SOURCE_UNVERIFIED');
    for (const name of context.names) p.sensitiveNames.add(name);
  }
  const checked = validatePlaybookCandidate(p.candidate,p);
  if (!checked.ok || !checked.safe) return reject(checked.reason ?? checked.quarantineReason);
  p.candidate = { ...checked.content, originTemplateId:p.candidate.originTemplateId ?? p.candidate.origin_template_id ??
    p.candidate.templateId ?? p.candidate.template_id };
  const initial = plan(db,p,checked);
  if (initial.done) return initial.done;
  const sources = normalizeSources(p.sources,p.sourceGroupId,p.tenantKey);
  if (!sources) return reject('SOURCE_UNVERIFIED');
  const old = initial.target;
  let merged;
  if (old && !old.human_locked && initial.score < 0.60) {
    if (db.isTransaction || typeof p.mergeModel !== 'function' || checked.status !== 'active' ||
        !canExecutePlaybookCall(p) || !validatePlaybookCandidate(old,p).safe) return reject('MERGE_UNVERIFIED');
    if (p.task && !assertTaskWritebackValid(db,{...p.task,tenantKey:p.tenantKey,now:p.now})) return reject('STALE_TASK');
    try {
      const output = await p.mergeModel({ existing:playbookContent(old), candidate:{...checked.content}, attempts:1 });
      merged = validatePlaybookCandidate(output,p);
      if (!merged.safe || merged.status !== 'active' || merged.content.scene_key !== old.scene_key) return reject('MERGE_UNVERIFIED');
    } catch {
      return reject('MERGE_FAILED');
    }
  }
  return immediate(db,()=>{
    p.now = p.clock?.() ?? p.now ?? Date.now();
    if (p.task && !assertTaskWritebackValid(db,{...p.task,tenantKey:p.tenantKey,now:p.now})) return reject('STALE_TASK');
    if (p.caseId && !verifyCaseSources(db,p.tenantKey,p.caseId)) return reject('SOURCE_UNVERIFIED');
    const current = plan(db,p,checked);
    if (current.done) return current.done;
    const row = current.target;
    if (row?.template_id !== old?.template_id || row?.content_version !== old?.content_version ||
        row?.policy_version !== old?.policy_version || row?.human_locked !== old?.human_locked ||
        current.result.status !== initial.result.status) return reject('VERSION_CONFLICT');
    if (merged && checkSuppression(db,{...p,candidate:merged.content}).action !== 'allow') return reject('MATCHES_SUPPRESSION');
    if (!row) return createTemplate(db,p,current.result,sources);
    return mergeTemplate(db,p,row,current.result,sources,merged);
  });
}

export function recordPositiveSignal(db,{ tenantKey, templateId, signalKind, signalRef, now = Date.now() }) {
  return immediate(db,()=>{
    const added = db.prepare(`INSERT INTO sales_playbook_positive_signals
      (tenant_key,template_id,signal_kind,signal_ref,occurred_at) VALUES (?,?,?,?,?)
      ON CONFLICT(tenant_key,template_id,signal_kind,signal_ref) DO NOTHING`)
      .run(tenantKey,templateId,signalKind,signalRef,now).changes === 1;
    if (added) db.prepare(`UPDATE sales_playbook_templates SET positive_signal_count=positive_signal_count+1,
      stats_version=stats_version+1,heat_score=heat_score+1,last_positive_signal_at=max(coalesce(last_positive_signal_at,0),?),
      updated_at=? WHERE tenant_key=? AND template_id=?`).run(now,now,tenantKey,templateId);
    return { recorded:added };
  });
}

export function applyHeatDecay(db,{ tenantKey, now = Date.now(), coldThresholdDays = 45, minHeatForActive = 3 }) {
  if (!Number.isFinite(coldThresholdDays) || coldThresholdDays <= 0 || !Number.isFinite(minHeatForActive) ||
      minHeatForActive < 0) throw new RangeError('INVALID_DECAY');
  return immediate(db,()=>{
    const cutoff = now-coldThresholdDays*86400000;
    // 用 updated_at 限制同一冷却周期重复衰减，不改写真实证据和采纳时间。
    const rows = db.prepare(`UPDATE sales_playbook_templates SET heat_score=heat_score/2.0,stats_version=stats_version+1,
      status=CASE WHEN heat_score/2.0<? THEN 'cold' ELSE status END,
      policy_version=policy_version+(heat_score/2.0<?),updated_at=?
      WHERE tenant_key=? AND status='active' AND human_locked=0 AND updated_at<=?
      AND last_evidenced_at<=? AND coalesce(last_positive_signal_at,0)<=? RETURNING *`)
      .all(minHeatForActive,minHeatForActive,now,tenantKey,cutoff,cutoff,cutoff);
    const cold = rows.filter(row=>row.status==='cold');
    for (const row of cold) revision(db,row,'system_decay','长期未采纳，转为冷藏',now);
    return { decayed:rows.length, cold:cold.length };
  });
}
