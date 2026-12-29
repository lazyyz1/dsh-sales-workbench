import { customerInputs, isOfficialPricingSource, unfinishedPromise, scanUnauthorizedPromises, screenUnauthorizedPromises } from './pricing-source-guard.mjs';
import { derivedEvidence, factEvidence, factRole, rejectsPricing, reportedMatch, reportedValues } from './coach-amount-evidence.mjs';

const amount = new RegExp([
  /((?:价格|报价|费用|学费|收费|售价|单价|总价|定金|优惠价|到手价|预付|另收)[\s:：为是约]*|(?:只要|只收|仅需|仅售)[\s:：为是约]*(?=\d{3,6}(?!\d)|\d{1,3},\d{3}|[一二两三四五六七八九][百千]))?/,
  /((?:人民币|CNY|RMB|￥|¥)\s*)?/,
  /(\d+(?:,\d{3})*(?:\.\d+)?|[零〇一二两三四五六七八九十百千万]+)/,
  /(\s*(?:万(?:[\d零〇一二两三四五六七八九]+(?:千(?:[\d零〇一二两三四五六七八九]+百?)?)?)?|千(?:[\d零〇一二两三四五六七八九]+百?)?|百(?!万)[\d零〇一二两三四五六七八九十]*|k(?![a-z])))?/,
  /(\s*(?:元|块钱?|圆))?/,
].map(part => part.source).join(''), 'gi');
const scales = { 十: 10, 百: 100, 千: 1000, 万: 10000, k: 1000 };

function chineseAmount(raw) {
  const parts = raw.split('万');
  if (parts.length > 2) return NaN;
  if (parts.length === 2) {
    const [high, low] = parts;
    if (!high) return NaN;
    return chineseAmount(high) * 10000 + chineseAmount(low) * (low.length === 1 ? 1000 : 1);
  }
  const digits = raw.replaceAll('两', '二').replaceAll('〇', '零');
  // 三五千、一两万是约数，不能拼成精确金额。
  if (/[一二三四五六七八九]{2}/.test(digits)) return NaN;
  let total = 0, previous = Infinity, pending = '';
  for (const char of digits) {
    const scale = scales[char];
    if (!scale) {
      pending += '零一二三四五六七八九'.indexOf(char);
      continue;
    }
    if (scale >= previous || (!pending && char !== '十')) return NaN;
    total += Number(pending || 1) * scale;
    pending = '';
    previous = scale;
  }
  // 一万五千八 = 15800，一万五千零八 = 15008。
  return total + Number(pending) * (pending.length === 1 && previous >= 100 && previous < Infinity ? previous / 10 : 1);
}

function scaledAmount(raw, unit) {
  // 1万5千8、1万5、7千8百中紧接量级的数字依次降低一位。位数不明确时整段待核。
  unit = unit.replace(/[零〇一二两三四五六七八九]/g, ch => String('零一二三四五六七八九'.indexOf(
    ch === '两' ? '二' : ch === '〇' ? '零' : ch)));
  if (/\d\d/.test(unit)) return NaN;
  let place = scales[unit[0]] || 1;
  let total = (/^\d/.test(raw) ? Number(raw.replaceAll(',', '')) : chineseAmount(raw)) * place;
  for (const digit of unit.match(/\d/g) ?? []) {
    place /= 10;
    total += Number(digit) * place;
  }
  return total;
}

const normalizeProduct = value => String(value ?? '').normalize('NFKC').replace(/\s+/g, '').toLowerCase();
// 旧知识没有结构化字段时，仍识别正文和标题中明确写出的课程名。
const courseNames = /[甲乙丙丁戊己庚辛壬癸a-z](?:课程|课|班|营|坊|套餐)|(?:课程|产品|套餐)[甲乙丙丁戊己庚辛壬癸a-z]|[\p{Script=Han}]{2,8}?(?:训练营|增长营|研修班|实战班|专项坊|课程|课(?!时))/gu;

function productsOf(item) {
  if (item.pricingProducts?.length) return item.pricingProducts;
  if (item.product || item.productId) return [typeof item.product === 'object' && item.product ? item.product :
    { productId: item.productId, name: item.product, aliases: item.aliases }];
  return [];
}

function productLookup(knowledge) {
  const names = new Map();
  for (const product of knowledge.find(item => item.catalog)?.catalog ?? knowledge.flatMap(productsOf)) {
    const id = product.productId || product.name;
    for (const alias of [product.name, ...(product.aliases ?? []), product.productId].filter(Boolean)) {
      const name = normalizeProduct(alias);
      if (!names.has(name)) names.set(name, new Set());
      names.get(name).add(id);
    }
  }
  const aliases = [...names.keys()].filter(Boolean).sort((a, b) => b.length - a.length);
  function lookup(text) {
    let rest = normalizeProduct(text);
    const ids = new Set();
    for (const name of aliases) {
      if (!rest.includes(name)) continue;
      for (const id of names.get(name)) ids.add(id);
      rest = rest.replaceAll(name, ' ');
    }
    for (const name of rest.match(courseNames) ?? []) ids.add(name);
    return ids;
  }
  // 只让实际目录中的别名充当产品。通用词“线下课程”不能抢走紧邻金额的产品。
  lookup.mentions = (text,comparison=false) => {
    const value=normalizeProduct(text), hits=[];
    for (let i=0;i<value.length;) {
      const alias=aliases.find(name=>value.startsWith(name,i));
      if (!alias) { i++;continue; }
      for (const product of names.get(alias)) hits.push({product,start:i,end:i+alias.length});
      i+=alias.length;
    }
    return hits.map((h,i)=>{
      const leading=comparison ? value.slice(0,h.start).match(/(?:单年级|全阶|单家|联报)$/)?.[0] : '';
      return {product:h.product,terms:(leading || '')+value.slice(h.end,hits[i+1]?.start)};
    });
  };
  // 先移除确实在售的全称、简称，再检查是否还出现了另一个课程名。
  // 不能因上一行或问题中恰好有一款同价产品，就把这个新名称绑定给它。
  lookup.unknown = text => {
    let rest=normalizeProduct(text);
    for (const alias of aliases) rest=rest.replaceAll(alias,'#');
    return unknownCourse(rest);
  };
  return lookup;
}

