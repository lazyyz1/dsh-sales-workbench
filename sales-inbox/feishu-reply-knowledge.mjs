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
const productNames = ['私董会', '入企定制', '经营实操课'];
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
    });
  }
  if (!result.length) throw new Error('No readable paragraphs');
  return result;
}

function matchParagraphs(blocks, messages, target, followups) {
  const incoming = messages.filter(item => item.direction === 'incoming' && clean(item.text));
  const focus = normalize((target?.direction === 'incoming' ? target.text : incoming.at(-1)?.text) ||
    (messages.length ? '' : followups[0]?.text));
  if (!focus) return [];
  const askingPrice = /价格|多少\s*钱|费用|收费|报价/.test(focus);
  const askingProductDetails = askingPrice || /权益|课程|交付/.test(focus);
  const anchor = target || incoming.at(-1);
  const earlier = messages.slice(0, anchor ? messages.indexOf(anchor) : messages.length).slice(-8).reverse();
  const names = productNames.filter(name => focus.includes(name));
  if (!names.length && (askingProductDetails || /这个|怎么|如何/.test(focus))) {
    const latest = earlier.find(item => productNames.some(name => normalize(item.text).includes(name)));
    if (latest) names.push(...productNames.filter(name => normalize(latest.text).includes(name)));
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
    if (names.length && !names.some(name => heading.includes(name)) &&
        (!names.some(name => text.includes(name)) || productNames.some(name => !names.includes(name) && heading.includes(name)))) return 0;
    const matches = [...terms].filter(term => text.includes(term));
    const product = names.filter(name => text.includes(name)).length;
    if (!product && matches.length < 2 && !matches.some(term => term.length >= 4)) return 0;
    const namedSection = names.some(name => heading.includes(name));
    const priceSection = askingPrice && namedSection && /报价|价格|费用|收费/.test(heading);
    return product * 7 + (namedSection ? 3 : 0) + (priceSection ? 5 : 0) +
      matches.reduce((sum, term) => sum + (heading.includes(term) ? 2 : 1) + (term.length >= 4 ? 2 : 0), 0);
  };
  return blocks.map(item => ({ item, score: score(item) })).filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score).slice(0, 3)
    .map(({ item }, index) => ({ ...item, ref: 'K' + (index + 1) }));
}

export function createFeishuReplyKnowledge(readFeishu, env = process.env) {

  let latestVersion = '';
  const fetchSources = async ({ messages, target, followups }) => {
    const wiki = env.DSH_SALES_FEISHU_WIKI_URL || 'https://open.feishu.cn/wiki/';
    const sources = env === process.env ? replyKnowledgeSources : replyKnowledgeFor(env);
    const configured = sources.filter(source => source.token);
    const docs = await Promise.allSettled(configured.map(async source => {
      const data = await readFeishu(['docs', '+fetch', '--doc', wiki + source.token,
        '--doc-format', 'xml', '--detail', 'with-ids', '--as', 'user'], '飞书知识库资料暂不可读。');
      if (typeof data?.document?.content !== 'string') throw new Error('Missing document content');
      return paragraphs(source, { ...data.document, readAt: new Date().toISOString() }, wiki);
    }));
    const read = docs.filter(result => result.status === 'fulfilled');
    const blocks = read.flatMap(doc => doc.value);
    const candidates = matchParagraphs(blocks.filter(item => item.title !== '销售原则'), messages, target, followups);
    latestVersion = contextHash(configured.map((source,index) => [source.title, docs[index].status,
      docs[index].value?.map(item => [item.url,item.version])]));
    return { readCount: read.length,candidates,principles: blocks.filter(item => item.title === '销售原则').slice(0,12),
      version: latestVersion, status: !configured.length ? 'unconfigured' : !read.length ? 'failed'
        : candidates.length ? 'matched' : 'no-match' };
  };
  return Object.assign(fetchSources, { version: () => latestVersion });
}
import { contextHash } from './customer-ai-context.mjs';
