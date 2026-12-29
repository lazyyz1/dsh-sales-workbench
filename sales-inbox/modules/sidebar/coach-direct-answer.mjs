import { randomUUID } from 'node:crypto';
import { sidebarKnowledge } from '../../feishu-reply-knowledge.mjs';
import { scanTextRedlines } from '../evidence-guard/redline.mjs';
import { chatModeFor } from './coach-chat-store.mjs';
import { scanAmounts, verifyPrices } from './coach-prices.mjs';
import { asksPrivate, originalPriceRow } from './knowledge-index.mjs';
import { isOfficialPricingSource, scanUnauthorizedPromises } from './pricing-source-guard.mjs';

const compact = text => typeof text === 'string' ? text.normalize('NFKC').toLowerCase().replace(/\s+/g,'') : '';
const dependent = /刚才|刚刚|上面|之前|前面|上次|上文|前者|后者|那个|这个|那款|这款|它|他|她|再算|一起|合起来|加上|另外那|还有呢/;
const complex = /对比|比较|区别|怎么选|推荐|适合|改写|改短|话术|草稿|怎么回|帮我写|嫌贵|太远|异议|打折|折扣|优惠|赠课|便宜|团报|拼单|几个人|算账|定制|排期|师资|案例|退费|开票|流程/;
const directory = /^(?:(?:都?有哪些|所有的?|全部的?|各款)(?:在售的?)?(?:产品|课程|项目)|(?:产品|课程|项目)(?:目录|清单|概览|有哪些|价目表)|价目表)(?:(?:和|及|与|,?分别)?(?:价格|报价|多少钱))?$/;
const quote = /^(.+?)(?:的)?(?:官方|标准)?(?:多少钱|什么价|怎么收费|如何收费|(?:价格|报价|收费|售价|费用|学费)(?:是?多少(?:钱)?)?|(?:报价)?(?:档位|计费单位|适用条件)(?:有哪些|是什么)?)$/;

export function freshDirectSync(sync, now = Date.now) {
  if (sync?.state !== 'ready' || typeof sync.syncedAt !== 'string') return false;
  const age = now() - Date.parse(sync.syncedAt);
  return age >= 0 && age < 5 * 60_000;
}

function queryFor(input, prepared) {
  // 1. 只接受知识会话，不让无客户的聊单、场景按钮或截图进入直返。
  if (chatModeFor(input.mode,input.customerId) !== 'knowledge' || input.customerId || input.suggestionId ||
      input.batchIds?.length || input.contextBatchIds?.length || prepared.batchVersions.size || prepared.screenshots.length) return;
  // 2. 不从历史推断产品。多轮也必须完整匹配目录问题或显式产品名。
  if (input.pastedText?.trim() || !input.question?.trim() || asksPrivate(input.question)) return;
  const text = compact(input.question).replace(/^(?:请问|请查一下|请列出|列出)?(?:目前|现在|现行)?(?:官方)?/,'').replace(/[?。！!]+$/,'');
  if (dependent.test(text)) return;
  // 3. 负面词只作提前拦截，整句白名单决定能否检索。
  if (complex.test(text)) return;
  if (directory.test(text)) return { all:true, price:/价|钱/.test(text) };
  const name = quote.exec(text)?.[1];
  if (name) return { all:false, price:true, name };
}

const safeText = text => !scanUnauthorizedPromises(text).length &&
  scanTextRedlines(text).hits.every(hit => hit.level !== 'P0');

const amountText=key=>Math.floor(key/100)+(key%100 ? '.'+String(key%100).padStart(2,'0') : '')+'元';

function quoteLine(product, fact, source) {
  const { key, group, grade, count, minimum, kind, from, project, per, units } = fact;
  if (!Number.isSafeInteger(key) || key <= 0 || fact.conflict || !Array.isArray(units) ||
      !units.every(unit => /^(?:人|家|年|月|周|天|日|班|门|次|场|节|套|坊|期|学时|课时|小时|学期|季度?)$/.test(unit)) ||
      group && !/^(?:联报|[1-9]\d*家(?:及以上)?)$/.test(group) ||
      grade && !['单年级','全阶'].includes(grade) ||
      count != null && (!Number.isSafeInteger(count) || count <= 0) ||
      kind && !['学费','单价'].includes(kind) || !!project !== !!from) return;
  // 索引的档位由这些字段组成。不认识的限定不能在格式化时丢掉。
  const people = count ? count+'人'+(minimum ? '及以上' : '') : '';
  const tier = [group,grade,people,kind,from && '起步价'].filter(Boolean).join('');
  if (fact.tier !== tier) return;
  const joint = group === '联报' || parseInt(group) >= 2 && /联报|合报/.test(source);
  const level = grade === '全阶' && source.includes('小学全阶') ? '小学全阶' : grade;
  const label = [
    group === '1家' ? '单家' : group === '联报' ? '' : group,
    joint && (source.includes('同期联报') ? '同期联报' : '联报'), level, people, kind,
    per && !units.includes('家') && '每家',
  ].filter(Boolean).join('');
  return product.name + (label ? '（'+label+'）' : '') + ' ' + amountText(key) +
    units.map(unit => '/'+unit).join('') + (from ? '起，按工程量核定' : '') + '。';
}

