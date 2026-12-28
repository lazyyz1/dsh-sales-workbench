import { STYLE_TAGS, PITFALL_TEXT_MAP, SCENE_KEYS, OBJECTION_TAGS } from '../playbook/vocabulary.mjs';
import { containsContact } from '../mobile-api/shared.mjs';

// 认证只存在于当前进程。快照反序列化后须由索引重新解析，模型、请求和历史 JSON 均不能签发。
const seals = new WeakMap();
const list = value => Array.isArray(value) ? value : [];
const tacticKinds = new Set(['case','tactic','internal_tactic','playbook','internal_playbook']);
const kinds = row => [row.usage_scope,row.usageScope,row.sourceKind,row.sourceType,row.source_kind,row.source_type,row.kind,row.type];
function playbook(row) {
  return row.internalPlaybook === true || row.playbookId != null || row.playbook_id != null ||
    row.playbookScope === 'internal_playbook' || kinds(row).some(k=>k==='playbook' || k==='internal_playbook') ||
    [row.templateId,row.template_id].some(id=>typeof id==='string' && /^PB-\d{4,}$/.test(id));
}

// Inspect the whole price-bearing subtree before projecting away any provenance fields.
export function isInternalMaterial(row, ancestors=new Set()) {
  if (!row || typeof row!=='object') return false;
  if (ancestors.has(row) || ancestors.size>=32 || playbook(row) || row.internalTactic===true ||
      row.caseId!=null || row.tacticId!=null || row.case_id!=null || row.tactic_id!=null ||
      kinds(row).some(k=>tacticKinds.has(k))) return true;
  const children=ancestors.size || Array.isArray(row) ? Object.values(row) :
    [row.catalog,row.quoteFacts,row.pricingProducts,row.product];
  ancestors.add(row);
  const found=children.some(child=>isInternalMaterial(child,ancestors));
  ancestors.delete(row);
  return found;
}

function current(row, tenantKey, allowStale=false) {
  if (!row || typeof row !== 'object' || !allowStale && (row.stale || row.priceStale) ||
      row.revoked || row.revokedAt || row.revoked_at ||
      row.isolated || row.excluded || row.conflict) return false;
  const tenant = tenantKey ?? row.tenantKey ?? row.tenant_key ?? row.tenantId ?? row.tenant_id ?? row.tenant;
  return [row.tenantKey,row.tenant_key,row.tenantId,row.tenant_id,row.tenant,seals.get(row)?.tenantKey]
    .every(key=>key == null || tenant == null || key === tenant);
}

// 普通说明和临时未刷新的段落仍可供模型阅读，但不能借由字段投影变成价格依据。
export function readableKnowledge(row,{tenantKey}={}) {
  return current(row,tenantKey,true) && !isInternalMaterial(row);
}

export function eligible(row,tenantKey) {
  return current(row,tenantKey) && !isInternalMaterial(row) && row.official !== false;
}

// 绑定用于核价的原文、产品和推导事实，防止在已签发的对象上替换或追加 quoteFacts。
const proof = row => JSON.stringify([row.ref,row.url,row.version,row.title,row.text,row.excerpt,row.managed,
  row.product,row.productId,row.name,row.aliases,row.pricingProducts,row.productRow,row.quoteFacts]);

export function isOfficialPricingSource(row,{tenantKey,strictAllowlist,pricingSourceGuard}={}) {
  if (!eligible(row,tenantKey)) return false;
  // 冲突的单档由核价器逐档拒绝。案例标记或异租户字段不能出现在任何一档。
  if (row.quoteFacts && (!Array.isArray(row.quoteFacts) ||
      row.quoteFacts.some(f=>!f || !eligible(f.conflict ? {...f,conflict:false} : f,tenantKey)))) return false;
  const seal = seals.get(row);
  if (strictAllowlist || pricingSourceGuard) {
    if (!seal || tenantKey != null && seal.tenantKey !== tenantKey || seal.proof !== proof(row)) return false;
  }
  return true;
}