const courseLabel=/[\p{Script=Han}a-z0-9]{1,32}(?:课程|营|坊|班|课)(?=$|[#，,。、:：;；!！?？（）()「」“”【】|/：\d￥¥]|的|收|需|价格|报价|原价|定价|售价|费用|学费|单价|为|是|按|只|每|目前|报名|单家|单年级|小学|全阶|两家|联报|和|与|及|均|都|各|也|同价|大约|适合|面向|开价|优惠)/gu;
const genericCourse=/(?:线下|线上|正式|所有|全部|面授|这门|这套|这款|我们(?:的)?|本|该|此)(?:实操|培训)?课程?$|(?:[一两二三四五六七八九十\d]个?(?:专项)?|单|每|各)(?:坊|班)$|经营$|(?:选|上|备|开|授|听|造|讲)课$|开班$/;
function unknownCourse(rest) {
  // 新名称只匹配到已知简称后缀时，不能把整款新品视作已入库。
  if (/(?:新推出|新开|新品|新出|有个|叫做|名为)的?(?!ai#)[\p{Script=Han}a-z]{2,}#/u.test(rest)) return true;
  for (const [label] of rest.matchAll(courseLabel)) if (!genericCourse.test(label)) return true;
  return false;
}

const tierNumber=word=>({单:1,一:1,两:2,二:2,三:3,四:4,五:5}[word] ?? Number(word));
function termsOf(text) {
  const groups=new Set(),grades=new Set(),people=new Set();
  for (const [,n,minimum=''] of text.matchAll(/(单|一|两|二|三|四|五|\d+)\s*(?:家|所|校区|机构)(及以上)?/g)) {
    groups.add(tierNumber(n)+'家'+minimum);
  }
  // “100人，30天，学费...”中的人数是统计项。只把紧跟同报、每人等报价说明的人数当档位。
  for (const [,n,minimum=''] of text.matchAll(/(单|一|两|二|三|四|五|\d+)\s*人(及以上)?(?=\s*(?:同报|团报|[（(]?每人|[）):：]|$))/g)) {
    people.add(tierNumber(n)+minimum);
  }
  if (/单年级|一个年级|每年级/.test(text)) grades.add('单年级');
  if (/全阶|全年级/.test(text)) grades.add('全阶');
  const joint=/联报|合报|团购|一起报|多家|多所/.test(text);
  const [group=joint?'联报':'']=groups,[grade='']=grades,[tier]=people;
  const conflict=groups.size>1 || grades.size>1 || people.size>1 || joint && parseInt(group)===1;
  return {group,grade,count:tier?parseInt(tier):null,minimum:!!tier?.endsWith('及以上'),conflict,
    from:/起步|(?<!一)起报|起价|最低报价/.test(text),per:/每家|每校|每所/.test(text)};
}

// 计价单位及紧随的括注属于左侧金额，不进入下一笔的前置说明。保留金额本身的遮价下标。
const billingUnit=/(?:校区|机构|学生|学员|学时|课时|小时|学期|季度?|人|家|年(?!级)|期|坊|校|所|位|月|周|天|日|次|场|套|节|班|门)/.source;
const slashUnit='[/／]\\s*(?:每|个)?'+billingUnit;
const attached=new RegExp('^(?:[^\\S\\n]*(?:'+slashUnit+'|[（(][^()（）\\n。；;]{1,64}[）)]))+');
const leadingUnits=new RegExp('^(?:'+slashUnit+')+');
const unitPattern=new RegExp('(?:[/／]\\s*每?|每|一)\\s*个?('+billingUnit+')','g');
const beforeUnits=new RegExp('(?:每个?'+billingUnit+'\\s*)+[：:为是约]*\\s*$|(?:一个?'+billingUnit+'){2,}(?=的)');
const afterUnits=new RegExp('^\\s*(?:每|一)个?'+billingUnit);
const billingBasis=new RegExp('按\\s*('+billingUnit+')(?=收费|计费|收取|收|交|支付|付|报价|核算|计|算|[，,：:\\s]|$)','g');
// “块”也是板块的量词。小数目没有货币、交易词或计价单位时，不当作钱。
const cashVerb=/(?:钱|元|价|费|收|付|退|补|花|卖|省|降|减|涨|贵|便宜|优惠|定金|预算|付款|只要|只需|仅需|成本|要价)(?:您|你|我|他|了|再|多|少|点|大约|约|为|是|[:：\s])*$/;
const unitsOf=(text,comparison=false)=>[...text.matchAll(unitPattern)]
  .filter(([unit])=>!comparison || !unit.startsWith('一'))
  .map(([,unit])=>/位|学生|学员/.test(unit)?'人':/校|所|机构/.test(unit)?'家':unit);

function prices(text, lookup, source, strict = false) {
  const found = [];
  const owners = new Set(productsOf(source ?? {}).map(p => p.productId || p.name));
  if (source && !owners.size) {
    for (const id of lookup([source.title, source.sectionTitle, source.section].join(' '))) owners.add(id);
  }
  const sentenceEnd = /[。！？；\n]/;
  let previous = 0, previousProducts;
  // 等长替换保留原文下标。“两千一位”的“一”属于计价单位，不能并入金额算成 2100。
  const normalized = text.replace(/[０-９．，Ｋｋ]/g, char => char.normalize('NFKC'))
    .replace(/(?<=[万千百][\d零〇一二两三四五六七八九]?)一(?=\s*[位人个套期节天年月次名科门])/g, ' ');
  for (const match of normalized.matchAll(amount)) {
    const [full, label = '', currency, raw, suffix = '', yuan] = match;
    const unit = suffix.trim().toLowerCase();
    const explicit = currency || yuan;
    const tail = text.slice(match.index + full.length);
    const context = text.slice(Math.max(previous, match.index - 100), match.index).split(sentenceEnd).at(-1);
    if (yuan?.trim()==='块' && !label && !currency && !unit && !/\d|百|千|万/.test(raw) &&
        !cashVerb.test(context) && !/^\s*(?:钱|人民币|[/／]|每[人家件]|一[人份件])/.test(tail)) continue;
    if (!explicit) {
      // “学员300多”“编号1024”是前置量词。币种、价格标签和按人计费的写法仍须核价。
      if (strict && !source && !label && !unit &&
          !/^\s*(?:多?元|多?块|圆|[一每/]\s*[位人个套期节天年月次名科门]|人民币|[¥￥]|[美港]元)/.test(tail)) {
        const count = context.match(/(?:(?:学员|学生|在校生|老师|教师|员工|校区|班级|校点|门店|粉丝|客户)(?:总?人数|总?数|规模|数量)?|人数|编号|序号|工号|单号|订单号|课程号|批次号)[：:\s为是共达有约近超过大概左右#-]*$/);
        if (count) {
          const prefix = context.slice(0,count.index).split(/[，,、]/).at(-1);
          const priced = /价|费用?|定金|预付|另收|收取|每(?:个|位|名|人)?|金额|优惠|付款|支付|折扣|报名|预算|新老|[新老]$/.test(prefix);
          if (!priced) continue;
        }
      }
      if (/^\s*(?:多|余|[+＋])?\s*(?:人|天|晚|名|个|节|分钟|分成|步|家|次|年|月|日|小时|位|套|期|所|件|课时|校区|学员|学生|粉丝|粉|篇|条|册|本|场|台|户|单(?!坊|家|年级)|流量|浏览|点击|播放|阅读|关注|用户|客户|%|％)/.test(tail)) continue;
      if (/(?:一共|共计|总计)\s*$/.test(context) && /^\s*一[位名](?:学员|学生|客户)/.test(tail)) continue;
      const stat = !label && context.match(/(?:累计|人数|粉丝|浏览量|播放量|阅读量|用户数|学员数|课时数|销量)[：:\s达共约超]*$/);
      if (stat && (source || !/(?:价格?|费用?|定金|预付|另收|金额)[：:\s为是约]*$/.test(context.slice(0, stat.index)))) continue;
    }
    // 只沿用同句上一笔的唯一产品。句界和新产品名可能在 100 字窗口之外。
    const mentioned = lookup(context);
    let named = mentioned;
    if (!mentioned.size && previousProducts && !full.includes('\n')) {
      const gap = text.slice(previous, match.index);
      if (!sentenceEnd.test(gap) && (gap.length === context.length || !lookup(gap).size)) named = previousProducts;
    }
    // 输出中省略产品名的裸数字也要核价，知识原文中的裸数字仍须有直接依据。
    if (!explicit && !label && !unit && !/^\s*[一每]\s*[位人个套期节天年月次名科门]/.test(tail) &&
        !(strict && !source && /^\d{1,3},\d{3}/.test(raw)) &&
        !(source?.managed && owners.size && /^\d/.test(raw) && /价|费用|学费|联报|单家|全阶|年级/.test(context)) &&
        !(strict && !source && /^\d/.test(raw) && /(?:每(?:人|位|名|个)(?:学员|学生|客户)?|定价|原价|现价|押金|尾款)[：:\s为是约]*$/.test(context)) &&
        !(((source ? mentioned : named).size || strict && !source) && /^\d{3,}/.test(raw)) &&
        !/^[一二两三四五六七八九十][零〇一二两三四五六七八九十百千]*万/.test(raw) &&
        (source || !/^[一二两三四五六七八九]+千/.test(raw))) continue;
    const cents = scaledAmount(raw, unit) * 100;
    const key = Number.isSafeInteger(Math.round(cents)) && Math.abs(cents - Math.round(cents)) < 1e-6
      ? Math.round(cents) : null;
    previous=match.index+full.length;
    const products = named.size ? named : owners;
    const ambiguous = named.size > 1 || (!named.size && owners.size > 1 && !source?.productRow) ||
      (owners.size && [...named].some(id => !owners.has(id)));
    previousProducts = !ambiguous && products.size === 1 ? products : null;
    const kind = label.match(/定金|预付|学费|总价|单价/)?.[0];
    found.push({index:match.index,moneyKey:key,start:match.index+label.length,end:previous,products,kind,
      from:/^\s*起/.test(tail),key:ambiguous?null:key});
  }
  // 先定位所有金额，再切分相邻金额间的文字。括号里若有下一笔报价，就不能整段归给前一笔。
  let prefixStart=0;
  return found.map((price,i)=>{
    const between=text.slice(price.end,found[i+1]?.index);
    const annotation=between.match(attached)?.[0] || '';
    const prefix=text.slice(Math.max(prefixStart,price.index-100),price.index).split(sentenceEnd).at(-1);
    const terms=termsOf(prefix+' '+annotation);
    const invalid=terms.conflict || annotation && lookup(annotation).size>0;
    const billing=(prefix.match(beforeUnits)?.[0] || '')+
      [...prefix.matchAll(billingBasis)].map(m=>'每'+m[1]).join('');
    const post=between.match(afterUnits)?.[0] || '';
    const result={...price,...terms,prefixStart,annotation,units:unitsOf(billing+annotation+post),from:price.from || terms.from,
      key:invalid?null:price.key};
    prefixStart=price.end+annotation.length;
    return result;
  });
}

// 用同一个金额解析器识别问句中的价格指代，数字本身不能充当报价依据。
const scan=text=>prices(text,()=>new Set(),undefined,true);
export { scan as scanAmounts };
export const hasAmountEvidence=item=>item.quoteFacts.length>0 || factEvidence([item],scan).size>0;
export const customerAmounts=(context,options={})=>reportedValues(customerInputs(context,options.tenantKey),scan);

export function mentionedAmounts(text) {
  const amounts=scan(text);
  return new Set(amounts.filter(a=>a.key!==null).map(a=>a.key));
}

// 只比较改写前后的关键信息。旧稿不能给金额背书，仍由 screenDraft 查现行原文。
export function openingQuote(source,catalog) {
  const first=source.split(/[。？！!?\n]/,1)[0];
  const amounts=scan(first).filter(a=>a.key && factRole(first.slice(a.prefixStart,a.start),first.slice(a.end))===undefined);
  if (!amounts.length) return;
  const lookup=productLookup([{catalog}]);
  const names=lookup.mentions(first);
  if (!names.length) return;
  return message=>{
    const current=scan(message);
    const products=lookup.mentions(message);
    return names.every(n=>products.some(p=>n.product===p.product)) &&
      (!first.includes('同期') || message.includes('同期')) &&
      amounts.every(a=>current.some(b=>a.key===b.key && a.grade===b.grade && a.group===b.group &&
        a.from===b.from && a.count===b.count && a.minimum===b.minimum && a.units.every(u=>b.units.includes(u))));
  };
}

// 只有原文明确的产品及其报价项可作证。算账、对比、假设数字保留作讲解，不能用于核价。
function collective(prefix,catalog,{suffix='',source=false}={}) {
  const left=normalizeProduct(prefix),right=normalizeProduct(suffix).replace(leadingUnits,'');
  const label=left.match(/(单|各|每|两|二|三|四|五|\d+)个?(?:专项)?坊(?:分别|各|都|均|每坊|对应|统一|同价|的|价|价格|单价|费用|为|是|:)*$/) ||
    right.match(/^\(?(?:对应|的|是|为|:)*(单|各|每|两|二|三|四|五|\d+)个?(?:专项)?坊/);
  if (!label) return;
  // 原文必须明确是单价，不能把仅标出坊数的合计登记为每一款的价格。
  if (source && !/单坊|各|每坊|均|统一|同价|都/.test(label[0])) return;
  const members=catalog.filter(p=>p.name.endsWith('坊'));
  return /单|各|每/.test(label[1]) || members.length===tierNumber(label[1]) ? members.map(p=>p.productId) : [];
}

const notForSale=/流水|营收|业绩|销售额|营业额|收入|实收|成本|利润|支出|预算|学生的?学费|本校收费|测算|算账|假设|举例|例如|模拟|示例|组合价|对比口径|非卖品|不单卖|非单售|原价对比|已经下架|已停用/;
export function isPriceColumn(header) {
  return !notForSale.test(header) && /价格|报价|费用|收费|售价|学费|定价|单价|核准价|标准价|报名费|^金额$/.test(header);
}

// 一行里可能同时有报价、讲师业绩和案例。按原单元格的范围定位，不能将整行视作报价列。
function priceCells(row,excerpt) {
  if (!row.cells || !row.headers) return [];
  const text=row.text ?? excerpt;
  const offset=text.indexOf(excerpt);
  if (offset<0) return [];
  let cursor=0;
  const ranges=[];
  for (const [i,value] of row.cells.entries()) {
    if (!value) continue;
    const start=text.indexOf(value,cursor);
    if (start<0) continue;
    cursor=start+value.length;
    if (isPriceColumn(row.headers[i])) ranges.push([start-offset,cursor-offset]);
  }
  return ranges;
}

// 提取报价必须一并说明的限制。普通交付介绍（如课件范围、辅导次数、工作日答疑）不等于购买限制。
const eligibility=/仅限|只限|限购|限报|专享|仅供|只供|仅对|只对|仅面向|只面向|仅适用|只适用|仅支持|只支持|仅接受|只接受|不适用|不可购买|不得购买|禁止购买|方可|才可|凭.{0,12}证|须持|需持|须出示|需出示|学生证|身份证|在校生|毕业生|新生专用|新客专用|老学员专用|(?:仅|只)(?:限|适用于?|对|面向|针对|在)?.{1,16}(?:校区|地区|区域|城市|门店|可用|使用|有效|报名|可报|购买|可购|可享|参与|开放)/;
const placeOrTime=/(?<!不|无)限(?:于|定|时|在|.{1,16}(?:地区|区域|城市|校区|使用|购买|报名|可用|有效|门店))|(?:仅|只|限|限于|仅限|仅在|适用于?).{0,6}(?:工作日|节假日|周末)|(?:工作日|节假日|周末)(?:可用|有效|使用|适用|专享|限定)|有效期|有效至|截止|截至|到期|[前内]有效/;
const extraCost=/另付|另计|另收|另缴|另购|另算|另交|另行(?:支付|付费|收费|购买|缴纳|结算)|单独(?:支付|付费|收费|购买|缴纳)|自理|自费|自备|附加费|额外(?:支付|付费|收取|收费|缴纳|补交|补缴|加收|承担|费用)|[不未](?:包)?含.{0,16}(?:费|款|税|食宿|交通|住宿|教材|资料|器材|考试)/;
const purchaseRule=/不[可得能]?叠加|不得同享|不与.{0,16}同享|优惠|折扣|满减|不退|不可转让|须经|[须需](?:先|提前|预约|审核|提交|提供|缴纳|支付)|限首单|首单适用|按实.{0,6}结算|不可.{0,6}使用/;
const conditionHeader=/适用(?:对象|范围|地区|校区|时段|条件|人群)|资格|限购|证件|有效期|截止|附加费|另计|不含|优惠条件|使用限制|购买条件|报价条件/;
const compactTerm=value=>normalizeProduct(value).replace(/[*_~\x60]/g,'');
const fragments=value=>compactTerm(String(value ?? '').replace(/\n/g,';')).split(/[,;。!?()|]/)
  .map(part=>part.replace(/^(?:备注栏?|附注|说明):/,'')).filter(Boolean);

function commercialTerms(row) {
  const terms=new Set();
  for (const [i,value] of (row.cells ?? [row.text ?? row.excerpt]).entries()) {
    const header=row.headers?.[i] || '';
    if (/^(?:产品编号与名称|产品名称|产品编号|课程名称|产品|课程)$/.test(header)) continue;
    const priceOrNote=isPriceColumn(header) || /备注|附注/.test(header);
    for (const part of fragments(value)) {
      if (/^(?:无|暂无|无特殊要求|无限制|不限|无备注|[-—]+)$/.test(part)) continue;
      if (conditionHeader.test(header)) {
        // “北京”这样的列值不能脱离“适用校区”等表头复用。
        terms.add(compactTerm(header)+':'+part);
      } else if (eligibility.test(part) || placeOrTime.test(part) || extraCost.test(part) || purchaseRule.test(part) ||
          priceOrNote && /不(?:包)?含|适用于|每周|需(?:要)?另|必须|^限|仅可|仅售|仅支持|不得|不可|仅在|需凭|以.{1,16}为准/.test(part)) {
        terms.add(part);
      }
    }
  }
  return [...terms];
}

function preservesTerms(price,context) {
  if (!price.conditions?.length) return true;
  // 同句多款或多笔时无法可靠绑定。要求完整分句，不能用“并非限北京校区使用”等子串背书。
  if (!context) return false;
  const clauses=new Set(fragments(context));
  return price.conditions.every(term=>clauses.has(term));
}

// 所属产品只确定“讲的是谁”。正文还须在金额附近明确标价，不能继承上级标题的报价语境。
const priceLabel=/(?:价格|报价|标价|定价|售价|收费|学费|单价|标准价|核准价|报名费|授权费|起步价|起价|定金|预付|单家(?:企业)?(?:报名)?|联报|单年级|全阶)(?:[：:为是约\s]|每[家人所])*$/;
export function catalogPrices(item, catalog, row=item) {
  if (!item.official) return [];
  const source={...item,text:item.excerpt};
  const lookup=productLookup([{catalog}]);
  const amounts=prices(item.excerpt,lookup,source);
  const cells=priceCells(row,item.excerpt);
  const conditions=amounts.length ? commercialTerms(row) : [];
  const facts=[];
  for (const [i,price] of amounts.entries()) {
    // “举例测算”可覆盖同一句的几档数字，金额后的括号里则可能另列成本。
    const sentence=item.excerpt.slice(0,price.start).split(/[；;。\n]/).at(-1);
    if (/测算|算账|假设|举例|例如|模拟|示例/.test(sentence)) continue;
    const before=item.excerpt.slice(price.prefixStart,price.start).split(/[；;。\n]/).at(-1);
    const after=item.excerpt.slice(price.end,amounts[i+1]?.index).split(/[；;。\n，,]/)[0];
    const clause=before.split(/[，,、]/).at(-1);
    if (!price.key || factRole(before,after)!==undefined || notForSale.test(item.section) || notForSale.test(item.firstCell) ||
        notForSale.test(clause) || notForSale.test(after.split(/[（(]/)[0]) || notForSale.test(price.annotation)) continue;
    const members=collective(before,catalog,{source:true});
    if (!members && !item.shared && /[两二三23](?:个)?(?:专项)?坊(?!之一)/.test([item.firstCell,before,after].join(' '))) continue;
    if (/(?:省|减免|立减|节约|优惠|少付|省下|合计|总计)(?:金额|额度|额)?[约共可达为：:\s]*$/.test(before) ||
        specialRate.test(clause) || specialRate.test(price.annotation)) continue;
    const inPriceCell=cells.some(([start,end])=>price.start>=start && price.end<=end);
    const named=lookup.mentions(before).at(-1);
    if (!inPriceCell && !row.heading && !members && !priceLabel.test(before) &&
        !(named && /^[(:：「【为是]*$/.test(named.terms))) continue;
    const {key,group,grade,from,kind,count,minimum}=price;
    for (const product of members || price.products) {
      if (!catalog.some(p=>p.productId===product)) continue;
      const tier=[group,grade,count && count+'人'+(minimum?'及以上':''),kind,from && '起步价'].filter(Boolean).join('');
      facts.push({product,key,group,grade,from,kind,count,minimum,tier,...(conditions.length && {conditions}),
        project:from,per:price.per,units:price.units,workshop:catalog.find(p=>p.productId===product).name.endsWith('坊')});
    }
  }
  return facts;
}

function fitsUnits(amount,price) {
  const units=price.units || [];
  return amount.units.every(unit=>units.includes(unit) || unit==='家' && !!price.group ||
    unit==='坊' && units.includes('人') && price.workshop);
}

// 内嵌的编号只作显示清理，不把它提升为模型提交的结构化引用。
export function stripKnowledgeMarkers(text) {
  return text.replace(/[\[【［(（]\s*(?:(?:参考|来源|引用)[：: ]*)?[KＫ][0-9０-９]+(?:[\s,，、;；/]+[KＫ][0-9０-９]+)*\s*[\]】］)）]/gi,'');
}

// Markdown 强调符不属于产品名、数字或计价单位。按原始下标替换，保留未遮价的排版。
function visible(text) {
  const offsets=[];
  let plain='';
  for (let i=0;i<text.length;i++) {
    if (/[*_~\x60]/.test(text[i])) continue;
    if (/[\uFE0F\u20E3]/.test(text[i]) && /\d$/.test(plain)) continue;
    offsets.push(i);
    plain+=text[i].replace(/[０-９．，：｜／￥]/,c=>c.normalize('NFKC'));
  }
  // 连续三个以上逐位书写的数字视作一个数，替换时仍用原始下标。
  for (const m of [...plain.matchAll(/(?<!\d)(?:\d[ \t　]+){2,}\d(?!\d)/g)].reverse()) {
    const digits=m[0].replace(/\s/g,'');
    const positions=offsets.slice(m.index,m.index+m[0].length).filter((_,i)=>/\d/.test(m[0][i]));
    offsets.splice(m.index,m[0].length,...positions);
    plain=plain.slice(0,m.index)+digits+plain.slice(m.index+m[0].length);
  }
  return {plain,offsets};
}

// 以金额为索引。产品、计费单位和档位是排除条件，不要求输出满足某种报价句式。
const stop=/[。！？!?；;\n]+$/;
const outsider=/竞品|竞对|竞争对手|对手|同行报价|别家|他家|其他(?:家|机构|平台|公司|品牌|产品)|市场价|网传|听说|客户价|(?:客户|顾客|客人|家长|学员|买方|校长|他们|对方|销售转述).{0,10}(?:说|表示|提到|声称|反馈|自述|提供|给的|给出|希望|开价|出价|还价|报价|给价|报的价|报了|认为|只愿|[:：])/;
const promotion=/折扣|折后|打(?:完|过|了)?折|[零一二三四五六七八九\d]折|优惠|特价|折价|特惠|到手价|砍价|降价|让价|减价|立减|减免|返现|便宜了|抵扣/;
const specialRate=/(?:内部|内购|关系|员工|特批|熟人|活动|打包|友情|朋友|亲友|渠道|特殊|私下|专属|福利|体验|限时|团购|秒杀|促销|特供|会员|底)(?:专享|特惠|优惠|结算|折扣|申请|起步|福利|报价|批发)?价|(?:内部|特批|关系|员工)(?:名额|标准|折让)|(?:全部|所有|整套|全套)(?:的)?(?:课|课程|产品).{0,6}(?:打包|全包|只要|一口价)|(?:打包|学完|通学|包含|包揽|涵盖)(?:全部|所有)(?:的)?(?:课|课程|产品)|一口价全包/;
const refusalOfRate=/(?:没有|不存在|无|不提供|不给|不设|不走|不能|禁止|不允许|不得|严禁|不要|不是)(?:任何|承诺|申请|私下|擅自|给出|提供|所谓的|办理|用|走)*$/;
function specialOffer(text) {
  if (scanUnauthorizedPromises(text).length) return true;
  const compact=normalizeProduct(text);
  for (const rate of compact.matchAll(new RegExp(specialRate.source,'g'))) {
    if (!refusalOfRate.test(compact.slice(0,rate.index))) return true;
  }
  return false;
}
const nonPrice=/假设|实收|利润|成本|流水|对比价|组合价|赠送|送.{0,6}名额|价值/;
const unrelated=/换个话题|另一个(?:问题|项目)|其他(?:方案|班型|课程|[\p{Script=Han}]{0,6}[班课营坊])|未知|未收录|别的产品|外牌|外部新课|定制版|临时项目|新款[营坊课]|课程[A-Z]|交通|住宿/u;
const project=/(?:按|根据|依据).{0,32}(?:工程量|工作量|项目规模|需求).{0,10}(?:核|评估|确定|报价|计)|(?:工程量|工作量).{0,6}(?:核定|评估)/;
const fixed=/无需|不用|不按|一口价|固定价/;
const shared=/同价|同为|各(?:为|是|按)?|均(?:为|是|按)?|都是|都为|统一价|相同/;
const paired=/前者|后者/;
const pairCount=/(?:两|2|二)[个款门]\s*[「“"]?\s*$/;
const separator=/[，,、|/]/;
const numericDiscount=/折扣|折后|打折|[零一二三四五六七八九\d]折|打包价/;
const singleLimit=/(?:(?:单|一|1)(?:家|所|校区|机构).{0,12}(?:不能|不得|不可|禁止|严禁|不允许)|(?:不能|不得|不可|禁止|严禁|不允许)(?:给|为|把|按)?(?:单|一|1)家)(?:直接|私自|擅自)?(?:按|照|用|套用|报|享受|执行)(?:这个|该)?\s*$/;

// 内部提醒核对的是被禁止使用的联报档，不能因此增加单家报价依据。
function jointWarning(rows,targets,amount,tail,line,hasNext) {
  const end=tail.trim().replace(/^(?:的?联报价|报价|报|收费|执行|计算|结算)/,'');
  if (outsider.test(line) || amount.from || amount.grade || amount.kind ||
      !(hasNext ? /^,\s*(?:须|应|要|请)?按单家价\s*$/.test(end) :
        /^(?:[。；;！!]?|,(?:更|也)?(?:不能|不得)[^,，]+)$/.test(end))) return;
  const matches=rows.filter(p=>p.managed && (!targets.length || targets.some(t=>t.product===p.product)) &&
    (p.group==='联报' || parseInt(p.group)>=2) && !p.from && !p.kind && fitsUnits(amount,p));
  if (new Set(matches.map(p=>p.product)).size!==1 || rows.some(p=>p.product===matches[0].product && p.group==='1家')) return;
  return matches[0];
}
function disallowed(text) {
  if (specialOffer(text)) return true;
  return text.split(/[,，]/).some(part=>{
    if (rejectsPricing(part) || /^(?:而)?(?:不是|不能|不要|不得|严禁|不允许|更不能)[^\d]*$/.test(part.trim())) return false;
    if (outsider.test(part)) return true;
    return promotion.test(part);
  });
}

function sourcePrices(knowledge,lookup) {
  return knowledge.flatMap(item=>{
    if (item.managed) return (item.quoteFacts || []).filter(p=>!p.conflict).map(p=>({...p,managed:true,ref:item.ref,
      inPerson:/线下/.test(item.text ?? item.excerpt) && p.units?.includes('人')}));
    const conditions=commercialTerms(item);
    return prices(item.text || '',lookup,item).map(p=>({...p,conditions,product:[...p.products][0],ref:item.ref}));
  });
}

// 一个回合只用一份快照。候选段落之外的核价依据不进入模型提示词。
export function usableKnowledge(knowledge,options={}) {
  const valid = row=>isOfficialPricingSource(row,options);
  const rows=[...knowledge,...(knowledge.evidence || [])].filter(row=>valid(row) &&
    (!row.pricingProducts || row.pricingProducts.every(valid)) &&
    (typeof row.product!=='object' || !row.product || valid(row.product)));
  const versions=new Map();
  for (const {url,version} of rows) if (url && version!=null) {
    const doc=url.split('#')[0];
    const prior=versions.get(doc);
    versions.set(doc,prior===undefined || prior===String(version)?String(version):null);
  }
  return rows.filter(row=>versions.get(row.url?.split('#')[0])!==null);
}

function consistent(amount,price,context,quoteContext) {
  if (!preservesTerms(price,quoteContext)) return false;
  if (!price.managed) return !amount.kind || !price.kind || amount.kind===price.kind;
  if (amount.conflict || !fitsUnits(amount,price)) return false;
  if (['定金','预付','总价'].some(kind=>(amount.kind===kind)!==(price.kind===kind))) return false;
  if (amount.grade && amount.grade!==price.grade || amount.group && amount.group!==price.group &&
      !(amount.group==='联报' && price.group==='2家及以上') &&
      !(price.group==='联报' && parseInt(amount.group)>=2) &&
      !(price.group?.endsWith('家及以上') && parseInt(amount.group)>=parseInt(price.group))) return false;
  if (amount.from!==!!price.from || price.project && (!project.test(context) || fixed.test(context))) return false;
  return !price.per || amount.per || amount.units.includes('家');
}

function withTerms(amount,text,comparison=false) {
  const extra=termsOf(text);
  const conflict=amount.conflict || extra.conflict ||
    ['grade','group','count'].some(k=>amount[k] && extra[k] && extra[k]!==amount[k]);
  const units=unitsOf(text,comparison);
  if (comparison) for (const [,basis] of text.matchAll(billingBasis)) units.push(...unitsOf('每'+basis));
  return {...amount,conflict,group:amount.group || extra.group,grade:amount.grade || extra.grade,
    count:amount.count || extra.count,minimum:amount.minimum || extra.minimum,
    from:amount.from || extra.from,per:amount.per || extra.per,units:[...amount.units,...units]};
}

function subjects(lookup,text) {
  const mentions=lookup.mentions(text);
  return mentions.map(({product,terms})=>({product,terms}));
}

// 线下课程价格概览必须完整列出原文标注的所有线下课价位，不能凭其中一个数字猜产品。
function classroomSummary(line,amounts,sources) {
  if (amounts.length<2 || !/线下课/.test(line) || !/[/／]/.test(line)) return;
  const prices=sources.filter(p=>p.inPerson && !p.grade && !p.group && !p.from && !p.kind);
  const keys=new Set(prices.map(p=>p.key));
  if (keys.size!==amounts.length || !amounts.every(a=>keys.delete(a.moneyKey))) return;
  return prices;
}

function uniformGroup(rows) {
  // 从同一条原文明确列出的唯一共享标准价组取成员，不按输出中的数字猜产品。
  const groups=new Map();
  for (const row of rows) {
    if (!row.managed || !/统一|各|均/.test(row.text ?? row.excerpt)) continue;
    const byKey=new Map();
    for (const p of row.quoteFacts || []) {
      if (p.group || p.grade || p.kind || p.count || p.from || p.conflict) continue;
      if (!byKey.has(p.key)) byKey.set(p.key,new Set());
      byKey.get(p.key).add(p.product);
    }
    for (const ids of byKey.values()) if (ids.size>1) groups.set([...ids].sort().join(','),
      [...ids].map(product=>({product,terms:'',source:row.ref})));
  }
  return groups.size===1 ? groups.values().next().value : [];
}

// 只在同一金额的前后半句中寻找主体。相邻金额的产品标签不能被上一笔倒装抢走。
function bindings(lookup,prefix,suffix,hasNext) {
  const left=subjects(lookup,prefix);
  const right=subjects(lookup,suffix.split(/[,.，。；;!?！？\n]/)[0]);
  if (!left.length && right.length && (!hasNext || /[,，；;。]/.test(suffix))) return right;
  if (left.length<2) return left;
  if (shared.test(prefix) || /[、和与及或&+]/.test(left.at(-2).terms) && !separator.test(left.at(-2).terms.replaceAll('、',''))) return left;
  return left.slice(-1);
}

function maskPrices(text,amounts,offsets) {
  let right=text.length, masked='';
  for (let i=amounts.length-1;i>=0;i--) {
    const {start,end}=amounts[i];
    const from=offsets[start],rightDigit=offsets[end-1]+1;
    const to=rightDigit+(text.slice(rightDigit).match(/^\uFE0F?\u20E3/)?.[0].length || 0);
    masked='［待核价］'+text.slice(to,right)+masked;
    right=from;
  }
  return text.slice(0,right)+masked;
}

// 流式解析只把已经结束、可核实的片段交付给上层。
export function createPriceStream(knowledge,{strict=false,accept=()=>true,reports=[],draft=false,
    relatedTexts=[],productIds=[],question='',replay=false,tenantKey,pricingSourceGuard=false,strictAllowlist=false}={}) {
  const options={tenantKey,pricingSourceGuard,strictAllowlist};
  const valid=usableKnowledge(knowledge,options);
  const supplied=knowledge.catalog ?? valid.find(k=>k.catalog)?.catalog ?? [];
  const approved=supplied.filter(p=>isOfficialPricingSource(p,options));
  const catalog=approved.length ? approved :
    [...new Map(valid.flatMap(productsOf).map(p=>[p.productId || p.name,p])).values()];
  const lookup=productLookup([{catalog}]);
  const managed=valid.some(k=>k.managed) || !!knowledge.evidence;
  if (!managed)
    lookup.mentions=text=>[...lookup(text)].map(product=>({product,terms:''}));
  const facts=factEvidence(valid,scan);
  const sources=sourcePrices(valid,lookup);
  const scoped=managed || sources.some(p=>p.product);
  strict ||= managed || pricingSourceGuard || strictAllowlist;
  const byKey=new Map();
  for (const p of sources) {
    if (!byKey.has(p.key)) byKey.set(p.key,[]);
    byKey.get(p.key).push(p);
  }
  const peers=[...new Set(relatedTexts.flatMap(t=>lookup.mentions(t).map(m=>m.product)))];
  const topic=peers.length===1?peers:productIds;
  const asked=[...new Set(lookup.mentions(question).map(m=>m.product))];
  let focus=[],pair=[],last,projectOwner,barrier=false,table,pending='',held,comparison,tuition=false;
  const pendingRefs=new Set();

  function resolve(unit,supplement='') {
    const {text,plain,offsets,amounts,refs,columns,owner,blocked}=unit;
    const missing=[],citations=new Set();
    const eligible=p=>!refs || (!replay && p.managed) || refs.includes(p.ref);
    const summary=!draft && !lookup.mentions(plain).length && classroomSummary(plain,amounts,sources.filter(eligible));
    const quoteContext=amounts.length===1 && lookup.mentions(plain).length<=1 ? plain : '';
    const prior=last;
    let lineProduct;
    if (plain.trim()) last=undefined;
    if (!amounts.length && plain.trim()) { pair=[]; tuition=false; }
    for(const [i,a] of amounts.entries()) {
      const next=amounts[i+1];
      const prefix=plain.slice(a.prefixStart,a.start);
      const tail=plain.slice(a.end,next?.index);
      const previous=last || prior;
      const rows=(byKey.get(a.moneyKey) || []).filter(eligible);
      const role=factRole(prefix,tail,tuition);
      const derived=/(?:省|合计|共计|总计|一共)[下为约是:\s]*$/.test(prefix);
      const sameCount=pairCount.test(prefix);
      const listing=sameCount ? plain.slice(a.end)+(unit.following || '') : '';
      let targets=sameCount ? lookup.mentions(listing,true) : bindings(lookup,prefix,tail,!!next);
      const direct=targets.length>0;
      let amount=a;
      const unknown=managed && (unit.unknownOwner && !direct && !lineProduct || lookup.unknown(prefix) || lookup.unknown(listing || tail));
      const joint=collective(prefix,catalog,{suffix:tail});
      const reference=paired.exec(prefix);
      if (columns) {
        targets=owner;
        amount=withTerms(a,columns[plain.slice(0,a.start).split('|').length-1] || '');
      } else if (reference) {
        const order=subjects(lookup,prefix.slice(0,reference.index));
        const member=(order.length===2?order:pair)[reference[0]==='前者'?0:1];
        targets=member && (member.key===undefined || member.key===a.moneyKey) ? [member] : [];
      } else if (joint && !direct) {
        targets=joint.map(product=>({product,terms:''}));
      } else if (sameCount && !targets.length && !/分别|[一另][个款门]是|一是|二是|包括|指的是|[:：]\s*[\p{L}]/u.test(listing)) {
        targets=[...new Set(rows.map(p=>p.product))].map(product=>({product,terms:''}));
      } else if (summary) {
        targets=summary.filter(p=>p.key===a.moneyKey).map(p=>({product:p.product,terms:'',source:p.ref}));
      } else if (!direct) {
        if (lineProduct) targets=[{product:lineProduct,terms:''}];
        else if (last) targets=[{product:last.product,terms:''}];
        else if (owner.length) targets=owner;
        else if (prior && prior.key===a.moneyKey) targets=[{product:prior.product,terms:''}];
        else if (managed && asked.length===1) targets=[{product:asked[0],terms:''}];
        else if (managed && draft && topic.length===1) targets=[{product:topic[0],terms:''}];
        else if (managed && /统一/.test(prefix) && specialRate.test(prefix))
          targets=uniformGroup(valid);
        else if (managed && a.grade) {
          // 从档位名称确定唯一产品，而非由金额倒推。
          const owners=new Set(sources.filter(p=>p.grade===a.grade).map(p=>p.product));
          if (owners.size===1) targets=[{product:owners.values().next().value,terms:''}];
        }
      } else if (shared.test(prefix) && previous && targets.length===1 &&
          /^(?:它|这款)?[和与]/.test(prefix.trim())) targets.unshift(previous);

      const id=targets.length===1?targets[0].product:undefined;
      if (managed && direct) lineProduct=unknown?undefined:id;
      const context=plain+supplement;
      let proof;
      if (!blocked && !unit.special && a.moneyKey!==null) {
        if (!direct && !columns && reportedMatch(reports,a,prefix,tail,plain,draft)) {
          proof=[];
        } else if (role!==undefined) {
          const evidence=facts.get(role+':'+a.moneyKey);
          const ref=evidence && [...evidence].find(ref=>!replay || !refs || refs.includes(ref));
          const local=prefix.split(/[,，、]/).at(-1)+tail;
          if (ref && !direct && !columns && !a.units.length && !outsider.test(plain) &&
              !(role.startsWith('组合') && /卖|成交|可售|出售|报名|下单|付款|开单|打包|购买/.test(local)) &&
              !/优惠|折|让价|降价/.test(plain) &&
              !/售价|报价|定价|价格|卖价|只要|只需|收费\s*[:：]?\s*$/.test(local) &&
              !/收费\s*[:：]?\s*$/.test(prefix)) proof=[ref];
        } else if (derived && !unknown && (id || !draft) && !outsider.test(plain) && !numericDiscount.test(plain)) {
          const match=derivedEvidence(sources.filter(p=>eligible(p) && preservesTerms(p,quoteContext)),a,prefix,id,previous);
          if (match?.length) proof=match;
        } else if (singleLimit.test(prefix)) {
          if (!draft && !unknown && !disallowed(prefix) && !/不是不|并非不/.test(prefix) && (!direct || targets.length===1)) {
            const jointPrice=jointWarning(rows,targets,a,tail.slice(a.annotation.length),plain,!!next);
            if (jointPrice && preservesTerms(jointPrice,quoteContext)) {
              proof=[jointPrice.ref];
              lineProduct=jointPrice.product;
            }
          }
        } else if (!unknown && !unit.denied && !derived && !unrelated.test(lookup.mentions(prefix).at(-1)?.terms ?? prefix) && !nonPrice.test(prefix) &&
                   !(sameCount && (targets.length!==2 || new Set(targets.map(t=>t.product)).size!==2 || a.units.length ||
                     disallowed(listing) || unrelated.test(listing))) &&
                   !(reference && !targets.length) && !(joint && (!targets.length || targets.some(t=>!joint.includes(t.product))))) {
          const named=targets.length>0;
          const group=targets.length>1;
          const combined=group && (sameCount || joint || targets.every(t=>t.source) || shared.test(prefix));
          if ((!group || combined) && (named || !strict && !scoped)) {
            const matches=[];
            for (const target of named ? targets : [{}]) {
              const base=group && !joint ? {...amount,grade:'',group:'',count:null,conflict:false} : amount;
              const spec=withTerms(base,target.terms || '',sameCount);
              if (joint && /(?:仅限|只限|限定|必须)(?:多人|多家)?联报/.test(tail)) spec.group='联报';
              const selected=rows.find(p=>{
                if (target.product && p.product!==target.product) return false;
                if (target.source && p.ref!==target.source) return false;
                if (p.count && !(p.minimum?spec.count>=p.count:spec.count===p.count && !spec.minimum)) return false;
                // 多档产品明确对外报价时，不能默认享受联报或把年级授权当整套。
                if (named && !sameCount && (p.grade && !spec.grade || p.group && parseInt(p.group)>=2 && !spec.group)) return false;
                return consistent(spec,p,context,quoteContext);
              });
              if (!selected) break;
              matches.push({product:selected.product,key:selected.key,ref:selected.ref,group:selected.group,
                terms:target.terms || '',from:selected.from});
            }
            if (matches.length===(named?targets.length:1)) {
              proof=matches.map(p=>p.ref);
              pair=matches.length===2?matches:[];
              if (named && matches.length===1) {
                last=matches[0];
                if (last.from) projectOwner=last;
              }
            }
          }
        }
      }
      tuition=!!proof && !!role?.startsWith('学生学费');
      if (proof) for (const ref of proof) citations.add(ref);
      else {missing.push(a);pair=[];}
    }
    if (/[。！？!?]\s*$/.test(plain)) tuition=false;
    const masked=maskPrices(text,amounts,offsets);
    const safe=maskPrices(text,missing,offsets);
    return {text:screenUnauthorizedPromises(safe),masked:screenUnauthorizedPromises(masked),
      refs:refs || [],priceVerification:{priceUnverified:!!missing.length || text.includes('［待核价］'),citations:[...citations]}};
  }

  function parse(text,refs) {
    const {plain,offsets}=visible(text);
    const line=plain.replace(stop,'').trim();
    const amounts=prices(plain,lookup,undefined,strict);
    const names=subjects(lookup,line);
    const markdown=/^#{1,6}\s/.test(line);
    const denied=disallowed(line) || (strict || scoped) && /预算(?!紧|吃紧|有限|不足|确实紧|表)/.test(line);
    const unit={text,refs,plain,offsets,amounts,owner:markdown?[]:focus,denied,special:specialOffer(line),
      unknownOwner:barrier==='unknown',
      blocked:barrier===true || barrier==='speaker' && !names.length};
    if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(text)) {
      focus=pair=[];last=projectOwner=undefined;barrier=true;
      return unit;
    }
    if (!line) return unit;
    if (line.includes('|') && (table || !amounts.length || plain.indexOf('|')<amounts[0].start)) {
      const cells=line.split('|').map(c=>c.trim());
      const column=cells.findIndex(c=>/^(?:产品|课程|项目|品名|名称|套餐)(?:名称|名)?$/.test(c));
      if (column>=0 && !amounts.length) table={cells,column};
      const pos=table?.column ?? cells.findIndex(Boolean);
      unit.columns=table?.cells || [];
      unit.owner=subjects(lookup,cells[pos] || '');
      unit.blocked ||= disallowed(unit.columns.join(' ')) || !unit.owner.length && !!cells[pos];
      focus=[];
      return unit;
    }
    table=undefined;
    if (markdown || denied || !amounts.length && (names.length || !/工程量|技术评估|核实需求|验收目标/.test(line)))
      projectOwner=undefined;
    if (!amounts.length) {
      const changed=unrelated.test(line) || /换个|改聊|另一个|别的|其他班型|价格请另询/.test(line);
      barrier=unit.special || barrier===true && !/[。！？!?]/.test(plain) || denied && !/[。！？；;!?]/.test(plain) ||
        changed || !names.length && markdown && !/价格|报价/.test(line);
      if (!barrier && outsider.test(line)) barrier='speaker';
      if (!barrier && managed && lookup.unknown(line)) barrier='unknown';
      if (denied || changed || markdown) focus=[];
      if (names.length && !changed && !denied) focus=names.map(m=>({...m,terms:m.terms.split(/适合|面向/)[0]}));
      else if (!/周期|时长|课时/.test(line)) focus=[];
      return unit;
    }
    if (markdown && !names.length) unit.blocked=true;
    if (projectOwner && amounts[0].from && !lookup.mentions(plain.slice(0,amounts[0].start)).length) unit.owner=[projectOwner];
    projectOwner=undefined;
    barrier=false;
    focus=names.length ? names.slice(-1).map(m=>({product:m.product,terms:''})) : unit.owner;
    if (denied || !/年级|全阶|联报|单家|家及以上|人同报/.test(line)) focus=[];
    return unit;
  }

  function processPart(output,{text,refs,ok}) {
    if (held) {
      if (!text.trim() && !held.blank) {
        held.text+=text;
        held.blank=true;
        return;
      }
      const next=visible(text).plain.replace(stop,'').trim();
      const related=ok && project.test(next) && !disallowed(next) && !lookup.mentions(next).length;
      const checked=resolve(held,related ? next : '');
      // 限长时引用了下一句的工程条件也必须一起交付。
      if (related && checked.priceVerification.citations.length) checked.joinsNext=true;
      output.push(checked);
      held=undefined;
    }
    if (!ok) { focus=pair=[]; table=last=projectOwner=undefined; barrier=tuition=false; return; }
    const unit=parse(text,refs);
    const lastAmount=unit.amounts.at(-1);
    if (managed && lastAmount && pairCount.test(unit.plain.slice(lastAmount.prefixStart,lastAmount.start)) &&
        lookup.mentions(unit.plain.slice(lastAmount.end)).length<2) {
      comparison={unit,parts:[],sentences:0};
      unit.following='';
      return;
    }
    if (unit.amounts.length && (unit.amounts.some(a=>a.from) || unit.owner.some(m=>termsOf(m.terms).from)) &&
        !project.test(unit.plain)) held=unit;
    else output.push(resolve(unit));
  }

  // 前指同价先等相邻的两个列名，不能在看到第一款时就把金额发出去。
  // 后续分句分别用自己的引用核价，不能因第一笔通过而一起放行。
  function flushComparison(output) {
    const {unit,parts}=comparison;
    comparison=undefined;
    output.push(resolve(unit));
    for (const part of parts) enqueue(output,part);
  }

  function complete(output,requireRefs) {
    const text=stripKnowledgeMarkers(pending);
    const refs=requireRefs ? [...pendingRefs] : undefined;
    pending='';
    pendingRefs.clear();
    if (!text) return;
    enqueue(output,{text,refs,ok:accept(text)});
  }

  function enqueue(output,part) {
    if (!comparison) return processPart(output,part);
    const {unit,parts}=comparison;
    const line=visible(part.text).plain.trim();
    parts.push(part);
    if (line && part.ok) {
      // 分号可以连接同一款的补充说明，不单独占用一项。
      if (!/[；;]$/.test(line)) comparison.sentences++;
      unit.following+='\n'+line;
    }
    const list=unit.plain.slice(unit.amounts.at(-1).end)+unit.following;
    if (!part.ok || comparison.sentences>=2 || parts.length>=6 || list.length>2048 ||
        lookup.mentions(list).length>=2 || unrelated.test(line)) flushComparison(output);
  }

  return {
    push(fragment,refs) {
      const output=[];
      for (const part of fragment.split(/(?<=[。！？!?；;\n])/)) {
        if (!part) continue;
        pending+=part;
        for (const ref of refs || []) pendingRefs.add(ref);
        const insideMarker=/[;；]$/.test(part) && /[\[【［(（]\s*[KＫ][0-9０-９]+[\s,，、;；/KＫ0-9０-９]*$/i.test(pending);
        if (part.endsWith('\n') && unfinishedPromise(pending)) continue;
        if (!insideMarker && stop.test(part) && (!pending.includes('|') && !pending.includes('｜') || part.endsWith('\n'))) {
          complete(output,refs!==undefined);
        }
      }
      return output;
    },
    finish(requireRefs=true) {
      const output=[];
      complete(output,requireRefs);
      while (comparison) flushComparison(output);
      if (held) output.push(resolve(held));
      held=table=last=projectOwner=undefined;
      focus=pair=[];
      barrier=tuition=false;
      return output;
    },
  };
}

export function verifyPrices(text,knowledge,refs,{partial=false,draft=!!refs && !partial,relatedTexts=[],...options}={}) {
  const stream=createPriceStream(knowledge,{...options,draft,relatedTexts:[text,...relatedTexts]});
  const chunks=[...stream.push(text,refs),...stream.finish(refs!==undefined)];
  const priceUnverified=chunks.some(part=>part.priceVerification.priceUnverified);
  const maskAll=refs && !partial && priceUnverified;
  const citations=priceUnverified && !partial ? [] : [...new Set(chunks.flatMap(part=>part.priceVerification.citations))];
  return {text:chunks.map(part=>maskAll ? part.masked : part.text).join(''),
    priceVerification:{priceUnverified,citations}};
}
