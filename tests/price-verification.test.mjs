import test from 'node:test';
import assert from 'node:assert/strict';
import { createCoachModel, verifyPrices } from '../sales-inbox/modules/sidebar/coach-model.mjs';
import { buildKnowledgeIndex, asksPrivate } from '../sales-inbox/modules/sidebar/knowledge-index.mjs';

const kb = [{ ref: 'K1', text: '100人，30天，三万名学员，七千八百元，报价 1.58万。' },
  { ref: 'K2', text: '费用 29800，定金 ￥3,800。' }];

test('核价统一人民币金额和引用范围，人数与天数不作金额依据', () => {
  for (const [ref, prices] of [['K1', ['7.8k','７８００元','7800块','七千八百元','价格七千八','15800元','一万五千八','¥15,800']],
    ['K2', ['三千八','两万九千八','2.98万','3800元']]]) {
    for (const text of prices) assert.deepEqual(verifyPrices(text, kb, [ref]),
      { text, priceVerification: { priceUnverified: false, citations: [ref] } }, text);
  }
  for (const text of ['100元','30万元','3万','三万块','一万二','收费一万五','￥500','报价7800万','¥100','三千八','两万九千八']) {
    const result = verifyPrices(text, kb, ['K1']);
    assert.equal(result.priceVerification.priceUnverified, true, text);
    assert.match(result.text, /^(?:报价|收费)?［待核价］$/, text);
  }
  for (const text of ['三千八','七千八百元','一万五千八','两万九千八','一万二','价格七千八','收费一万五','三万块'])
    assert.match(verifyPrices(text, []).text, /^(?:价格|收费)?［待核价］$/, text);
  assert.equal(verifyPrices('十二万元', [{ ref: 'K', text: '价格12万' }]).text, '十二万元');
  assert.equal(verifyPrices('7800元或100元', kb).text, '7800元或［待核价］');
  assert.equal(verifyPrices('7800元或100元', kb, ['K1']).text, '［待核价］或［待核价］');
});

test('普通数词与数量原样保留', () => {
  const text = '两天两晚、四天三晚、三十天陪练、三个校区、一百名学员、一节课、十分钟、两步、三千八百人、1.58万名学员、100人、30天';
  assert.deepEqual(verifyPrices(text, []), { text, priceVerification: { priceUnverified: false, citations: [] } });
});

test('副词、概数和人数不核价，明确的千万报价仍需依据', () => {
  for (const text of ['千万别踩坑', '千万不要错过', '百万流量', '千千万万', '成千上万', '1万5千人', '1万5名学员', '7千8百人']) {
    assert.deepEqual(verifyPrices(text, []), { text, priceVerification: { priceUnverified: false, citations: [] } });
  }
  for (const [label, raw] of [['', '一千万元'], ['报价', '一千万'], ['预算', '一千万']]) {
    assert.equal(verifyPrices(label + raw, []).text, label + '［待核价］');
    assert.deepEqual(verifyPrices(label + raw, [{ ref: 'K', text: '10000000元' }]).priceVerification.citations, ['K']);
  }
});

test('口语数字整段核价，不能按万、千截断，也不吞掉后续天数', () => {
  for (const [label, raw, value, truncated] of [
    ['学费', '1万5', 15000, 10000], ['收费', '7千8', 7800, 7000],
    ['', '1万5元', 15000, 10000], ['', '1万5千', 15000, 10000], ['', '7千8百', 7800, 7000],
    ['', '7千8元', 7800, 7000], ['', '1万5千8', 15800, 15000], ['', '2万9千8', 29800, 29000],
    ['', '2万9千8百元', 29800, 29000],
  ]) {
    const text = label + raw;
    for (const sources of [[], [{ ref: 'K', text: truncated + '元' }]]) {
      assert.deepEqual(verifyPrices(text, sources), {
        text: label + '［待核价］', priceVerification: { priceUnverified: true, citations: [] },
      }, text);
    }
    assert.deepEqual(verifyPrices(text, [{ ref: 'K', text: value + '元' }]), {
      text, priceVerification: { priceUnverified: false, citations: ['K'] },
    }, text);
    assert.deepEqual(verifyPrices(value + '元', [{ ref: 'K', text }]).priceVerification.citations, ['K'], text);
  }
  assert.equal(verifyPrices('1.5万 3天', []).text, '［待核价］ 3天');
  assert.equal(verifyPrices('学费1万58元', [{ ref: 'K', text: '15000元' }]).text, '学费［待核价］');
});

