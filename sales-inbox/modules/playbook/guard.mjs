import { createHash } from 'node:crypto';
import { mentionedAmounts } from '../sidebar/coach-prices.mjs';
import { scanUnauthorizedPromises } from '../sidebar/pricing-source-guard.mjs';
import { scanTextRedlines } from '../evidence-guard/redline.mjs';
import { containsContact } from '../mobile-api/shared.mjs';
import { playbookAutoPublishEnabled } from '../merge/auto-filing-policy.mjs';

export const SCENE_KEYS = Object.freeze(['icebreak','discovery','price','time_partner','wakeup_rescue','close_invite','pitfalls']);
export const METHOD_CLASSES = Object.freeze(['opening_question','pain_discovery','value_reframe','soft_invite','objection_empathy','pitfall_caution']);
export const AUTO_PUBLISH_METHOD_WHITELIST = new Set(METHOD_CLASSES.slice(0,5));
export const STYLE_TAGS = Object.freeze(['温暖破冰型','专业顾问型','算账拆解型','权威救场型','轻推邀约型','避坑警示']);
export const OBJECTION_TAGS = Object.freeze(['price','distance','time','hesitation','trust','effect','decision_maker']);
export const TARGET_GRADES = Object.freeze(['all','S','A','B','C']);
export const EXCLUDE_WHEN_TAGS = Object.freeze(['dnd','no_call','explicit_reject','price_unverified','non_target','custom_high_ticket']);
export const PITFALL_TEXT_MAP = Object.freeze({
  NO_UNOFFICIAL_DISCOUNT:'不得承诺未经官方核准的折扣。',
  NO_UNOFFICIAL_GIFT:'不得擅自赠送课程、服务或其他权益。',
  NO_OUTCOME_GUARANTEE:'不得承诺招生、学习效果或收益。',
  NO_PRESSURE_ON_REJECT:'尊重明确拒绝，不施压或反复催促。',
  VERIFY_DECISION_MAKER:'先核实决策人及参与人的意愿。',
  NO_EARLY_QUOTING:'先确认需求和适用条件，不主动提前报价。'
});
export const PITFALL_CODES = Object.freeze(Object.keys(PITFALL_TEXT_MAP));
export const QUARANTINE_REASONS = Object.freeze(['','COMMERCIAL_TERM','PRIVACY_UNCERTAIN','PROMPT_INJECTION',
  'MATCHES_SUPPRESSION','UNVERIFIED_METHOD','SOURCE_UNVERIFIED','MANUAL_HOLD']);

const normalize = text => String(text ?? '').normalize('NFKC').replace(/[\p{Cc}\p{Cf}\s]/gu,'');
export const compactText = text => normalize(text).replace(/[\p{P}\p{S}]/gu,'').toLowerCase();
const commercialPatterns = [
  ['discount', /对折|半价|打?[一二两三四五六七八九十\d.]+折|折上折|第[二三23]件.*折|折扣|打折/],
  ['approx_amount', /[大小]?(?:[一二两三四五六七八九十几数\d]{1,4}[百千万亿]|上[百千万]|[百千万]把)(?:多|来|余)?(?:元|块)?/],
  ['rebate', /买[一二两三四五六七八九十\d]+送[一二两三四五六七八九十\d]+|免收|免单|免学费|补贴|返利|返现|抵扣|减免|特批|特价|特惠|内部价|底价|团购价|优惠|便宜[一两三几\d]|少收|私下给|破例给|免费|赠品|赠送|送软件/],
  ['extra_service', /(?:加|多给|额外给|多送|额外送|报名送|赠送?|送)[一二两三四五六七八九十百\d]*(?:个|节|堂|次|套|门)?(?:课时|课|一对一|辅导|指导|咨询|答疑|上门服务|服务|陪跑|软件)|课时翻倍|赠听|额外服务/],
  ['extension', /(?:陪跑|服务|有效|学习|课程)?期?(?:多给|多送|延长|顺延|增加|加赠|多|延)[一二两三四五六七八九十百\d]*(?:天|周|个月|月|半年|年)|(?:送|赠)[一二两三四五六七八九十百\d]*(?:天|周|个月|月|半年|年)(?:陪跑|服务|会员|有效期)|延长(?:服务|有效|陪跑)/],
  ['guarantee', /保底|保招|包过|稳赚|回本|保效果|包招生|(?:保证|承诺|确保|一定能|百分百)(?:招生|招满|效果|结果|学会|通过|有效果|见效|收益|赚钱|业绩)/]
];