const priceLabel=/官方报价|标准价|价格|售价|学费|单价|费用|报价|收费|定价|核准价|金额/;
const priceHeader=new RegExp('^(?:'+priceLabel.source+')$');

function priceContent(origin,product) {
  const {text,cells,headers,column}=origin;
  const names=[product.name,...(product.aliases ?? [])].map(compact).filter(Boolean);
  if (!cells) {
    const value=compact(text).replace(/^(?:产品名称|产品名|产品|课程名称|项目名称):/,'');
    const name=names.sort((a,b)=>b.length-a.length).find(n=>value.startsWith(n));
    return name ? value.slice(name.length) : value;
  }
  if (!Number.isInteger(column) || column<0 || !names.includes(compact(cells[column]))) return;
  // 飞书文档保留空列，电子表格略过空列，旧快照只拼列值。必须能还原整行。
  const labeled=cells.map((v,i)=>(headers[i] || '第'+(i+1)+'列')+'：'+v);
  if (![labeled.join('；'),labeled.filter((_,i)=>cells[i]).join('；'),cells.join('；')].includes(text)) return;
  const fees=[];
  for (const [i,value] of cells.entries()) {
    if (i===column) continue;
    const header=compact(headers[i]);
    if (priceHeader.test(header)) {
      if (compact(value)) fees.push(value);
    } else if (header!=='备注' || !['','无'].includes(compact(value))) return;
  }
  return fees.join('；');
}

// 只归一化等价写法和排版。按原顺序逐笔比对，额外的数字、单位、档位或说明都不能消失。
const labels=new RegExp(priceLabel.source,'g');
const tierNumbers={单:1,一:1,两:2,二:2,三:3,四:4,五:5};
const terms=text=>compact(text).replace(/[(),;:、。]/g,'').replace(labels,'')
  .replace(/[单一两二三四五](?=家|人)/g,n=>tierNumbers[n]).replace(/合报/g,'联报')
  .replace(/每家(\d+(?:\.\d+)?元)/g,'$1/家')
  .replace(/起步价(\d+(?:\.\d+)?元)按工程量核定/g,'$1起按工程量核定');

function directPriceLines(row) {
  const facts=row.quoteFacts, origin=originalPriceRow(facts);
  if (!origin || origin.text!==row.text || row.pricingProducts?.length!==1) return;
  const [product]=row.pricingProducts;
  const content=priceContent(origin,product);
  if (!content) return;
  const amounts=scanAmounts(content);
  if (!amounts.length || amounts.length!==facts.length) return;
  const lines=[];
  let normalized='',cursor=0;
  for (const [i,{key,start,end}] of amounts.entries()) {
    const fact=facts[i];
    if (fact.product!==product.productId || fact.key!==key) return;
    const line=quoteLine(product,fact,row.text);
    if (!line) return;
    lines.push(line);
    normalized+=content.slice(cursor,start)+amountText(key);
    cursor=end;
  }
  const rendered=lines.map(line=>line.slice(product.name.length)).join('');
  if (terms(normalized+content.slice(cursor))===terms(rendered)) return lines;
}

export function matchesDirectAnswer(body,sources) {
  // 纯目录只列产品名。价格回执必须能用每个原段重新生成全部档位，不能只核对金额。
  const names=new Set(sources.flatMap(row=>row.pricingProducts.map(p=>p.name)));
  if (body==='现行产品有'+[...names].join('、')+'。') return true;
  const lines=new Set();
  for (const source of sources) {
    const rendered=directPriceLines(source);
    if (!rendered) return false;
    for (const line of rendered) lines.add(line);
  }
  return [...lines].join('\n')===body;
}