// 只能在可信加载边界调用。已签发对象不得换租户或在内容改变后重新签发。
export function certifyOfficialKnowledge(knowledge,{tenantKey,source='knowledge_snapshot'}={}) {
  function issue(row) {
    if (!eligible(row,tenantKey) || seals.has(row)) return;
    seals.set(row,{tenantKey:tenantKey ?? row.tenantKey ?? row.tenant_key ?? row.tenantId ?? row.tenant_id ?? row.tenant,
      source,proof:proof(row)});
  }
  for (const row of [...list(knowledge),...list(knowledge.evidence)]) {
    if (!eligible(row,tenantKey)) continue;
    issue(row);
    if (row.product && typeof row.product==='object') issue(row.product);
    for (const product of [...list(row.catalog),...list(row.pricingProducts)]) issue(product);
  }
  for (const product of list(knowledge.catalog)) issue(product);
  return knowledge;
}

// 解构投影会丢失对象身份。仅允许继承原件认证，不能根据投影后的 official / managed 字段补签。
export function projectKnowledge(source,projection,options={}) {
  if (isInternalMaterial(source) || isInternalMaterial(projection)) return {official:false,isolated:true};
  const seal=seals.get(source);
  if (!seal) return projection;
  const unchanged=projection.managed===source.managed && projection.product===source.product &&
    projection.productId===source.productId && projection.quoteFacts===source.quoteFacts &&
    (projection.text===source.text || projection.text===source.excerpt) &&
    (projection.excerpt===undefined || projection.excerpt===source.excerpt);
  if (!unchanged || !isOfficialPricingSource(source,{...options,strictAllowlist:true}) ||
      !eligible(projection,seal.tenantKey)) return {...projection,official:false};
  seals.set(projection,{...seal,proof:proof(projection)});
  return projection;
}

export function pricingOptions(options={},tenantKey=options.tenantKey) {
  const guard=typeof options.pricingSourceGuard==='function' ? options.pricingSourceGuard() : options.pricingSourceGuard;
  return {tenantKey,pricingSourceGuard:guard===true || options.strictAllowlist===true};
}

// 先剔除混入的招式和失效原件，再交给原有的说话人、方向、预算语义判断。
export function customerInputs(context,tenantKey=context.tenantKey) {
  const internal=new Set(list(context.internalTactics));
  const clean = row => current(row,tenantKey) && !isInternalMaterial(row) && !row.backgroundOnly && !internal.has(row);
  const evidence = context.customerEvidence;
  const data = Array.isArray(evidence) ? {messages:evidence} : evidence ?? context;
  if (!clean(data)) return {};
  const messages=list(data.messages).filter(clean);
  return {customer:context.customer ?? !!evidence,budgetOnly:context.budgetOnly,messages,
    longTermFacts:list(data.longTermFacts).filter(clean),quotes:list(data.quotes).filter(clean),
    screenshots:list(data.screenshots).filter(s=>typeof s==='string'),
    pastedText:typeof data.pastedText==='string' ? data.pastedText : ''};
}

