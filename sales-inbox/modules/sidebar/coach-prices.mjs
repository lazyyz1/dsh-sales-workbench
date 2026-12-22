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
  // 标题和合写价格要求精确识别，不能把未知课程的部分文字当成已知产品。
  lookup.subject = text => {
    const value=normalizeProduct(text);
    const alias=aliases.find(name=>value.startsWith(name));
    if (!alias || names.get(alias).size!==1) return;
    return { product:names.get(alias).values().next().value, terms:value.slice(alias.length) };
  };
  lookup.termsAfter = (text,product) => {
    const value=normalizeProduct(text);
    let right=-1;
    for (const name of aliases) if (names.get(name).has(product)) {
      const at=value.lastIndexOf(name);
      if (at>=0) right=Math.max(right,at+name.length);
    }
    return right<0 ? null : value.slice(right);
  };
  return lookup;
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
  const joint=/联报|合报|团购|一起报/.test(text);
  const [group=joint?'联报':'']=groups,[grade='']=grades,[tier]=people;
  const conflict=groups.size>1 || grades.size>1 || people.size>1 || joint && parseInt(group)===1;
  return {group,grade,count:tier?parseInt(tier):null,minimum:!!tier?.endsWith('及以上'),conflict,
    from:/起步|(?<!一)起报|起价|最低报价/.test(text),per:/每家|每校|每所/.test(text)};
}

// 计价单位及紧随的括注属于左侧金额，不进入下一笔的前置说明。保留金额本身的遮价下标。
const billingUnit=/(?:校区|机构|学生|学员|学时|课时|小时|学期|季度?|人|家|年(?!级)|期|坊|校|所|位|月|周|天|日|次|场|套|节|班|门)/.source;
const attached=new RegExp('^(?:[^\\S\\n]*(?:[/／]\\s*(?:每|个)?'+billingUnit+'|[（(][^()（）\\n。；;]{1,64}[）)]))+');
const unitPattern=new RegExp('(?:[/／]\\s*每?|每|一)\\s*个?('+billingUnit+')','g');
const beforeUnits=new RegExp('(?:每个?'+billingUnit+'\\s*)+[：:为是约]*\\s*$|(?:一个?'+billingUnit+'){2,}(?=的)');
const afterUnits=new RegExp('^\\s*(?:每|一)个?'+billingUnit);
const unitsOf=text=>[...text.matchAll(unitPattern)]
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
    found.push({index:match.index,start:match.index+label.length,end:previous,products,kind,
      from:/^\s*起/.test(tail),valueKey:key,key:ambiguous?null:key});
  }
  // 先定位所有金额，再切分相邻金额间的文字。括号里若有下一笔报价，就不能整段归给前一笔。
  let prefixStart=0;
  return found.map((price,i)=>{
    const between=text.slice(price.end,found[i+1]?.index);
    const annotation=between.match(attached)?.[0] || '';
    const prefix=text.slice(Math.max(prefixStart,price.index-100),price.index).split(sentenceEnd).at(-1);
    const terms=termsOf(prefix+' '+annotation);
    const invalid=terms.conflict || annotation && lookup(annotation).size>0;
    const billing=prefix.match(beforeUnits)?.[0] || '';
    const post=between.match(afterUnits)?.[0] || '';
    const result={...price,...terms,prefixStart,annotation,units:unitsOf(billing+annotation+post),from:price.from || terms.from,
      valueKey:invalid?null:price.valueKey,key:invalid?null:price.key};
    prefixStart=price.end+annotation.length;
    return result;
  });
}

// 用同一个金额解析器识别问句中的价格指代，数字本身不能充当报价依据。
const scan=text=>prices(text,()=>new Set(),undefined,true);
export const customerAmounts=context=>reportedValues(context,scan);

export function mentionedAmounts(text) {
  const amounts=prices(text,()=>new Set(),undefined,true);
  return new Set(amounts.filter(a=>a.key!==null).map(a=>a.key));
}

// 只有原文明确的产品及其报价项可作证。算账、对比、假设数字保留作讲解，不能用于核价。
function collective(prefix,catalog) {
  const label=prefix.match(/([两二三四五\d]+)(?:个)?(?:专项)?坊(?:各|每坊|均为|统一价|同价)[：:\s]*$/);
  if (!label) return;
  const members=catalog.filter(p=>p.name.endsWith('坊'));
  return members.length===tierNumber(label[1]) ? members.map(p=>p.productId) : [];
}

