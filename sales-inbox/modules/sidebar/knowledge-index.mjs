import { certifyOfficialKnowledge, isOfficialPricingSource, projectKnowledge, readableKnowledge } from './pricing-source-guard.mjs';
import { catalogPrices, hasAmountEvidence, isPriceColumn, mentionedAmounts } from './coach-prices.mjs';
import { fingerprint } from './coach-conversations.mjs';

const compact=text=>String(text ?? '').normalize('NFKC').toLowerCase().replace(/[\s·•_—-]+/g,'');
const priceWords=/价格|报价|费用|收费|学费|定价|售价|多少钱|优惠|联报|划算|同价|什么价|价目|多贵|起步/;
const numberPrefix=/^(?:产品|课程|项目)?\s*(?:第\s*)?(?:0?\d{1,2}|[一二三四五六七八九十])\s*(?:号|款)?[、_、.．:：｜|）) -]+/;
const productHeader=/^(?:产品|课程|项目|方案|品名|班型)(?:编号[与及和、/]?)?(?:名称|名|全称)?$/;
// 章节号和数量也常在标题开头，只有产品编号或明确的产品名才建立目录项。
const numberedItem=text=>/^(?:产品|项目|课程)?\s*(?:第\s*)?\d{1,2}/.test(text) &&
  numberPrefix.test(text) && !/^\d+\s*大|总表|详拆|速查|模块|梯队|全年权益/.test(text);
const skipName=/产品介绍|产品目录|产品清单|产品卖点|报价表|产品与|销售原则|目录|升单|红线|须知|注意事项|不单卖|案例|示例|对比|组合|合计|[?？。，；]|^\d+$|^[二两三四五六七八九十\d]+个(?:专项)?坊/;
const campaigns=/价格|价目|定价|报价|产品介绍|产品卖点|产品清单|产品目录|课程介绍|收费/;
const ruleTerms=/销售原则|红线|合规|禁止|不得|不允许|不承诺|不能|必须|升单|联报政策|主动问价|主动询价|没问价|报价时机/;