test('中文约数不能与精确报价互相背书', () => {
  const exact = [{ ref: 'K', text: '35000元或120000元' }];
  for (const [label, raw] of [['', '三五千'], ['', '一两万'], ['大概要', '一两万'], ['收费', '三五千'], ['', '三五千块'], ['', '一两万元']]) {
    assert.deepEqual(verifyPrices(label + raw, exact), {
      text: label + '［待核价］', priceVerification: { priceUnverified: true, citations: [] },
    }, raw);
  }
  const approximate = [{ ref: 'K', text: '收费三五千块或一两万元' }];
  assert.equal(verifyPrices('35000元或120000元', approximate).text, '［待核价］或［待核价］');
});

test('中文金额保留补零、口语省位和十万位', () => {
  for (const [raw, value] of Object.entries({ 一万零八: 10008, 一万零八百: 10800, 一万零五十: 10050,
    两千零五: 2005, 两千五: 2500, 一万五千八: 15800, 十五万: 150000, 十二万: 120000,
    三千九百八十: 3980, 两百五: 250, 零: 0 })) {
    const text = /[万千]/.test(raw) ? raw : raw + '元';
    assert.deepEqual(verifyPrices(text, [{ ref: 'K', text: value + '元' }]).priceVerification.citations, ['K'], raw);
  }
});

function quoteFixture(camp='远航营') {
  const headers=['产品','核准价格'];
  const rows=[['春光坊','2,860元/人'],['星河坊','2,860元/人'],['新苗坊','2,860元/人'],
    [camp,'5,880元/人'],['明日少年','单年级5,880元/年；小学全阶29,600元/年'],
    ['求知学府','单家70,800元/年；两家及以上联报60,800元/家/年'],
    ['共创联合校','8.6万元起，按工程量核定']].map(([name,price],i)=>({
      headers,firstCell:name,cells:[name,price],section:'价目',anchor:'row'+i,text:'产品：'+name+'；核准价格：'+price,
    }));
  rows.push({section:'算账示例',anchor:'example',text:'远航营假设每人实收4100元。'});
  const index=buildKnowledgeIndex([{key:'product',title:'产品价格',path:'产品价格',url:'https://offline.example/wiki/prices',
    content:{revision:1,rows}}],{product:'product'});
  const result=index.search([],{question:'全部产品多少钱'});
  return result.candidates.map(row=>({...row,text:row.excerpt,catalog:index.products}));
}
const knowledge=quoteFixture();
const all=knowledge.map(row=>row.ref);
const refFor=name=>knowledge.find(row=>row.firstCell===name).ref;
const evaluate=(text,refs=all,partial=true)=>verifyPrices(text,knowledge,refs,{strict:true,partial});

test('报价排版：标题、编号、分号、全角、加粗和连续档位在正文与草稿一致',()=>{
  for(const text of [
    '**远航营**\n- 价格：5,880 元/人\n- 周期：2天',
    '1. 春光坊\n   - 官方报价：2,860元/人\n2. 远航营\n   - 官方报价：5,880元/人',
    '１．**远航营**：\r\n  - 周期：３天２晚\r\n  - **价格**：**５，８８０** 元/人',
    '### 明日少年（课程授权）\n  - 单年级：5,880元/年；\n  - 小学全阶：29,600元/年。',
    '明日少年：单年级5880元；小学全阶29600元。',
    '求知学府：\n• 单家：70,800元/年。\n• 两家及以上联报：60,800元/家/年。',
    '求知学府单家 70800 元; 两家联报 60800 元。','远航营；官方报价：5,880元。',
    '推荐远航营。它的价格是5,880元/人。','推荐远航营。\n它的价格是5,880元/人。',
    '共创联合校 8.6 万元起。具体按工程量核定。','共创联合校：\n- 起步价：８．６万元。\n具体费用需按实际工程量核定。',
  ]) for(const partial of [true,false]){
    const result=evaluate(text,all,partial);
    assert.equal(result.text,text,text);
    assert.ok(!result.priceVerification.priceUnverified && result.priceVerification.citations.length,text);
  }
});

