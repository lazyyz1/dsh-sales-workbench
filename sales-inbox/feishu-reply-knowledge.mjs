import { contextHash } from './customer-ai-context.mjs';
import { defaultBusinessProfile } from './business-profile.mjs';

export const replyKnowledgeFor = (env = process.env) => [
  { title: '产品卖点与产品介绍', token: env.DSH_SALES_FEISHU_PRODUCT_NODE || '' },
  { title: '销售原则', token: env.DSH_SALES_FEISHU_PRINCIPLES_NODE || '' },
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

function paragraphs(source, doc, wiki) {
  const result = [];
  const sections = [];
  const version = String(doc.revision_id ?? contextHash(doc.content));
  for (const block of doc.content.matchAll(/<(h[1-6]|p|li|blockquote)\b([^>]*)>([\s\S]*?)<\/\1>/g)) {
    const [, tag, attrs, content] = block;
    const body = xmlText(content);
    if (!body) continue;
    if (tag.startsWith('h')) {
      const level = Number(tag.slice(1));
      sections.splice(level - 1);
      sections[level - 1] = body;
      continue;
    }
    const id = attrs.match(/\bid="([A-Za-z0-9_-]+)"/)?.[1];
    if (!id || body.length < 18) continue;
    result.push({
      title: source.title,
      section: sections.filter(Boolean).join(' / ') || '正文',
      url: wiki + source.token + '#' + id,
      excerpt: body.slice(0, 520),
      revision: doc.revision_id,
      version,
      readAt: doc.readAt,
      products: source.products,
    });
  }
  if (!result.length) throw new Error('No readable paragraphs');
  return result;
}

function matchParagraphs(blocks, messages, target, followups, products) {
  const includes = (text, product) => [product.name, ...product.aliases].some(name => text.includes(normalize(name)));
  const productNames = products;
  const incoming = messages.filter(item => item.direction === 'incoming' && clean(item.text));
  const focus = normalize((target?.direction === 'incoming' ? target.text : incoming.at(-1)?.text) ||
    (messages.length ? '' : followups[0]?.text));
  if (!focus) return [];
  const askingPrice = /价格|多少\s*钱|费用|收费|报价/.test(focus);
  const askingProductDetails = askingPrice || /权益|课程|交付/.test(focus);
  const anchor = target || incoming.at(-1);
  const earlier = messages.slice(0, anchor ? messages.indexOf(anchor) : messages.length).slice(-8).reverse();
  const names = productNames.filter(product => includes(focus, product));
  if (!names.length && (askingProductDetails || /这个|怎么|如何/.test(focus))) {
    const latest = earlier.find(item => productNames.some(product => includes(normalize(item.text), product)));
    if (latest) names.push(...productNames.filter(product => includes(normalize(latest.text), product)));
  }
  if (askingProductDetails && names.length !== 1) return [];
  const terms = new Set([...segmenter.segment(focus)].filter(item =>
    item.isWordLike && item.segment.length >= 2 && !genericTerms.has(item.segment) &&
    /[\p{L}]/u.test(item.segment)).map(item => item.segment));
  if (askingPrice && names.length) {
    for (const synonym of ['价格', '费用', '收费', '报价']) terms.add(synonym);
  }
  const score = block => {
    const heading = normalize(block.section);
    const text = heading + ' ' + normalize(block.excerpt);
    const dedicated = names.length === 1 && block.products.length === 1 && block.products.includes(names[0].productId);
    if (names.length && !dedicated && !names.some(product => includes(heading, product)) &&
        (!names.some(product => includes(text, product)) || productNames.some(product => !names.includes(product) && includes(heading, product)))) return 0;
    const matches = [...terms].filter(term => text.includes(term));
    const product = dedicated ? 1 : names.filter(product => includes(text, product)).length;
    if (!product && matches.length < 2 && !matches.some(term => term.length >= 4)) return 0;
    const namedSection = names.some(product => includes(heading, product));
    const priceSection = askingPrice && namedSection && /报价|价格|费用|收费/.test(heading);
    return product * 7 + (namedSection ? 3 : 0) + (priceSection ? 5 : 0) +
      matches.reduce((sum, term) => sum + (heading.includes(term) ? 2 : 1) + (term.length >= 4 ? 2 : 0), 0);
  };
  return blocks.map(item => ({ item, score: score(item) })).filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score).slice(0, 3)
    .map(({ item }, index) => ({ ...item, ref: 'K' + (index + 1) }));
}

export function createFeishuReplyKnowledge(readFeishu, env = process.env, profile, now = Date.now, targets) {
  const cache = new Map();
  let latestVersion = '';
  const fetchSources = async ({ messages, target, followups }) => {
    const current = profile?.() || defaultBusinessProfile({ feishu: {
      product: env === process.env ? replyKnowledgeSources[0].token : env.DSH_SALES_FEISHU_PRODUCT_NODE,
      principles: env === process.env ? replyKnowledgeSources[1].token : env.DSH_SALES_FEISHU_PRINCIPLES_NODE,
      wikiUrl: env.DSH_SALES_FEISHU_WIKI_URL,
    } });
    const strict = targets && !targets.legacyEnabled();
    const targetScope = strict ? targets.knowledge() : null;
    const wiki = (strict ? targetScope?.url : current.knowledge.wikiUrl) || 'https://open.feishu.cn/wiki/';
    const byDocument = new Map();
    for (const product of current.products) for (const [title, token] of [
      ['产品卖点与产品介绍', strict ? targetScope?.product : product.knowledgeNode],
      ['销售原则', strict ? targetScope?.principles : product.principlesNode],
    ]) {
      if (!token) continue;
      const key = title + ':' + token;
      if (!byDocument.has(key)) byDocument.set(key, { title, token, products: [] });
      byDocument.get(key).products.push(product.productId);
    }
    const configured = [...byDocument.values()];
    const ttl = current.knowledge.ttlSeconds * 1000;
    const docs = await Promise.allSettled(configured.map(async source => {
      const url = wiki + source.token;
      const key = JSON.stringify([targetScope?.tenantKey, env.DSH_SALES_FEISHU_APP_ID, url]);
      let entry = cache.get(key);
      if (!entry || entry.at + ttl <= now()) {
        entry = { at: now(), promise: Promise.resolve().then(() => readFeishu(['docs', '+fetch', '--doc', url,
          '--doc-format', 'xml', '--detail', 'with-ids', '--as', 'user'], '飞书知识库资料暂不可读。')).then(data => {
          if (typeof data?.document?.content !== 'string') throw new Error('Missing document content');
          return { ...data.document, readAt: new Date(now()).toISOString() };
        }) };
        cache.set(key, entry);
        if (cache.size > 256) cache.delete(cache.keys().next().value);
      }
      try { return paragraphs(source, await entry.promise, wiki); }
      catch (error) {
        if (cache.get(key) === entry) cache.delete(key);
        throw error;
      }
    }));
    const read = docs.filter(result => result.status === 'fulfilled');
    const blocks = read.flatMap(doc => doc.value);
    const candidates = matchParagraphs(blocks.filter(item => item.title !== '销售原则'), messages, target, followups, current.products);
    latestVersion = contextHash([current.products, configured.map((source, index) => [source.title, docs[index].status,
      docs[index].value?.map(item => [item.url, item.version])])]);
    return { readCount: read.length,candidates,principles: blocks.filter(item => item.title === '销售原则').slice(0,12),
      version: latestVersion, status: !configured.length ? 'unconfigured' : !read.length ? 'failed'
        : candidates.length ? 'matched' : 'no-match' };
  };
  return Object.assign(fetchSources, { version: () => latestVersion });
}