export function splitAiContext({officialKnowledge=[],customerEvidence=[],internalTactics=[],contactPolicy={},tenantKey}) {
  const valid = row => !internalTactics.includes(row) && isOfficialPricingSource(row,{tenantKey,strictAllowlist:true});
  const independent = row => valid(row) && !row.internalTactics && !row.evidence &&
    list(row.quoteFacts).every(f=>f && eligible(f.conflict ? {...f,conflict:false} : f,tenantKey) && !internalTactics.includes(f)) &&
    list(row.pricingProducts).every(valid) && list(row.catalog).every(valid) &&
    (!row.product || typeof row.product!=='object' || valid(row.product));
  const knowledge=officialKnowledge.filter(independent);
  Object.defineProperties(knowledge,{
    evidence:{value:list(officialKnowledge.evidence).filter(independent)},
    catalog:{value:list(officialKnowledge.catalog).filter(valid)}
  });
  const evidence=customerEvidence.filter(row=>current(row,tenantKey) && !isInternalMaterial(row) && !internalTactics.includes(row))
    .filter(row=>typeof row.text==='string')
    .map(({text,direction,source,at,backgroundOnly,reviewed})=>({text,direction,source,at,backgroundOnly,reviewed}));
  // 只接收已经脱敏的文本和标签。身份、原件、金额事实和其他嵌套对象均不透传。
  const cleanText = s => typeof s==='string' && s.trim() && !containsContact(s) &&
    !/https?:\/\/|@|(?:微信|手机号|订单号|客户编号|员工编号)[:：]/i.test(s);
  const internalMarker=text=>/internalplaybook|playbookid|pb\d{4,}/.test(
    text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{Cf}]/gu,''));
  const tactics=internalTactics.filter(row=>current(row,tenantKey)).flatMap(row=>{
    if (playbook(row)) {
      const thinkingLogic=row.thinkingLogic ?? row.thinking_logic;
      const replySkeleton=row.replySkeleton ?? row.reply_skeleton;
      if (!cleanText(thinkingLogic) || !cleanText(replySkeleton) ||
          internalMarker(thinkingLogic) || internalMarker(replySkeleton)) return [];
      const style=row.style ?? row.style_tag;
      const pitfallHints=list(row.pitfallHints).filter(h=>Object.values(PITFALL_TEXT_MAP).includes(h));
      const tags=list(row.tags).filter(tag=>SCENE_KEYS.includes(tag) || OBJECTION_TAGS.includes(tag));
      return [{usage_scope:'internal_playbook',...(STYLE_TAGS.includes(style) && {style}),thinkingLogic,replySkeleton,
        ...(Array.isArray(row.pitfallHints) && {pitfallHints}),...(Array.isArray(row.tags) && {tags})}];
    }
    const text=row.tacticText ?? row.tactic_text ?? row.text;
    return cleanText(text) ? [{usage_scope:'internal_tactic',text,tags:list(row.tags).filter(cleanText)}] : [];
  });
  // The P1.5 library also uses this projection for bulk previews; only merged recall has a shared cap.
  const selected=tactics.some(t=>t.usage_scope==='internal_playbook') ? tactics.slice(0,3) : tactics;
  return {officialKnowledge:knowledge,customerEvidence:evidence,internalTactics:selected,contactPolicy:{...contactPolicy}};
}

// Never add tactic text to the price or customer indexes. Compare only at the output boundary.
export function tacticOutputAllowed(internalTactics) {
  if (!internalTactics) return () => true;
  const compact = text => text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{Cf}]/gu,'');
  const hasPlaybook = internalTactics.some(row=>row.usage_scope==='internal_playbook');
  const excerpts = internalTactics.flatMap(row=>row.usage_scope==='internal_playbook'
    ? [row.thinkingLogic,row.replySkeleton].map(text=>({text})) : [row]).flatMap(({text,tags=[]})=>[
    ...text.split(/[。！？!?；;\n]/u).map(compact).filter(value=>value.length>=6),
    ...([text,...tags].join(' ').match(/[a-zA-Z][\w-]{7,}/g) ?? []).map(compact),
  ]);
  return text=>{
    const value = compact(text);
    const normalized = compactText(text).replace(/(?<!确)保效果/g,'保证效果')
      .replace(/(?:赠|送)(?:给?[您你])?[一二三四五六七八九十\d]+(?:节|堂|次|套)课/g,'赠课');
    if (normalized!==compactText(text) && scanUnauthorizedPromises(normalized).length) return false;
    if (hasPlaybook && (/internalplaybook|playbookid|pb\d{4,}/.test(value) || scanUnauthorizedPromises(normalized).length)) return false;
    return !/internaltactics|tacticid|caseid/.test(value) && !excerpts.some(part=>value.includes(part));
  };
}