export function catalogPrices(item, catalog) {
  if (!item.official) return [];
  const source={...item,text:item.excerpt};
  const amounts=prices(item.excerpt,productLookup([{catalog}]),source);
  const facts=[];
  for (const price of amounts) {
    const before=item.excerpt.slice(0,price.start).split(/[；。\n]/).at(-1);
    const after=item.excerpt.slice(price.end).split(/[；。\n]/)[0];
    const members=collective(before,catalog);
    if (!members && !item.shared && /[两二三23](?:个)?(?:专项)?坊(?!之一)/.test([item.firstCell,before,after].join(' '))) continue;
    if (/(?:省|减免|立减|节约|节省|优惠|少付|省下|合计|总计)[约共可达为：:\s]*$/.test(before)) continue;
    if (!price.key || /算账|收入测算|假设|举例|例如|实收示例|每人实收|模拟|组合价|对比口径|非卖品|不单卖|非单售|示例|[两二三23](?:个)?(?:专项)?坊(?:合计|共计|一起|组合|共|打包)|原价对比|已经下架|已停用/.test(
      [item.section,item.firstCell,before,after].join(' '))) continue;
    const {key,group,grade,from,kind,count,minimum}=price;
    for (const product of members || price.products) {
      if (!catalog.some(p=>p.productId===product)) continue;
      const tier=[group,grade,count && count+'人'+(minimum?'及以上':''),kind,from && '起步价'].filter(Boolean).join('');
      facts.push({product,key,group,grade,from,kind,count,minimum,tier,
        project:from,per:price.per,units:price.units,workshop:catalog.find(p=>p.productId===product).name.endsWith('坊')});
    }
  }
  return facts;
}