function buildAnswer(query, result, catalog, pricing) {
  // 4. 以完整目录核对检索归属，不能只取搜索排名第一项。
  if (!Array.isArray(catalog) || !catalog.length || !Array.isArray(result.products) ||
      catalog.some(p => !compact(p?.name) || p.aliases && !Array.isArray(p.aliases))) return;
  const products = query.all ? catalog : catalog.filter(p => [p.name,...(p.aliases ?? [])]
    .some(name => compact(name) === query.name));
  const ids = new Set(products.map(p => p.productId));
  if (!query.all && products.length !== 1 || ids.size !== products.length ||
      result.products.length !== ids.size || result.products.some(id => !ids.has(id)) ||
      new Set(result.products).size !== ids.size || new Set(products.map(p => compact(p.name))).size !== ids.size) return;

  const official = item => isOfficialPricingSource(item,pricing);
  const sources = [], lines = [];
  for (const p of products) {
    // 5. 只采信当前租户的官方条目及对应的正式价格行。规则、话术和旁证不作价目。
    if (!p.productId || !official(p)) return;
    const rows = result.knowledge.filter(k => k.pricingProducts?.some(owner => owner.productId === p.productId));
    const usable = row => row.managed && official(row) && row.pricingProducts.every(official) &&
      row.pricingProducts.some(owner => owner.name === p.name && owner.productId === p.productId) &&
      row.text && safeText(row.text);
    const tiers = new Map();
    for (const row of rows) {
      const facts = row.quoteFacts?.filter(f => f.product === p.productId);
      if (!facts?.length) continue;
      if (!usable(row)) return;
      const rendered=query.price && directPriceLines(row);
      if (query.price && !rendered) return;
      for (const [i,fact] of facts.entries()) {
        const line = query.price ? rendered[i] : quoteLine(p,fact,row.text);
        const scope = JSON.stringify([fact.group,fact.grade,fact.count,fact.minimum]);
        if (!line || tiers.has(scope) && tiers.get(scope) !== line) return;
        tiers.set(scope,line);
      }
      if (!sources.includes(row)) sources.push(row);
    }
    if (!tiers.size) {
      // 纯目录也要有可复核的产品行，但不要求每款产品都已公布价格。
      const entry = rows.find(row => row.productRow && usable(row));
      if (query.price || !entry) return;
      if (!sources.includes(entry)) sources.push(entry);
    }
    lines.push(...(query.price ? tiers.values() : [p.name]));
  }
  // 6. 所有展示引用必须可按 URL 和原段指纹复核，不能只保存本轮的 K 编号。
  const refs = sources.map(k => k.ref);
  const references = result.stamps?.filter(([ref]) => refs.includes(ref));
  if (!references?.length || references.length !== refs.length || new Set(refs).size !== refs.length ||
      sources.some(k => !k.url || !k.title || k.stale || k.priceStale || !/^K[1-9]\d*$/.test(k.ref) ||
        !references.some(([ref,stamp]) => ref === k.ref && stamp))) return;
  // 7. 只有结构化字段进入正文。逐句核价、承诺和红线检查均须通过。
  const text = query.price ? lines.join('\n') : '现行产品有' + lines.join('、') + '。';
  const checked = verifyPrices(text,sources,refs,{ ...pricing, strict:true, partial:true });
  if (checked.priceVerification.priceUnverified !== false || checked.text !== text || text.includes('［待核价］') ||
      query.price && !checked.priceVerification.citations.length || !safeText(checked.text)) return;
  return { sources, references, answer:{ ...checked, refs, drafts:[], messageId:randomUUID(), answerMode:'official_direct' } };
}

export async function tryDirectAnswer({ input, prepared, turn, pricing, loadKnowledge, now }) {
  const query = queryFor(input,prepared);
  if (!query) return;
  const { question, requestId, generation } = input;
  // 直接核对投影前的同步状态和冲突标记。
  let snapshot;
  const result = await sidebarKnowledge(async (...args) => {
    snapshot = await loadKnowledge(...args);
    return snapshot;
  }, { ...pricing, messages:[], question, coach:{ intent:{ all:query.all, price:query.price }, hasCustomer:false } });
  if (result.knowledgeStatus !== 'matched' || snapshot.hit === false || snapshot.privateQuery ||
      snapshot.differences?.length || snapshot.stale || snapshot.priceStale || !freshDirectSync(snapshot.sync,now)) return;
  // 先检查投影前的价目，避免一个失效档位被过滤掉后只报另一档。
  if (snapshot.candidates.some(k => Array.isArray(k.quoteFacts) && k.quoteFacts.some(f => result.products?.includes(f?.product)) &&
      (!isOfficialPricingSource(k,pricing) || k.pricingProducts?.some(p => !isOfficialPricingSource(p,pricing))))) return;
  const built = buildAnswer(query,result,snapshot.priceCatalog ?? loadKnowledge.catalog?.(),pricing);
  if (!built) return;
  // 8. 与模型回答共用租约、持久化、引用复核和历史回读。
  const { answer, sources, references } = built;
  const meta = { conversationId:turn.conversationId, requestId, generation, customerId:null,
    contextVersion:prepared.version, knowledgeStatus:result.knowledgeStatus,
    knowledge:sources.map(({ref,title,url}) => ({ref,title,url})),
    ...(result.sync && {knowledgeSync:result.sync}), ...(prepared.invalidated && {invalidatedReason:'context_changed'}) };
  const user = { messageId:randomUUID(), role:'user', text:question, attachments:{ pastedChars:0, screenshotCount:0 } };
  return { mode:'knowledge', meta, user, answer, products:result.products, references, excluded:prepared.excluded,
    reports:[], materialStamps:[], batchVersions:new Map() };
}
