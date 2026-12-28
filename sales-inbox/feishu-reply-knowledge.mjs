import { readerPolicy, createKnowledgeCache, sameRestrictionPolicy, isRestrictedKnowledgeResource } from './modules/sidebar/restricted-knowledge-sources.mjs';
import { isOfficialPricingSource, projectKnowledge, readableKnowledge } from './modules/sidebar/pricing-source-guard.mjs';
import { contextHash } from './customer-ai-context.mjs';
import { defaultBusinessProfile, legacyProducts, retiredProducts } from './business-profile.mjs';

export const replyKnowledgeFor = (env = process.env, slots = []) => [
  { title: '产品卖点与产品介绍', token: env.DSH_SALES_FEISHU_PRODUCT_NODE || '' },
  { title: '销售原则', token: env.DSH_SALES_FEISHU_PRINCIPLES_NODE || '' },
  { title: '行业速查', token: env.DSH_SALES_FEISHU_INDUSTRY_NODE || '' },
  ...(slots || []),
];

export const replyKnowledgeSources = replyKnowledgeFor();

const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' });
const genericTerms = new Set([
  '客户', '销售', '产品', '资料', '建议', '问题', '回复', '沟通', '确认', '了解', '知道', '看看',
  '觉得', '可以', '一下', '现在', '需要', '想要', '时候', '正在', '怎么', '你好', '您好', '我们',
  '你们', '这个', '那个', '这样', '没有', '还是', '具体', '信息',
]);
const clean = value => typeof value === 'string' ? value.trim() : '';
const normalize = value => clean(value).normalize('NFKC').toLowerCase();

function xmlText(xml) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return xml.replace(/<[^>]+>/g, ' ').replace(/&(amp|lt|gt|quot|apos);/g, (_, key) => entities[key])
    .replace(/\s+/g, ' ').trim();
}

const blockId = attrs => attrs.match(/(?:^|\s)id="([A-Za-z0-9_-]+)"/)?.[1];

// 先汇总同一 revision 的所有分页，再按 children 顺序遍历。单元格及其子段落只在该行出现一次。
export function flattenBlocks(blocks, append, heading, full = false, allowTable) {
  const byId = new Map(), children = new Set(), seen = new Set();
  const invalid = () => { throw new Error('飞书知识库文档块不完整'); };
  for (const block of blocks) {
    if (!/^[A-Za-z0-9_-]+$/.test(block?.block_id || '') || byId.has(block.block_id)) invalid();
    byId.set(block.block_id, block);
    for (const id of block.children || []) children.add(id);
    for (const id of block.table?.cells || []) children.add(id);
  }
  function visit(id, cell) {
    const block = byId.get(id);
    if (!block || seen.has(id)) invalid();
    seen.add(id);
    if (block.table) {
      const { column_size: width, row_size: height } = block.table.property || {};
      const ids = block.table.cells?.length ? block.table.cells : block.children;
      if (cell || !Number.isSafeInteger(width) || width < 1 || !ids?.length ||
          ids.length % width || (height && ids.length !== height * width)) invalid();
      let headers, skip = false;
      for (let i = 0; i < ids.length; i += width) {
        const row = ids.slice(i, i + width).map(child => {
          const texts = [];
          visit(child, texts);
          return texts.join(full ? '\n' : ' ');
        });
        // 先看表头，包括没有数据行的空白模板。即使忽略表格仍遍历块以校验结构。
        if (!i && allowTable) skip = !allowTable(row);
        if (skip) continue;
        if (!i && !row.some(value => /[\d,.]+\s*元/.test(value))) { headers = row; continue; }
        if (row.some(Boolean)) append(ids[i], row.map((value, col) =>
          (headers?.[col] || '第' + (col + 1) + '列') + '：' + value).join('；'), row[0], headers, row);
      }
      return;
    }
    const kind = Object.keys(block).find(key => /^(?:heading[1-9]|text|bullet|ordered|quote|code)$/.test(key) ||
      full && ['callout','todo','equation'].includes(key) && block[key]?.elements);
    const text = (block[kind]?.elements || []).map(item => item.text_run?.content ?? item.equation?.content ?? '').join('').trim();
    if (text) {
      if (cell) cell.push(text);
      else if (kind.startsWith('heading')) heading(Number(kind.slice(-1)), text, id);
      else append(id, text);
    }
    for (const child of block.children || []) visit(child, cell);
  }
  for (const id of byId.keys()) if (!children.has(id)) visit(id);
  if (seen.size !== byId.size) invalid();
}