function fitsTerms(amount,price,text) {
  if (!price.managed) return true;
  if (!fitsUnits(amount,price)) return false;
  if (['定金','预付','总价'].some(label=>(price.kind===label)!==(amount.kind===label))) return false;
  if (price.conflict || price.grade!==amount.grade || price.from!==amount.from) return false;
  if (price.group!==amount.group && !(price.group==='联报' && parseInt(amount.group)>=2) &&
      !(price.group.endsWith('家及以上') && parseInt(amount.group)>=parseInt(price.group))) return false;
  if (price.per && !amount.per) return false;
  if (price.project && (!projectTerms.test(text) || /无需|不用|不按|一口价|固定价/.test(text))) return false;
  return true;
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

const foreign=/竞品|竞争对手|同行|对手|别家|他家|其他(?:家|机构|平台|公司|品牌|产品)|竞对|客户价|市场价|网传|听说|(?:客户|顾客|客人|家长|学员|买方|校长|他们|对方|销售转述)\s*(?:[:：]|.{0,10}(?:说|表示|提到|声称|反馈|自述|给出|给的|提供|预算|心理价|出价|开价|给价|还价|报价|报的价|报了|希望|只愿|认为|听说))/;
const unofficial=/折扣|折后|打折|打[零一二三四五六七八九\d.]+折|优惠|折价|[0-9一二三四五六七八九]折|特价|特惠|打包价|到手价|砍价|降价|立减|减免|省下|节省|便宜了|返现|假设|举例|示例|比如|例如|算账|实收|成本|利润|对比价|组合价|不是|并非/;
const nonOfficial=text=>foreign.test(text) || unofficial.test(text) || /让价|减价/.test(text);
// “预算紧”可以是推荐单坊的理由。只忽略独立的定性分句，预算数字和折扣仍须拦截。
const tightBudget=/^(?:如果|若|假如|考虑到)?(?:客户|校长|对方)(?:的)?预算(?:比较|有点|很|确实)?(?:紧张?|吃紧|有限|不足|不够|有压力)$/;
function singleWorkshopContext(text) {
  return text.split(/[,，。！？]/).every(clause=>!nonOfficial(clause) ||
    tightBudget.test(clause.trim()) || rejectsPricing(clause));
}
const projectTerms=/(?:按|根据|依据).{0,32}(?:工程量|工作量|项目规模|需求).{0,10}(?:核|评估|确定|报价|计)|(?:工程量|工作量).{0,6}(?:核定|评估)/;
const end=/[。！？!?；;\n]+$/;
const tidy=text=>text.normalize('NFKC').trim()
  .replace(/^(?:(?:#{1,6}|[-•●▪◆▶>]+|[（(]?\d{1,2}[.、)）:]|[一二三四五六七八九十]、)\s*)+/,'')
  .replace(/^(?:产品|课程|项目)(?:名称)?\s*[:：]\s*/,'').replace(/[【】「」《》“”]/g,'')
  .replace(/[:：\s]+$/,'').trim();
const tierPattern=/(?:单|一|两|二|三|四|五|\d+)(?:人|家|所|校区|机构)(?:及以上)?|(?:联报|团报|同报|合报|单年级|一个年级|每年级|全阶|全年级|全阶段)/;
const pronoun=/^(?:它|这款|该款|本款|这门课|该产品|这个产品|该课程|这个课程|这个项目|该项目|其)/;
const priceWords=/官方|核准|标准|公开|课程授权|授权费|课程|报名|同期|企业|一起报|按|参考|培训|招生|统一|正常|对外|具体|销售|单独|每人|每家|每校|每所|小学|初中|高中|全套|起步|起报|人民币|价格|报价|费用|学费|收费|售价|单价|价钱|定价|金额|起价|原价|价|是|为|约|的|仅需|只需|只要|收取|每位|人均|[:：,，()（）\s/-]/g;
const tiers=new RegExp(tierPattern.source,'g');
function isPriceLabel(text) {
  return text.length<=96 && !text.replace(pronoun,'').replace(tiers,'').replace('官方政策','').replace(priceWords,'');
}
// 版式只影响承接判断，不决定档位。去除排版后仍须是纯报价说明，不能跨越别的主语或话题。
function continuation(prefix,amount) {
  const label=tidy(prefix.replace(/<br\s*\/?>/gi,' '));
  if (!tierPattern.test(label+amount.annotation)) return label;
  return label.replace(/^[\s\p{P}|]+/u,'').replace(/^或者?/,'').trim();
}
const sharedLabel=/(?:都是|均是|均为|同为|统一为|各为|各|均按|均|都|同价|统一价|每款)(?:价格|报价|收费|定价|售价|价|为|是|[:：\s])*$/;

function subjectOf(text,lookup) {
  const value=tidy(text).replace(/\((?:课程授权|线下课|线上课|面授|标准版)\)$/,'');
  const entry=lookup.subject(value);
  if (!entry || !isPriceLabel(entry.terms)) return;
  return entry;
}

// 只在无金额的独立标题中解释“04 产品名”。序号不参与产品定位，也不能代替名称。
function headingSubject(text,lookup) {
  const direct=subjectOf(text,lookup);
  if (direct) return direct;
  const numbered=text.match(/^\d{1,2}\s+(.+)$/);
  if (numbered) return subjectOf(numbered[1],lookup);
}

// 介绍句只能给紧邻的一条显式报价提供产品名。正文中顺带提及某款产品不构成归属。
function descriptionSubject(text,lookup) {
  const entry=lookup.subject(text);
  if (!entry) return;
  const description=entry.terms.match(/^[:,]?(?:主要|比较|更|很|尤其|特别)?(?:适合|适用于|面向|针对|主打|聚焦|旨在|帮助)(.+)$/);
  if (!description || /[,、:；;!?]|另外|另一个|其他|其它|别的|换个|换成|再看|转到|改聊|顺便|但是|相比|对比|价格|报价|费用|定金/.test(description[1])) return;
  return {product:entry.product,terms:'',labelOnly:true};
}

function acceptsLabel(owner,prefix,tiered) {
  if (!owner || !isPriceLabel(prefix)) return false;
  if (owner.labelOnly) return /价格|报价|售价|收费|学费|费用|定价/.test(prefix);
  if (owner.pronounOnly) return pronoun.test(prefix) || /价格|报价|售价|学费/.test(prefix);
  return !owner.tierOnly || tiered;
}

function withTerms(amount,terms) {
  const spec=termsOf(terms);
  if (spec.conflict || ['group','grade','count'].some(key=>spec[key] && amount[key] && amount[key]!==spec[key])) return;
  return {...amount,units:[...amount.units,...unitsOf(terms)],group:amount.group || spec.group,grade:amount.grade || spec.grade,
    count:amount.count || spec.count,minimum:amount.minimum || spec.minimum,from:amount.from || spec.from,per:amount.per || spec.per};
}

function sharedTargets(prefix,amount,lookup) {
  // “甲、乙都是 …”逐款绑定；“分别是 …”和“甲或乙”没有可证明的一一对应关系。
  const clean=tidy(prefix);
  if (!sharedLabel.test(clean)) return;
  const parts=clean.replace(sharedLabel,'').split(/\s*(?:、|,|以及|和|与|及(?!以上)|&)\s*/);
  if (parts.length<2) return;
  const members=parts.map(part=>subjectOf(part,lookup));
  if (members.some(m=>!m) || new Set(members.map(m=>m.product)).size!==members.length) return;
  return members.map(({product,terms})=>{
    const spec=termsOf(terms+' '+amount.annotation);
    if (spec.conflict) return;
    return {...amount,...spec,from:amount.from || spec.from,key:amount.valueKey,product};
  });
}

// 金额在前的同价介绍。若后面列出名称，就逐个检查，不让任意两个同价产品替它们背书。
function samePriceProducts(rest,amount,available,lookup) {
  if (!amount.key || amount.units.length || amount.from || amount.grade || amount.group || amount.kind) return;
  const matches=available.filter(p=>p.key===amount.key && !p.from);
  const tail=tidy(rest).replace(/^的?\s*(?:产品|课程)\s*/,'');
  const listed=tail.match(/^[,:]?\s*(?:分别|各自)?(?:是|为|指的是|包括)\s*([^。！？；\n]+)/);
  if (!listed) {
    if (!/^(?:不是一回事|有何区别|有什么区别|的区别|[。？！?！\s]|$)/.test(tail)) return;
    if (new Set(matches.map(p=>p.product)).size===2) return {refs:new Set(matches.map(p=>p.ref))};
    return;
  }
  const names=listed[1].split(',')[0].split(/\s*(?:、|以及|和|与|及(?!以上)|&)\s*/);
  if (names.length!==2) return;
  const targets=[];
  for (const name of names) {
    const entry=subjectOf(name,lookup);
    if (!entry || targets.some(t=>t.product===entry.product)) return;
    const options=matches.filter(p=>p.product===entry.product);
    const target=withTerms(amount,entry.terms);
    if (!target || new Set(options.map(p=>p.tier)).size!==1) return;
    const [price]=options;
    targets.push({...target,product:entry.product,grade:target.grade || price.grade,group:target.group || price.group});
  }
  return {targets};
}

function pairReference(prefix) {
  return tidy(prefix).match(/^[,、]?\s*(?:而|但|但是|其中|不过|则)?\s*(前者|后者)(.*)$/);
}

function pairedTarget(pair,reference,amount) {
  const member=pair?.[reference[1]==='前者'?0:1];
  if (!member || member.key!==amount.key) return;
  const terms=reference[2].replace(/按(人|年|家|月|周)/g,'每$1');
  if (!isPriceLabel(terms.replace(/每[人年家月周]/g,''))) return;
  const target=withTerms(amount,terms);
  if (!target || ['grade','group','count'].some(k=>target[k] && target[k]!==member[k])) return;
  return {...target,product:member.product,grade:member.grade,group:member.group,count:member.count,minimum:member.minimum};
}

function sourcePrices(knowledge,lookup) {
  const versions = new Map();
  for (const { url, version } of knowledge) {
    if (!url || version == null) continue;
    const doc = url.split('#')[0];
    if (!versions.has(doc)) versions.set(doc, new Set());
    versions.get(doc).add(String(version));
  }
  return knowledge.flatMap(item => {
    if (versions.get(item.url?.split('#')[0])?.size>1) return [];
    if (item.managed) return (item.quoteFacts || []).map(fact=>({...fact,managed:true,products:new Set([fact.product]),ref:item.ref}));
    return prices(item.text || '',lookup,item).map(price=>({...price,ref:item.ref}));
  });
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

// 每个答案、每条草稿和旧协议的每个 section 独立持有状态。只有明确产品标题能统领连续档位。
export function createPriceStream(knowledge,{strict=false,accept=()=>true,reports=[],citeExamples=false}={}) {
  const lookup=productLookup(knowledge);
  const sources=sourcePrices(knowledge,lookup);
  const catalog=knowledge.find(k=>k.catalog)?.catalog ||
    [...new Map(knowledge.flatMap(productsOf).map(p=>[p.productId,p])).values()];
  const facts=factEvidence(knowledge,scan);
  const currentRefs=new Set(knowledge.filter(k=>!k.priceStale && !k.stale).map(k=>k.ref));
  let last,project,pair;
  const jointQuotes=new Set();
  const scoped=knowledge.some(item=>item.managed) || sources.some(price=>price.products.size);
  strict ||= knowledge.some(item=>item.managed);
  let heading, table, pending='', held, external=false, lineBreak=false;
  const paragraphProducts=new Set();
  const pendingRefs=new Set();

  function proof(targets,refs,context) {
    if (!targets?.length) return;
    const approved=new Set();
    for (const target of targets) {
      if (!target || target.key===null) return;
      const matched=sources.filter(price=>price.key===target.key && fitsTerms(target,price,context) &&
        (!price.count || (price.minimum ? target.count>=price.count : target.count===price.count && !target.minimum)) &&
        (!refs || refs.includes(price.ref)) && (!target.kind || !price.kind || target.kind===price.kind) &&
        (target.product ? price.products.has(target.product) : !strict && !scoped));
      if (!matched.length) return;
      for (const price of matched) approved.add(price.ref);
    }
    return approved;
  }

  function resolve(unit,supplement='') {
    const {text,plain,offsets,amounts,refs,owner,columns,denied}=unit;
    const missing=[], citations=new Set();
    const available=sources.filter(p=>p.managed && !p.conflict && (!refs || refs.includes(p.ref)));
    const prior=last;
    if (plain.trim()) last=undefined;
    if (plain.trim() && (!amounts.length || unit.external)) pair=undefined;
    for(const [i,amount] of amounts.entries()) {
      // 第三方报价标题的作用域覆盖后续的金额列名、单坊承接及算例。
      if (unit.external) { missing.push(amount); continue; }
      const prefix=plain.slice(amount.prefixStart,amount.start);
      const tail=plain.slice(amount.end);
      const rest=tail.slice(amount.annotation.length);
      const recent=last || prior;
      const product=amount.products.size===1 ? [...amount.products][0] : !amount.products.size ? owner?.product : undefined;
      let found;
      const role=factRole(prefix,tail);
      if (amount.key && !columns && !owner && !lookup(prefix).size && reportedMatch(reports,amount,prefix,tail,plain)) {
        found=new Set();
      } else if (role && amount.key && !columns && !owner && !lookup(prefix).size && !amount.units.length &&
          !foreign.test(plain) && !/优惠|折|让价|降价|减免|立减|售价|报价|定价|价格|收费|卖价|只要|只需|每[家人]收取/.test(plain.replace(/收费(?:上|算笔账)[：:]/g,''))) {
        const evidence=facts.get(role+':'+amount.key);
        // 只为学费类比补同一原文中的金额和人数。不可给售价、折扣、历史回放补引用。
        const ref=evidence && ([...evidence].find(r=>!refs || refs.includes(r)) ||
          (citeExamples && role.startsWith('学生学费') && [...evidence].find(r=>currentRefs.has(r))));
        if (ref) found=new Set([ref]);
      }
      // “两个同价产品”是对已经核实的两项原价的指代，不能替代单款的报价。
      let targets;
      const same=/^(?:这)?[两二2][个款门]$/.test(prefix.trim()) && /^\s*的?\s*(?:产品|课程)/.test(rest);
      if (same && !owner && !columns && !foreign.test(plain) && !unofficial.test(plain.replace('不是一回事',''))) {
        const named=samePriceProducts(rest,amount,available,lookup);
        targets=named?.targets;
        found=named?.refs;
      }
      // 仅复述已经按联报条件核过的数额，且必须是明确的禁止性提醒。
      if (!owner && !columns && !lookup(prefix).size && /联报.{0,25}(?:不能|不得|禁止)(?:把|按)单家(?:私自按|套用)\s*$/.test(prefix) &&
          /^\s*报?(?:[。；]|,更?不能(?:在此基础上)?再?打[一二三四五六七八九\d]+折。?)?$/.test(rest) && !foreign.test(plain)) {
        // 否定句同时提到单家与联报，本身不能作为报价档位。只允许复述先前已核准的联报数值。
        const [value]=scan(plain.slice(amount.start,amount.end));
        const source=available.find(p=>jointQuotes.has(p.product) && p.key===value?.key && parseInt(p.group)>=2 && fitsUnits(amount,p));
        if (source) found=new Set([source.ref]);
      }
      if (/^\s*单坊(?:承接|方案|课程)?(?:[，,。；\s]|$)/.test(rest) && !owner && !columns && !amount.products.size &&
          singleWorkshopContext(plain) &&
          !/预算(?:是|为|只有|仅有|大约|约|在)?[:：\s]*$/.test(prefix)) {
        const workshops=catalog.filter(p=>p.name.endsWith('坊'));
        if (workshops.length) targets=workshops.map(p=>({...amount,product:p.productId}));
      }
      if (!denied && !role && !same) {
        const derived=derivedEvidence(available,amount,prefix,product,recent);
        const members=collective(prefix,catalog);
        const inverted=/^(?:的是|是|的)(.+)/.exec(rest.trim());
        const reference=pairReference(prefix);
        if (columns) {
          const col=plain.slice(0,amount.start).split('|').length-1;
          if (owner && (!amount.products.size || amount.products.size===1 && amount.products.has(owner.product))) {
            const target=withTerms(amount,owner.terms+' '+(columns[col] || ''));
            if (target) targets=[{...target,product:owner.product}];
          }
        } else if (reference) {
          const target=pairedTarget(pair,reference,amount);
          if (target) targets=[target];
        } else if (derived) {
          if (derived.length) found=new Set(derived);
        } else if (members && !amount.products.size && !owner && !/打包|合计|共计/.test(prefix)) {
          targets=members.map(product=>({...amount,product}));
        } else if (inverted && !amount.products.size && !owner && (!prefix.trim() || /同为\s*$/.test(prefix))) {
          const name=inverted[1].split(/[，,。！？\n]/)[0].replace(/(?:区分|区别|不同)$/,'');
          const entry=subjectOf(name,lookup);
          const target=entry && withTerms(amount,entry.terms);
          if (target) targets=[{...target,product:entry.product}];
        } else if (/^它[和与]/.test(prefix) && recent && amount.products.size===1 && sharedLabel.test(tidy(prefix))) {
          targets=sharedTargets(prefix.replace(/^它/,catalog.find(p=>p.productId===recent.product)?.name || ''),amount,lookup);
        } else if (amount.products.size>1 || sharedLabel.test(tidy(prefix)) && /、|和|与|及(?!以上)|&/.test(prefix)) {
          const next=amounts[i+1];
          if (amounts.length===1 || next && pairReference(plain.slice(next.prefixStart,next.start)))
            targets=sharedTargets(prefix,amount,lookup);
        } else if (amount.products.size) {
          const [product]=amount.products;
          const after=lookup.termsAfter(prefix,product);
          // 中间出现别的话题、未知并列项或新主语时，不能用前面的产品名背书。
          const inherited=after===null && !lookup(prefix).size;
          const gap=prefix.replace(/定金|预付|总价/g,'');
          const linked=inherited ? isPriceLabel(continuation(gap,amount)) :
            !/[、,，+＆&或与和]|以及|及(?!以上)|换个|别的|另一个/.test(after) || isPriceLabel(after);
          if (linked) targets=[{...amount,product}];
        } else if (owner && (unit.repeat && amount===amounts[0] || isPriceLabel(continuation(prefix,amount)))) {
          const target=withTerms(amount,owner.terms);
          if (target) targets=[{...target,product:owner.product}];
        } else if (!scoped && !strict) targets=[amount];
      }
      found??=proof(targets,refs,plain+supplement);
      pair=found && targets?.length===2 && (amounts[i+1] || /^[。！？；;!?\s]*$/.test(rest)) ? targets : undefined;
      if (found && targets?.length===1) {
        last=targets[0];
        if (parseInt(last.group)>=2) jointQuotes.add(last.product);
        if (last.from) project=last;
      }
      if (found) for (const ref of found) citations.add(ref);
      else missing.push(amount);
    }
    return {text:maskPrices(text,missing,offsets), masked:maskPrices(text,amounts,offsets),
      refs:refs || [], priceVerification:{priceUnverified:!!missing.length || text.includes('［待核价］'),citations:[...citations]}};
  }

  function parse(text,refs) {
    const {plain,offsets}=visible(text);
    const line=plain.replace(end,'').trim();
    const amounts=prices(plain,lookup,undefined,strict);
    const unit={text,refs,plain,offsets,amounts,external};
    const markdown=/^#{1,6}\s/.test(line);
    // 已核过的起步报价可在解释工程条件后加引号复述。更换主体或话题即结束。
    const repeat=project && amounts.length===1 && amounts[0].from && amounts[0].key===project.key &&
      /^(?:如果客户主动问价,)?(?:可以)?按官方口径报[“「"]\s*$/.test(line.slice(0,amounts[0].start)) &&
      /起[^“「"]*[”」"]/.test(line.slice(amounts[0].end));
    const pricingLine=line.replace(/区分,后者是[^,]*,不是[^,，\d]+$/,'区分');
    const projectClause=line.split(/,(?:不能|不可|不得|禁止)/)[0];
    const denied=nonOfficial(pricingLine) || (strict || scoped) && /预算/.test(line) ||
      !repeat && amounts.some(a=>a.from) && lookup(projectClause).size>1;
    if (line && !repeat && (markdown || denied || amounts.length || lookup(line).size ||
        !/工程量|核实需求|技术评估|验收目标|需求评估/.test(line))) project=undefined;
    const prior=markdown ? undefined : heading;
    // 前一句可能已经提到另一款，不能只按句号后的最后一个名称决定整段归属。
    if (markdown || lineBreak && !text.trim()) paragraphProducts.clear();
    lineBreak=text.endsWith('\n');
    if (line) for (const id of lookup(line)) paragraphProducts.add(id);
    heading=undefined;
    // 首个金额之后才出现的竖线可以是行内分隔，不代表存在产品列。
    if (line.includes('|') && (table || !amounts.length || plain.indexOf('|')<amounts[0].start)) {
      const cells=line.split('|').map(tidy);
      const column=cells.findIndex(cell=>/^(?:产品|产品名|产品名称|课程|课程名|项目|名称|品名|套餐)$/.test(cell));
      if (column>=0 && !amounts.length) table={cells,column};
      else if (!cells.every(c=>!c || /^:?-+:?$/.test(c))) {
        const position=table?.column ?? cells.findIndex(Boolean);
        unit.owner=subjectOf(cells[position] || '',lookup);
      }
      unit.columns=table?.cells || [];
      unit.denied=denied || external || nonOfficial(unit.columns.join(' '));
      return unit;
    }
    table=undefined;
    if (!line) {
      // 句号和换行会分别到达。空行不产生新主体，分隔线、空标题等非空内容仍会断开承接。
      if (prior && !text.trim()) heading=prior;
      return unit;
    }
    const clean=tidy(line);
    if (denied) {
      external=!amounts.length && !/[。！？!?]/.test(plain);
      unit.denied=true;
      return unit;
    }
    if (external) {
      unit.denied=true;
      if (amounts.length || /[。！？!?]/.test(plain)) external=false;
      return unit;
    }
    if (!amounts.length) {
      const intro=clean.replace(/^(?:我|这里|优先|建议)?(?:推荐|建议选择|建议选|建议考虑|可以考虑|考虑|选择)\s*/,'');
      const subject=headingSubject(intro,lookup);
      if (subject) heading={...subject,pronounOnly:intro!==clean || /[。！？!?]/.test(plain)};
      else if (prior && !prior.pronounOnly && !prior.labelOnly && /^(?:周期|时长|课时)[:：\s]*[\d一二两三四五六七八九十年月天晚小时课节\s]+$/.test(clean)) heading=prior;
      else if (paragraphProducts.size===1 && !/[！？!?]/.test(plain)) heading=descriptionSubject(clean,lookup);
      return unit;
    }
    const first=amounts[0];
    const prefix=continuation(plain.slice(0,first.start),first);
    const tiered=tierPattern.test(prefix+first.annotation);
    if (repeat) {
      unit.owner={product:project.product,terms:''};
      unit.repeat=true;
    } else if (last && !lookup(line).size && !first.products.size && !markdown &&
        tiered && last.group && isPriceLabel(prefix)) {
      unit.owner={product:last.product,terms:''};
    }
    if (!first.products.size && acceptsLabel(prior,prefix,tiered)) {
      unit.owner=prior;
      if (!prior.pronounOnly && !prior.labelOnly && !lookup(line).size && tiered) heading={...prior,tierOnly:true};
    } else if (amounts.length===1 && first.products.size===1 && tiered &&
               /[；;\n]$/.test(plain) && subjectOf(prefix,lookup)) {
      heading={product:[...amounts[0].products][0],terms:'',tierOnly:true};
    }
    return unit;
  }

  function complete(output,requireRefs) {
    const text=stripKnowledgeMarkers(pending);
    const refs=requireRefs ? [...pendingRefs] : undefined;
    pending='';
    pendingRefs.clear();
    if (!text) return;
    const ok=accept(text);
    if (held) {
      if (!text.trim() && !held.blank) {
        held.text+=text;
        held.blank=true;
        return;
      }
      const next=tidy(visible(text).plain.replace(end,''));
      const related=ok && !nonOfficial(next) && !lookup(next).size &&
        /^(?:具体|实际|最终|费用|价格|金额|报价|以|需|将|要|还|再|单独|另行|根据|按|依据|由|视|项目|服务|方案|工程量|工作量|核定|核算|确定|评估|为准|而定|来|情况|要等|后再定|的|[,，:：\s])+$/.test(next);
      const checked=resolve(held,related ? next : '');
      // 限长时引用了下一句的工程条件也必须一起交付。
      if (related && checked.priceVerification.citations.length) checked.joinsNext=true;
      output.push(checked);
      held=undefined;
    }
    if (!ok) { heading=table=pair=last=undefined; external=false; return; }
    const unit=parse(text,refs);
    if (unit.amounts.length && (unit.amounts.some(a=>a.from) || termsOf(unit.owner?.terms || '').from) &&
        !projectTerms.test(unit.plain)) held=unit;
    else output.push(resolve(unit));
  }

  return {
    push(fragment,refs) {
      const output=[];
      for (const part of fragment.split(/(?<=[。！？!?；;\n])/)) {
        if (!part) continue;
        pending+=part;
        for (const ref of refs || []) pendingRefs.add(ref);
        const insideMarker=/[;；]$/.test(part) && /[\[【［(（]\s*[KＫ][0-9０-９]+[\s,，、;；/KＫ0-9０-９]*$/i.test(pending);
        if (!insideMarker && end.test(part) && (!pending.includes('|') && !pending.includes('｜') || part.endsWith('\n'))) {
          complete(output,refs!==undefined);
        }
      }
      return output;
    },
    finish(requireRefs=true) {
      const output=[];
      complete(output,requireRefs);
      if (held) output.push(resolve(held));
      held=heading=table=pair=last=project=undefined;
      external=lineBreak=false;
      paragraphProducts.clear();
      return output;
    },
  };
}

export function verifyPrices(text,knowledge,refs,{strict=false,partial=false,reports=[],citeExamples=false}={}) {
  const stream=createPriceStream(knowledge,{strict,reports,citeExamples});
  const chunks=[...stream.push(text,refs),...stream.finish(refs!==undefined)];
  const priceUnverified=chunks.some(part=>part.priceVerification.priceUnverified);
  const maskAll=refs && !partial && priceUnverified;
  const citations=priceUnverified && !partial ? [] : [...new Set(chunks.flatMap(part=>part.priceVerification.citations))];
  return {text:chunks.map(part=>maskAll ? part.masked : part.text).join(''),
    priceVerification:{priceUnverified,citations}};
}
