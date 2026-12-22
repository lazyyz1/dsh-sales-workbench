// Only customer projections pass here. Raw screenshot, audio and evidence APIs retain their own ACL.
const sensitive = key => typeof key==='string' && /^(?:budget|annualRevenue|预算|年流水(?:（.*）)?)$/i.test(key);
const label = /预算|年(?:度)?(?:流水|营收|收入|营业额)|经费|可投入/i;
const marker = {restricted:true};
const hidden = '［受限］';
// Compare whole monetary tokens. A bare number is not an amount in a date,
// headcount or duration, and a multiplier alone may describe a count.
const money=/(?<![\d.一二两三四五六七八九十百千万])([¥￥]?)\s*(\d+(?:[.,]\d+)*|[一二两三四五六七八九十百千万]+?)(万|千|[wW])?(?:\s*(元|块钱?|人民币))?(?![一二两三四五六七八九十百千万\d.]|(?:多|余|来|左右)?(?:名|个|人|位|家|所|条|次|场|本|份|件|套|页|节|门|张|组|笔|字|公里|分钟|天|小时|年|学员|学生|孩子|家长|粉丝|用户|客户|浏览|播放|阅读|点赞|点击|关注))/gu;
function repeatsAmount(value,secrets) {
  if (!secrets.size) return false;
  for (const [token,currency,count,scale,unit] of value.matchAll(money)) {
    if (!currency && !unit && !scale) continue;
    if (secrets.has(token.trim()) || secrets.has(count+(scale||'')) || secrets.has(count)) return true;
  }
  return false;
}
const metadata=/^(?:id|version|signature|hash|at|url|state|status|.*Id|.*Version|.*At)$/i;
const isPrivate = item => item && typeof item==='object' && [item.field,item.kind,item.key,item.label,item.type].some(sensitive);

export function financialAccess(lead,actor) {
  if (actor?.customers) return actor.customers.access(lead);
  const id=typeof actor==='string'?actor:actor?.realActorId;
  return {financial:Boolean(id && id===lead.owner?.id)};
}

export function filterFinancial(data, access, {publication=false}={}) {
  if (!data || access?.financial===true) return data;
  const secrets=new Set();
  let restricted=false;
  function collect(value,secret=false) {
    if (Array.isArray(value)) return value.forEach(v=>collect(v,secret));
    if (value && typeof value==='object') {
      const privateItem=isPrivate(value);
      for (const [key,child] of Object.entries(value)) {
        if (privateItem || sensitive(key)) restricted=true;
        if (sensitive(key) || (secret || privateItem) && ['value','quote','excerpt','automatic','before','after','text'].includes(key)) {
          if (['number','string'].includes(typeof child) && String(child).length>=2 &&
              !['candidate','confirmed','unknown','value','cleared','未提及','待确认'].includes(child)) secrets.add(String(child));
          else collect(child,true);
        } else collect(child);
      }
    }
  }
  collect(data);
  function redact(value,key='') {
    if (typeof value==='string') {
      if (label.test(value) && (/[0-9一二两三四五六七八九十百千万]/.test(value) || /tag|issue|error|detail|summary|headline|reason/i.test(key))) { restricted=true; return hidden; }
      if (!metadata.test(key) && repeatsAmount(value,secrets)) { restricted=true; return hidden; }
      return value;
    }
    if (Array.isArray(value)) return value.flatMap(item=>{
      if (isPrivate(item) || /tags$/i.test(key) && (label.test(item?.value??item) || secrets.has(item?.value??item))) { restricted=true; return []; }
      return [redact(item,key)];
    });
    if (!value || typeof value!=='object') return value;
    if (isPrivate(value)) return marker;
    const out=Object.create(null);
    for (const [name,item] of Object.entries(value)) {
      if (sensitive(name)) {
        if (!publication) out[name]=marker;
      } else if (name==='messages' && !publication) out[name]=item;
      else out[name]=redact(item,name);
    }
    return out;
  }
  const result=redact(data);
  if (restricted && !publication && !Array.isArray(result)) result.restricted={budget:true,annualRevenue:true};
  return result;
}
export const forViewer=(data,lead,actor)=>filterFinancial(data,financialAccess(lead,actor));
export const publicArchive=data=>filterFinancial(data,null,{publication:true});