export function paragraphs(source, doc, wiki) {
  const result = [];
  const sections = [];
  const blocks = doc.blocks?.items ?? doc.blocks ?? doc.items ?? doc.content?.blocks ??
    (Array.isArray(doc.content) ? doc.content : null);
  const version = String(doc.revision_id ?? doc.version ?? contextHash(blocks?.length ? blocks : doc.content));
  function heading(level, text) {
    sections.splice(level - 1);
    sections[level - 1] = text;
  }
  function append(id, text, firstCell) {
    result.push({
      ...(source.key && { slotKey: source.key }), title: source.title, section: sections.filter(Boolean).join(' / ') || '正文',
      url: wiki + source.token + (id ? '#' + id : ''), excerpt: firstCell !== undefined ? text : text.slice(0, 520),
      ...(firstCell === undefined && text.length > 520 && { paragraphHash:contextHash(text) }),
      revision: doc.revision_id, version, readAt: doc.readAt, products: source.products,
      ...(firstCell !== undefined && { firstCell }),
    });
  }
  if (Array.isArray(blocks) && blocks.length) flattenBlocks(blocks, append, heading);
  if (result.length) return result;
  const raw = typeof doc.content === 'string' ? doc.content : '';
  if (!/<(?:table|h[1-6]|p|li|blockquote)\b/.test(raw)) {
    for (const line of raw.split(/\r?\n/)) if (line.trim()) append(null, line.trim(), line.includes('\t') ? line.split('\t')[0] : undefined);
  }
  for (const [, tag, attrs, content] of raw.matchAll(/<(table|h[1-6]|p|li|blockquote)\b([^>]*)>([\s\S]*?)<\/\1>/g)) {
    if (tag === 'table') {
      let headers;
      for (const [, rowAttrs, row] of content.matchAll(/<tr\b([^>]*)>([\s\S]*?)<\/tr>/g)) {
        const cells = [...row.matchAll(/<t([hd])\b[^>]*>([\s\S]*?)<\/t\1>/g)].map(cell => xmlText(cell[2]));
        if (!headers) { headers = cells; continue; }
        if (!cells.some(Boolean)) continue;
        const text = cells.map((value, i) => (headers[i] || '第' + (i + 1) + '列') + '：' + value).join('；');
        append(blockId(rowAttrs) || blockId(row) || blockId(attrs), text, cells[0]);
      }
      continue;
    }
    const body = xmlText(content);
    if (!body) continue;
    if (tag.startsWith('h')) {
      heading(Number(tag.slice(1)), body);
    } else if (blockId(attrs) && (body.length >= 18 || /(?:\d|[百千万])\s*元/.test(body))) append(blockId(attrs), body);
  }
  if (!result.length) throw new Error('没有可读取的知识段落');
  return result;
}

function matchIndustry(blocks, sources) {
  const rows = blocks.filter(block => !block.slotKey && block.title === '行业速查' && block.firstCell).map(block => ({
    block, aliases: normalize(block.firstCell).split(/[:、]/).map(alias => alias.trim())
      .filter(alias => alias.length >= 2 && !genericTerms.has(alias)),
  }));
  // 先看最新客户原话，再看档案。多行命中同一句时采用最长的具体品类词。
  for (const source of sources.map(normalize).filter(Boolean)) {
    let best, longest = 0;
    for (const { block, aliases } of rows) {
      for (const alias of aliases) {
        if (alias.length > longest && source.includes(alias)) {
          best = block;
          longest = alias.length;
        }
      }
    }
    if (best) return { ...best, usage: '待核实的行业假设，仅用“先问这句”探需' };
  }
}

const compact = value => normalize(value).replace(/\s+/g, '');
const productTerms = product => [product.name, ...product.aliases].map(compact).filter(Boolean);
function includes(text, product) {
  const value = compact(text);
  return productTerms(product).some(name => value.includes(name));
}
const defaults = defaultBusinessProfile().products;
const defaultNames = new Map(defaults.map(p => [compact(p.name), p.productId]));
const knownTerms = [...retiredProducts, ...legacyProducts, ...defaults].flatMap(productTerms);

