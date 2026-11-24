import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { contextHash } from './customer-ai-context.mjs';
import { workbenchFor } from './store/index.mjs';
import { allDossierFields } from './customer-dossier.mjs';
import { dossierExtractionRequest, dossierInstructions, retainSupportedFacts } from './customer-dossier-extraction.mjs';
import { gradeInstructions, gradeSignalLabels, intentRulesVersion, unifiedGradeRecord } from './sales-grading.mjs';
import { communicationInstructions, communicationSourcesByDate, communicationStatus, normalizeCommunication } from './communication-review.mjs';
import { appointmentInstructions, appointmentSources, appointmentStatus, normalizeAppointment } from './appointment-review.mjs';
import { diagnosisInstructions, diagnosisStatus, normalizeDiagnosis } from './diagnosis-review.mjs';
import { normalizeProfile } from './profile.mjs';
import { projectSystemBusinessFact } from './business-facts.mjs';

const reviewFiles = {
  communication: 'communication-reviews.json',
  appointment: 'appointment-reviews.json',
  diagnosis: 'diagnosis-reviews.json',
};
const workspaceFile = 'chat-workspace.json';
const gradeFile = 'sales-grade-suggestions.json';
const dossierFile = 'customer-dossiers.json';
const emptyWorkspace = { bindings: [], analyses: [], cases: [] };
const confidenceLevels = ['high', 'medium', 'low'];
const dossierKeys = Object.keys(allDossierFields);
const gradeKeys = Object.keys(gradeSignalLabels);
const portraitStrings = ['summary', 'intent', 'urgency', 'budget', 'decisionMaker', 'nextAction'];
const portraitLists = ['needs', 'objections', 'talkingPoints', 'tags', 'risks', 'evidence'];
const guidance = [
  ['分级信号', gradeInstructions],
  ['有效沟通', communicationInstructions],
  ['预约', appointmentInstructions],
  ['实际完成诊断', diagnosisInstructions],
  ['客户档案', dossierInstructions],
].map(([heading, instructions]) => '## ' + heading + '\n' + instructions).join('\n\n');

export const analysisInstructions = guidance + `

## 统一输出格式
上面每节的独立 JSON 格式嵌入以下同一个 JSON 对象。conversation 只编号一次，所有分节原样引用其中的 ref。
days 是数组，按输入 days 的 date 各输出一项。此日收发和人工记录由 conversation 中的 date 确定。
沟通和诊断只看当日。预约中 date 等于统计日的行对应 targetDay=true，appointmentContextRefs 中之前的行对应 targetDay=false。
dossier 是按字段键列出的对象，键必须齐全：${dossierKeys.join(', ')}。值为该字段的 facts 项数组（field 由键标明），无依据写 []。
gradeSignals 沿用分级节的对象格式，包含 ${gradeKeys.join(', ')}、missing、nextAction。
days 每项为 {date, communication, appointment, diagnosis}。各项沿用分节格式并加 confidence（high、medium、low）。
communication 将分节的 insufficient 写作 unclear，其余原样。appointment 另加 acceptedAt，为 acceptedRef 记录的原始 at，不适用时空字符串。
portrait 包含 summary、intent（高、中、低、未知）、urgency（高、中、低、未知）、budget、decisionMaker、nextAction，
needs、objections、talkingPoints、tags、risks、evidence（引用编号数组）以及 confidence。没有依据的预算或决策人写未提及。
顶层 nextAction 是一句可执行的话，同 gradeSignals.nextAction 和 portrait.nextAction。
没有相关话题的预约或诊断，状态写 none，证据可为空，其余字段保留。只输出 {dossier, gradeSignals, days, portrait, nextAction}。`;

const rulesVersion = contextHash(['customer-analysis-v1', intentRulesVersion, analysisInstructions]);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isString = value => typeof value === 'string';
const isList = value => Array.isArray(value) && value.every(isString);
const nonempty = value => isString(value) && Boolean(value.trim());
const validConfidence = value => confidenceLevels.includes(value?.confidence);
const quotesPrice = value => /(?:售价|报价|收费|价格|费用).{0,6}[\d一二两三四五六七八九十百]+\s*(?:元|万)/.test(value);

export class CustomerAnalysisError extends Error {
  constructor(status, message, retryable = true) {
    super(message);
    this.status = status;
    this.retryable = retryable;
  }
}

