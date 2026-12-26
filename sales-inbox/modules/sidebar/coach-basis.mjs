// 军师回答附带的客户原话、下一步和草稿用途名。模型只负责挑选，能不能展示由服务端核对。
import { containsContact } from '../mobile-api/shared.mjs';
import { scanTextRedlines } from '../evidence-guard/redline.mjs';
import { unsafeAdvice } from './coach-facts.mjs';
import { scanUnauthorizedPromises } from './pricing-source-guard.mjs';
import { verifyPrices } from './coach-prices.mjs';

const maxQuotes = 2;
const manualSources = new Set(['manual','note','sales_note','销售补记']);
const ending = /[。！？!?；;\n]/;

// 只收确认是客户本人说的话。转述、MD、说话人待核和人工补记都不能当原话引用。
export function turnQuote(t) {
  if (!t.confirmed) return;
  const { messageId, recordingId, turnIndex } = t.location;
  return { text:t.text, at:t.at, origin:t.kind, evidenceId:t.evidenceId,
    ...(Number.isSafeInteger(t.revision) && {sourceVersion:t.revision}),
    location:t.kind === 'recording' ? {recordingId,turnIndex} : {messageId} };
}

export function messageQuotes(rows) {
  return rows.filter(row => row.direction === 'incoming' && row.id && row.text?.trim() && !manualSources.has(row.source))
    .map(({ id,text,at }) => ({ text, at, origin:'chat', evidenceId:id, location:{messageId:id} }));
}

function compactMap(text) {
  const at = [];
  let compact = '';
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) continue;
    at.push(i);
    compact += text[i];
  }
  return { compact, at };
}

// 命中后补足整句，避免只截半句丢掉“不”“如果”等限定。
function sentenceAround(text, from, to) {
  let start = from, end = to;
  while (start > 0 && !ending.test(text[start-1])) start--;
  while (end < text.length && !ending.test(text[end-1])) end++;
  return text.slice(start,end).trim();
}

export function verifyQuotes(proposed, sources) {
  const result = [];
  for (const raw of Array.isArray(proposed) ? proposed : []) {
    if (result.length === maxQuotes) break;
    if (typeof raw !== 'string') continue;
    const needle = raw.replace(/\s+/g,'').replace(/^[“"「『]+|[”"」』]+$/g,'');
    if (needle.length < 4) continue;
    // 同一句说过多次时取最近一次。
    for (const source of sources.toReversed()) {
      const { compact, at } = compactMap(source.text);
      const index = compact.lastIndexOf(needle);
      if (index < 0) continue;
      const text = sentenceAround(source.text, at[index], at[index+needle.length-1]+1);
      if ([...text].length <= 120 && !containsContact(text) &&
          !result.some(item => item.evidenceId === source.evidenceId && item.text === text)) result.push({ ...source, text });
      break;
    }
  }
  return result;
}

export function verifyNextStep(raw, source) {
  if (typeof raw !== 'string') return;
  const text = raw.replace(/\s+/g,' ').trim();
  if (text.length < 4 || [...text].length > 60 || /待核价|\[K\d+\]/.test(text) || containsContact(text) ||
      scanUnauthorizedPromises(text).length || scanTextRedlines(text).hits.some(hit => hit.level === 'P0') || unsafeAdvice(source,text,true) ||
      verifyPrices(text,[],[],{strict:true}).priceVerification.priceUnverified) return;
  return text;
}

export function draftLabel(raw) {
  if (typeof raw !== 'string') return;
  const label = raw.trim();
  if (/^[\p{Script=Han}A-Za-z]{2,8}$/u.test(label) && !scanUnauthorizedPromises(label).length && !scanTextRedlines(label).hits.length) return label;
}

// 重名的用途名分不清是哪条，只留第一个。
export function labelDrafts(drafts) {
  const seen = new Set();
  return drafts.map(({ label, ...draft }) => {
    if (!label || seen.has(label)) return draft;
    seen.add(label);
    return { ...draft, label };
  });
}

export function attachBasis(prepared, { basis, ...answer }) {
  if (!basis) return answer;
  const quotes = verifyQuotes(basis.quotes, prepared.quotable ?? []);
  const nextStep = verifyNextStep(basis.nextStep, prepared);
  return { ...answer, ...(quotes.length && {quotes}), ...(nextStep && {nextStep}) };
}