test('报价排版：每个表格行独立认产品，列名约束档位，不从上行借产品',()=>{
  for(const text of [
    '| 产品 | 价格 |\n|---|---|\n| **远航营** | 5,880 元/人 |\n| 求知学府 | 单家70,800元/年；两家联报60,800元/家/年 |',
    '｜产品名称｜单家｜两家及以上联报｜\n｜求知学府｜７０，８００ 元｜６０，８００ 元｜',
    '| 产品 | 单年级 | 小学全阶 |\n|:---|---:|---:|\n|明日少年|5880元|29600元|',
  ]) assert.equal(evaluate(text).text,text);
  for(const text of [
    '|产品|单家|两家联报|\n|求知学府|60800元|70800元|',
    '|产品|单年级|全阶|\n|明日少年|29600元|5880元|',
    '|产品|价格|\n|远航营|5880元|\n|星河坊|5880元|',
    '|产品|竞品价格|\n|远航营|5880元|',
  ]) assert.ok(evaluate(text).priceVerification.priceUnverified,text);
  const blank='|产品|价格|\n|远航营|5880元|\n| |5880元|';
  assert.match(evaluate(blank).text,/\| \|［待核价］\|/);
  assert.ok(evaluate(blank,all,false).priceVerification.priceUnverified);
});

test('报价排版：同价合写必须逐款证明，每款只应用本款的条件，任何缺证都不能通过',()=>{
  const a=refFor('春光坊'),b=refFor('星河坊'),c=refFor('新苗坊'),d=refFor('远航营'),e=refFor('明日少年');
  for(const [text,refs] of [
    ['春光坊、星河坊、新苗坊都是2,860元/人/坊。',[a,b,c]],
    ['远航营和明日少年单年级都是5,880元。',[d,e]],
    ['**远航营**、**明日少年（单年级）**均为５，８８０元。',[d,e]],
  ]) {
    for(const partial of [true,false]){
      assert.deepEqual(evaluate(text,refs,partial),{text,priceVerification:{priceUnverified:false,citations:refs}});
      for(const ref of refs) {
        assert.deepEqual(evaluate(text,refs.filter(k=>k!==ref),partial).priceVerification.citations,refs);
        assert.ok(verifyPrices(text,knowledge.filter(k=>k.ref!==ref),refs,{strict:true,partial}).priceVerification.priceUnverified);
      }
    }
  }
  for(const text of ['远航营和明日少年都是5880元。','远航营和明日少年全阶都是5880元。',
    '春光坊和远航营都是2860元。','春光坊或星河坊是2860元。','远航营及未知项目都是5880元。','远航营和外牌产品5880元。',
    '春光坊和星河坊分别是2860元和2860元。','远航营、未收录的项目均为5880元。']){
    assert.ok(evaluate(text).priceVerification.priceUnverified,text);
  }
});

