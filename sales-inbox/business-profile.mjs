import { RequestError } from './core/request-error.mjs';
import { dailyUploadFields } from './daily-upload.mjs';
import { businessTimezone } from './business-clock.mjs';

export const qualityCategories = {
  perfunctory_reply: '回复敷衍', over_promise: '违规承诺',
  missing_discovery: '有关键问题没问', contact_limit_breach: '违反联系限制',
};
export const automationKeys = ['autoAdoptInternal', 'autoPublishFeishuDossier', 'autoUploadDaily', 'autoQualityAlert'];
export const retiredProducts = [
  { productId: 'operations-course', name: '经营实操课', aliases: ['经营实操'] },
];
// 旧编号用于关联历史记录，不参与停用产品拦截。
export const legacyProducts = [
  { productId: 'private-board', name: '私董会', aliases: ['私董'], currentId: 'xinshijie-xuefu' },
  { productId: 'enterprise-custom', name: '入企定制', aliases: ['入企'], currentId: 'ruqi-lianhexiao' },
];
const addedProducts = [
  { productId: 'tiangong-shaonian', name: '天工少年', aliases: [] },
  { productId: 'xinshijie-xuefu', name: '鑫世界学府', aliases: ['学府', '私董会', '私董'] },
  { productId: 'ruqi-lianhexiao', name: 'AI 入企·联合校', aliases: ['入企·联合校', 'AI 入企联合校', '入企联合校', '联合校', '入企定制', '入企'] },
];
const defaultProducts = [
  { productId: 'zs-huoke', name: 'AI 招生获客坊', aliases: ['招生获客坊', '招生坊', '获客坊'] },
  { productId: 'xq-jingying', name: 'AI 校区经营坊', aliases: ['校区经营坊', '经营坊'] },
  { productId: 'shaoer-xiangmu', name: 'AI 少儿项目坊', aliases: ['少儿项目坊', '少儿坊'] },
  { productId: 'xq-zengzhang', name: 'AI 校区增长营', aliases: ['校区增长营', '增长营', '综合营'] },
  ...addedProducts,
];
const defaultSignals = { S: ['fit', 'planAccepted', 'quoteAccepted', 'funds', 'decision', 'buy'],
  A: ['fit', 'progress'], B: ['fit'], C: ['low'] };
const defaultRules = {
  perfunctory_reply: { severity: 'medium', phrases: ['哦', '嗯', '自己看', '不知道'] },
  over_promise: { severity: 'high', phrases: ['保底', '保证盈利', '保证赚钱', '承诺收益', '包赚', '稳赚'] },
  missing_discovery: { severity: 'medium', phrases: [] },
  contact_limit_breach: { severity: 'high', phrases: ['不要再联系', '别再联系', '不要打电话', '别打电话', '只发文字'] },
};

export function defaultBusinessProfile({ company, feishu, worker, dailyCutoff = '22:00' } = {}) {
  return {
    revision: 1, companyName: company?.companyName || company?.name || company?.tenantName || '鑫世界',
    departmentName: '私域销售部', timezone: businessTimezone,
    products: defaultProducts.map(item => ({ ...item, aliases: [...item.aliases], knowledgeNode: feishu?.product || '',
      principlesNode: feishu?.principles || '' })),
    knowledge: { ttlSeconds: 300, wikiUrl: feishu?.wikiUrl || '' },
    grading: { ruleVersion: 'sabc-v5.1', signals: structuredClone(defaultSignals) },
    quality: {
      ruleVersion: 'quality-v1',
      rules: Object.fromEntries(Object.entries(defaultRules).map(([category, rule]) => [category,
        { ...rule, phrases: [...rule.phrases], minSamples: 5, maxFalsePositiveRate: 0.2, pauseFalsePositives: 5,
          minPerSource: { wecom: 1, call: 0 }, notifyPeople: [] }])),
      discovery: { initial: ['具体业务需求', '当前经营情况'], evaluation: ['预算', '决策人', '预计时间'],
        proposal: ['方案范围', '确认价格', '下一步时间'] },
    },
    feishu: { tables: Object.fromEntries(['leadsTable', 'wecomTable', 'masterTable', 'dailyTable', 'focusTable']
      .map(key => [key, feishu?.[key] || ''])), dailyFields: {}, masterFields: {} },
    automation: { autoAdoptInternal: worker?.daily?.autoAdopt !== false, autoPublishFeishuDossier: true,
      autoUploadDaily: worker?.daily?.autoUpload === true, autoQualityAlert: false },
    daily: { cutoff: dailyCutoff, uploadAt: worker?.daily?.autoUploadAt || '10:00', catchupDays: 7 },
  };
}