function validateResult(result, dates) {
  const { dossier, gradeSignals, days, portrait, nextAction } = result || {};
  if (!isObject(dossier) || !dossierKeys.every(key => Array.isArray(dossier[key]) && dossier[key].every(fact =>
      isObject(fact) && nonempty(fact.ref) && nonempty(fact.quote) && nonempty(fact.value) &&
      (fact.questionRef === undefined || isString(fact.questionRef)))) ||
      !isObject(gradeSignals) || ![...gradeKeys, 'missing'].every(key => isList(gradeSignals[key])) ||
      !isString(gradeSignals.nextAction) || !nonempty(nextAction) || !isObject(portrait) ||
      !portraitStrings.every(key => isString(portrait[key])) || !portraitLists.every(key => isList(portrait[key])) ||
      !nonempty(portrait.summary) || !validConfidence(portrait) ||
      !['高', '中', '低', '未知'].includes(portrait.intent) || !['高', '中', '低', '未知'].includes(portrait.urgency) ||
      !Array.isArray(days) || days.length !== dates.length) throw new Error('统一分析结果结构不完整');
  const checks = {
    communication: { statuses: ['effective', 'none', 'unclear'], strings: [], lists: [] },
    appointment: { statuses: ['ready', 'pending', 'none'], strings: ['acceptedAt', 'scheduledAt', 'acceptedRef'], lists: ['timeRefs'] },
    diagnosis: { statuses: ['completed', 'scheduled', 'unclear', 'none'], strings: ['completedOn', 'completedRef', 'findingRef'], lists: [] },
  };
  if (new Set(days.map(day => day?.date)).size !== dates.length || days.some(day => !dates.includes(day?.date))) {
    throw new Error('统一分析结果日期不完整');
  }
  for (const day of days) for (const [kind, check] of Object.entries(checks)) {
    const item = day[kind];
    if (!isObject(item) || !check.statuses.includes(item.status) || !nonempty(item.reason) ||
        !validConfidence(item) || !isList(item.evidence) || !check.strings.every(key => isString(item[key])) ||
        !check.lists.every(key => isList(item[key]))) throw new Error('统一分析单日结果结构不完整');
  }
}

function evidenceWindow(sources, dateFor, requestedDate) {
  // Match the existing per-day review limit and include the prior appointment context.
  const dates = [...sources.keys()].sort().slice(-7);
  if (requestedDate && sources.has(requestedDate) && !dates.includes(requestedDate)) dates.unshift(requestedDate);
  const recent = new Map(dates.map(day => [day, sources.get(day).slice(-40)]));
  const appointments = new Map(dates.map(day => [day, appointmentSources(sources, day)]));
  const manualRefs = new Map();
  for (const records of sources.values()) for (const item of records) {
    if (item.from === '人工记录') manualRefs.set(item.evidenceId, 'F' + (manualRefs.size + 1));
  }
  const reference = item => ({ ...item, ref: manualRefs.get(item.evidenceId) || item.ref });
  const byEvidence = new Map([...sources.values()].flat().map(item => [item.evidenceId, reference(item)]));
  const grades = [...byEvidence.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)).slice(-120);
  const days = [];
  const input = new Map(grades.map(item => [item.ref, item]));
  for (const date of dates) {
    const records = recent.get(date).map(reference);
    const appointment = (appointments.get(date) || []).slice(-40).map(item => ({
      ...byEvidence.get(item.evidenceId), targetDay: item.targetDay,
    }));
    for (const item of [...records, ...appointment]) input.set(item.ref, item);
    days.push({ date, records, appointment });
  }
  const ordered = [...input.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const messages = ordered.map(({ ref, at, from, source, text }) => ({ ref, at, date: dateFor(at), from, source, text }));
  return { dates, days, messages, evidence: ordered };
}