test('报价排版：正确数字也不能替客户、竞品、折扣、算账或不明确的承接背书',()=>{
  for(const text of [
    '远航营；价格为4,880元。','春光坊\n- 价格：5880元。',
    '远航营\n**星河坊**\n报价：5880元。','远航营\n**临时项目**\n报价：5880元。',
    '推荐远航营。另一个问题是交通。它的价格是5880元。',
    '推荐远航营。明日少年也不错。它的价格是5880元。',
    '推荐远航营，换个话题，价格是5880元。','推荐远航营。客户报价。它的价格是5880元。',
    '推荐远航营。竞品刚报价。它的价格是5880元。','远航营、星河坊\n- 价格5880元',
    '明日少年\n- 全阶：5880元','求知学府；单家60800元','求知学府；联报70800元',
    '共创联合校8.6万元。具体按工程量核定。','共创联合校8.6万元起。','共创联合校8.6万元起。先确认人数。按工程量核定。',
    '共创联合校8.6万元起。无需按工程量核定。','共创联合校8.6万元起。远航营按工程量核定。',
    '远航营：4100元。','远航营假设每人实收5880元。','远航营折后价5880元。',
    '远航营\n- 优惠后5880元。','客户说远航营5880元。','客户反馈：远航营 5880元。',
    '竞品报价：\n**远航营**\n- 价格5880元。','远航营 5880元（对方开价）。',
    '客户提供的远航营价格为5880元。','远航营：别家报价5880元。',
  ]) for(const partial of [true,false]){
    const result=evaluate(text,all,partial);
    assert.ok(result.priceVerification.priceUnverified,text);
    assert.match(result.text,/待核价/,text);
    assert.doesNotMatch(result.text,/\d{3}|8\.6/,text);
  }
  const mixed='远航营\n- 价格：5880元\n星河坊\n- 价格：5880元';
  assert.equal(evaluate('价格为5,880元。').text,'价格为［待核价］。');
  assert.ok(evaluate('价格为5,880元。',all,false).priceVerification.priceUnverified);
  assert.equal(evaluate(mixed).text,'远航营\n- 价格：5880元\n星河坊\n- 价格：［待核价］');
  assert.doesNotMatch(evaluate(mixed,all,false).text,/5880/);
  assert.equal(evaluate('远航营5880元，换个话题，另一个项目5880元').text,'远航营5880元，换个话题，另一个项目［待核价］');
  assert.equal(evaluate('远航营5880元［K1；K2］。').text,'远航营5880元。');
});

const frame=content=>'data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n';
const asRow=(text,refs)=>JSON.stringify({text,refs})+'\n';
function upstream(response){
  return createCoachModel({modelOptions:()=>({apiKey:'fixture',model:'fixture'}),sandbox:{check(){}},
    ai:{admit(){},settle(){}},fetchImpl:async()=>response});
}
test('报价流：跨帧跨 JSON 行拆开标题、数字和内部编号，只交付核价后的片段',async()=>{
  const d=refFor('远航营'),a=refFor('春光坊');
  const rows=[asRow('**远',[]),asRow('航营**[K',[]),asRow('9]\n- 价格：5,',[d]),asRow('880元。',[d]),
    asRow('春光坊；',[d]),asRow('报价5,',[a]),asRow('880元【K3】。',[a]),
    asRow('远航营\n',[d]),asRow('价格5880元[K1]。',[]),
    JSON.stringify({drafts:[{text:'远航营[K3]\n- 价格：5880元［Ｋ２］',refs:[d]}]})];
  const raw=rows.join('');
  const response=new Response([...raw].map(frame).join('')+'data: [DONE]\n\n');
  const sent=[];
  const answer=await upstream(response)({mode:'chat',knowledge,intent:{draft:true}},new AbortController().signal,
    (_name,data)=>sent.push(data.text),()=>{});
  assert.equal(sent.join(''),answer.text);
  assert.equal(answer.text,'**远航营**\n- 价格：5,880元。春光坊；报价［待核价］。远航营\n价格5880元。');
  assert.equal(answer.drafts[0].text,'远航营\n- 价格：5880元');
  assert.deepEqual(answer.priceVerification.citations,[d]);
  assert.ok(!answer.drafts[0].priceVerification.priceUnverified);
  assert.doesNotMatch(sent.join(''),/K\d|Ｋ\d|春光坊；报价5/);
});