const productKey = value => typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, '') : '';
const byName = (products, key) => products.filter(row => [row.name, ...row.aliases].some(alias => productKey(alias) === key));
export function productMatches(products, name, productId) {
  const key = productKey(name);
  const matches = byName(products, key);
  // 以本公司配置的正名和别名为准，包括天工少年拆分及预览中尚未解决的碰撞。
  if (matches.length) return matches;
  const legacy = legacyProducts.find(row => row.productId === (productId || key));
  const id = productId || legacy?.productId;
  const configured = id && products.find(row => row.productId === id);
  if (configured) return [configured];
  if (!legacy) return [];
  const current = products.find(row => row.productId === legacy.currentId);
  return current ? [current] : byName(products, productKey(legacy.name));
}

const pastProducts = [...legacyProducts, ...retiredProducts];
export function historicalProduct(products, { name, productId }) {
  return productMatches(products, name, productId)[0] ?? productMatches(pastProducts, name, productId)[0];
}

export function previewProductMapping(products, rows) {
  const aliases = Map.groupBy(products.flatMap(row => [row.name, ...row.aliases]
    .map(alias => ({ alias: productKey(alias), productId: row.productId }))), row => row.alias);
  return {
    aliases: [...aliases].flatMap(([alias, values]) => {
      const productIds = [...new Set(values.map(row => row.productId))];
      return productIds.length > 1 ? [{ alias, productIds }] : [];
    }),
    opportunities: rows.map(({ leadId, opportunityId, name, productId }) => {
      name ||= pastProducts.find(row => row.productId === productId)?.name || productId;
      const matches = productMatches(products, name, productId);
      return { leadId, opportunityId, name, productId: matches.length === 1 ? matches[0].productId : null,
        ...(matches.length > 1 && { collision: matches.map(item => item.productId) }) };
    }),
  };
}

const object = value => value && typeof value === 'object' && !Array.isArray(value);
const string = (value, size = 160) => typeof value === 'string' && value.length <= size;
const nonempty = value => string(value) && value.trim();
const list = (value, check = nonempty) => Array.isArray(value) && value.length <= 100 && value.every(check);
const integer = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const time = value => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const token = value => string(value) && /^[\w-]*$/.test(value);
const signalKeys = new Set([...Object.values(defaultSignals).flat(), 'interest', 'budget']);
const dailyColumns = Object.keys(dailyUploadFields);
const historicalDailyColumns = ['跟进客户', '约了时间', '完成诊断', '今天该跟', '过期没跟', '手上SA级客户', '已回复新客户', '平均几分钟回复', '超时没回'];
const mappedDailyColumns = [...dailyColumns, ...historicalDailyColumns];
export function validateBusinessProfile(profile) {
  const { companyName, departmentName, timezone, products, knowledge, grading, quality, feishu, automation, daily } = profile ?? {};
  const valid = nonempty(companyName) && nonempty(departmentName) && nonempty(timezone) &&
    list(products, row => object(row) && token(row.productId) && row.productId && nonempty(row.name) && list(row.aliases) &&
      token(row.knowledgeNode) && token(row.principlesNode)) && new Set(products.map(row => row.productId)).size === products.length &&
    object(knowledge) && integer(knowledge.ttlSeconds, 0, 3600) && string(knowledge.wikiUrl, 300) &&
    (!knowledge.wikiUrl || /^https:\/\/[\w-]+(?:\.[\w-]+)*\.(?:feishu\.cn|larksuite\.com)\/wiki\/$/.test(knowledge.wikiUrl)) &&
    object(grading) && nonempty(grading.ruleVersion) && Object.keys(defaultSignals).every(key =>
      list(grading.signals?.[key], item => signalKeys.has(item)) && grading.signals[key].length) &&
    object(quality) && nonempty(quality.ruleVersion) && object(quality.discovery) &&
    Object.keys(quality.discovery).length > 0 && Object.keys(quality.discovery).length <= 20 &&
    Object.entries(quality.discovery).every(([key, value]) => nonempty(key) && list(value) && value.length) &&
    Object.keys(qualityCategories).every(category => {
      const row = quality.rules?.[category];
      return object(row) && ['low', 'medium', 'high'].includes(row.severity) && list(row.phrases) && list(row.notifyPeople) &&
        integer(row.minSamples, 1, 10000) && Number.isFinite(row.maxFalsePositiveRate) && row.maxFalsePositiveRate >= 0 &&
        row.maxFalsePositiveRate <= 1 && integer(row.pauseFalsePositives, 1, 10000) &&
        ['wecom', 'call'].every(source => integer(row.minPerSource?.[source], 0, 10000));
    }) && object(feishu?.tables) && Object.values(feishu.tables).every(token) &&
    object(feishu.dailyFields) && Object.entries(feishu.dailyFields).every(([key, value]) =>
      mappedDailyColumns.includes(key) && nonempty(value) && value === value.trim()) &&
    new Set(mappedDailyColumns.map(name => feishu.dailyFields[name] || name)).size === mappedDailyColumns.length &&
    object(feishu.masterFields) && Object.keys(feishu.masterFields).length <= 100 &&
    Object.entries(feishu.masterFields).every(([key, value]) => nonempty(key) && nonempty(value) && value === value.trim()) &&
    new Set(Object.values(feishu.masterFields)).size === Object.keys(feishu.masterFields).length &&
    automationKeys.every(key => typeof automation?.[key] === 'boolean') &&
    time(daily?.cutoff) && time(daily?.uploadAt) && integer(daily?.catchupDays, 1, 31) &&
    (daily.newDays == null || integer(daily.newDays, 1, 14)) && (daily.waitDays == null || integer(daily.waitDays, 1, 30));
  try { new Intl.DateTimeFormat('zh-CN', { timeZone: timezone }); }
  catch { throw new RequestError(400, '业务时区无效'); }
  if (!valid) throw new RequestError(400, '请核对业务配置的字段、规则和取值');
  if (previewProductMapping(products, []).aliases.length) throw new RequestError(409, '不同产品存在相同别名，请先处理碰撞');
}

