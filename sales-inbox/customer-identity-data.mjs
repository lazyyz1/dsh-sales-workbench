import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { contextHash } from './customer-ai-context.mjs';
import { legacyFact } from './business-facts.mjs';
import { manualGradeLocked } from './sales-grading.mjs';
import { hasTable } from './customer-identity-db.mjs';

export const reviewFiles = {
  'communication-reviews.json': 'communication',
  'appointment-reviews.json': 'appointment',
  'diagnosis-reviews.json': 'diagnosis',
};
const keyedFiles = ['sales-grade-suggestions.json', 'customer-dossiers.json', 'customer-long-term-facts.json',
  'customer-master-sync.json', 'customer-dossier-sync.json', 'wecom-test-notices.json', ...Object.keys(reviewFiles)];
export const identityFiles = ['leads.json', 'lead.json', 'customer-dossier-target.json', 'chat-workspace.json', ...keyedFiles];
export const readIdentityJson = (file, fallback) => existsSync(file) ?
  JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : fallback;

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
}

const equality = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const unique = rows => [...new Map(rows.map(row => [JSON.stringify(canonical(row)), row])).values()];
const timestamp = row => Date.parse(row.at || row.recordedAt || row.occurredAt) || 0;

export function mergeIdentityLeads(target, local, at) {
  if (!local) return target;
  const merged = { ...local, ...target };
  if (local.contactRestriction) merged.contactRestriction = [...new Set([target.contactRestriction, local.contactRestriction].filter(Boolean))].join('；');
  for (const key of ['wecom', 'localWeComImported', 'owner', 'enteredAt', 'source']) {
    if (!Object.hasOwn(target, key)) delete merged[key];
  }
  // Remote row protection describes the canonical record only.
  for (const key of ['feishuStage', 'feishuSync', 'feishuCreateUncertain', 'feishuSyncedAt', 'wecomOwnerId']) {
    if (!Object.hasOwn(target, key)) delete merged[key];
  }
  const canonicalGrade = manualGradeLocked(target);
  const localGrade = manualGradeLocked(local);
  if (canonicalGrade) {
    merged.grade = target.grade || '';
    if (!target.cReason) delete merged.cReason;
  } else if (localGrade) {
    merged.grade = local.grade || '';
    if (local.cReason) merged.cReason = local.cReason;
    else delete merged.cReason;
  }
  const conflict = canonicalGrade && localGrade && (target.grade || '') !== (local.grade || '');
  const events = [...(target.events || []), ...(local.events || [])];
  if (conflict) {
    const id = 'identity-grade-' + contextHash([local.id, target.id]);
    events.unshift({ id, type: 'grade', at, actor: '客户身份合并', decision: 'manual',
      fromGrade: local.grade || '', toGrade: target.grade || '', gradeReason: '身份合并保留企微客户的人工等级',
      text: '保留企微人工等级，记录本机等级冲突', ...(target.cReason ? { cReason: target.cReason } : {}) });
  }
  merged.events = unique(events).sort((a, b) => timestamp(b) - timestamp(a));
  if (!merged.grade && (canonicalGrade || localGrade)) {
    const lastGrade = merged.events.find(event => event.type === 'grade');
    if (!manualGradeLocked(merged)) merged.events.unshift({
      id: 'identity-grade-' + contextHash([local.id, target.id, 'manual-clear']), type: 'grade', at,
      actor: '客户身份合并', toGrade: '', decision: 'manual', text: '保留人工清空评级',
    });
    else if (lastGrade && lastGrade.toGrade && !conflict) {
      merged.events.unshift({ id: 'identity-grade-' + contextHash([local.id, target.id, 'manual-clear']), type: 'grade',
        at, actor: '客户身份合并', toGrade: '', decision: 'manual', text: '保留人工清空评级' });
    }
  }
  const times = [target.firstFollowAt, local.firstFollowAt].filter(value => Number.isFinite(Date.parse(value))).sort();
  if (times.length) merged.firstFollowAt = times[0];
  if (local.profile || target.profile) {
    merged.profile = { ...local.profile, ...target.profile };
    const chats = [...(target.profile?.chats || []), ...(local.profile?.chats || [])];
    if (chats.length) merged.profile.chats = unique(chats);
  }
  const localData = Object.fromEntries(Object.entries(local).filter(([key, value]) => key !== 'id' &&
    !['events', 'identityHistory'].includes(key) && !equality(merged[key], value)));
  merged.identityHistory = unique([...(target.identityHistory || []), ...(local.identityHistory || []),
    ...(Object.keys(localData).length ? [{ at, data: localData }] : [])]);
  return merged;
}