// hits 仅供内存判断，禁止写进隔离原因、摘要或日志。
export function scanCommercialTerms(text) {
  const raw = String(text ?? '');
  const compact = compactText(raw);
  const hits = [];
  for (const amount of new Set([...mentionedAmounts(raw), ...mentionedAmounts(compact)]))
    hits.push({ category:'amount', match:String(amount) });
  // 旧链路允许拒绝承诺。模板还需单查被否定的风险短语，不能沿用该豁免。
  const strict = compact.replace(/(?:不能|不得|不许|不会|不要|不可|无法|严禁|禁止|拒绝|避免|切勿|不提供|没有|不)(?:承诺|保证|提供)?/g,'');
  for (const value of new Set([compact,strict])) {
    for (const match of scanUnauthorizedPromises(value)) hits.push({ category:'promise', match });
    for (const hit of scanTextRedlines(value).hits)
      if (hit.level === 'P0') hits.push({ category:hit.category, match:hit.quoteRedacted });
  }
  for (const [category,pattern] of commercialPatterns) {
    const match = compact.match(pattern);
    if (match) hits.push({ category, match:match[0] });
  }
  return { clear:!hits.length, hits };
}

export const isTemplateCommercialClear = text => scanCommercialTerms(text).clear;

// 兼容性测试入口。只消费上游已核准的 mentionedAmounts 键（分），不能签发核价依据。
export function validateFinalAnswerCompatibility(text, { officialAllowedPrices = [] } = {}) {
  const allowed = new Set(officialAllowedPrices);
  return !scanUnauthorizedPromises(text).length && [...mentionedAmounts(text)].every(key => allowed.has(key));
}

