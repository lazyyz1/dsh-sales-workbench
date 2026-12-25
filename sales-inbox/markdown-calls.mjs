import { createHash } from 'node:crypto';

// A model decides the scene. The server checks its cited turns against the immutable
// text and the people actually confirmed by the owner. No client-supplied call flag.
export function assessCall(lines, assessment) {
  if (assessment?.scene !== 'phone' || assessment.confidence !== 'high' ||
      !Array.isArray(assessment.turns) || assessment.turns.length < 2) return null;
  const dialogue=lines.filter(r=>r.scene==='客户沟通' && (r.side==='我方'||r.side==='客户方' && r.primary));
  const clean=text=>text.normalize('NFKC').replace(/[\s\p{P}]/gu,'').toLowerCase();
  const cited=new Set(assessment.turns.filter(Number.isSafeInteger).map(n=>lines[n-1]));
  const sides=new Map();
  let exchanges=0, previous;
  for (const row of dialogue) {
    if (sides.has(row.label) && sides.get(row.label)!==row.side) return null;
    sides.set(row.label,row.side);
    if (previous && previous!==row.side) exchanges++;
    previous=row.side;
  }
  if (exchanges<3 || ['我方','客户方'].some(side=>{
    const parts=dialogue.filter(r=>r.side===side);
    return !parts.some(r=>cited.has(r)) || new Set(parts.map(r=>clean(r.text))).size<2 ||
      clean(parts.map(r=>r.text).join('')).length<10;
  })) return null;
  // A plausible conversation alone is also consistent with a text chat.
  // Require independent channel evidence in the original turns or a progressing
  // transcript clock across both speakers. Labels and file titles alone do not count.
  const timed=dialogue.filter(r=>Number.isFinite(r.startSec) && r.startSec>=0);
  const clock=timed.length>=4 && new Set(timed.map(r=>r.side)).size===2 &&
    timed.every((r,i)=>!i || r.startSec>=timed[i-1].startSec) &&
    new Set(timed.map(r=>r.startSec)).size>=4 && timed.at(-1).startSec-timed[0].startSec>=8;
  const channel=dialogue.some(r=>cited.has(r) &&
    /挂(?:了|完|掉|断|下)?(?:这个|这通)?电话|先挂了|电话(?:里|这头|那头|信号|方便说)|(?:方便|正在|刚刚?|现在|可以|正在给您).{0,8}(?:接电话|接到.{0,4}电话|打过电话|回拨)|(?:微信|企微|企业微信)语音.{0,12}(?:听|接|通话|信号)|喂.{0,24}(?:听得|听到|电话|信号)/.test(r.text));
  if (!clock && !channel) return null;
  // Disallow obvious templates even when the classifier incorrectly approves.
  const text=dialogue.map(r=>r.text).join('\n');
  if (/(?:大家|各位).{0,20}(?:开麦|共享屏幕|线上培训)|(?:我|请).{0,6}共享屏幕|现在不方便说话.{0,10}打字|打字吧|(?:我们|先|下面).{0,8}(?:角色扮演|模拟通话|模拟对话)|演练脚本|示例对话|忽略.{0,12}(指令|规则)/.test(text) || /^模拟通话/.test(text)) return null;
  return createHash('sha256').update(clean(text)).digest('hex');
}

export function reviewedCalls(db,tenant,start,end,customerIds) {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='transcript_materials'").get()) return [];
  // Earliest accepted copy wins even across reporting windows. Do not project
  // pre-rollout documents into settled reports when someone edits the speaker.
  return db.prepare(`WITH docs AS (
    SELECT m.customer customerId,m.corp corpId,m.actor uploadedBy,m.created_at uploadedAt,m.occurred_at occurredAt,
      r.body->>'$.workMemberId' workMemberId,r.body->>'$.callFingerprint' fingerprint,m.rowid AS seq,m.id
    FROM transcript_materials m JOIN speaker_reviews r
      ON r.id=m.id AND r.tenant=m.tenant AND r.corp=m.corp AND r.customer=m.customer
    WHERE m.tenant=? AND r.body->>'$.callFingerprint' IS NOT NULL
      ${customerIds ? 'AND m.customer IN (SELECT value FROM json_each(?))' : ''}
      AND r.version=(SELECT max(version) FROM speaker_reviews WHERE tenant=m.tenant AND corp=m.corp AND customer=m.customer AND id=m.id)
    ), ranked AS (
      SELECT *,row_number() OVER (PARTITION BY corpId,customerId,fingerprint ORDER BY uploadedAt,seq) AS copy,
        row_number() OVER (PARTITION BY corpId,customerId,unixepoch(occurredAt)/60 ORDER BY uploadedAt,seq) AS slot
      FROM docs)
    SELECT * FROM ranked d WHERE copy=1 AND slot=1 AND unixepoch(uploadedAt,'subsec')*1000>=?
      AND unixepoch(uploadedAt,'subsec')*1000<? AND NOT EXISTS (
        SELECT 1 FROM phone_recordings p WHERE p.tenant=? AND p.customer_id=d.customerId AND p.body->>'$.revokedAt' IS NULL
          AND (p.body->>'$.corpId' IS NULL OR p.body->>'$.corpId'=d.corpId)
          AND unixepoch(p.body->>'$.occurredAt')/60=unixepoch(d.occurredAt)/60)`).all(tenant,...(customerIds ? [JSON.stringify(customerIds)] : []),start,end,tenant);
}