// 已知但本公司目录未承接的名字是换了话题，不能跳过它继续向前找上一款。
function unavailableProductMatcher(products) {
  const active = new Set(products.flatMap(p => productTerms(p).filter(term =>
    !defaultNames.has(term) || term === compact(p.name) || p.productId === defaultNames.get(term))));
  const terms = [...new Set([...knownTerms, ...active])].sort((a,b) => b.length - a.length);
  return text => {
    let rest = compact(text);
    for (const term of terms) {
      if (!rest.includes(term)) continue;
      if (!active.has(term)) return true;
      rest = rest.replaceAll(term, ' ');
    }
    return false;
  };
}

function rowProducts(block, products) {
  // 合并价目行会把“招生获客坊”简写为“招生获客”，只在行首产品栏识别这种写法。
  const first = normalize(block.firstCell);
  return products.filter(product => includes(first, product) || product.aliases.some(alias =>
    alias.length >= 5 && alias.endsWith('坊') && first.includes(normalize(alias.slice(0, -1)))));
}

// 检索和历史复核共用相同的价格归属推断，不把整份文档的编号当作单行依据。
function paragraphCandidate(block, products, index) {
  const { firstCell, ...item } = block;
  const row = rowProducts(block, products);
  const mentioned = products.filter(p => includes(normalize(item.section + ' ' + item.excerpt), p));
  const owners = row.length ? row : mentioned.length ? mentioned :
    products.filter(p => item.products.length === 1 && item.products.includes(p.productId));
  const pricingProducts = owners.map(({ productId, name, aliases }) => ({ productId, name, aliases }));
  return { ...item, ref: 'K' + (index + 1), pricingProducts, ...(row.length && { productRow: true }),
    ...(owners.length === 1 && { product: owners[0].name, productId: owners[0].productId }) };
}

function matchParagraphs(blocks, messages, target, followups, products, portrait, dossier, limit = 3) {
  const anchor = target?.direction === 'incoming' ? target : messages.findLast(item => item.direction === 'incoming' && clean(item.text));
  const focus = normalize(anchor?.text || (messages.length ? '' : followups[0]?.text));
  if (!focus) return [];
  const anchorIndex = messages.indexOf(anchor);
  const earlier = messages.slice(0, anchorIndex < 0 ? messages.length : anchorIndex).slice(-8).reverse();
  const askingPrice = /价格|学费|售价|价钱|多少\s*钱|费用|收费|报价|什么价|团报价?|几个人.{0,5}价/.test(focus);
  const askingProductDetails = askingPrice || /权益|课程|交付/.test(focus);
  const unavailable = unavailableProductMatcher(products);
  const unresolved = unavailable(focus);
  const names = unresolved ? [] : products.filter(product => includes(focus, product));
  if (!names.length && !unresolved && (askingProductDetails || /这个|怎么|如何/.test(focus))) {
    const latest = earlier.find(item => unavailable(item.text) || products.some(product => includes(item.text, product)));
    if (latest && !unavailable(latest.text)) names.push(...products.filter(product => includes(latest.text, product)));
  }
  if (askingPrice && names.length !== 1) return [];
  const terms = new Set([...segmenter.segment(focus)].filter(item =>
    item.isWordLike && item.segment.length >= 2 && !genericTerms.has(item.segment) &&
    /[\p{L}]/u.test(item.segment)).map(item => item.segment));
  if (askingPrice) for (const synonym of ['价格', '费用', '收费', '报价']) terms.add(synonym);
  const askingEnrollmentResult = /招.{0,5}(?:多少|几).{0,3}(?:学生|学员|人)|(?:保证|保底|承诺).{0,5}招生/.test(focus);
  // Keep policy context across turns without mixing products into the price focus.
  const policyFocus = !names.length && !askingPrice ? [focus, ...earlier.filter(row => row.direction === 'incoming')
    .map(row => row.text)].join(' ') : focus;
  const policyTerms = policyFocus.match(/退款|折扣|返现|独家|授权|补课|回本|驻校|代运营/g) || [];
  const score = block => {
    const heading = normalize(block.section);
    const text = heading + ' ' + normalize(block.excerpt);
    const matches = [...terms].filter(term => text.includes(term));
    const relevance = matches.reduce((sum, term) => sum + (heading.includes(term) ? 2 : 1) + (term.length >= 4 ? 2 : 0), 0);
    if (!block.slotKey && block.title === '销售原则') {
      if (askingEnrollmentResult && (/招.{0,6}多少学生/.test(heading) || /不能承诺招生|保证招生/.test(block.excerpt))) return 24 + relevance;
      if (policyTerms.some(term => text.includes(term))) return relevance + (policyTerms.some(term => heading.includes(term)) ? 12 : 6);
      return !askingPrice && (matches.length >= 2 || matches.some(term => term.length >= 4)) ? relevance : 0;
    }
    if (askingProductDetails && names.length !== 1) return 0;
    const dedicated = names.length === 1 && block.products.length === 1 && block.products.includes(names[0].productId);
    const namedSection = names.some(product => includes(heading, product));
    const row = rowProducts(block, products);
    const productRow = row.some(product => names.includes(product));
    if (names.length && row.length && !productRow) return 0;
    const named = dedicated || namedSection || productRow || names.some(product => includes(text, product));
    if (names.length && (!named || products.some(product => !names.includes(product) && includes(heading, product)))) return 0;
    if (!named && matches.length < 2 && !matches.some(term => term.length >= 4)) return 0;
    const priceSection = askingPrice && /报价|价格|费用|收费/.test(heading);
    return (named ? 7 : 0) + (namedSection ? 3 : 0) + (priceSection ? 5 : 0) +
      (askingPrice && productRow && /元/.test(block.excerpt) ? 10 : 0) + relevance;
  };
  const primary = blocks.filter(item => item.slotKey || item.title !== '行业速查').map(item => ({ item, score: score(item) }))
    .filter(item => item.score > 0).sort((a, b) => b.score - a.score).map(row => row.item);
  const industry = matchIndustry(blocks, [anchor?.direction === 'incoming' ? focus : '',
    ...earlier.filter(row => row.direction === 'incoming').map(row => row.text),
    dossier?.business?.value, portrait?.card?.subject, portrait?.card?.role, dossier?.role?.value]);
  const selected = industry ? [...primary.slice(0, limit - 1), industry] : primary.slice(0, limit);
  return selected.map((block, index) => paragraphCandidate(block, products, index));
}