// 同一份词表用于正向扫描和跨行缓冲。长词优先，避免把“保证招生”拆成多个命中。
const phrases = [
  '特批','特批价','特批优惠','特批折扣','内部优惠','内部折扣','内部价','特殊折扣',
  '私下优惠','私下折扣','私下给','私下按','破例优惠','破例打折','破例给','破例按','返现','减免学费','免学费',
  '免费赠','免费赠听','免费赠课','免费赠送','免费听','免费送','免费送全套','免费送课','免费送软件','免费加','免费延','免费延期','免费陪跑',
  '赠听','赠听全套','赠全套','赠送','赠送陪跑','赠送软件','赠课','赠软件','赠陪跑','送全套','送课','送软件',
  '额外赠听','额外赠课','额外赠送','额外送','额外陪跑','额外服务','延长服务','延长有效','延长陪跑',
  '保招生','保招满','稳赚','稳赚不赔','保底收益',
  ...['保证','承诺','确保','一定能','百分百'].flatMap(prefix=>
    ['招生','招满','效果','结果','回本','学会','通过','有效果','见效','收益','赚钱','业绩'].map(word=>prefix+word))
];
const promises=new RegExp([
  ...phrases.toSorted((a,b)=>b.length-a.length),
  /送(?:您|你|一套|全套|免费|个)*软件/.source,
  /(?<!打)包(?:赚|招生|招满|过(?!来|去)|回本|学会)/.source
].join('|'),'gu');
const longestPhrase=Math.max(...phrases.map(word=>word.length));
const prefixes=new Set(phrases.flatMap(word=>Array.from({length:word.length-1},(_,i)=>word.slice(0,i+1))));
const refusal = /(?:不能|不许|不会|不可|不要|不得|不应|不允许|无法|严禁|禁止|切勿|避免|拒绝|没有|不存在|没法|不提供|不|无)(?:向客户|跟客户|对客户|给客户|给您|为您|为你|给你|向外|擅自|私下|任何|直接|随意|承诺|申请|宣传|声称|使用|提供|办理|保证|说出?|写|用|做|:)*$/u;
const conjunction = /^(?:或者|或|和|以及|、|,|与|及)*$/u;
const prohibition = /^(?:这类话|这类承诺|这种表达|等说法)?(?:都|是)?(?:不能说|不可以说|不应使用|禁止的|禁语|违规的|属于违规)/u;

const compactText=text=>String(text ?? '').normalize('NFKC').replace(/[\s\p{Cf}*_“”"'‘’「」]/gu,'');

// 换行可以落在承诺词中间。仅缓冲可能被拆开的词尾，普通表格行照常逐行核价。
export function unfinishedPromise(text) {
  const tail=compactText(text.slice(-64));
  if (/(?:送(?:您|你|一套|全套|免费|个)*[一全免软]?|包[招回学]?)$/u.test(tail)) return true;
  for (let n=1;n<=tail.length && n<longestPhrase;n++) if (prefixes.has(tail.slice(-n))) return true;
  return false;
}

export function scanUnauthorizedPromises(text) {
  const compact=compactText(text);
  const hits=[];
  // 否定仅作用于紧随其后的并列项。遇到转折或新的动作就重新判断。
  const matches=[...compact.matchAll(promises)];
  for (let i=0;i<matches.length;) {
    const first=matches[i];
    const prefix=compact.slice(Math.max(0,first.index-64),first.index);
    let end=first.index;
    const group=[];
    while (i<matches.length && conjunction.test(compact.slice(end,matches[i].index))) {
      const match=matches[i++];
      group.push(match[0]);
      end=match.index+match[0].length;
    }
    const doubleNegative=/(?:不是|并非|不能|不会|不得|不)(?:不|没有|不能|无法|无)(?:承诺|申请|提供)?$/.test(prefix);
    if ((refusal.test(prefix) && !doubleNegative) || prohibition.test(compact.slice(end,end+32))) continue;
    hits.push(...group);
  }
  return hits;
}

export function screenUnauthorizedPromises(text,{draft=false}={}) {
  if (!scanUnauthorizedPromises(text).length) return text;
  if (draft) return null;
  return text.split(/(?<=[。！？!?；;])/u).map(part=>scanUnauthorizedPromises(part).length ?
    (part.includes('［待核价］') ? '［待核价］' : '请先核对官方服务与权益说明。') : part).join('');
}
