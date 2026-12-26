// 金额相同不代表语义相同。这里的材料永远不进入产品目录、价格冲突或同价产品反查。
const other=/别家|他家|竞品|同行|竞争对手|其他机构|对方报价/;
const attribution=/(?:客户|对方|您|他|她)(?:刚才|刚|之前)?(?:说|提到|表示|反馈|报的价|原话|预算|出价|报价|希望|只愿|[:：])/;
const offer=/我们|咱们|我方|本店|本公司|官方|同价|同样的?价|跟价|跟着|跟随|按别家|给他|可[以按]|也[能可]|也按|按这个|优惠|打折|折扣|折后|[零一二三四五六七八九\d]折|减免|返现|降价|让价|立减|给您报|给你报|售价|定金|成交价|报价为|照着报|就按|按此报|照搬|套用/;
// 只排除语义完整的否定分句。转折之后的跟价、双重否定或另外的优惠仍要拦截。
const refusal=/^(?:不过|但是|但|所以|因此|而)?(?:我们|咱们|我方|我)?(?:也|绝)?(?:不能|不应|不会|不可以|不可|不要|没法|不是|并非|不)(?:据此|直接|随便|私下|擅自|私自|给)?/;
const matchingPrice=/^(?:照|按|照着|按照|拿|用|把|套用|照搬)(?:这[个种]|那[个种]|别家|他家|对方|竞品|同行)(?:的)?(?:价格|报价|价钱|价位|价|数)(?:直接|来|去)?(?:跟价|报价|报|给您报|套用?|代替|当作|作为)?(?:到|成|在)?(?:我们|咱们|我方)?的?(?:价格|报价|价)?$/;
export function rejectsPricing(clause) {
  const value=clause.replace(/\s/g,'');
  if (!refusal.test(value)) return false;
  const action=value.replace(refusal,'');
  return matchingPrice.test(action) || /^(?:打折|让价|降价|跟价|优惠|折扣|[一二三四五六七八九\d]折)(?:或优惠)?$/.test(action);
}
const reportedKey=(a,tail)=>String(a.moneyKey)+(/^\s*(多|左右|上下)/.exec(tail)?.[1] || '');

export function reportedValues(context,scan) {
  const evidence=new Set();
  function collect(text,incoming) {
    if (!text || /说话人不明|身份不明|未知身份/.test(text)) return;
    for (const line of text.split(/[。！？；\n]/)) {
      if (!incoming && !other.test(line) && !attribution.test(line)) continue;
      if (!incoming && /我方|销售[:：]|员工[:：]/.test(line)) continue;
      for (const amount of scan(line)) {
        if (!amount.key) continue;
        const prefix=line.slice(amount.prefixStart,amount.start);
        const role=other.test(prefix)?'other':incoming || attribution.test(prefix)?'customer':null;
        if (context.budgetOnly) {
          if (incoming && role==='customer' && budgetPrefix(prefix) && !amount.units.length)
            evidence.add('budget'+reportedKey(amount,line.slice(amount.end)));
          continue;
        }
        if (role) evidence.add(role+reportedKey(amount,line.slice(amount.end)));
      }
    }
  }
  if (context.customer) for (const row of context.messages || []) {
    if (row.direction==='incoming') collect(row.text,true);
  }
  // 已确认截图的每一行都带服务端生成的方向前缀，不能采信消息里自写的“客户”。
  if (context.customer) for (const screenshot of context.screenshots || []) {
    for (const line of screenshot.split('\n')) if (line.startsWith('客户：')) collect(line.slice(3),true);
  }
  // 超出最近消息的客户原话由画像和检索补充。待核、转述和人工填写的内容不能当成原话。
  if (context.customer) {
    for (const fact of context.longTermFacts || []) if (fact.source==='客户' && !fact.backgroundOnly) collect(fact.value,true);
    for (const quote of context.quotes || []) if (quote.direction==='incoming' && !quote.backgroundOnly) collect(quote.text,true);
  }
  collect(context.pastedText,false);
  return [...evidence];
}

// 正文省略“客户说”时，只认整句都在讲客户预算、流水或以往花费的分句，不能带出售卖含义。
const ownFigure=/(?:预算|年流水|年营收|年收入|营业额)(?:上限|大概|大约|差不多|最多|顶多|不超过|不到|控制|只有|是|为|在|有|约|到|[：:])*$/;
const budgetPrefix=prefix=>ownFigure.exec(prefix.replace(/\s/g,''))?.[0].startsWith('预算');
const pastSpend=/(?:花(?:了|过|掉)|(?:去年|前年|之前|以前|此前|上次|上回|曾经?|早前)[^，,。；;]{0,12}(?:投|交|付)(?:了|过))$/;
const figureEnd=/^(?:多|左右|上下|以内|之内|出头)?$/;
const selling=/就能|就可|能报|报名|正好|刚好|够|适合|推荐|套餐|只要|只需|拿下|成交/;
function impliedCustomer(prefix,tail) {
  const left=prefix.split(/[，,。；;！？!?\n]/).at(-1).replace(/\s/g,'');
  const right=tail.split(/[，,。；;！？!?\n]/)[0].replace(/\s/g,'');
  if (selling.test(left+right)) return false;
  return ownFigure.test(left) && figureEnd.test(right) || pastSpend.test(left);
}