// 军师独用。原回复生成、画像等调用方继续走原来的单产品检索。
function coachMatches(blocks, products, messages, coach, limit) {
  const { question, pastedText, screenshots = [], turns = [], suggestionId, intent = {} } = coach;
  const named = text => products.filter(product => [product.name, ...product.aliases, product.productId]
    .some(alias => alias && compact(text).includes(compact(alias))));
  const incoming = messages.filter(row => row.direction === 'incoming').map(row => row.text).reverse();
  const material = [pastedText, ...screenshots.slice().reverse()].filter(Boolean);
  const customer = [...material, ...incoming];
  const previous = turns.slice().reverse().flatMap(turn =>
    [turn.question, turn.products?.join(' '), turn.pastedText, turn.answer].filter(Boolean));
  const prior = suggestionId ? [...customer, ...previous] : [...previous, ...customer];
  const unavailable = unavailableProductMatcher(products);
  const mentionsProduct = text => named(text).length || unavailable(text);
  const latest = material.find(mentionsProduct) || prior.find(mentionsProduct);
  const focus = [question, !question || suggestionId ? customer[0] : '', intent.query].filter(Boolean).join(' ');
  const explicit = named(question);
  const all = !explicit.length && (/(?:所有|全部|全套|各个|哪些|所有的|各款|全线|全部的)(?:在售的?|的)?(?:产品|课程|项目|套餐)|价目表|产品清单/.test(question) ||
    (intent.all && !suggestionId));
  const inferred = products.filter(p => intent.products?.some(id => id === p.productId || id === p.name));
  const anchor = named(latest);
  let names = anchor;
  if (all) names = products;
  else if (explicit.length) names = explicit;
  else if (!latest || !suggestionId && inferred.length && inferred.every(p => anchor.includes(p))) names = inferred;
  const price = intent.price || /价格|学费|售价|价钱|多少钱|费用|收费|报价|什么价|团报|嫌贵|太贵|几块|多贵|怎么卖/.test(focus);
  const search = text => matchParagraphs(blocks, messages, { direction:'incoming', text }, [], products, null, null, limit);
  if (unavailable(question) || !explicit.length && !all && unavailable(latest)) {
    // 非询价仍可检索通用政策，不为未配置的产品附上其他产品的价目。
    return { candidates:price ? [] : search(question).filter(row=>!row.pricingProducts.length), products:[] };
  }
  if (!names.length) return { candidates:search(focus), products:[] };
  // 每款单独召回，逐层交错取样，避免首款的长文档挤占所有名额。归属只从原文推断。
  const groups = names.map(p => search(p.name + (price ? ' 价格 费用' : ' 产品介绍 ' +
    (names.length === 1 ? focus : ''))).filter(row => row.pricingProducts.some(owner => owner.productId === p.productId)));
  const seen = new Set(), candidates = [];
  const cap = coach.intent ? Math.max(limit, names.length) : limit;
  function add(item) {
    if (!item || candidates.length >= cap) return;
    const key = JSON.stringify([item.url, item.section, item.excerpt, item.version]);
    if (seen.has(key)) return;
    seen.add(key);
    candidates.push({ ...item, ref:'K' + (candidates.length + 1) });
  }
  for (let i = 0; i < limit; i++) for (const group of groups) add(group[i]);
  if (!price) search(focus).forEach(add);
  return { candidates, products:names.map(p => p.productId) };
}