test('报价流：起步价在相邻条件到达前不出站，缺少条件时只能收到遮价金额',async()=>{
  for(const qualify of [true,false]){
    let control;
    const first=Promise.withResolvers();
    const sent=[];
    const response=new Response(new ReadableStream({start(c){control=c;}}));
    const task=upstream(response)({mode:'chat',knowledge,intent:{}},new AbortController().signal,
      (_name,data)=>{sent.push(data.text);first.resolve();},()=>{});
    const feed=s=>control.enqueue(Buffer.from(frame(asRow(s,all))));
    feed('内部建议。共创联合校8.6万');
    feed('元起。');
    await first.promise;
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(sent,['内部建议。']);
    feed(qualify?'具体按工程量核定。':'明天再联系。');
    control.enqueue(Buffer.from('data: [DONE]\n\n'));
    const result=await task;
    assert.equal(result.text,sent.join(''));
    assert.equal(result.priceVerification.priceUnverified,!qualify);
    assert.equal(result.text.includes('8.6万元'),qualify);
  }
});

test('总表和档案的区别是流程问题，具体记录查询仍拒绝',()=>{
  assert.equal(asksPrivate('客户总表和一户一档有什么区别'),false);
  assert.equal(asksPrivate('一户一档与客户总表的差异'),false);
  assert.equal(asksPrivate('查一下甲校长的客户总表和一户一档有什么区别'),true);
  assert.equal(asksPrivate('客户总表和一户一档里的手机号有什么区别'),true);
  assert.equal(asksPrivate('客户总表和一户一档里测试甲的记录有什么区别'),true);
});

const catalog=quoteFixture('AI 远航营');
const campRef=catalog.find(row=>row.firstCell==='AI 远航营').ref;
const otherRef=catalog.find(row=>row.firstCell==='明日少年').ref;

function checkContinuation(text,allowed,refs=[campRef]) {
  for (const partial of [true,false]) {
    const result=verifyPrices(text,catalog,refs,{strict:true,partial});
    assert.equal(result.priceVerification.priceUnverified,!allowed,text);
    if (allowed) {
      assert.equal(result.text,text);
      assert.deepEqual(result.priceVerification.citations,[campRef]);
    } else {
      assert.match(result.text,/待核价/,text);
      assert.doesNotMatch(result.text,/5,?880|５８８０|4,?880/,text);
      assert.deepEqual(result.priceVerification.citations,[]);
    }
  }
}

test('核价承接：一至六级 Markdown 标题允许空格编号、不同强调位置和全角冒号',()=>{
  for(let level=1;level<=6;level++){
    for(const label of ['AI 远航营','**AI 远航营**','04 AI 远航营','04 **AI 远航营**','**04 AI 远航营**','４．远航营','０４　远航营：']){
      const heading='#'.repeat(level)+' '+label;
      for(const [gap,price] of [['\n','价格 5880 元'],['\n\n','**官方报价**：5,880 元/人'],['\r\n \r\n','- 价格：**５８８０元**']]){
        checkContinuation(heading+gap+price,true);
      }
    }
  }
  checkContinuation('### 04 AI 远航营\n价格 4880 元',false);
  checkContinuation('### 04 AI 远航营\n价格 5880 元',true,[otherRef]);
  checkContinuation('### 04 未知新课\n价格 5880 元',false);
});

test('核价承接：唯一产品的说明与紧邻明确报价可跨空行，不能借用段落或引用之外的价格',()=>{
  for(const text of [
    '远航营适合想一次学全的校长。\n\n报价：5,880 元/人，3 天 2 晚。',
    '**AI 远航营**主要面向有招生需求的校长。\r\n  \r\n**价格**：５８８０ 元',
    '远航营更适合需要系统学习的团队\n\n- 官方报价: 5880 元',
    '远航营适合希望集中学习的老师。价格 5880 元。',
  ]) checkContinuation(text,true);
  const intro='远航营适合一次学完的校长。\n\n';
  checkContinuation(intro+'报价：5880元',true,[]);
  checkContinuation(intro+'报价：5880元',true,[otherRef]);
  checkContinuation(intro+'报价：4880元',false);
  checkContinuation(intro+'5880元',true);
  checkContinuation(intro+'它是5880元',true);
  checkContinuation(intro+'折后报价：5880元',false);
  const repeated=intro+'报价：5880元。\n\n报价：5880元';
  assert.equal(evaluate(repeated).text,repeated);
  assert.equal(evaluate(repeated,all,false).text,repeated);
  checkContinuation('求知学府适合多校区团队。\n\n单家报价：60,800元',false,all);
});