export function rewriteIdentityReferences(value, from, to) {
  if (Array.isArray(value)) return value.map(row => rewriteIdentityReferences(row, from, to));
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
    ['id', 'lead', 'leadId', 'customerId', 'reviewLeadId', 'businessKey'].includes(key) && item === from ? to
      : rewriteIdentityReferences(item, from, to)]));
}

function keepHistory(winner, secondary) {
  if (!secondary || equality(winner, secondary)) return winner;
  const { identityHistory, ...record } = secondary;
  return { ...winner, identityHistory: unique([...(winner.identityHistory || []), ...(identityHistory || []), record]) };
}

function rekeyDossier(row, to) {
  if (!row?.evidence) return row;
  const evidence = Object.fromEntries(Object.entries(row.evidence).map(([key, item]) => {
    if (!item.evidenceId || !item.field || !item.version) return [key, item];
    const id = contextHash([to, item.evidenceId, item.field]);
    return [id + ':' + item.version, { ...item, id }];
  }));
  return { ...row, evidence };
}

function mergeRow(file, from, to, key, rawSource, target, move) {
  const source = rewriteIdentityReferences(rawSource, from, to);
  if (Object.hasOwn(reviewFiles, file)) {
    const date = key.slice(0, 10);
    const kind = reviewFiles[file];
    const history = (row, id) => row?.businessEvents?.length ? row.businessEvents :
      row ? [legacyFact(row, { id }, date, kind)].filter(Boolean) : [];
    const businessEvents = unique([...history(target, to), ...history(rawSource, from).map(event =>
      rewriteIdentityReferences(event, from, to))]).sort((a, b) => timestamp(a) - timestamp(b) || a.revision - b.revision);
    return keepHistory({ ...source, ...target, ...(businessEvents.length ? { businessEvents } : {}) }, target && source);
  }
  if (file === 'customer-dossiers.json') {
    const dossier = rekeyDossier(source, to);
    const facts = unique([...(target?.extraction?.facts || []), ...(dossier.extraction?.facts || [])]);
    const extraction = target?.extraction || dossier.extraction;
    return keepHistory({ ...dossier, ...target,
      evidence: { ...dossier.evidence, ...target?.evidence }, overrides: { ...dossier.overrides, ...target?.overrides },
      corrections: unique([...(target?.corrections || []), ...(dossier.corrections || [])]).sort((a, b) => timestamp(a) - timestamp(b)),
      revision: Math.max(dossier.revision || 0, target?.revision || 0) + 1,
      ...(extraction ? { extraction: { ...extraction, facts } } : {}) }, target && dossier);
  }
  if (file === 'customer-long-term-facts.json') {
    return keepHistory({ ...source, ...target, owner: move.owner || target?.owner || source.owner,
      entries: { ...source.entries, ...target?.entries } }, target && source);
  }
  if (file === 'sales-grade-suggestions.json') {
    return keepHistory({ ...source, ...target, automaticHistory: unique([...(target?.automaticHistory || []),
      ...(source.automaticHistory || []), ...(target?.automatic && source.automatic ? [source.automatic] : [])]) }, target && source);
  }
  if (['customer-master-sync.json', 'customer-dossier-sync.json'].includes(file)) {
    // Keep the operation and receipt bound to the remote row that was actually observed.
    // The uploaded field snapshots stay frozen for reconciliation.
    if (!target) return { ...source, identityRecordId: source.receipt?.recordId || source.operation?.recordId || source.identityRecordId || null };
    return keepHistory({ ...target, protections: { ...source.protections, ...target.protections } }, source);
  }
  return target ? keepHistory({ ...source, ...target }, source) : source;
}