export function createFeishuReplyKnowledge(readFeishu, env = process.env, profile, now = Date.now, targets, storage) {
  const policyNow=()=>readerPolicy(readFeishu,storage,targets?.knowledge?.());
  const cachedKnowledge=createKnowledgeCache(now,policyNow,256);
  let latestVersion = '', latestPolicy;
  const fetchSources = async (input, options={}, retry=true) => {
    const { messages, target, followups = [], portrait, dossier }=input;
    const { limit = 3, requireAll = false, coach, reviewUrls }=options;
    const policy=policyNow();
    if (!policy.ok) return { candidates: [], status: 'failed' };
    const legacySources = env === process.env ? replyKnowledgeSources : replyKnowledgeFor(env);
    const current = profile?.() || defaultBusinessProfile({ feishu: {
      product: legacySources[0].token,
      principles: legacySources[1].token,
      wikiUrl: env.DSH_SALES_FEISHU_WIKI_URL,
    } });
    const strict = targets && !targets.legacyEnabled();
    const targetScope = strict ? targets.knowledge() : null;
    const wiki = (strict ? targetScope?.url : current.knowledge.wikiUrl) || 'https://open.feishu.cn/wiki/';
    const byDocument = new Map();
    function add(title, token, productIds, slotKey) {
      if (!token || isRestrictedKnowledgeResource(policy,token)) return;
      const key = JSON.stringify([slotKey, title, token]);
      if (!byDocument.has(key)) byDocument.set(key, { title, token, key: slotKey, products: [] });
      byDocument.get(key).products.push(...productIds);
    }
    if (strict) {
      const ids = current.products.map(product => product.productId);
      add('产品卖点与产品介绍', targetScope?.product, ids);
      add('销售原则', targetScope?.principles, ids);
    } else {
      for (const product of current.products) {
        add('产品卖点与产品介绍', product.knowledgeNode, [product.productId]);
        add('销售原则', product.principlesNode, [product.productId]);
      }
    }
    add('行业速查', strict ? targetScope?.industry : legacySources[2].token, []);
    for (const slot of targetScope?.slots || []) add(slot.title, slot.token, [], slot.key);
    // 历史链接只用来筛选当前允许的文档，绝不按落库 URL 直接请求。
    const reviewDocs = reviewUrls && new Set([...reviewUrls].map(url => url.split('#')[0]));
    const configured = [...byDocument.values()].filter(source => !reviewDocs || reviewDocs.has(wiki + source.token));
    const ttl = current.knowledge.ttlSeconds * 1000;
    const docs = await Promise.allSettled(configured.map(async source => {
      const url = wiki + source.token;
      return cachedKnowledge({policy,resource:source.token,ttl,
        identity:[targetScope?.tenantKey,env.DSH_SALES_FEISHU_APP_ID,url],
        fetch:async()=>{
          const data=await readFeishu(['docs', '+fetch', '--doc', url,
            '--doc-format', 'blocks', '--detail', 'with-ids', '--as', 'user'], '飞书知识库资料暂不可读。');
          return {...data,readAt:new Date(now()).toISOString()};
        },
        project:response=>{
          const result=response.data ?? response;
          const doc=result.document ?? result;
          return paragraphs(source,{...doc,blocks:doc.blocks ?? result.blocks ?? result.items,readAt:response.readAt},wiki);
        }});
    }));
    if (!sameRestrictionPolicy(policy,policyNow())) {
      if (retry) return fetchSources(input,options,false);
      return {candidates:[],status:'failed'};
    }
    const read = docs.filter(result => result.status === 'fulfilled');
    if (requireAll && read.length < docs.length) return { candidates: [], status: 'failed' };
    const blocks = read.flatMap(doc => doc.value);
    if (reviewUrls) {
      return { candidates:blocks.filter(block => reviewUrls.has(block.url))
        .map((block, index) => paragraphCandidate(block, current.products, index)) };
    }
    const { candidates, products } = coach
      ? coachMatches(blocks, current.products, messages, coach, limit)
      : { candidates:matchParagraphs(blocks, messages, target, followups, current.products, portrait, dossier, limit) };
    latestPolicy=policy;
    latestVersion = contextHash([current.products, configured.map((source, index) => [source.title, docs[index].status,
      docs[index].value?.map(item => [item.url, item.version])])]);
    return { readCount: read.length, failedCount: docs.length - read.length, candidates, ...(coach && { products }), principles: blocks.filter(item => !item.slotKey && item.title === '销售原则').slice(0, 12),
      version: latestVersion, status: !configured.length ? 'unconfigured' : !read.length ? 'failed'
        : candidates.length ? 'matched' : 'no-match' };
  };
  return Object.assign(fetchSources, { version: () => latestPolicy && sameRestrictionPolicy(latestPolicy,policyNow()) ? latestVersion : '' });
}