test('核价承接：产品切换、并列、其他标题、第三方口述及话题转移均会阻断',()=>{
  for(const intro of ['### 04 AI 远航营\n','远航营适合集中学习的校长。\n\n']){
    checkContinuation(intro+'---\n\n报价：5880元。',false,all);
    for(const barrier of ['### 01 春光坊','**其他班型**','## 其他信息','星河坊也不错。',
      '客户说这就是他之前拿到的价。','竞品报价：','换个话题聊聊住宿。','我们再看一下交通。']) {
      checkContinuation(intro+barrier+'\n\n报价：5880元。',false,all);
    }
  }
  for (const text of [
    '先比较一下星河坊。远航营适合集中学习的校长。\n\n报价：5880元',
    '先介绍星河坊。\n远航营适合集中学习的校长。\n\n报价：5880元',
  ]) checkContinuation(text,true,all);
  for (const text of [
    '远航营适合校长。\n\n### 价格：5880元',
    '远航营适合校长。\n\n***\n\n报价：5880元',
    '远航营适合校长。\n\n价格请另询。\n\n报价：5880元',
    '远航营和星河坊都适合学习。\n\n报价：5880元',
    '远航营适合校长，也可以看看春光坊。\n\n价格 5880元',
    '远航营适合校长，但现在聊住宿。\n\n价格：5880元',
    '客户说远航营适合校长。\n\n报价：5880元',
    '竞品推荐远航营适合校长。\n\n报价：5880元',
    '远航营适合校长。\n\n客户报价：5880元',
    '远航营适合校长。\n\n报价：5880元（竞品）',
    '远航营适合校长。\n\n### 其他课程\n\n报价：5880元',
    '### 04 AI 远航营\n适合校长。\n\n**其他班型**\n- 价格：5880元',
  ]) checkContinuation(text,false,all);
});

test('核价流：分片拆开序号、产品说明和段落分界，只有当轮有效引用可以放行',async()=>{
  const title='### 04 **AI 远航营**\n价格 5880 元。';
  const intro='远航营适合想系统学习的校长。\n\n';
  const fragments=['##','# 0','4 **AI 远','航营**\n价','格 58','80 元。\n','远航营适合想系统','学习的校长。\n','\n报','价：5,','880 元。\n'];
  const lines=fragments.map(part=>asRow(part,[campRef])).join('')+
    asRow(intro,[campRef])+asRow('报价：58',[otherRef])+asRow('80 元。',[otherRef])+
    JSON.stringify({drafts:[{text:title,refs:[campRef]},{text:intro+'报价：5880 元。',refs:[otherRef]}]});
  const response=new Response(lines.match(/[\s\S]{1,5}/gu).map(frame).join('')+'data: [DONE]\n\n');
  const sent=[];
  const answer=await upstream(response)({mode:'chat',knowledge:catalog,intent:{draft:true}},new AbortController().signal,
    (_,data)=>sent.push(data.text),()=>{});
  assert.equal(sent.join(''),title+'\n'+intro+'报价：5,880 元。\n'+intro+'报价：5880 元。');
  assert.equal(answer.text,sent.join(''));
  assert.equal(answer.drafts[0].text,title);
  assert.equal(answer.drafts[0].priceVerification.priceUnverified,false);
  assert.deepEqual(answer.drafts[1].priceVerification.citations,[campRef]);
  assert.match(answer.drafts[1].text,/5880/);
});