function createAnalysisLedger(folder, dateFor, now) {
  const file = join(folder, 'customer-analysis-calls.sqlite');
  function use(write, callback) {
    const db = new DatabaseSync(file, { readOnly: !write });
    try {
      if (write) db.exec(`CREATE TABLE IF NOT EXISTS customer_analysis_calls (
        id TEXT PRIMARY KEY, lead TEXT NOT NULL, signature TEXT NOT NULL, model TEXT NOT NULL,
        business_date TEXT NOT NULL, started_at INTEGER NOT NULL, elapsed_ms INTEGER, outcome TEXT NOT NULL, usage TEXT
      );
      CREATE INDEX IF NOT EXISTS analysis_calls_day ON customer_analysis_calls(business_date);`);
      return callback(db);
    } finally { db.close(); }
  }
  return {
    start(lead, signature, model, at) {
      const id = randomUUID();
      use(true, db => db.prepare('INSERT INTO customer_analysis_calls VALUES (?, ?, ?, ?, ?, ?, NULL, ?, NULL)')
        .run(id, lead, signature, model, dateFor(at), at, 'running'));
      return id;
    },
    finish(id, { model, usage }, elapsed, outcome) {
      use(true, db => db.prepare(`UPDATE customer_analysis_calls SET model = coalesce(?, model), elapsed_ms = ?,
        outcome = ?, usage = ? WHERE id = ?`).run(model ?? null, elapsed, outcome, usage ? JSON.stringify(usage) : null, id));
    },
    status() {
      if (!existsSync(file)) return { calls: 0, failures: 0, averageMs: 0 };
      return { ...use(false, db => db.prepare(`SELECT count(*) calls,
        coalesce(sum(outcome = 'failed'), 0) failures, coalesce(round(avg(elapsed_ms)), 0) averageMs
        FROM customer_analysis_calls WHERE business_date = ?`).get(dateFor(now()))) };
    },
  };
}