// K 编号由本轮排序决定，文档 revision 也会因其他段落变动。这里仅核对原段及其报价归属。
function paragraphStamp(item) {
  const proof=[item.url, item.title, item.sectionTitle || item.section, item.paragraphHash || item.excerpt,
    item.productId, item.product, item.pricingProducts, item.productRow];
  if (item.managed) proof.push(item.quoteFacts);
  return contextHash(proof);
}

export async function reviewCoachKnowledge(load, reviewUrls, options={}) {
  if (!reviewUrls.size) return new Map();
  const { candidates, status, sync } = await load({ messages:[] }, { reviewUrls });
  if (status === 'failed') return new Map();
  return new Map(candidates.filter(item=>readableKnowledge(item,options)).map(item =>
    [paragraphStamp(item), projectKnowledge(item,{...item,text:item.excerpt,sync},options)]));
}

export async function sidebarKnowledge(fetchSources, { messages, pastedText, question, coach, ...options }) {
  const recent = messages.slice(-30);
  for (const text of [clean(pastedText), clean(question)]) {
    if (text) recent.push({ direction: 'incoming', text });
  }
  try {
    const { candidates, status, readCount, failedCount, version, products, sync, differences, overview, hit, privateQuery,
      evidence=[],priceCatalog } = await fetchSources(
      { messages:coach ? messages.slice(-30) : recent }, { limit:5, coach:coach && { ...coach, question, pastedText } });
    const knowledgeStatus = readCount > 0 && failedCount > 0 ? 'partial' : status;
    const valid=item=>isOfficialPricingSource(item,options);
    const selected=candidates.filter(item=>readableKnowledge(item,options));
    const knowledge = selected.map(item=>{
      const { ref, title, url, excerpt, section, sectionTitle, version, product, productId, pricingProducts, productRow, managed, rule, quoteFacts, priceStale }=item;
      const approved=valid(item);
      return projectKnowledge(item,{
        ref, title, url, text: excerpt, ...((sectionTitle || section) && { sectionTitle: sectionTitle || section }),
        ...(!approved && {official:false}),
        ...(managed && {managed,rule,quoteFacts:approved ? quoteFacts : [],...(priceStale!==undefined && {priceStale})}),
        ...(version != null && { version }), ...(product && { product }), ...(productId && { productId }),
        ...(pricingProducts?.length && { pricingProducts:pricingProducts.filter(valid) }), ...(productRow && { productRow }),
      },options);
    });
    // 军师的后备核价段落只供服务器使用，不把整库文本放进模型 JSON。
    const lastRef=Math.max(0,...candidates.map(k=>Number(k.ref?.slice(1)) || 0));
    const extra=evidence.filter(valid).map((item,i)=>projectKnowledge(item,{...item,ref:'K'+(lastRef+i+1)},options));
    if (priceCatalog && !privateQuery) Object.defineProperties(knowledge,{
      evidence:{value:extra},catalog:{value:priceCatalog.filter(valid)}
    });
    return { knowledgeStatus, knowledge, ...(coach && { version, products }),
      ...(sync && { sync,differences,overview,hit,privateQuery }),
      ...(coach?.intent && { stamps:[...selected,...extra].map(item => [item.ref, paragraphStamp(item)]) }) };
  } catch {
    return { knowledgeStatus: 'failed', knowledge: [] };
  }
}