function rekeyMap(records, file, move) {
  const { from, to } = move;
  const next = { ...records };
  for (const [key, row] of Object.entries(records)) {
    const review = Object.hasOwn(reviewFiles, file);
    const upload = ['customer-master-sync.json', 'customer-dossier-sync.json'].includes(file);
    const suffix = review ? key.match(/^\d{4}-\d{2}-\d{2}\|/)?.[0] : upload ? key.match(/^[a-f0-9]{64}:/)?.[0] : '';
    if (key !== from && (!suffix || key.slice(suffix.length) !== from)) continue;
    const dest = key === from ? to : suffix + to;
    next[dest] = row && typeof row === 'object' ? mergeRow(file, from, to, key, row, next[dest], move) : (next[dest] ?? row);
    delete next[key];
  }
  return next;
}

export function planIdentityFiles(folder, moves, { leads, dossierTarget, legacyLead,
  read = name => readIdentityJson(join(folder, name), undefined) } = {}) {
  const changes = new Map();
  const files = [...keyedFiles, 'chat-workspace.json', 'customer-dossier-target.json', 'leads.json', 'lead.json'];
  for (const name of files) {
    const original = read(name);
    let next = name === 'leads.json' && leads !== undefined ? leads
      : name === 'customer-dossier-target.json' && dossierTarget !== undefined ? dossierTarget
        : name === 'lead.json' && legacyLead !== undefined ? legacyLead : original;
    if (next === undefined || next === null) {
      if (next !== original && next !== undefined) changes.set(name, JSON.stringify(next) + '\n');
      continue;
    }
    for (const move of moves) {
      const { from, to } = move;
      if (name === 'chat-workspace.json') {
        const bindings = [...(next.bindings || []).filter(row => row.leadId !== from),
          ...(next.bindings || []).filter(row => row.leadId === from)];
        next = rewriteIdentityReferences({ ...next, bindings }, from, to);
        next.bindings = unique(next.bindings);
      } else if (name === 'customer-dossier-target.json') {
        next = { ...next };
        for (const key of ['rows', 'sourceIds']) {
          if (!Object.hasOwn(next[key] || {}, from)) continue;
          next[key] = { ...next[key], [to]: next[key][to] ?? next[key][from] };
          delete next[key][from];
        }
      } else if (name === 'leads.json' || name === 'lead.json') {
        next = rewriteIdentityReferences(next, from, to);
      } else {
        next = rewriteIdentityReferences(rekeyMap(next, name, move), from, to);
      }
    }
    if (!equality(original, next)) changes.set(name, JSON.stringify(next, null, 2) + '\n');
  }
  return changes;
}

export function stageIdentityFiles(db, changes) {
  const insert = db.prepare('INSERT INTO customer_identity_files VALUES (?, ?)');
  for (const [name, body] of changes) insert.run(name, body);
}

export function flushIdentityFiles(db, folder) {
  if (!hasTable(db, 'customer_identity_files')) return;
  for (const { name, body } of db.prepare('SELECT name, body FROM customer_identity_files ORDER BY name').all()) {
    if (!identityFiles.includes(name)) throw new Error('客户身份数据暂存文件名有误');
    const file = join(folder, name);
    if (!existsSync(file) || readFileSync(file, 'utf8') !== body) {
      const temporary = file + '.identity-tmp';
      writeFileSync(temporary, body, { mode: 0o600 });
      renameSync(temporary, file);
    }
    db.prepare('DELETE FROM customer_identity_files WHERE name = ?').run(name);
  }
}