export function createCustomerAnalysis({ folder, readMessages, readContext, refreshLead, commitFiles, dateFor,
  generate, model, hasModel = () => true, fieldVersion, autoGrade = false, now = Date.now, autoAdopt = () => true, ai }) {
  const running = new Map();
  const ledger = createAnalysisLedger(folder, dateFor, now);
  const storage = () => workbenchFor(folder);
  const read = (file, fallback = {}) => storage().readFile(file, fallback);
  const workspace = () => read(workspaceFile, emptyWorkspace);
  const latest = lead => workspace().analyses.find(row =>
    row.leadId === lead.id && row.kind === 'portrait' && row.unified && row.owner === lead.owner?.id);

  function input(lead, persist = false) {
    const chats = readMessages(lead);
    const { longTermFacts = [], ...customerContext } = readContext(lead, persist);
    const savedDossier = read(dossierFile)[lead.id];
    const requestedModel = model();
    const signature = contextHash([lead.id, lead.owner?.id, chats, (lead.events || []).filter(item => item.type === 'follow'),
      customerContext, longTermFacts, savedDossier?.revision, savedDossier?.overrides,
      rulesVersion, fieldVersion, requestedModel, autoGrade]);
    return { lead, chats, longTermFacts, customerContext, requestedModel, signature };
  }

  function write(result, snapshot, window, prior, answer) {
    const { lead, signature, chats, sources } = snapshot;
    const at = new Date(now()).toISOString();
    const meta = { signature, model: answer.model || snapshot.requestedModel, at };
    const writeGrade = autoGrade && (!ai || ai.canWrite(window.messages.at(-1)?.date));
    const changes = new Map();
    const grades = read(gradeFile);
    const grade = unifiedGradeRecord({ ...result.gradeSignals, nextAction: result.nextAction }, window.evidence,
      lead, grades[lead.id], { ...meta, ...(ai && { judgment: signature }) }, writeGrade);
    if (ai) ai.judge('grade', lead.id, signature);
    const limits = [snapshot.customerContext.contactRestriction,
      ...snapshot.longTermFacts.filter(item => item.kind === 'contact').map(item => item.value)].join(' ');
    const refusesPhone = /(?:不|不要|别|拒绝|只用文字).{0,6}(?:电话|语音)|只(?:用|接受)(?:微信|文字)/.test(limits);
    const refusesContact = /(?:不要|别|请勿|拒绝)(?:再|主动)?联系/.test(limits);
    if (refusesContact) grade.nextAction = '遵守联系限制，暂停主动联系。';
    else if (refusesPhone && /打电话|致电|通话|电话|语音/.test(grade.nextAction) && !grade.nextAction.includes('停止触达')) {
      grade.nextAction = '按客户允许的渠道用文字核对下一步。';
    }
    if (quotesPrice(grade.nextAction)) grade.nextAction = '先核实适用方案和最新报价。';
    grades[lead.id] = grade;
    changes.set(gradeFile, grades);

    const dossier = read(dossierFile);
    const extraction = dossier[lead.id]?.extraction;
    const { rows } = dossierExtractionRequest(chats, fieldVersion, 0, -1);
    const refs = new Set(window.evidence.map(item => item.ref));
    const chatIndexes = new Map(chats.map((item, index) => [item.id, 'M' + (index + 1)]));
    const dossierRows = rows.map(item => ({ ...item, ref: chatIndexes.get(item.id) }));
    const facts = dossierKeys.flatMap(field => result.dossier[field].map(fact => ({ ...fact, field })))
      .filter(item => refs.has(item.ref) && (!item.questionRef || refs.has(item.questionRef)));
    const eligible = item => !ai || ai.canWrite(dateFor(item.at));
    const confirmedRows = dossierRows.filter(eligible);
    const visited = new Set(confirmedRows.filter(item => refs.has(item.ref)).map(item => item.id));
    const older = (extraction?.facts || []).filter(item => !visited.has(item.evidenceId));
    const approvedFacts = retainSupportedFacts({ facts }, confirmedRows);
    dossier[lead.id] = { ...dossier[lead.id],
      ...(!ai || visited.size ? { extraction: { ...meta, facts: [...older, ...approvedFacts] } } : {}),
      ...(ai ? { shadowExtraction: { ...meta, facts: retainSupportedFacts({ facts }, dossierRows) } } : {}),
    };
    changes.set(dossierFile, dossier);

    const dayResults = new Map(result.days.map(day => [day.date, day]));
    for (const [kind, file] of Object.entries(reviewFiles)) {
      const stored = read(file);
      for (const day of window.days) {
        const { date, records, appointment } = day;
        const key = date + '|' + lead.id;
        const raw = dayResults.get(date)[kind];
        const candidate = { ...stored[key], suggestion: { unified: true } };
        const versionRecords = { [key]: candidate };
        const sameDay = sources.get(date);
        const version = kind === 'communication' ? communicationStatus(lead, date, sameDay, versionRecords).version
          : kind === 'appointment' ? appointmentStatus(lead, date, sources, versionRecords).version
          : diagnosisStatus(lead, date, sameDay, versionRecords).version;
        const normalized = kind === 'communication'
          ? normalizeCommunication({ ...raw, status: raw.status === 'unclear' ? 'insufficient' : raw.status }, records, true)
          : kind === 'appointment' ? normalizeAppointment(raw, appointment, dateFor, true)
          : normalizeDiagnosis(raw, records, date, true);
        const judgment = ai ? contextHash([version, normalized.status, normalized.evidence.map(item => item.evidenceId), meta.model]) : undefined;
        if (ai) ai.judge(kind, key, judgment);
        const suggestion = { ...normalized, version, at, model: meta.model, unified: true, ...(judgment && { judgment }),
          confidence: kind === 'communication' && !normalized.evidence.length ? 'low' : raw.confidence };
        const entry = stored[key];
        stored[key] = { ...entry, suggestion, ...(autoAdopt(date) && (!ai || ai.canWrite(date)) ?
          projectSystemBusinessFact({ kind, lead, date, entry, suggestion, at }) : {}) };
      }
      changes.set(file, stored);
    }

    const nextAction = grade.nextAction || result.nextAction.trim().slice(0, 120);
    const profile = normalizeProfile({ ...result.portrait, nextAction });
    profile.talkingPoints = profile.talkingPoints.filter(value => !refusesContact &&
      !(refusesPhone && /电话|致电|通话|语音/.test(value)) &&
      !quotesPrice(value));
    const evidence = window.evidence.filter(item => item.from !== '销售' && result.portrait.evidence.includes(item.ref))
      .map(item => item.evidenceId).slice(0, 4);
    const old = workspace();
    const intent = grade.grade === 'C' && grade.reason === '待了解' ? '未知' : { S: '高', A: '高', B: '中', C: '低' }[grade.grade];
    const portrait = { ...profile, intent,
      confidence: window.messages.length < 6 ? 'low' : profile.confidence };
    const analysis = { id: randomUUID(), kind: 'portrait', leadId: lead.id, owner: lead.owner?.id, chatKey: null,
      ...meta, unified: true, ...(ai && { shadow: !ai.canWrite(window.messages.at(-1)?.date) }), nextAction, portrait, summary: profile.summary, approach: nextAction,
      talkingPoints: profile.talkingPoints, risks: profile.risks, evidence, references: [],
      analysisDays: [...new Set([...(prior?.signature === signature ? prior.analysisDays : []), ...window.dates])],
    };
    changes.set(workspaceFile, { ...old, analyses: [analysis, ...old.analyses] });
    commitFiles(changes);
    return analysis;
  }

  async function run(snapshot, window, prior) {
    const { lead, signature, requestedModel, customerContext, longTermFacts } = snapshot;
    const started = now();
    const callId = ledger.start(lead.id, signature, requestedModel, started);
    let answer;
    let outcome = 'failed';
    try {
      answer = await generate({ instructions: analysisInstructions, messages: window.messages, customerContext, longTermFacts,
        model: requestedModel, days: window.days.map(day => ({ date: day.date,
          appointmentContextRefs: day.appointment.filter(item => !item.targetDay).map(item => item.ref) })) });
      validateResult(answer.result, window.dates);
      const analysis = storage().transaction(() => {
        const current = refreshLead(lead.id);
        if (!current || input(current).signature !== signature) {
          throw new CustomerAnalysisError(409, '客户记录已更新，请重新分析');
        }
        return write(answer.result, { ...snapshot, lead: current }, window, latest(current) || prior, answer);
      });
      outcome = 'success';
      return analysis;
    } catch (error) {
      answer ||= error;
      if (error instanceof CustomerAnalysisError) throw error;
      throw new CustomerAnalysisError(502, '分析暂未生成，请重试');
    } finally {
      ledger.finish(callId, answer || {}, Math.max(0, now() - started), outcome);
    }
  }

  async function analyze(lead, date) {
    if (!hasModel()) throw new CustomerAnalysisError(503, '未配置客户分析模型，可继续人工登记', false);
    while (true) {
      const current = refreshLead(lead.id);
      if (!current || current.owner?.id !== lead.owner?.id) throw new CustomerAnalysisError(409, '客户归属已变化，请刷新后重试', false);
      const snapshot = input(current, true);
      const prior = latest(current);
      if (prior?.signature === snapshot.signature && (!date || prior.analysisDays.includes(date))) return prior;
      const active = running.get(lead.id);
      if (active) {
        try {
          const result = await active.promise;
          if (active.signature === snapshot.signature && (!date || result.analysisDays.includes(date))) return result;
        } catch (error) {
          if (active.signature === snapshot.signature) throw error;
        }
        continue;
      }
      snapshot.sources = communicationSourcesByDate(current, dateFor, () => snapshot.chats);
      const today = dateFor(now());
      for (const day of snapshot.sources.keys()) if (day > today) snapshot.sources.delete(day);
      // An evidence-only day can disappear when its last manual record is revoked.
      for (const file of Object.values(reviewFiles)) {
        for (const [key, entry] of Object.entries(read(file))) {
          const [day, id] = key.split('|');
          const fact = entry.businessEvents?.at(-1);
          if (id === lead.id && day <= today && fact?.by === 'system' && fact.confirmed && !snapshot.sources.has(day)) {
            snapshot.sources.set(day, []);
          }
        }
      }
      if (date && !snapshot.sources.has(date)) throw new CustomerAnalysisError(422, '当天没有可核对的聊天或人工跟进', false);
      const window = evidenceWindow(snapshot.sources, dateFor, date);
      if (!window.dates.length) throw new CustomerAnalysisError(422, '没有可分析的客户聊天或人工跟进', false);
      const promise = Promise.resolve().then(() => run(snapshot, window, prior)).finally(() => running.delete(lead.id));
      running.set(lead.id, { signature: snapshot.signature, promise });
      return promise;
    }
  }
  return { analyze, latest, signature: lead => input(lead).signature, status: ledger.status };
}

export function createCustomerAnalysisQueue({ localWeCom, loadLead, analysis, hasModel, retainEvidence, uploadCustomer }) {
  let busy = false;
  return async function tick(stopped = () => false) {
    if (busy || stopped()) return;
    busy = true;
    try {
      for (const job of localWeCom.dossierJobs({ canonicalOnly: true })) {
        if (stopped()) break;
        try {
          const lead = loadLead(job.lead);
          if (lead && hasModel()) {
            try { await analysis.analyze(lead); }
            catch (error) {
              if (!(error instanceof CustomerAnalysisError && error.status === 422)) throw error;
            }
          }
          if (stopped()) break;
          if (lead) {
            retainEvidence(lead);
            await uploadCustomer?.(lead.id);
          }
          localWeCom.finishDossier(job);
        } catch (error) {
          localWeCom.finishDossier(job, error);
        }
      }
    } finally { busy = false; }
  };
}