function nameOf(text) {
  return String(text || '').trim().replace(/^[#*【\s]+/,'').replace(numberPrefix,'')
    .replace(/^(?:产品|课程|项目)(?:名称|名)?[：:]\s*/,'').split(/[｜|（(【】\n：:]/)[0]
    .replace(/(?:官方)?(?:报价|价格|价目|产品介绍|课程介绍|售价|学费)(?:表|说明)?$/,'').trim();
}
function catalogOf(pages,scope) {
  const catalog=new Map();
  function register(raw) {
    const name=nameOf(raw);
    if (name.length<2 || name.length>36 || skipName.test(name) || /^(?:课程|活动|产品|官方|最新|标准|详细|项目|培训|内部|统一|价格|报价|全部|其他|参考|公司|套餐)$|[<>+＋/、]|(?:元|块)$/.test(name)) return;
    const short=name.replace(/^AI\s*/i,'');
    const key=compact(short);
    if (catalog.has(key)) return;
    const aliases=new Set([short]);
    if (short.length>=4 && /[营坊班课院校府]$/.test(short)) {
      if (/(学府|学院|学校)$/.test(short)) aliases.add(short.slice(-2));
      else if (!/[·•]/.test(short)) aliases.add(short.slice(-3));
      if (short.endsWith('坊') && !short.startsWith('校区')) aliases.add(short.slice(0,2)+'坊');
    }
    for (const part of short.split(/[·•]/)) if (part.length>=2) aliases.add(part);
    for (const alias of raw.match(/(?:又称|简称|别名)[：:\s]*([^，。；）)\n]+)/)?.[1]?.split(/[、/]/) || []) aliases.add(alias.trim());
    catalog.set(key,{productId:'wiki-'+fingerprint(key).slice(0,16),name,aliases:[...aliases].filter(a=>a && a!==name)});
  }
  for (const page of pages) {
    const productPage=page.key===scope.product || campaigns.test(page.path);
    if (productPage && (numberedItem(page.title) || /[营坊班课院校府]$/.test(page.title) ||
        /(?:价格|报价|学费)$/.test(page.title) && page.content.rows.some(row=>/\d\s*元/.test(row.text)))) register(page.title);
    for (const row of page.content.rows) {
      const col=row.headers?.findIndex(h=>productHeader.test(h?.trim()));
      if (col>=0 && row.cells[col] && (productPage || row.headers.some(h=>priceWords.test(h)) || /^产品/.test(row.headers[col]))) register(row.cells[col]);
      if (row.heading && !row.cells && !row.query && (productPage &&
          (numberedItem(row.text) || /^AI\s/i.test(row.text) || /[营坊班课院校府]$/.test(row.text)) ||
          /[营坊班课院校府](?:价格|报价|学费)$/.test(row.text))) register(row.text);
      const explicit=row.text.match(/^(?:产品|项目|课程)(?:名|名称)?[：:]\s*([^；。\n]+)/);
      if (explicit && !row.cells) register(explicit[1]);
      if (productPage && !row.cells && numberedItem(row.text) && /[：:｜|]/.test(row.text)) register(row.text);
    }
  }
  // 全名优先。重叠简称不成为另一款产品的报价依据。
  const names=new Set(catalog.keys());
  const products=[...catalog.values()];
  for (const p of products) p.aliases=p.aliases.filter(a=>!names.has(compact(a)) || compact(p.name.replace(/^AI\s*/i,''))===compact(a));
  return products;
}

function productMatcher(products) {
  const names=products.flatMap(p=>[p.name,p.productId,...p.aliases].map(alias=>[compact(alias),p]))
    .filter(([name])=>name.length>=2).sort(([a],[b])=>b.length-a.length);
  return text=>{
    let rest=compact(text);
    const found=new Set();
    for (const [name,p] of names) if (rest.includes(name)) {
      found.add(p);
      rest=rest.replaceAll(name,' ');
    }
    return [...found];
  };
}

// 同义词分开打分。不能把相邻两个词拼成原文里没有的词，如“老师”和“主讲”拼出“师主”。
const objections=[
  '太贵 嫌贵 有点贵 偏贵 贵了 少点 少一点 便宜点 便宜一点 能打折 打个折 价格高 价格偏高 价格异议',
  '嫌远 太远 有点远 偏远 路远 路途遥远 距离远 距离太远 路程太长 来回折腾',
  '学不会 学不懂 听不懂 跟不上 怕学不来 太难 不会用 没基础 零基础',
  '没时间 没有时间 没空 抽不出空 抽不出时间 抽不开身 太忙 走不开 忙不过来 安排不开 时间冲突',
  '再考虑 考虑考虑 考虑一下 再想想 想想再说 商量一下 回去商量 再看看 再等等',
].map(group=>group.split(' '));
const expansions=[
  '嫌远 太远 路远 距离 路程 出差 异地 交通 路费 住宿',
  '太贵 嫌贵 预算 价格异议',
  '不理 不回 没回 沉默 未回 已读 唤醒 报价后',
  '退费 退款 退改 退课 改期 换人 转让 退钱 取消报名',
  '发票 开票 票据 税号 抬头 财务开具',
  '授课 讲师 老师 主讲 师资 导师 谁讲 谁教 授课人 团队背书 真实背景 教师背景 核心团队',
  '创始人 创办人 联合创始 联合创办 创立人 创办者 核心团队 团队背书',
  '食宿 餐饮 住宿 酒店 包吃 包住 吃住 用餐 餐费 住哪 伙食',
  '排期 开课时间 开班日期 开班日历 开班 开课 课程表 课表 档期 什么时候上课 上课时间',
  '大单 对接 大客户 负责人 找谁 转交 报备 重点项目 项目转交',
  '一户一档 客户档案 建档 归档 填写规范',
  '日报 日报提交 报表填报 工作汇报',
  '案例 复盘 成功经验 成败 真实案例',
  '公司 机构介绍 团队背景 公司背景 企业概况 机构沿革 发展历程 企业简介 企业介绍 公司简介 主营业务',
  '行业 赛道 痛点 破冰 探需',
  '区别 对比 划算 差异 升单 比较',
  '包含 服务 边界 交付 权益 课件',
  '锁位 团报 联报 合报 一起报',
  '打折 折扣 优惠 降价 联报政策 核准价',
].map(group=>group.split(' '));
const ignore=new Set(['客户','我们','这个','那个','资料','什么','怎么','如何','一下','哪些','可以','需要','请问','多少','你们','产品','课程','有没','没有','内容','是谁','哪个','上面','刚才']);
export function tokens(text) {
  const result=new Set();
  // 疑问词作为分界，避免把“多少年”末尾的“少年”错当作产品名。
  const words=compact(text).replace(/多少|什么|怎么|如何|有没有|哪个|哪些|是谁|刚才|请问/g,' ');
  for (const chunk of words.match(/[\p{Script=Han}]+|[a-z0-9]+/gu) || []) {
    if (/^[a-z0-9]+$/.test(chunk)) { if(chunk.length>1)result.add(chunk); continue; }
    for(let i=0;i<chunk.length-1;i++) {
      const term=chunk.slice(i,i+2);
      if (!ignore.has(term)) result.add(term);
    }
  }
  return result;
}
// 反查只比较原问与行内数据。表头、目录和同义词扩展不代表产品特征。
function features(text) {
  const periods=new Set();
  const value=compact(text).replace(/[一二两三四五六七八九十]+(?=(?:个)?[年月天晚周])/g,raw=>{
    const digit=c=>'零一二三四五六七八九'.indexOf(c.replace('两','二'));
    if (raw.length===1 && raw!=='十') return digit(raw);
    const [tens,ones]=raw.split('十');
    return ones===undefined ? raw : (tens?digit(tens):1)*10+(ones?digit(ones):0);
  }).replace(/\d+个?(?:年(?!级)|月|周|天|晚)/g,period=>{
    periods.add(period.replace('个',''));
    return '。';
  });
  const words=tokens(value.replace(/哪一?[款个门种]|产品|课程|适合|推荐|包含|权益|想开|老师|讲师|校长|机构|客户|价格|报价|员工|团队|职员|教职工/g,'。'));
  words.delete('校区');
  words.delete('ai');
  for (const word of words) if (/^\d+$/.test(word)) words.delete(word);
  return {periods,words};
}

const scaleText=text=>String(text || '').normalize('NFKC').replace(/\s/g,'');
function staffCount(input) {
  const s=scaleText(input);
  const count=s.match(/(\d+)(?:名|位|个|人)?(?:员工|职员|教职工)|(\d+)人(?:的)?团队/) ||
    s.match(/(?:团队|员工|教职工|职员)(?:规模|人数|总数)?(?:一共|共有|有|共|为|是|约|:)?(\d+)(?!\d|[人名个位]?(?:学生|学员|孩子|家长))(?=人|名|个|位|$)/);
  return count ? Number(count[1] || count[2]) : undefined;
}

// 档位取自资料里的数值边界。先读双边区间，避免把“11-30人团队：30人以内员工”当成 0-30。
function staffBand(text) {
  const s=scaleText(text);
  if (!/团队|员工|职员|教职工/.test(s)) return;
  const range=s.match(/(\d+)人?[-–—~至到](\d+)(?:人|名|位|个|员工)(?!学生|学员)/);
  if (range) return [Number(range[1]),Number(range[2])];
  const bound=s.match(/(\d+)(?:人|名|位|个)及?(以上|以下|以内|\+)/);
  if (bound) return /以上|\+/.test(bound[2]) ? [Number(bound[1]),Infinity] : [0,Number(bound[1])];
  const open=s.match(/(超过|少于)(\d+)人/);
  if (open) return open[1]==='超过'?[Number(open[2])+1,Infinity]:[0,Number(open[2])-1];
}

function featureMatches(input,rows) {
  const query=features(input),periods=[...query.periods];
  const selecting=/哪一?[个款门种些]|推荐|适合|能报|包含|权益/.test(input);
  const threshold=selecting || periods.length ? 1 : 2;
  if (query.words.size+periods.length<threshold) return [];
  let best=0,found=[];
  for (const [block,row] of rows) {
    // 整个周期须相符，不能只凭“2晚”把不同天数的课程混在一起。
    if (!periods.every(period=>row.periods.has(period))) continue;
    let score=periods.length;
    for (const word of query.words) if (row.words.has(word)) score++;
    if (score<best || score<threshold) continue;
    if (score>best) { best=score; found=[]; }
    found.push(block);
  }
  return found;
}

function sections(text) {
  if (text.length<=1400) return [text];
  // 每片保留原锚点和整段摘要，优先在句末切开，避免尾部不可检索。
  const result=[];
  while (text.length>1400) {
    const cut=Math.max(text.lastIndexOf('。',1400),text.lastIndexOf('\n',1400));
    const size=cut>=600?cut+1:1400;
    result.push(text.slice(0,size));
    text=text.slice(cut>=600?size:size-120);
  }
  if (text) result.push(text);
  return result;
}

// 内容权限取决于入库范围和客户授权。这里只统一无客户时针对具体记录的回复。
export function asksPrivate(value) {
  const text=compact(value);
  if (!/档案|一户一档|总表|台账|日报|旧语料仓|待入库|客户(?:资料表|名单|明细|电话|手机号)/.test(text)) return false;
  if (/(?:先生|女士|老师|校长|某位|老板|他|她)的?一户一档/.test(text)) return true;
  // 混合请求先识别“查某人的实际记录”，不能因为后半句又问了怎么回复而放行。
  if (/调取|列出.{0,8}记录|(?:查询?|看看?|找出?|读取|导出).{0,16}(?:先生|女士|校长|老板|老师|某位|的档案)|(?:档案|日报|总表|台账).{0,12}(?:给我看|发给我|有没有|手机号|是否有|存在吗)/.test(text)) return true;
  if (/(?:某位|先生|女士|校长|老师|他|她|谁|哪位)(?:的)?(?:客户|人员)?(?:档案|日报|总表|台账)/.test(text)) return true;
  const subject=text.match(/([^，。！？,!?]{1,24})的(?:客户|人员|销售)?(?:档案|日报|总表|台账)/)?.[1];
  if (subject && !/(?:客户|销售|员工|人员|新人|团队|公司|日常|标准|正确|合规|统一|要求|规定|提到|上面|之前|刚才|填写|提交|归档)$/.test(subject)) return true;
  if (/^(?:请问)?(?:客户档案|一户一档)(?:当天|每天)?(?:需要|要|应当|应该|必须)?(?:归档|交|提交|上交|上传|留存)(?:哪些|什么)/.test(text)) return false;
  if (/(?:客户总表|一户一档|客户档案|人员日报)(?:和|与|跟|及|、)(?:客户总表|一户一档|客户档案|人员日报)[之间两者的具体有什么哪些啥在怎]{0,12}(?:区别|差异|不同|区分)/.test(text)) return false;
  return !/怎么|怎样|如何|何时|几点|什么时候|什么是|是什么|提交时间|上交时间|截止|提交要求|流程|步骤|制度|规范|规则|写法|模板|格式|示例|填写|书写|要写|应填|要填|要记|记录什么|包含什么|包括什么|包括哪些|操作|说明|归档要求|哪些字段|哪些信息|哪些材料|必填项|改写|精简|总结|润色|展开|改短/.test(text);
}

// 检索和按指纹回读保留同一份 quoteFacts。原始列只供直返核对，不随模型 JSON 或历史回执传递。
const priceOrigins=new WeakMap();
export const originalPriceRow=facts=>priceOrigins.get(facts);

export function buildKnowledgeIndex(pages,scope) {
  const auth={tenantKey:scope.tenantKey ?? scope.tenant};
  // 在提取别名、归属和冲突之前过滤，防止被排除的行改变其他官方段落的解析。
  const allowed=row=>isOfficialPricingSource(row,auth);
  pages=pages.filter(page=>readableKnowledge(page,auth) && page.official!==false).map(page=>({...page,
    content:{...page.content,rows:page.content.rows.filter(allowed)}}));
  const products=certifyOfficialKnowledge(catalogOf(pages.filter(p=>allowed(p) && !/案例|实战经验|复盘/.test(p.path)),scope),auth), match=productMatcher(products);
  const blocks=[],directory=[],byUrl=new Map(),postings=new Map(),rules=[],prices=new Map(),conflicts=new Map();
  const byAmount=new Map(),searchText=new Map(),priceRows=new Map(),headings=new Set(),details=new Set();
  const bands=new Map();
  function index(block) {
    blocks.push(block);
    if (!byUrl.has(block.url)) byUrl.set(block.url,[]);
    byUrl.get(block.url).push(block);
    const heading=tokens(block.title+' '+block.section);
    searchText.set(block,compact([block.title,block.section,block.excerpt].join('。')));
    for (const term of new Set([...heading,...tokens(block.excerpt)])) {
      if (!postings.has(term)) postings.set(term,[]);
      postings.get(term).push([block,heading.has(term)?2.5:1]);
    }
    if (block.rule) rules.push(block);
    for (const fact of block.quoteFacts) {
      const key=JSON.stringify([fact.product,fact.tier]);
      if (!prices.has(key)) prices.set(key,[]);
      prices.get(key).push({fact,block});
      if (!byAmount.has(fact.key)) byAmount.set(fact.key,new Set());
      byAmount.get(fact.key).add(fact.product);
    }
  }
  for (const page of pages) {
    const {key,path,content}=page;
    const pricing=key===scope.product || campaigns.test(path);
    const principle=key===scope.principles || /销售原则|合规红线|升单规则/.test(path);
    const meta={title:path,url:page.url,managed:true,stale:page.stale,version:content.revision ?? page.at};
    const outline={...meta,section:'目录',excerpt:path,quoteFacts:[],pricingProducts:[],outline:true};
    directory.push(outline);
    index(outline);
    // 老格式仍有按文档顺序保存的独立标题块。只以完整路径识别父子关系，
    // 不拆标题文字。新快照直接使用飞书标题层级。
    const legacy=[];
    function sectionProducts(row) {
      let path=row.sectionPath;
      if (!path) {
        if (row.heading) {
          while (legacy.length && !row.section?.startsWith(legacy.at(-1).section+' / ')) legacy.pop();
          legacy.push(row);
        }
        path=legacy.length && legacy.at(-1).section===row.section ? legacy.map(h=>h.text) : [row.section];
      }
      for (let i=path.length-1;i>=0;i--) {
        const found=match(nameOf(path[i]));
        if (found.length===1) return found;
      }
      return [];
    }
    for (const row of content.rows) {
      const url=page.url+(row.anchor?'#'+row.anchor:row.query?'?'+new URLSearchParams(row.query):'');
      const column=row.headers?.findIndex(h=>productHeader.test(h.trim()));
      const productCell=column>=0 ? row.cells[column] : row.firstCell;
      const first=match(nameOf(row.heading ? row.text : productCell));
      // 共享价目行常把各坊名称末尾的“坊”省略。只有产品栏明确列出时才能共享同一单价。
      const shared=/[个款门](?:专项)?坊/.test(productCell) && /[、/]/.test(productCell);
      if (shared) {
        for (const p of products) {
          const short=compact(p.name).replace(/^ai/,'');
          if (short.endsWith('坊') && short.length>=4 && compact(productCell).includes(short.slice(0,-1)) && !first.includes(p)) first.push(p);
        }
      }
      const topic=sectionProducts(row);
      const inDetail=!row.heading && topic.length===1 && column<0;
      const owners=inDetail ? topic : first.length ? first : topic.length ? topic :
        match(row.text).length ? match(row.text) : match(page.title);
      // 按原行识别价目，不能因交付边界中出现“不得”等字样就把整行当成通用制度。
      // 失效页和非官方价格表没有可核价的 quoteFacts，仍须按表头和行内容识别。
      const priceRow=column>=0 && row.headers.some(isPriceColumn);
      const official=allowed(page) && !principle && !/话术|算账|案例|实战经验|复盘|示例/.test(path) &&
        (pricing || campaigns.test(row.section+' '+row.text) || priceRow ||
          owners.length===1 && /(?:单家|联报|单年级|全阶|起步价).{0,12}\d/.test(row.text));
      for (const excerpt of sections(row.text)) {
        const block={...meta,url,section:row.section,excerpt,pricingProducts:owners,
          productRow:first.length===1 || first.length>1 && (shared || /同价|统一价|均为/.test(row.text)),shared,
          firstCell:row.firstCell,paragraphHash:fingerprint([row.text,excerpt])};
        const band=staffBand(row.sectionPath?.at(-1) || row.section) || staffBand(row.text);
        if (band) bands.set(block,band);
        block.quoteFacts=row.heading && (!pricing || first.length!==1) ? [] : catalogPrices({...block,official},products,row);
        if (block.quoteFacts.length && excerpt===row.text) {
          priceOrigins.set(block.quoteFacts,{text:row.text,column,headers:row.headers,cells:row.cells});
        }
        // 官方说明中的流水、学费类比可以按原用途核实。它们没有报价事实，不能反推售价。
        block.official=official || allowed(page) && !/案例|复盘|实战经验/.test(path) && hasAmountEvidence(block);
        if (row.heading) headings.add(block);
        if (inDetail) details.add(block);
        if (!inDetail && block.quoteFacts.length) block.pricingProducts=[...new Set(block.quoteFacts.map(f=>products.find(p=>p.productId===f.product)))];
        if (priceRow || block.quoteFacts.length || !official && pricing && owners.length && mentionedAmounts(excerpt).size) {
          const values=row.cells?.filter((_,i)=>i!==column).join('。');
          priceRows.set(block,features(values && excerpt===row.text ? values : excerpt));
        }
        block.rule=!row.heading && !priceRows.has(block) && (principle || pricing && ruleTerms.test(row.section+' '+excerpt));
        index(block);
      }
    }
  }
  for (const [key,entries] of prices) {
    if (new Set(entries.map(e=>e.fact.key)).size<2) continue;
    conflicts.set(key,entries);
    for (const {fact} of entries) fact.conflict=true;
  }
  function search(messages=[],coach={}) {
    const {question='',pastedText='',turns=[],screenshots=[],suggestionId,intent={}}=coach;
    const input=question || pastedText || screenshots.join(' ');
    if (!coach.hasCustomer && asksPrivate(input)) return {candidates:[],products:[],privateQuery:true};
    const incoming=messages.filter(m=>m.direction==='incoming').reverse().map(m=>m.text);
    const history=turns.slice().reverse().flatMap(m=>[m.question,m.products?.join(' '),m.answer]);
    const customer=[pastedText,...screenshots.slice().reverse(),...incoming].filter(Boolean);
    const scaleGuide=/规模档|规模分档|人数划分|团队规模分/.test(input);
    const size=staffCount(input) ?? (!scaleGuide && /怎么回|怎么问|建议|他|她|话术/.test(input) &&
      !/\d+\s*[名个位人]?\s*(?:学生|学员)/.test(input) ? staffCount(customer.slice(0,2).join('，')) : undefined);
    const applicable=b=>{
      const band=bands.get(b);
      return !band || (size===undefined?scaleGuide:size>=band[0] && size<=band[1]);
    };
    const prior=suggestionId?[...customer,...history]:[...history,...customer];
    const overview=/有哪些(?:资料|文档|页面|知识)|知识库(?:目录|概览|有什)|资料清单|都有什么|都有哪些资料|什么资料/.test(input);
    const all=intent.all || /(?:全部|所有|各个|每款|各款).{0,4}(?:产品|课程|套餐)|(?:全部|所有)(?:的)?(?:价格|报价)|价目表/.test(input) ||
      /哪些.{0,4}(?:产品|课程|套餐)(?=$|[？?，,。呢呀啊]|分别|各|多少|价格|报价)/.test(input);
    const amounts=mentionedAmounts(input);
    const compare=/同价|价格一样|价格相同|两个.{0,12}区别/.test(input);
    const discount=/打折|折扣|降价|优惠|[几一二三四五六七八九\d]折/.test(input);
    const direct=match(input);
    // 改短只从旧稿定位产品和询价需求。金额本身仍由本轮相应产品的现行价目重新证明。
    const original=intent.shorten ? turns.at(-1)?.drafts?.join(' ') : '';
    if (original && !direct.length) direct.push(...match(original));
    const rewritePrice=original && direct.length && mentionedAmounts(original).size>0;
    const compareCost=/比价|价格|报价|学费|费用|多少钱|贵|便宜|别家|同行|竞品|怎么收费/;
    const askedPrice=/怎么回|帮我回|回复|话术|怎么说|考虑/.test(input) &&
      [input,intent.query,...customer.slice(0,2)].some(s=>s && compareCost.test(s));
    const price=intent.price || priceWords.test(input) || /一起报|团报|比价|怎么收费/.test(input) || amounts.size>0 || discount || rewritePrice || askedPrice;
    const byFeature=all || overview || direct.length || amounts.size || compare ? [] : featureMatches(input,priceRows);
    let names=all ? products : direct.length ? direct : [...new Set(byFeature.flatMap(b=>b.pricingProducts))];
    if (!names.length && !overview) {
      const inferred=products.filter(p=>intent.products?.some(id=>id===p.productId || id===p.name));
      names=suggestionId?match(customer.find(s=>match(s).length)):inferred;
      if (!names.length && (price || suggestionId || /它|这个|那个|那款|上面|上次|再说|之前|这两/.test(input)))
        names=match(prior.find(s=>match(s).length));
    }
    if (/两个?坊|两个专项坊|两门坊|三[个门]?坊|单坊/.test(input)) names=[...new Set([...names,...products.filter(p=>p.name.endsWith('坊'))])];
    if (amounts.size && (!direct.length || compare)) {
      // “两个”不是截断条件。只用在售报价的分值反查，排除假设及非单售金额。
      const targets=new Set([...amounts].flatMap(key=>[...(byAmount.get(key) || [])]));
      if (targets.size) names=products.filter(p=>targets.has(p.productId) || direct.includes(p));
      else if (!direct.length && !all) names=[];
    } else if (compare && !direct.length) {
      const same=[...byAmount.values()].filter(group=>group.size>1);
      const pairs=same.filter(group=>group.size===2);
      const targets=/两个|两款/.test(input) && pairs.length ? pairs : same;
      if (targets.length) names=products.filter(p=>targets.some(group=>group.has(p.productId)));
    }
    const scores=new Map();
    function score(text,weight,phrase=false) {
      for (const term of tokens(text)) {
        const list=postings.get(term);
        if (!list) continue;
        const idf=Math.log(1+blocks.length/list.length);
        for(const [block,boost] of list) {
          if (phrase && !searchText.get(block).includes(text)) continue;
          scores.set(block,(scores.get(block)||0)+weight*boost*idf);
        }
      }
    }
    const subject=input.replace(/关于|都有什么|都有哪些资料|有哪些资料|有哪些文档|有哪些页面|什么资料|知识库[里中]?|概览|目录|清单|[，。？?]/g,'').trim();
    const topic=overview?subject:input;
    score(topic,3);
    const objectionText=compact([topic,intent.query,...(suggestionId || /怎么回|回复|话术/.test(topic)?customer.slice(0,2):[])].join('。'));
    for (const group of objections) if (group.some(term=>objectionText.includes(term))) {
      for (const term of group) score(term,4,true);
    }
    if (discount) score('折扣 优惠 降价 核准价',1);
    const synonyms=new Set();
    for (const group of expansions) if (group.some(word=>topic.includes(word))) {
      for (const word of group) if (!topic.includes(word)) synonyms.add(word);
    }
    for (const word of synonyms) score(word,0.8,true);
    if (!overview) {
      score(intent.query,1.4);
      if (suggestionId || !question || /客户|回复|怎么回|他|她/.test(input)) score(customer.slice(0,2).join(' '),0.9);
    }
    const ids=names.map(p=>p.productId);
    const matches=b=>b.pricingProducts.some(p=>ids.includes(p.productId));
    const order=(a,b)=>(scores.get(b)||0)-(scores.get(a)||0);
    const selected=new Set();
    const add=b=>{if (b && applicable(b)) selected.add(b);};
    const disputed=[];
    if (overview) {
      const topics=new Set([...scores.keys()].map(b=>b.title));
      directory.filter(b=>!subject || subject==='资料' || compact(b.title).includes(compact(subject)) || topics.has(b.title)).sort(order).forEach(add);
    } else {
      byFeature.forEach(add);
      const related=blocks.filter(b=>!b.outline && matches(b) && applicable(b)).sort(order);
      if (scaleGuide || size!==undefined) for (const b of bands.keys()) if (!headings.has(b)) add(b);
      for(const id of ids) {
        const rows=related.filter(b=>b.pricingProducts.some(p=>p.productId===id));
        if (amounts.size) rows.filter(b=>b.quoteFacts.some(p=>p.product===id && amounts.has(p.key))).forEach(add);
        if (price || all) rows.filter(b=>b.quoteFacts.some(p=>p.product===id)).forEach(add);
        if (!rows.some(b=>b.quoteFacts.length)) add(rows[0]);
        const descriptions=rows.filter(b=>!headings.has(b) && !b.quoteFacts.length && !/算账示例|假设/.test(b.section+b.excerpt));
        add(descriptions.find(b=>details.has(b)) || descriptions.find(b=>b.pricingProducts.length===1 && !b.rule) || descriptions[0]);
      }
      for(const group of conflicts.values()) {
        if (!(price || all) || !ids.includes(group[0].fact.product)) continue;
        group.forEach(e=>add(e.block));
        disputed.push(group);
      }
      // 同价说明需要双方原始报价，保持主问产品在前，不把对照款写成下一轮的指代对象。
      if (price && ids.length===1 && !amounts.size && related.some(b=>b.pricingProducts.length>1 && /同价|同为|分清|混淆/.test(b.excerpt))) {
        for (const b of related) for (const f of b.quoteFacts) {
          if (f.product!==ids[0] || f.conflict || byAmount.get(f.key)?.size!==2) continue;
          add([...priceRows.keys()].find(row=>row.quoteFacts.some(other=>
            other.product!==f.product && other.key===f.key && !other.conflict)));
        }
      }
      // 普通关键词（如“老师”）也可能出现在价目表的交付说明里，只有本轮涉及的产品才能带入价目。
      const ranked=[...scores.keys()].filter(b=>!b.outline && !b.rule && !selected.has(b) && applicable(b) &&
        (!priceRows.has(b) || matches(b))).sort(order);
      ranked.slice(0,12).forEach(add);
    }
    const hit=selected.size>0 || rules.some(b=>scores.has(b) && applicable(b)) ||
      price && !ids.length && !amounts.size && !/有没有|是否有|有无/.test(input) && prices.size>0;
    // 询价未指定产品时给模型正式价目以便澄清，不把它当作“某个未收录产品存在”的证据。
    // 客户报出的竞品金额不一定在价目里，不能因此把我方现行政策和单价一起丢掉。
    const needsMenu=!direct.length && (askedPrice || discount || !ids.length && !amounts.size);
    if (price && !overview && needsMenu && !/报价后|发完报价/.test(input))
      for (const b of priceRows.keys()) if (b.quoteFacts.length) add(b);
    // 固定随问答带入规则，不参与“本题有无命中”的判断。
    rules.forEach(add);
    const candidates=[...selected].map((item,i)=>projectKnowledge(item,{...item,ref:'K'+(i+1)},auth));
    const refs=new Map([...selected].map((b,i)=>[b,'K'+(i+1)]));
    const differences=disputed.map(group=>group.map(({block,fact})=>({
      ref:refs.get(block),name:products.find(p=>p.productId===fact.product).name,tier:fact.tier+(fact.per?'每家':''),
      amount:fact.key/100,project:fact.project
    })));
    return {candidates,products:ids,hit,overview,differences};
  }
  certifyOfficialKnowledge(blocks.filter(b=>b.official),auth);
  const review=urls=>[...urls].flatMap(url=>byUrl.get(url) || []).filter(b=>!b.stale);
  // 独立于检索排名，仅在同步时建立一次。受限页面在进入索引前已整棵排除。
  const evidence=blocks.filter(b=>b.official && hasAmountEvidence(b));
  return {search,products,review,evidence};
}