// 这里只判断对方报价的拒绝跟价语义，不能放行同句的另一笔钱或转折后的优惠。
const refusalToMatch=/^(?:我们|我方|咱们|我)?(?:不|不会|不能|不要|不应|不必)(?:跟着|跟随|照着|按|参照)(?:别家|他家|竞品|同行|对方)(?:的|报价|才)*#(?:多|左右|上下)?(?:的)?(?:价格|价位|报价)?(?:走|降价|跟价|报价|打折)$/;
export function reportedMatch(reports,amount,prefix,tail,line,draft) {
  if (!reports?.length || amount.units.length || amount.from) return false;
  const role=other.test(prefix)?'other':attribution.test(prefix) || !draft && impliedCustomer(prefix,tail)?'customer':null;
  if (!role || draft && role==='other') return false;
  const key=reportedKey(amount,tail);
  // 私评的预算依据只匹配紧邻该金额的预算陈述，不能由上半句的“您提到”放行后面的收费。
  if (!reports.includes(role+key) && !(role==='customer' && reports.includes('budget'+key) &&
      budgetPrefix(prefix) && impliedCustomer(prefix,tail))) return false;
  const marked=line.slice(0,amount.start)+'#'+line.slice(amount.end);
  return marked.split(/[，,。！？!?\n]/).every(clause=>{
    const part=clause.replace(/\s/g,'').replace(/可以(?=理解|体谅|明白)/g,'');
    return !offer.test(part) || rejectsPricing(part) || role==='other' && refusalToMatch.test(part);
  });
}

const pupils=/^(\d+|[一二两三四五六七八九十]+)(?:个|名|位)?(?:学生|孩子|娃娃?|小朋友)(?:的)?(学费)?/;
const analogy=/^(?:≈|约等于|相当于|大约是|差不多(?:是|等于)?|约为|是)/;

// 以数字两侧的指标或算式确认用途。比如 1 个学生与 2 个学生的学费不能互换。
export function factRole(prefix,tail,continued=false) {
  const left=prefix.replace(/\s/g,''),right=tail.replace(/\s/g,'');
  const metric=left.match(/(年流水|年营收|年收入|注册资本|营业额|年销售额|年产值|每人实收|人均实收)(?:曾达|曾达到|达到|约为|高达|为|约|是|达|有|[：:])*$/);
  if (metric) return metric[1];
  const description=right.replace(analogy,'');
  const example=description.match(pupils);
  if (example && (example[2] && description!==right ||
      continued && /^[，,、；;和而则]*$/.test(left.replace(analogy,'').replace(pupils,'')) &&
      /^(?:[，,、。；;！？]|$)/.test(description.slice(example[0].length)))) {
    const n=example[1].replace('两','二');
    const count='零一二三四五六七八九十'.indexOf(n);
    return '学生学费'+(count>0?count:n);
  }
  // 不完整的类比不能退回普通售价核价，即使当前谈的产品恰好有这个价。
  if (example && (description!==right || continued)) return null;
  const compare=left.match(/([二两三23])(个)?(?:专项)?坊(合计|共计|组合价|一起|共|就?要|得)?(?:是|为)?([（(:：]*)$/);
  if (compare && !compare[2] && !compare[3] && !compare[4]) return;
  if (compare) return '组合'+(compare[1].match(/[三3]/)?3:2);
}

export function factEvidence(knowledge,scan) {
  const evidence=new Map();
  for (const item of knowledge) {
    if (!item.managed || item.stale) continue;
    const text=item.text ?? item.excerpt;
    if (!text) continue;
    let tuition=false;
    for (const a of scan(text)) {
      const role=factRole(text.slice(a.prefixStart,a.start),text.slice(a.end),tuition);
      tuition=role?.startsWith('学生学费') && !!a.key;
      if (!role || !a.key) continue;
      const id=role+':'+a.key;
      if (!evidence.has(id)) evidence.set(id,new Set());
      evidence.get(id).add(item.ref);
    }
  }
  return evidence;
}

// 合计、差额必须绑定同一款、同一组有效引用。金额以分运算，不把计算结果加入报价依据。
export function derivedEvidence(rows,amount,prefix,product,last) {
  const total=/(?:合计|共计|总计|总共|一共)(?:为|是|约|[:：\s])*$/.test(prefix);
  const saving=/每(?:家|校|所)(?:比单家)?(?:立|可|能|节)?省(?:下)?\s*$/.test(prefix);
  if (!total && !saving) return;
  if (!product && saving) {
    const eligible=[...new Set(rows.filter(p=>p.group==='1家').map(p=>p.product))];
    if (eligible.length===1) product=eligible[0];
  }
  if (!product || amount.from || amount.grade || amount.units.some(u=>u!=='年')) return [];
  const offers=rows.filter(p=>p.product===product && !p.conflict && !p.from && !p.grade && !p.count && !p.kind);
  const single=offers.find(p=>p.group==='1家');
  if (saving) {
    const joint=offers.find(p=>parseInt(p.group)>=2 && single?.key-p.key===amount.moneyKey);
    return single && joint && (/联报/.test(prefix) || last?.product===product && parseInt(last.group)>=2)
      ? [single.ref,joint.ref] : [];
  }
  const count=parseInt(amount.group);
  if (!count || count<2 || /及以上/.test(amount.group)) return [];
  const explicitSingle=/按单(?:价|家)|分别报|不联报/.test(prefix);
  const joint=!explicitSingle && (/一起报|联报|团报/.test(prefix) || last?.product===product && parseInt(last.group)>=2);
  const base=joint ? offers.find(p=>p.group===amount.group || p.group.endsWith('家及以上') && parseInt(p.group)<=count) : single;
  return base && Number.isSafeInteger(base.key*count) && base.key*count===amount.key ? [base.ref] : [];
}