// 客户规则页新增行没有编号输入框。仅处理管理员本次提交的新正名，仍走完整目录校验。
function submittedProducts(rows, existing) {
  if (!Array.isArray(rows)) return rows;
  return rows.map(row => {
    if (row?.productId !== '') return row;
    const match = addedProducts.find(product => product.name === row.name);
    return match && !existing?.some(product => product.productId === match.productId)
      ? { ...row, productId: match.productId } : row;
  });
}

export function createBusinessProfile({ settings, storage, defaults, opportunities = () => [] }) {
  let saved = settings.get('business_profile');
  // 2026-12-10 日报统一改为 22:00 切日；旧默认 21:30 的已保存配置随之迁移，其他自定义时间保留。
  const migrated = profile => profile?.daily?.cutoff === '21:30' ? { ...profile, daily: { ...profile.daily, cutoff: '22:00' } } : profile;
  // 第 1 版的其他设置仍跟随环境，但已经落库的产品、别名和资料节点只能由管理员显式替换。
  const initial = profile => Array.isArray(profile?.products) ? { ...defaults(), products: profile.products } : defaults();
  const read = () => saved?.revision > 1 ? migrated(saved) : initial(saved);
  if (!storage.readOnly && !saved) {
    saved = defaults();
    settings.setMany({ business_profile: saved });
  }
  const preview = products => previewProductMapping(products, opportunities());
  function update(body) {
    if (body.action === 'preview-products') {
      const products = submittedProducts(body.products, saved?.products);
      if (!list(products, item => object(item) && nonempty(item.productId) && nonempty(item.name) && list(item.aliases))) {
        throw new RequestError(400, '产品目录格式有误');
      }
      return preview(products);
    }
    if (body.action !== 'save' || !object(body.profile)) throw new RequestError(400, '业务配置操作无效');
    const next = storage.transaction(() => {
      const current = settings.get('business_profile');
      if (current.revision !== body.revision) throw new RequestError(409, '业务配置已更新，请重新读取');
      if (Object.keys(body.profile).some(key => key === 'revision' || !Object.hasOwn(current, key))) {
        throw new RequestError(400, '业务配置包含无法识别的字段');
      }
      const next = { ...(current.revision === 1 ? initial(current) : current), ...body.profile, revision: current.revision + 1 };
      if (Object.hasOwn(body.profile, 'products')) next.products = submittedProducts(body.profile.products, current.products);
      validateBusinessProfile(next);
      settings.setMany({ business_profile: next });
      return next;
    });
    saved = next;
    return next;
  }
  return { read, update, timezone: () => saved?.timezone || businessTimezone };
}