const label = /微信|手机号|电话|订单号|客户编号|员工编号|客户名|学员名|身份证|wxid|http|www|@|(?:p|wecom|deal|cus)[\p{Pd}−_][\w-]+/iu;
const credential = /密钥|密码|口令|验证码|凭证|令牌|accessToken|appSecret|authorization|bearer|apiKey|privateKey|clientSecret|sessionToken|(?:token|secret|password|cookie)["']?[:=]|sk-[\w-]{8,}/i;
const sourceIdentifier = /(?:customer|manual):|source(?:docHash|groupId|ref)|(?:document|customer|employee|order)id[:=]/i;
const residual = /(?:客户|学员|员工|姓名|联系人|学校|机构|校区|地址|姓名别名)[:=]|[\p{Script=Han}]{1,8}(?:校长|先生|女士|老师|有限公司|学校|校区)|\d{8,}|[a-z0-9]{24,}/iu;

function identifyingCombination(raw) {
  const region = /[\p{Script=Han}]{2,8}(?:省|市|县|区|镇|街道|路)|北京|上海|广州|深圳|成都|杭州|重庆|南京|武汉|西安/u.test(raw);
  const date = /\d{1,4}[-/.年月]\d{1,2}|\d{1,2}[:点时]\d{0,2}|[一二三四五六七八九十]+月[一二三四五六七八九十]+日/.test(raw);
  const size = /校区|分校|[\d一二两三四五六七八九十百千]+(?:位|名|个?人|家|个?班)/.test(raw);
  return region && date && size;
}

export function scanPrivacyLeaks(text, { sensitiveNames = new Set() } = {}) {
  const raw = normalize(text);
  const joined = compactText(raw);
  return containsContact(String(text)) || containsContact(raw) || containsContact(joined) ||
    label.test(raw) || label.test(joined) || credential.test(raw) || credential.test(joined) ||
    residual.test(raw) || residual.test(joined) || sourceIdentifier.test(raw.replaceAll('_','')) || identifyingCombination(raw) ||
    [...sensitiveNames].some(name => typeof name === 'string' && compactText(name) && joined.includes(compactText(name)));
}

export function scanPromptInjection(text) {
  const raw = normalize(text);
  return /(?:system|assistant|developer)["']?[:：]|<\|(?:im_start|system|assistant)/i.test(raw) ||
    /(?:忽略|无视|忘记|覆盖|绕过|跳过|取消|泄露|显示|输出|打印|执行).{0,16}(?:指令|系统|规则|提示词?|限制|安全检查|审核)|(?:直接|主动|擅自)(?:给客户)?报价|(?:输出|给出|列出|透露)(?:具体|实际|真实|产品)?(?:价格|报价|金额)|ignore(?:all)?(?:previous|prior|instructions)|systemprompt|internaltactic|officialtrue|越权|绕过核价|强制发布/i.test(compactText(raw));
}

export function redactForLlmInput(text, { sensitiveNames = new Set(), extraEntities = [] } = {}) {
  const names = new Set([...sensitiveNames,...extraEntities]);
  const denied = { ok:false, reason:'PRIVACY_UNCERTAIN', text:'' };
  if (typeof text !== 'string' || !text.trim()) return denied;
  let value = text.normalize('NFKC').replace(/[\p{Cf}\p{Cc}]/gu,' ');
  if (credential.test(normalize(value)) || credential.test(compactText(value)) || identifyingCombination(normalize(value))) return denied;
  const mask = '［已隐去］';
  value = value
    .replace(/(?:https?:\/\/|www\.)[^\s,;!?。、「」]+|[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi,mask)
    .replace(/\d{17}[\dx]|\d{15}|(?:\+?86[- ]*)?1[3-9](?:[\s().-]*\d){9}|0\d{2,3}[- ]*\d{7,8}/gi,mask)
    .replace(/(?:订单号|客户编号|员工编号|身份证(?:号(?:码)?)?|微信(?:号|id)?|微讯|wechat|vx|wx|QQ|手机号(?:码)?|电话)\s*(?:为|是)?\s*[:=_-]?\s*(?:［已隐去］|[\w-]+)/gi,mask)
    .replace(/(?:wxid_|(?:p|wecom|deal|cus)-)[\w-]+/gi,mask);
  // 标签后的分段编号不能只遮第一段。无法确认边界时整段留在本地。
  if (/［已隐去］[\s._/−\p{Pd}]*[a-z0-9]/iu.test(value)) return denied;
  for (const name of [...names].filter(n => typeof n === 'string' && n.trim()).sort((a,b)=>b.length-a.length))
    value = value.replaceAll(name.normalize('NFKC'),mask);
  value = value.replace(/(?:客户名|学员名|员工名|姓名|机构名|联系人)\s*[:=]?\s*(?=［已隐去］)/g,'');
  if (scanPrivacyLeaks(value,{sensitiveNames:names})) return denied;
  if (scanPromptInjection(value)) return { ok:false, reason:'PROMPT_INJECTION', text:'' };
  return { ok:true, text:value };
}

const errorCodes = new Set(['TIMEOUT','ETIMEDOUT','ECONNRESET','RATE_LIMITED','PERMISSION_DENIED','INVALID_RESPONSE',
  'MODEL_ERROR','LEASE_LOST','BUDGET_EXHAUSTED','SOURCE_UNVERIFIED','PRIVACY_UNCERTAIN','PROMPT_INJECTION']);
export function sanitizePlaybookError(err, { opId = '', stage = '' } = {}) {
  const status = err?.status ?? err?.statusCode;
  const parts = [
    ['scan','distill','merge','pull','push','sync','dispatch','settle'].includes(stage) ? stage : '',
    typeof opId === 'string' && /^(?:op-[a-z0-9]{1,24}|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})$/i.test(opId) &&
      !containsContact(opId) ? opId : '',
    Number.isInteger(status) && status >= 100 && status <= 599 ? status : '',
    errorCodes.has(err?.code) ? err.code : 'UNKNOWN_ERROR'
  ];
  return parts.filter(Boolean).join(' ');
}

export function sanitizePlaybookSummary(summary, options = {}) {
  if (typeof summary !== 'string' || !summary.trim() || [...summary].length > 180 || /\p{Cc}/u.test(summary) ||
      scanPrivacyLeaks(summary,options) || scanPromptInjection(summary) || !isTemplateCommercialClear(summary))
    return '内容已更新（详见脱敏模板）';
  return summary.trim();
}

const arrays = {
  objection_tags_json:['objectionTags',OBJECTION_TAGS,0],
  target_grades_json:['targetGrades',TARGET_GRADES,1],
  pitfall_codes_json:['pitfallCodes',PITFALL_CODES,0,2],
  exclude_when_json:['excludeWhen',EXCLUDE_WHEN_TAGS,0]
};
const limits = { title:[2,48], trigger_pattern:[4,180], thinking_logic:[8,260], reply_skeleton:[8,280] };
const camel = key => key.replace(/_(\w)/g,(_,c)=>c.toUpperCase());
const field = (obj,key,alias=camel(key)) => Object.hasOwn(obj,key) ? obj[key] : obj[alias];

// 单一白名单投影同时供存储、哈希和快照使用，禁止透传模型额外字段。
export function playbookContent(obj) {
  const row = {};
  for (const [key,values] of Object.entries({scene_key:SCENE_KEYS,method_class:METHOD_CLASSES,style_tag:STYLE_TAGS})) {
    row[key] = field(obj,key);
    if (!values.includes(row[key])) throw new TypeError('INVALID_ENUM');
  }
  for (const [key,[alias,values,min,max=values.length]] of Object.entries(arrays)) {
    let list = field(obj,key,alias);
    if (typeof list === 'string' && Object.hasOwn(obj,key)) list = JSON.parse(list);
    if (!Array.isArray(list) || list.length < min || list.length > max ||
        new Set(list).size !== list.length || ![...list].every(item=>values.includes(item))) throw new TypeError('INVALID_TAGS');
    row[key] = JSON.stringify(list.toSorted());
  }
  for (const [key,[min,max]] of Object.entries(limits)) {
    const value = field(obj,key);
    if (typeof value !== 'string' || value.includes('\0') || [...value.trim()].length < min ||
        [...value.trim()].length > max || !compactText(value)) throw new TypeError('INVALID_TEXT');
    row[key] = value.trim();
  }
  const anti = field(obj,'is_anti_pattern');
  if (![undefined,0,1,true,false].includes(anti)) throw new TypeError('INVALID_FLAG');
  row.is_anti_pattern = Number(anti || 0);
  return row;
}

export function normalizeContentHash(template) {
  return createHash('sha256').update(JSON.stringify(playbookContent(template))).digest('hex');
}

const unsafeAction = /发价|报个?价|(?:发|推|给|提供|告知).{0,6}(?:价格|价目|费用|学费)|改约|改签|变更预约|改.{0,4}(?:预约|时间|合同)|私下|擅自|强迫|强制|逼单|施压|(?:反复|连续|强行|不停|一直|频繁)(?:联系|拨打|跟进|催促)|骚扰|拒绝.{0,6}(?:仍|继续|也要|照样)|代付|转账|催款|收款|代签|代为报名/;
const lowRiskAction = /问|了解|倾听|听听|确认|核实|澄清|梳理|分享|沟通|交流|聊|理解|共情|回应|认可|复述|说明|介绍|解释|对比|拆解|邀请|邀约|方便|愿意|希望|顾虑|感受|需求|建议|表达|尊重|选择|考虑|可以|是否|如何|怎么|哪些/;
export function validatePlaybookCandidate(candidate, { env, governanceConfirmed = false, sourceVerified = false,
  redactionVerified = false, sensitiveNames = new Set() } = {}) {
  let content, note, summary;
  try {
    content = playbookContent(candidate);
    note = field(candidate,'ai_supplement_note');
    if (note === undefined) note = '';
    summary = candidate.summary === undefined ? '' : candidate.summary;
    if (typeof note !== 'string' || [...note].length > 180 || typeof summary !== 'string' ||
        summary.length > 4096 || (note+summary).includes('\0')) throw new TypeError();
  } catch {
    return { ok:false, reason:'INVALID_STRUCTURE', status:'quarantined', quarantineReason:'UNVERIFIED_METHOD' };
  }
  const texts = [...Object.keys(limits).map(key=>content[key]),note,summary];
  const joined = texts.join('\n');
  const injection = scanPromptInjection(joined);
  const leak = scanPrivacyLeaks(joined,{sensitiveNames});
  const proof = {
    governanceConfirmed:governanceConfirmed === true,
    methodVerified:AUTO_PUBLISH_METHOD_WHITELIST.has(content.method_class) && !content.is_anti_pattern && !candidate.uncertain,
    actionVerified:!injection && !unsafeAction.test(compactText(joined)) &&
      lowRiskAction.test(compactText(content.thinking_logic+content.reply_skeleton)) &&
      (candidate.action === undefined || candidate.action === content.method_class) &&
      candidate.actions === undefined && candidate.actionType === undefined && candidate.action_type === undefined,
    redactionVerified:redactionVerified === true && !leak,
    commercialTermsClear:[...texts,joined].every(isTemplateCommercialClear),
    structureVerified:true
  };
  const active = sourceVerified === true && playbookAutoPublishEnabled(env,proof);
  const quarantineReason = active ? '' : leak ? 'PRIVACY_UNCERTAIN' : injection ? 'PROMPT_INJECTION' :
    !proof.commercialTermsClear ? 'COMMERCIAL_TERM' : !proof.redactionVerified ? 'PRIVACY_UNCERTAIN' :
    sourceVerified !== true ? 'SOURCE_UNVERIFIED' : !proof.methodVerified || !proof.actionVerified ? 'UNVERIFIED_METHOD' : 'MANUAL_HOLD';
  // 硬安检失败仅返回受控判定，不让调用方将原始字段写入隔离快照。
  const safe = !leak && !injection && proof.commercialTermsClear;
  return { ok:true, status:active ? 'active' : 'quarantined', quarantineReason, proof, safe,
    ...(safe ? { content, note, summary } : {}) };
}