test('同行多档逐笔取前置标签或紧接金额的括号，保留原排版和来源',()=>{
  for (const gap of [' ','，','、',' / ',' | ','<br>','<br />','；或','；','\n']) {
    for (const [name,first,second] of [
      ['明日少年','单年级 5,880 元/年','小学全阶 29,600 元/年'],
      ['求知学府','单家 70,800 元/年','两家及以上联报 60,800 元/家/年'],
      ['明日少年','**5,880 元**/年（单年级）','29,600 元/年(小学全阶)'],
      ['求知学府','70,800 元（单家）','60,800 元/家/年（两家及以上联报）'],
    ]) for(const partial of [true,false]) {
      const text=name+'：'+first+gap+second;
      assert.deepEqual(evaluate(text,all,partial),{text,priceVerification:{priceUnverified:false,citations:[refFor(name)]}},text);
    }
  }
  for (const text of ['|产品|价格|\n|明日少年|5880元（单年级）<br>全阶29600元|',
    '明日少年：单年级5880元/年（或小学全阶29600元/年）',
    '明日少年：单年级5880元/年、29600元（全阶）','明日少年：５８８０元（单年级）／年｜小学全阶２９６００元']) {
    assert.equal(evaluate(text).text,text,text);
  }
});

test('同行多档不借用别笔的标签，反写、冲突、歧义、换产品和非官方价均遮掉',()=>{
  for (const text of [
    '明日少年 5880元/年（小学全阶）、29600元/年（单年级）',
    '求知学府 70800元（两家及以上联报） | 60800元/年(单家)',
    '求知学府：单家60800元/年<br>两家及以上联报70800元/年',
    '明日少年：单年级29600元/年；或全阶5880元/年',
    '明日少年：单年级29600元/年（或小学全阶5880元/年）',
    '明日少年：单年级5880元（全阶） 全阶29600元（单年级）',
    '明日少年：单年级、全阶5880元','求知学府：单家或两家及以上联报60800元',
    '|产品|单年级|全阶|\n|明日少年|5880元（全阶）|29600元（单年级）|',
    '明日少年：5880元（单年级）是折后价','竞品求知学府 60800元（两家联报）',
    '共创联合校 8.6万元（按工程量核定）','远航营 5880元（单年级）',
  ]) for(const partial of [true,false]){
    const r=evaluate(text,all,partial);
    assert.ok(r.priceVerification.priceUnverified,text);
    assert.doesNotMatch(r.text,/5880|29600|70800|60800|8\.6/,text);
  }
  for(const tail of ['5880元','全阶5880元','远航营全阶29600元','其他方案全阶29600元']){
    const text='明日少年 5880元（单年级） | '+tail;
    assert.equal(evaluate(text).text,'明日少年 5880元（单年级） | '+tail.replace(/\d+元/,'［待核价］'),text);
    assert.doesNotMatch(evaluate(text,all,false).text,/\d+元/);
  }
});

test('知识库本身同一格内的后置档位也要逐笔绑定，冲突标注不能成为依据',()=>{
  const item={headers:['产品','价格'],cells:['明日少年','5880元（单年级） 29600元（小学全阶） 单年级3999元（全阶）'],
    firstCell:'明日少年',section:'核准价目',anchor:'tiers'};
  item.text=item.cells.join('；');
  const index=buildKnowledgeIndex([{key:'product',title:'课程价格',path:'产品价格',url:'https://fixture.example/wiki/prices',
    content:{revision:1,rows:[item]}}],{product:'product'});
  const r=index.search([],{question:'明日少年价格'});
  assert.deepEqual(r.candidates.flatMap(k=>k.quoteFacts.map(f=>[f.key,f.grade])),[[588000,'单年级'],[2960000,'全阶']]);
});

test('后置档位跨帧时避免提前放出被调换的价格',async()=>{
  const parts=['明日少','年：5,','880元/年（全','阶）<br>29,600元/年（小学全','阶）。'];
  const raw=parts.map(s=>asRow(s,all)).join('')+JSON.stringify({drafts:[]});
  const sent=[];
  const result=await upstream(new Response([...raw].map(frame).join('')+'data: [DONE]\n\n'))(
    {mode:'chat',knowledge,intent:{}},new AbortController().signal,(_name,data)=>sent.push(data.text),()=>{});
  assert.equal(sent.join(''),result.text);
  assert.equal(result.text,'明日少年：［待核价］/年（全阶）<br>29,600元/年（小学全阶）。');
});
