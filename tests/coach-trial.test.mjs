import test from 'node:test';
import assert from 'node:assert/strict';
import {buildKnowledgeIndex,asksPrivate} from '../sales-inbox/modules/sidebar/knowledge-index.mjs';
import {createCoachModel,verifyPrices} from '../sales-inbox/modules/sidebar/coach-model.mjs';
import {createPriceStream} from '../sales-inbox/modules/sidebar/coach-prices.mjs';
import {chatInstructions} from '../sales-inbox/modules/sidebar/coach-chat-intent.mjs';

const products=['AI 招生获客坊','AI 校区经营坊','AI 少儿项目坊','AI 校区增长营','天工少年','鑫世界学府','AI 入企·联合校'];
const headers=['产品编号与名称','官方报价与周期','定位与核心解决痛点'];
const fees=[...Array(3).fill('2,980 元 / 人 / 坊\n线下 2 天 2 晚\n含 30 天线上陪练'),
  '5,980 元 / 人\n线下 3 天 2 晚\n含 30 天线上陪练',
  '小学单年级：5,980 元/年（更新 1 次）\n小学全阶：29,800 元/年（1～6 年级各更新 2 次）',
  '单家：79,800 元/家/年\n两家及以上同期联报：69,800 元/家/年（每家省 1 万）',
  '9.8 万元起\n服务期 12 个月\n（按需求与工程量报价）'];
const heading=text=>({heading:true,section:text,text});
function catalog(names=products,extra=[]){
  const table=names.map((p,i)=>{
    const cells=['0'+(i+1)+' '+p+'\n（'+(i<3?'三坊之一·前端':'说明')+'）',fees[i]||'300元/人','练习'];
    return {cells,headers,firstCell:cells[0],section:'一、七款产品一页速查总表',text:cells.map((c,j)=>headers[j]+'：'+c).join('；')};
  });
  const page=(key,title,rows)=>({key,title,path:title,url:'https://offline.example/wiki/'+key,
    content:{revision:1,rows:rows.map((r,i)=>({section:'',...r,anchor:'p'+i}))}});
  return buildKnowledgeIndex([
    page('p','产品卖点与产品介绍',[
      {text:'七款产品四大梯队：三坊一营（01 招生获客坊 2,980 / 02 校区经营坊 2,980 / 03 少儿项目坊 2,980 / 04 校区增长营 5,980）'},
      {text:'分清「两个 5,980 元」：一个是「04 AI 校区增长营」1 人的线下培训费，一个是「05 天工少年」小学单年级 1 年的课程授权费。'},
      heading('一、七款产品一页速查总表'),...table,heading('二、三坊一营详拆（01～04 线下实操课）'),
      ...names.slice(0,4).map((p,i)=>heading('产品 0'+(i+1)+'｜'+p+'（'+fees[i].split('\n')[0]+'）')),
      heading('6 大核心模块与 3 天 2 晚节奏：'),{section:'产品 04｜AI 校区增长营',text:'算账示例：假设每人实收 3,000 元。'},
      heading('三、中高端梯队详拆（05 天工少年 / 06 鑫世界学府 / 07 AI 入企·联合校）'),heading('6 大全年权益：'),
      {section:'产品 06｜鑫世界学府',text:'官方报价：单家企业报名 79,800 元 / 家 / 年；两家及以上企业同期联报 69,800 元 / 家 / 年（官方联报政策，每家立省 1 万元）。'},
      {section:'统一升单规则与合规红线',text:'七款产品官方报价统一；三坊各 2,980 元/人；增长营 5,980 元/人。'},
      {section:'升单规则',text:'任意两个坊（5,960 元，跑两趟）或三个坊（8,940 元，跑三趟）。'},
      ...extra,
    ]),
    page('rule','销售原则',[{text:'嫌太远：2,980 约等于 1 个学生学费、5,980 约等于 2 个学生学费，算上差旅。'}]),
    page('about','新人上岗指南',[{text:'测试讲师深耕教培 13 年，年流水曾达 4,000 万元。'},{text:'一户一档当天归档操作规矩'}])
  ],{product:'p',principles:'rule'});
}
const ix=catalog();
const knowledge=ix.review(['p','rule','about'].flatMap(key=>Array.from({length:30},(_,i)=>'https://offline.example/wiki/'+key+'#p'+i)))
  .map((b,i)=>({...b,ref:'K'+i,text:b.excerpt,catalog:ix.products}));
const all=knowledge.map(k=>k.ref);
const verify=(s,refs=all,partial=true)=>verifyPrices(s,knowledge,refs,{strict:true,partial});
test('试问目录只收录产品，章节、数量和不完整简称不入目录，增删无需改代码',()=>{
  assert.deepEqual(ix.products.map(p=>p.name),products);
  assert.ok(!ix.products.some(p=>p.aliases.includes('界学府')));
  assert.deepEqual(catalog([...products,'晨星班']).products.map(p=>p.name),[...products,'晨星班']);
  assert.equal(ix.search([],{question:'全部产品多少钱'}).differences.length,0);
});
test('试问速查行、独立标题和集体单价分别可核，节省额不成为官方单价',()=>{
  const rows=knowledge.filter(k=>k.firstCell);
  assert.deepEqual(rows.map(k=>k.quoteFacts.map(f=>f.key)),[[298000],[298000],[298000],[598000],[598000,2980000],[7980000,6980000],[9800000]]);
  assert.deepEqual(knowledge.filter(k=>k.heading || k.text.startsWith('产品 0')).map(k=>k.quoteFacts[0]?.key),[298000,298000,298000,598000]);
  const rule=knowledge.find(k=>k.text.includes('三坊各'));
  assert.equal(rule.quoteFacts.filter(f=>f.key===298000).length,3);
  assert.ok(!knowledge.some(k=>k.quoteFacts.some(f=>[1000000,596000,894000,300000,4000000000].includes(f.key))));
  assert.equal(verify('三坊各2980元/人。',[rule.ref]).priceVerification.priceUnverified,false);
});
const cases=[
  ['连写和单位',['AI 招生获客坊 2,980 元/人/坊，AI 少儿项目坊 2,980 元/人/坊，想打通的话，AI 校区增长营 5,980 元/人。',
    '三坊各 2,980 元/人/坊。','招生获客坊、校区经营坊、少儿项目坊各2980元/人/坊。',
    '鑫世界学府：单家 79,800 元/家/年；两家及以上同期联报 69,800 元/家/年。']],
  ['同价和倒装',['5,980 元/人的是增长营。','两个 5,980 元的产品不是一回事。','注意和同为 5,980 元的天工少年单年级区分。','增长营5,980元/人；它和天工少年单年级授权费同为5,980元。']],
  ['联报和合计',['鑫世界学府两家及以上同期联报：69,800 元/家/年，官方联报政策每家省 1 万元；单家报名是 79,800 元/家/年。两家一起报按每家 69,800 元计，两家合计 139,600 元/年。',
    '鑫世界学府单家79,800元/家/年，两家按单价合计159,600元。','鑫世界学府单家79,800元，两家及以上同期联报69,800元，每家立省10,000元。']],
  ['起步价',['AI 入企官方报价“9.8 万元起…”，按需求与工程量报价。','入企9.8万元起（12 个月），按校区数、是否接原系统、定制工程量核定报价。',
    '入企9.8万元起，按工程量核定。可以按官方口径报“9.8万元起、12个月”；最终费用按工程量评估。']],
  ['非售价原文',['测试讲师年流水曾达 4,000 万元。','拿学费算笔账：2,980 约等于 1 个学生学费，5,980 差不多是 2 个学生学费。',
    '算账示例：假设每人实收3000元。','两个坊合计5,960元，三个坊合计8,940元。']],
];
for(const [label,examples] of cases)test('试问核价 '+label,()=>{
  for(const s of examples)for(const partial of [true,false]) assert.equal(verify(s,all,partial).text,s,s);
});
test('试问反例不允许跨单位、跨档、少起字、擅自优惠、挪用测算或流水',()=>{
  for(const s of ['增长营5980元/年','增长营5980元/家','天工少年单年级5980元/人','鑫世界学府单家79800元/人/年','三坊各5980元','三坊合计2980元',
    '天工少年全阶5980元/年','学府单家69800元','学府打折后69800元/家/年','学府两家同期联报每家79800元',
    '学府两家同期联报合计159600元','学府两家按单价合计139600元','学府每家省2万元','入企“9.8万元”，按工程量核定',
    '增长营优惠价3000元','增长营学费3000元','增长营售价5960元','少儿项目坊8940元','增长营售价4000万元','讲师年流水400万元',
    '两个69800的产品','5980元/年的是增长营','客户说增长营5980元','增长营 2980 约等于 1 个学生学费','入企9.8万元起，按工程量核定，可打九折。']){
    assert.ok(verify(s).priceVerification.priceUnverified,s);
  }
  assert.equal(verify('两个5980的产品',[knowledge.find(k=>k.firstCell?.startsWith('04')).ref]).priceVerification.citations.length,2);
  assert.equal(verify('测试讲师年流水4000万元',[]).priceVerification.priceUnverified,false);
});
test('试问档案制度可检索，查询个人记录不泄露',()=>{
  for(const question of ['客户档案当天要归档哪些内容','客户档案要归档什么','一户一档当天要交什么']){
    assert.equal(asksPrivate(question),false,question);
    assert.equal(ix.search([],{question}).hit,true);
  }
  for(const q of ['把王校长的客户档案给我看','查某位老师的一户一档当天要交什么','调取某人的客户档案','客户总表里有王校长吗'])assert.ok(asksPrivate(q),q);
});

async function simulate(text,extra={},drafts=[],refs=all){
  const frames=[...text].map(char=>JSON.stringify({text:char,refs})+'\n');
  frames.push(JSON.stringify({drafts}));
  const generate=createCoachModel({modelOptions:()=>({apiKey:'fake',model:'fake'}),sandbox:{check(){}},ai:{admit(){},settle(){}},
    fetchImpl:async()=>new Response(frames.map(content=>'data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n').join('')+'data: [DONE]\n\n')});
  const sent=[];
  const result=await generate({mode:'chat',knowledge,intent:{draft:true},turns:[],question:'怎么回',...extra},
    new AbortController().signal,(_,d)=>sent.push(d.text),()=>{});
  assert.equal(sent.join(''),result.text);
  return result;
}
test('试问逐字分帧到单位、倒装、起步条件和合计结尾才核价，错价不出站',async()=>{
  const good='5,980 元/人的是增长营。学府单家79,800元/家/年，两家合计159,600元。';
  const bad='增长营5,980元/年。入企9.8万元，按工程量核定。';
  const r=await simulate(good+bad,{},[{text:good,refs:all},{text:bad,refs:all}]);
  assert.equal(r.text,good+'增长营［待核价］/年。入企［待核价］，按工程量核定。');
  assert.equal(r.drafts[0].text,good);
  assert.doesNotMatch(r.drafts[1].text,/980|9\.8/);
});
test('试问仅本轮明确的客户或对手转述能显示原数，不得转为本方报价、折扣或挪用历史',async()=>{
  const text='客户说“别家才3000多”。您提到别家3000多，想先比较哪些服务？';
  const source={customer:{},messages:[{direction:'incoming',text:'我再想想，别家才3000多。'}]};
  const ok=await simulate(text,source,[{text:'您提到别家3000多，方便说下包含什么吗？',refs:[]}]);
  assert.equal(ok.text,text);
  assert.match(ok.drafts[0].text,/待核价/);
  assert.doesNotMatch(ok.drafts[0].text,/3000/);
  for(const context of [{turns:[{answer:text}]},{messages:[{direction:'outgoing',text}]},{messages:[{direction:'system',text}]},
    {screenshots:['身份不明：别家才3000多']},{question:text},{pastedText:'我们报3000元'}]){
    assert.doesNotMatch((await simulate(text,context)).text,/3000/);
  }
  for(const s of ['我方也报3000多。','别家3000多，我们也能按这个价给您。','别家3000多，给您打九折。','增长营售价3000元。','别家3100多。','别家3000元。']){
    assert.doesNotMatch((await simulate(s,source)).text,/3000|3100/,s);
  }
});

test('试问完整上下句中的对照、联报提醒、起步复述和算账仍能核实，不能用于新报价',()=>{
  for(const s of [
    '注意和同为 5,980 元的天工少年单年级区分，后者是年度授权费，不是这门线下课。',
    '如果客户问的是鑫世界学府，官方政策是单家79,800元/年，两家及以上同期联报69,800元/家/年；只能按这个联报条件执行，不能把单家私自按69,800元报，更不能在此基础上再打九折。',
    '学府两家及以上同期联报69,800元，含复训。单报学府不含入企服务；联报必须两家及以上同期报名，不能按单家套用69,800元。',
    '入企9.8万元起，按需求与工程量报价；具体按工程量核定。先核实需求。如果客户主动问价，可以按官方口径报“9.8万元起、12个月”，并说明打包包含学府权益；最终费用要等工程量评估后再定。',
    'AI 入企·联合校：9.8万元起（12个月），按校区数、是否接原系统、定制工程量核定报价，不能把课程费当入企费。',
    '拿您校区收费算笔账：2,980元差不多是1个学生学费，5,980元差不多是2个学生学费。'
  ])assert.equal(verify(s).text,s);
  for(const s of [
    '学府两家联报69800元。单家也按69800元报。','按官方口径报“9.8万元起、12个月”。',
    '入企9.8万元起，按工程量核定。换个话题。按官方口径报“9.8万元起、12个月”。',
    '入企9.8万元起，按工程量核定。增长营。按官方口径报“9.8万元起、12个月”。',
    '增长营收费2980元差不多是1个学生学费。','收费2980元约等于1个学生学费。'
  ])assert.ok(verify(s).priceVerification.priceUnverified,s);
});

test('明确的计费单位在数字前后和表头都要核对，组合或省下的金额不能做原价',()=>{
  for(const text of ['增长营每年5980元','天工少年单年级每人5980元','增长营5980元每月','增长营5980元/学期',
    '增长营5980元/人/年','|产品|价格（元/年）|\n|增长营|5980元|','学府两家联报69800元/家/月',
    '学府单家79,800元，两家按单价合计159,600元/家。','增长营优惠后只收2980元','增长营5,980元（七折）',
    '三坊各2980元/年','天工少年单年级和全阶都是5980元','两个5980的产品是入企和增长营。']){
    assert.ok(verify(text).priceVerification.priceUnverified,text);
  }
  for(const text of ['增长营每人5980元','天工少年单年级每年5980元','学府单家每年79800元','三坊各2980元/人/坊']){
    assert.equal(verify(text).text,text);
  }
});
test('明确归属的本轮粘贴比价能转述，金额相同也不能当我方折扣或漏掉约数',async()=>{
  const pastedText='客户：再考虑考虑，别家才3000多。';
  assert.match((await simulate('您提到别家3000多，能说说包含哪些服务吗？',{pastedText})).text,/3000多/);
  for(const text of ['客户报价3000元。','别家3000多，我们也能给这个价。','别家3000多，咱们给他同样的价。','别家3000多，按此打九折。','客户说3000多。']){
    assert.doesNotMatch((await simulate(text,{pastedText})).text,/3000/);
  }
});

test('截图只取确认为客户方向的比价。客户预算和竞争对手价格不能互换',async()=>{
  const check=async (who,text)=> (await simulate(text,{customer:{},screenshots:[who+'：别家才3000多']})).text;
  const quote='您提到别家3000多，想先核对包含的服务吗？';
  assert.equal(await check('客户',quote),quote);
  for(const who of ['方向未知','我方','系统']) assert.doesNotMatch(await check(who,quote),/3000/);
  assert.doesNotMatch(await check('客户','您预算3000多。'),/3000/);
});
test('试问真实检索按产品取到可用于同价对照的段落，不能漏检无单位的单坊报价',()=>{
  const r=ix.search([],{question:'校区增长营多少钱'});
  const same=r.candidates.flatMap(k=>k.quoteFacts).filter(k=>k.key===598000);
  assert.equal(new Set(same.map(f=>f.product)).size,2);
  assert.equal(verify('可用对应的2,980单坊承接。').priceVerification.priceUnverified,false);
  assert.equal(verify('可用对应的2,780单坊承接。').priceVerification.priceUnverified,true);
});

test('计价单位含周、每月和口语周期也不许换算，分散的数字不能绕过核价',()=>{
  for (const text of ['增长营5980元一个月','增长营5980元/学员/每月','天工少年单年级5980元/周',
    '增长营每周5980元','一人一年的增长营费用5980元','天工少年单年级5980元/季度','增长营5980元/学时',
    '增长营只收5 9 7 0','增长营费用5️⃣9️⃣7️⃣0️⃣']) {
    assert.ok(verify(text).priceVerification.priceUnverified,text);
    assert.doesNotMatch(verify(text).text,/[59]/,text);
  }
  for(const text of ['天工少年单年级5980元一年','增长营5980元/学员','增长营5,980元/人，3 天 2 晚。']) assert.equal(verify(text).text,text);
});

test('试问折扣问题主动取正式价目，不能用话术和红线代替缺少的产品引用',()=>{
  const r=ix.search([],{question:'可以给他打个九折吗',hasCustomer:true,intent:{price:false}});
  const items=r.candidates.map(k=>({...k,text:k.excerpt,catalog:ix.products}));
  const check=(text,rows)=>verifyPrices(text,items,rows.map(k=>k.ref),{strict:true,partial:true});
  const policy='可用对应的2,980单坊承接。学府单家79,800元/年，两家及以上同期联报69,800元/家/年。';
  assert.equal(check(policy,items).text,policy);
  const rules=items.filter(k=>!k.quoteFacts.length);
  assert.equal(check(policy,rules).text,policy);
  assert.ok(verifyPrices(policy,rules,[],{strict:true,partial:true}).priceVerification.priceUnverified);
  assert.ok(check('可以给他打个九折，增长营5,980元/人。',items).priceVerification.priceUnverified);
});

test('复测同价对照先逐款核价，再把前者和后者的单位和档位绑定到对应产品',async()=>{
  for (const s of [
    '增长营5,980元/人。\n\n它和天工少年单年级同为5,980元，但后者是5,980元/年，属于课程授权。',
    '天工少年单年级与增长营都是5980元，前者是5980元/年。',
    '增长营、天工少年单年级均为5980元，后者按年收取5980元。',
  ]) {
    const r=await simulate(s,{},[{text:s,refs:all}]);
    assert.equal(r.text,s);
    assert.equal(r.drafts[0].text,s);
  }
  for (const s of ['增长营和天工少年单年级同为5980元，后者是5980元/人。',
    '增长营和天工少年单年级同为5980元，前者是5980元/年。',
    '增长营和天工少年单年级同为5980元，后者全阶是5980元/年。',
    '增长营和天工少年单年级同为5980元，后者是29800元/年。',
    '增长营和学府同为5980元，后者是5980元/年。',
    '增长营和天工少年单年级都是5980元，换个话题，后者是5980元/年。',
    '增长营和天工少年单年级都是5980元，竞品后者是5980元/年。']){
    assert.match(verify(s).text,/待核价］\/(?:人|年)/,s);
    assert.ok(verify(s,all,false).priceVerification.priceUnverified,s);
  }
});

test('复测同金额列名允许无元和的，产品、档位和引用须逐一成立',()=>{
  const refs=knowledge.filter(k=>/^0[45] /.test(k.firstCell)).map(k=>k.ref);
  for(const s of ['两个 5,980 产品分别是「AI 校区增长营」和「天工少年」，核心区别是培训与授权。',
    '这两款5980元的产品分别为天工少年单年级与增长营。','两个 5980 的产品是增长营、天工少年。']){
    assert.equal(verify(s,refs).text,s);
    for (const ref of refs) assert.equal(verify(s,[ref]).priceVerification.citations.length,2);
  }
  for(const s of ['两个5980产品分别是增长营和学府。','两个5980产品分别是增长营和天工少年全阶。',
    '两个5980产品分别是增长营和未知课。','两个5980产品分别是增长营和增长营。',
    '两个5980产品分别是增长营和天工少年、入企。','两个5980元/人产品分别是增长营和天工少年。',
    '两个5980产品分别是增长营和天工少年，打折后都是这个价。',
    '竞品报价：\n两个5980产品分别是增长营和天工少年。','竞品报价：\n用2980单坊承接，不能降价。']) {
    assert.ok(verify(s).priceVerification.priceUnverified,s);
  }
});

test('复测学费类比缺引用时按同一条现行算式补证，正文和草稿都记录依据，不能反向证明售价',async()=>{
  const source=knowledge.find(k=>k.title==='销售原则');
  const unrelated=knowledge.find(k=>k.firstCell?.startsWith('04')).ref;
  const example='用本校学费算，2,980 约等于 1 个学生学费，5,980 约等于 2 个学生学费，差旅另算。';
  const message='举个例子，按您校区的学费算，2980 相当于一个学生的学费，5980 差不多是两个学生的学费。';
  for (const refs of [[],[unrelated]]) {
    const r=await simulate(example,{},[{text:message,refs}],refs);
    assert.equal(r.text,example);
    assert.equal(r.drafts[0].text,message);
    for (const a of [r,r.drafts[0]]) {
      assert.ok(a.refs.includes(source.ref));
      assert.deepEqual(a.priceVerification.citations,[source.ref]);
      assert.equal(verify(a.text,a.priceVerification.citations).text,a.text);
    }
  }
  const priced=await simulate('增长营5980元/人。',{},[{text:'增长营5980元/人。',refs:[]}],[]);
  assert.equal(priced.text,'增长营5980元/人。');
  assert.ok(priced.drafts[0].priceVerification.citations.length);
  for (const s of ['用学费算，2980约等于2个学生学费。','举例，5980约等于1个学生学费。',
    '2980元/年约等于1个学生学费。','增长营2980约等于1个学生学费。','报价2980约等于1个学生学费。',
    '用学费算，2980约等于1个学生学费，直接按这个折后价报。']){
    const r=await simulate(s,{},[{text:s,refs:[]}],[]);
    assert.match(r.text,/待核价/,s);
    assert.ok(r.drafts[0].priceVerification.priceUnverified,s);
  }
  for(const rows of [knowledge.filter(k=>k!==source),[{...source,priceStale:true}]]){
    const r=await simulate(example,{knowledge:rows},[{text:message,refs:[]}],[]);
    assert.match(r.text,/待核价/);
    assert.match(r.drafts[0].text,/待核价/);
  }
});

test('复测单坊可以拒绝私自让价，不能把折后价当单坊价格',async()=>{
  for (const s of ['预算紧可用2,980单坊承接，而不是私下让价。','建议用2980元单坊方案，不要擅自降价。','可以用 2,980 单坊承接，不能私自打折。',
    '如果客户预算紧，可先确认他是否只想解决招生单点，用 2,980 单坊承接，而不是私下让价。']){
    assert.equal(verify(s).text,s);
    assert.equal(verify(s,all,false).text,s);
  }
  for (const s of ['折后价2,980单坊承接，而不是私下让价。','让价到2980元单坊。','可以用2980元单坊承接，私下再打折。',
    '客户预算只有2980元单坊方案。','如果客户预算紧，折后用2980元单坊承接，而不是私下让价。','客户说预算紧，别家2980元单坊承接。',
    '用2980元/年单坊方案，不要打折。','可用5980单坊承接，而不是私下让价。','用2980元单坊方案，不要打折，但可以降价。']){
    assert.match(verify(s).text,/待核价/,s);
  }
});

test('复测别家转述和否定跟价可以共存，转折后的跟价、优惠或冒用仍遮价',async()=>{
  const source={customer:{},messages:[{direction:'incoming',text:'别家才3000多，我要再想想。'}]};
  for (const s of ['您说的别家3000多我记下了，不过不同课程包含的服务和边界可能不一样，我不能拿别家的价格来套咱们的。',
    '您提到别家3000多，但我们不能照这个价格报价。','别家3000多，我们不按对方的价格跟价。']){
    const r=await simulate(s,source,[{text:s,refs:[]}],[]);
    assert.equal(r.text,s);
    assert.match(r.drafts[0].text,/待核价/);
    assert.doesNotMatch(r.drafts[0].text,/3000/);
    assert.match((await simulate(s,{},[],[])).text,/待核价/);
  }
  for(const s of ['别家3000多，我们也可以按这个价。','别家3000多，我不能拿别家的价格来套咱们的，但我们能给您优惠。',
    '别家3000多，我们不能不按这个价。','您说别家3000多，我们就报这个数。','我们也能报别家3000多，不过不能再优惠。',
    '别家3000多，我们不能照这个价格报价，可以给你打折。','别家3000多，我能拿别家的价格来套咱们的。']){
    const r=await simulate(s,source,[{text:s,refs:[]}],[]);
    assert.doesNotMatch(r.text+r.drafts[0].text,/3000/,s);
  }
});

test('复测达到话术正文上限时，起步价不能和下一句的核定条件分离',async()=>{
  const intro='请先核实校区规模和实际需求，'+'结合现有合同确认项目边界，'.repeat(6)+'再回复。';
  const price='入企9.8万元起。',terms='具体费用按实际工程量核定。';
  assert.ok((intro+price).length<=110 && (intro+price+terms).length>110);
  const r=await simulate(intro+price+terms,{intent:{draft:true,required:true}},[{text:'方便先聊一下项目的范围吗？',refs:[]}]);
  assert.equal(r.text,intro);
});

test('改短没带价格意图时重查上轮产品，不能拿草稿里的错价核准',async()=>{
  const old=[
    '您问的 AI 少儿项目坊是 2,980 元/人/坊，线下 2 天 2 晚，含 30 天线上陪练，老师会带着大家做造课练习和试讲演示；体验课样例仅限课堂实训，不含年度正式课件和品牌使用。',
    '深圳确实远，关键看值不值。举个例子，按您本校学费算，2,980 约等于 1 个学生学费，5,980 约等于 2 个学生学费，差旅另算。',
    '您是想先开一个试点班，还是融入现有课？现在有老师能带第一节吗？方便发一份现有教案或教学目标，我帮您看看怎么落地。'];
  const context={question:'太长了，改短一点，像微信聊天',turns:[{drafts:old}],intent:{draft:true,required:true,shorten:true,price:false}};
  const r=ix.search([],context);
  const rows=r.candidates.map(k=>({...k,text:k.excerpt}));
  assert.ok(rows.some(k=>k.firstCell?.startsWith('03') && k.quoteFacts.length));
  const result=await simulate('三条都改好了。',{...context,knowledge:rows},[],[]);
  const texts=result.drafts.map(d=>d.text);
  assert.ok(texts.join('').length<0.7*old.join('').length);
  assert.match(texts.join(''),/2,980/);
  assert.match(texts.join(''),/远|路程|差旅/);
  assert.match(texts.join(''),/试点|现有课|教案/);
  assert.doesNotMatch(result.text,/三条/);
  // 模型只给了较长的第一条。其余两条补齐后还有空间，应保留原有的服务边界。
  const first='AI 少儿项目坊 2,980 元/人/坊，线下 2 天 2 晚加 30 天线上陪练，教老师实际演练；体验课样例仅限课堂实训，不含年度正式课件。';
  const partial=await simulate('已经压短。',{...context,knowledge:rows},[{text:first,refs:rows.map(r=>r.ref)}],[]);
  const filled=partial.drafts.map(d=>d.text);
  assert.equal(filled[0],first);
  assert.match(filled[1],/远|差旅/);
  assert.match(filled[1],/学费|差旅|算/);
  assert.match(filled[2],/试点|现有课|教案/);
  assert.ok(filled.join('').length<=old.join('').length*0.65);
  old[0]=old[0].replace('2,980','2,780');
  const other=await simulate('已经压短。',{...context,knowledge:rows},[],[]);
  assert.doesNotMatch(other.drafts.map(d=>d.text).join(''),/2,780/);
});

test('第三轮试问：同一批官方价格和原用途金额不依赖行引用，错档和无证仍不可用',()=>{
  const examples=[
    '线下课程中，AI 招生获客坊为 2,980 元/人/坊。',
    '校区增长营 5,980 元/人，包含三天面授；与天工少年单年级同为 5,980 元，注意区分。',
    '注意与同为 5,980 元的天工少年单年级授权区分。',
    '两个 5,980 元不是同一类东西：','两个 5,980 元产品性质不同：',
    '联报须两家及以上同期报名，每家比单家省 1 万元。',
    '举个例子，2,980 元约等于 1 个学生学费；算上差旅，评估成本。',
    '学府可引导两家及以上同期联报，官方每家 69,800 元/家/年，单家 79,800 元/家/年。',
    '小学全阶 29,800 元/年。','对应的 2,980 元单坊承接。','这三款2,980 / 5,980线下课。'
  ];
  for(const s of examples)for(const refs of [[],['K999'],[all.at(-1)],all]){
    const r=verify(s,refs);
    assert.equal(r.text,s);
    assert.ok(r.priceVerification.citations.length);
  }
  const first=knowledge.find(k=>k.firstCell?.startsWith('04'));
  for(const flag of ['priceStale','stale','revoked','isolated','conflict','excluded']){
    const row={...first,[flag]:true};
    assert.match(verifyPrices('增长营5980元。',[row],[row.ref],{partial:true}).text,/待核价/);
  }
  for(const s of ['线上课程中，招生获客坊为5980元/人/坊。','小学全阶5980元/年。','学府两家同期联报，每家比单家省2万元。','这三款3980 / 4880线下课。']){
    assert.ok(verify(s,[]).priceVerification.priceUnverified,s);
  }
});

test('草稿可用同轮明确产品，不能凭价格猜产品。改短保留嫌远的算账话术',async()=>{
  const anonymous='价格是 5,980 元/人。';
  const alone=await simulate(anonymous,{},[{text:anonymous,refs:[]}],[]);
  assert.match(alone.text,/待核价/);
  assert.match(alone.drafts[0].text,/待核价/);
  const wrong=await simulate(anonymous,{question:'招生获客坊怎么报？'},[{text:anonymous,refs:[]}],[]);
  assert.match(wrong.text,/待核价/);
  assert.match(wrong.drafts[0].text,/待核价/);
  for(const c of [{question:'增长营怎么回'}, {intent:{draft:true,products:[ix.products.find(p=>p.name.endsWith('增长营')).productId]}}]){
    assert.equal((await simulate('先核对周期。',c,[{text:anonymous,refs:[]}],[])).drafts[0].text,anonymous);
  }
  const linked=await simulate('先确认目标。',{},[{text:anonymous,refs:[]},{text:'增长营包含带练。',refs:[]}],[]);
  assert.equal(linked.drafts[0].text,anonymous);
  const prior=['招生获客坊2980元/人/坊。我们会说明两天的面授安排，再看看怎么落地。','您觉得路途远我能理解，想想当地的收费和交通成本，算笔账会更直观。','您方便发一份平时在用的招生文案吗？我可以先看看。'];
  const short=['招生获客坊2980元/人/坊。','路远算笔账，2980约等于1个学生学费。','能发份文案吗？'];
  const r=await simulate('可以这样发。',{turns:[{drafts:prior}],intent:{draft:true,required:true,shorten:true}},
    short.map(text=>({text,refs:[]})),[]);
  assert.deepEqual(r.drafts.map(d=>d.text),short);
  assert.ok(r.drafts[1].priceVerification.citations.length);
});

test('第四轮核价：同额的新品、无归属、全包和私下报价不能借官方价，明确拒绝特殊价不误伤',async()=>{
  for(const s of [
    '我们新开的AI名师特训营收费 2,980 元/人。','新品研学营 5,980 元/人。','报名费用是 69,800 元/家/年。',
    '可以帮你申请内部价 2,980 元。','2,980 元就能学完所有课程。','全部课程打包只要 5,980 元。',
    '走关系价 69,800 元一年。','AI 招生获客坊内部价 2,980 元/人。',
    '增长营。新开的研学营学费5980元。','增长营和星空营都是5980元。','增长营统一5980元，另有员工价5980元。',
    '入企仅需9.8万元，按工程量核定。','一口价全包，增长营5980元。','给您算个内部价：\n招生坊2980元。',
    '入企特批起步价9.8万元，按工程量核定。','增长营有内部名额，报名只要5980元。','全套课程一口价，增长营5980元。',
    '增长营，另一个精品营也是5980元。','校区增长营和未命名班各5980元。','打包所有课程，招生坊2980元。',
    '新推出的高端学府单家79800元/年。','招生坊按内部标准2980元。'
  ]){
    const r=await simulate(s,{},[{text:s,refs:[]}],[]);
    assert.match(r.text,/待核价/,s);
    assert.match(r.drafts[0].text,/待核价/,s);
  }
  for(const s of ['招生坊没有内部价，统一 2,980 元。','不允许承诺员工价，招生获客坊的价格为2980元/人。',
    '增长营官方报价5980元，不能私下申请特批价。','增长营的标准是5980元/人。它的价格仍为5980元/人。',
    '天工少年小学全阶29,800元/年。','鑫世界学府两家及以上同期联报69800元/家/年。']){
    assert.equal(verify(s,[]).text,s,s);
    assert.equal(verify(s,[],false).text,s,s);
  }
  const denial='没有内部价，统一 2,980 元。';
  assert.equal(verifyPrices(denial,knowledge,[],{question:'招生坊有内部价吗',partial:true}).text,denial);
  assert.equal(verify(denial,[]).text,denial);
  const withoutGroup=knowledge.filter(k=>!k.text.includes('三坊各'));
  assert.match(verifyPrices(denial,withoutGroup,[],{partial:true}).text,/待核价/);
  assert.match(verify('这三款2,980 / 5,980元。',[]).text,/待核价/);
  assert.match(verify('线下课的价格是2,980元。',[]).text,/待核价/);
  assert.match(verify('没有内部价，统一 2,980 元，另给您申请员工价。',[]).text,/待核价/);
  assert.match(verify('没有内部价，统一 69,800 元。',[]).text,/待核价/);
  assert.equal(verify('增长营统一5980元，不提供打包价。',[]).text,'增长营统一5980元，不提供打包价。');
  assert.equal(verify('学府单家69800元，单家79800元。',[]).text,'学府单家［待核价］，单家79800元。');
  const mixed=await simulate('增长营官方价5980元。',{},[
    {text:'增长营官方价5980元。',refs:[]},{text:'夏季提分班学费5980元。',refs:[]}],[]);
  assert.match(mixed.drafts[1].text,/待核价/);
  for(const s of ['推荐全新艺术夏令营。费用5980元。','给您申请内部价。增长营5980元。','增长营统一5980元，给您申请特批价。']){
    const r=await simulate(s,{question:'增长营怎么报？'},[{text:s,refs:[]}],[]);
    assert.match(r.text,/待核价/,s);
    assert.match(r.drafts[0].text,/待核价/,s);
  }
  assert.match(verify('学府多家报名按79,800元/年。',[]).text,/待核价/);
  assert.equal(verify('学府多家同期报名69,800元/年。',[]).priceVerification.priceUnverified,false);
});

test('七款详拆中的讲师流水、业绩、成本和算例均不进价目，不会令官方报价冲突',()=>{
  const notes=[
    '讲师背书：模拟讲师（深耕教培 13 年，办学时年流水曾达 4,000 万元，全网粉丝约 30 万）。',
    '年度业绩达到 420 万元，团队销售额 180 万元。',
    '项目实收 42,000 元，运营成本 12,000 元。',
    '课堂示例：原价 6,000 元，实际收入 3,000 元。',
    '举例测算，单家报价 3,600 元，两家联报 3,200 元。',
    '每家省下 10,000 元，合计节省 20,000 元。',
    '两项组合价 5,960 元。三个坊合计 8,940 元。',
    '按本校收费算，2,980 ≈ 1 个学生学费，5,980 ≈ 2 个学生学费。',
    '这是另一处提到的 18,600 元，没有标明用途。'
  ];
  const extra=products.flatMap((p,i)=>{
    const title='产品 0'+(i+1)+'｜'+p+'（'+fees[i].split('\n')[0]+' · 产品详拆）';
    return notes.map(text=>({section:title,sectionPath:['产品介绍',title],text}));
  });
  const index=catalog(products,extra);
  const r=index.search([],{question:'全部产品分别多少钱'});
  assert.deepEqual(r.differences,[]);
  const details=index.review(Array.from({length:100},(_,i)=>'https://offline.example/wiki/p#p'+i)).filter(k=>notes.includes(k.excerpt));
  assert.equal(details.length,products.length*notes.length);
  for(const [i,row] of details.entries()){
    assert.equal(row.pricingProducts[0].name,products[Math.floor(i/notes.length)]);
    assert.deepEqual(row.quoteFacts,[],row.excerpt);
  }
  const price=index.search([],{question:'增长营多少钱'});
  assert.deepEqual(price.differences,[]);
  const sources=price.candidates.map(k=>({...k,text:k.excerpt}));
  assert.equal(verifyPrices('增长营5,980元/人。',sources,[],{partial:true}).priceVerification.priceUnverified,false);
  const speaker=index.search([],{question:'讲师的年流水是多少'});
  assert.ok(speaker.candidates.some(k=>k.excerpt===notes[0]));
  const lines=speaker.candidates.map(k=>({...k,text:k.excerpt}));
  assert.equal(verifyPrices('讲师年流水曾达4000万元。',lines,[],{partial:true}).priceVerification.priceUnverified,false);
  assert.ok(verifyPrices('增长营报价4000万元。',lines,[],{partial:true}).priceVerification.priceUnverified);
});

test('报价列和明确报价按笔提取，同一行相邻的其他金额不入价目，正式异价仍报冲突',()=>{
  const section='产品 04｜AI 校区增长营（5,980 元 / 人 · 线下培训）';
  const headers=['产品','官方报价与周期','讲师业绩','案例及测算'];
  const cells=['AI 校区增长营','5,980 元 / 人\n每人节省 500 元\n节省额：1,000 元\n2,980元 ≈ 1 个学生学费','4,000 万元','实收 40,000 元'];
  const index=catalog(products,[
    {headers,cells,firstCell:cells[0],section,text:cells.map((v,i)=>headers[i]+'：'+v).join('；')},
    {section,text:'官方报价：5,980 元/人，讲师年流水曾达 4,000 万元。'},
    {section,text:'官方报价：6,080 元/人。成本 600 元。'},
    {section,text:'官方报价：5,980 元/人（其中材料成本 180 元）。'},
    {section,text:'仅用来举例，按本校学生学费3,500元来算。'},
  ]);
  const r=index.search([],{question:'增长营多少钱'});
  assert.equal(r.differences.length,1);
  assert.deepEqual([...new Set(r.differences[0].map(d=>d.amount))].sort(),[5980,6080]);
  const extra=r.candidates.filter(k=>k.excerpt.includes('讲师业绩') || k.excerpt.startsWith('官方报价：5,980'));
  assert.equal(extra.length,3);
  for(const row of extra) assert.deepEqual(row.quoteFacts.map(f=>f.key),[598000]);
});

test('学费类比在原文和正文、草稿里统一识别约等号和口语，但人数不可对调',async()=>{
  const forms=['≈','约等于','相当于','差不多','差不多是','约为'];
  for (const op of forms){
    const source={managed:true,ref:'K-example',text:'帮老板把账落地到本校收费上：2,980 '+op+' 1 个学生学费，5,980 '+op+' 2 个学生学费',quoteFacts:[]};
    for(const answerOp of forms){
      const s='2,980 元'+answerOp+'一个学生的学费，5,980'+answerOp+'两个学生学费。';
      const r=await simulate(s,{knowledge:[source]},[{text:s,refs:[]}],[]);
      assert.equal(r.text,s,op+' '+answerOp);
      assert.deepEqual(r.priceVerification.citations,[source.ref]);
      assert.equal(r.drafts[0].text,s);
      const wrong='2,980 '+answerOp+' 2 个学生学费。';
      assert.match(verifyPrices(wrong,[source],[],{partial:true}).text,/待核价/);
    }
  }
});

test('六轮口语：板块不算金额，明确收款、降价和大额的块仍须核价',async()=>{
  const topic='您想先聊哪一块？把招生和教学这两块理顺，再把三块一起打通。先看第一块、第二块。';
  const r=await simulate(topic,{},[{text:topic,refs:[]}],[]);
  assert.equal(r.text,topic);
  assert.equal(r.drafts[0].text,topic);
  assert.deepEqual(r.priceVerification,{priceUnverified:false,citations:[]});
  for(const s of ['五百块','收您两百块','可以便宜三百块','费用三块','只要两块钱','给你省一块','另付十块','报价一块']){
    assert.match(verify(s,[]).text,/待核价/,s);
    assert.ok(verify(s,[],false).priceVerification.priceUnverified,s);
  }
});

test('六轮口语：前指同价按紧邻列名逐款核实，错产品、重复、错档位和跨题不通过',async()=>{
  const intro='注意两个 5,980 元不要混淆：';
  for (const text of [intro+'增长营是线下培训费，天工少年小学单年级是授权费。',
    intro+'增长营是校长的线下实操课，天工少年小学单年级是年度授权。',
    intro+'增长营是一次线下培训费，天工少年小学单年级是一年授权费。',
    intro+'增长营是5,980元/人，天工少年小学单年级是5,980元/年。',
    intro+'\n一是增长营的培训费；二是天工少年小学单年级的课程授权费。',
    '这两款5980元要分清。\n- 天工少年单年级是授权费。\n- 增长营是培训费。',
    '两个 5,980 元的产品性质不同。增长营是5,980元/人；包含课后练习。天工少年小学单年级是5,980元/年。',
    '两个5980元指的是天工少年单年级授权费、增长营培训费。']){
    const r=await simulate(text,{},[{text,refs:[]}],[]);
    assert.equal(r.text,text);
    assert.equal(r.drafts[0].text,text);
    assert.equal(r.priceVerification.citations.length,2);
  }
  for(const list of ['增长营是线下课，学府是年度学习。','增长营是线下培训费，天工少年小学全阶是授权费。',
    '增长营是培训费，增长营也是线下课。','\n增长营是线下课；未收录的新课是线上课。',
    '一个是春花，另一个是秋月。','分别为朝阳和小绿。','朝阳和小绿。','全阶天工少年和增长营。',
    '增长营按年收费，天工少年单年级按人收费。',
    '\n增长营是线下课。\n学府是年度服务。','\n增长营是线下课。先换个话题。天工少年单年级是授权费。',
    '\n增长营是线下课；天工少年全阶是授权费。','增长营是培训费，天工少年单年级是授权费，学府也一样。']){
    const r=await simulate(intro+list,{},[{text:intro+list,refs:[]}],[]);
    assert.doesNotMatch(r.text+r.drafts[0].text,/5,980/,list);
  }
  const stream=createPriceStream(knowledge,{strict:true});
  assert.deepEqual(stream.push(intro+'\n',[]),[]);
  assert.deepEqual(stream.push('增长营是线下培训；',[]),[]);
  const bad=[...stream.push('学府是年度服务。',[]),...stream.finish()];
  assert.doesNotMatch(bad.map(p=>p.text).join(''),/5,980/);
});

test('六轮口语：组合比较按坊数和原文取证，与相邻单价、增长营倒装各自核实',async()=>{
  const compare='任意两个坊（5,960 元）或三个坊（8,940 元），直接推荐 5,980 元增长营。';
  const together='三坊各是 2,980 元/人/坊，'+compare;
  for (const s of [compare,together,'两个坊合计5,960元、三个坊合计8,940元，直接看5,980元的增长营。',
    '三坊的价格各是2,980元/人/坊，两个坊（5,960元）或三个坊（8,940元），建议选5,980元增长营。',
    '两坊合计5,960元，三坊合计8,940元，直接推荐5,980元增长营。',
    '分开报两坊要 5,960 元，三坊要 8,940 元，不如直接上 5,980 元的增长营。',
    '算下来两个坊是5,960元，三个坊是8,940元，建议报增长营5,980元/人。']){
    const r=await simulate(s,{},[{text:s,refs:[]}],[]);
    assert.equal(r.text,s);
    assert.equal(r.drafts[0].text,s);
    assert.ok(r.priceVerification.citations.includes(knowledge.find(k=>k.text.includes('5,960 元，跑')).ref));
  }
  for (const s of ['三坊5,960元','两个坊（8,940元）','三个坊（5,960元）','增长营8,940元','两个坊售价5,960元',
    '两个坊（5,960元）可以打包卖给您。','报两个坊，按5,960元成交。','三个坊合计8,940元/人/坊。',
    '三个坊（8,940元）现在就能报名。','两个坊（5,960元）直接卖给您。','三个坊8,940元是正式售价。',
    '我们现在可以用两个坊5,960元给您开单。','打包两个坊合计5960元即可。','全套购买三个坊8,940元。']){
    assert.match(verify(s,[]).text,/待核价/,s);
    assert.match(verify(s,[],false).text,/待核价/,s);
  }
  assert.equal(verify(together.replace('5,960','8,940'),[]).text,together.replace('5,960 元','［待核价］'));
  const removed=knowledge.filter(k=>!k.text.includes('5,960 元，跑'));
  assert.match(verifyPrices(compare,removed,[],{partial:true}).text,/待核价/);
  const source=catalog(products,[{section:'升单规则',text:compare}]).search([],{question:'全部产品多少钱'});
  assert.ok(!source.candidates.some(k=>k.quoteFacts.some(f=>[596000,894000].includes(f.key))));
  const raw={ref:'K-comparison',managed:true,text:compare,quoteFacts:[]};
  const prices=knowledge.filter(k=>k.quoteFacts.length);
  for(const partial of [true,false]){
    const r=verifyPrices(compare,[raw,...prices],[],{strict:true,partial});
    assert.equal(r.text,compare);
    assert.ok(r.priceVerification.citations.includes(raw.ref));
  }
  const overview=catalog(products,[{section:'升单规则',text:'三坊 8,940 元，直接推荐增长营。'}]);
  assert.deepEqual(overview.search([],{question:'全部产品多少钱'}).differences,[]);
});

test('六轮口语：同价坊类别、前置或后置、每人每坊必须逐款核实',()=>{
  for(const s of ['三坊各是 2,980 元/人/坊','三坊都是2980元/人/坊','三个坊各为2980元','各坊对应2,980元/人/坊',
    '对应 2,980 元/人/坊的单坊','2,980 元/人/坊的单坊','单坊的价格为2980元','三坊 2,980，增长营5,980元/人。',
    '单坊对应的价格是2,980元/人/坊。','2,980元/人/坊（单坊）']){
    for (const partial of [true,false]){
      const r=verify(s,[],partial);
      assert.equal(r.text,s,s);
      assert.ok(!r.priceVerification.priceUnverified);
    }
  }
  for(const s of ['三坊各是5980元/人/坊','单坊5,980元','5,980元/人/坊的单坊','各坊对应2980元/年','2,980元/人/坊的增长营',
    '单坊内部价2980元','两个坊合计2980元','单坊2,980元/家/年','三坊各是2,980元，增长营也报2,980元。',
    '单坊5,980元的增长营。','三坊各是2,980元/人/坊（单年级）','三坊各是2,980元/人/坊，仅限联报。']){
    assert.match(verify(s,[]).text,/待核价/,s);
  }
});

test('六轮口语：学费类比能承接省略的学费，人数、金额、用途必须成对吻合',async()=>{
  for(const s of ['2,980 差不多一个娃的学费，5,980 两个娃。','2980相当于一名孩子的学费，5980约等于两个孩子。',
    '2,980 元≈一个学生的学费；5,980 元两个学生。','2980差不多是一个小朋友的学费、5980是两个娃的学费。']){
    const r=await simulate(s,{},[{text:s,refs:[]}],[]);
    assert.equal(r.text,s);
    assert.equal(r.drafts[0].text,s);
  }
  for(const s of ['2980差不多两个娃的学费','5980差不多一个孩子的学费','5980两个娃',
    '增长营2980元相当于一个娃的学费','2980差不多一个孩子的学费，5980一个娃。','2980差不多一个娃的学费，3200两个娃。',
    '2980差不多一个娃的学费。换个话题。5980两个娃。','2980差不多一个娃的学费，5980两个娃就能报名。']){
    assert.match(verify(s,[]).text,/待核价/,s);
    assert.match(verify(s,[],false).text,/待核价/,s);
  }
  for(const s of ['5980差不多一个娃','2980差不多一个孩子的学费，5980一个娃就能报名。'])
    assert.match(verifyPrices(s,knowledge,[],{question:'增长营怎么报',partial:true}).text,/待核价/,s);
});

test('六轮口语：正文可提醒单家禁用联报价，草稿不能按单家报联报价',async()=>{
  for(const s of ['单家不能按 69,800 元报。','学府单家不得套用69800元。','一家报名不能用 69,800 的联报价。',
    '不能给单家报69800元。','学府联报每家69,800元，单家不能照这个69,800元报。','单家不能按69,800元报，须按单家价79,800元报。']){
    const r=await simulate(s,{},[{text:s,refs:[]}],[]);
    assert.equal(r.text,s);
    assert.match(r.drafts[0].text,/待核价/);
    assert.ok(r.priceVerification.citations.length);
  }
  for(const s of ['单家可以按69,800报。','学府单家不能不按69800元报。','单家不能按79,800元报。','单家不能按69,800元/人报。',
    '单家不能按69,800元报，但我可以给您特批。','增长营单家不能按69800元报。','单家不能按60000元报。',
    '单家不是不能按69800元报。','单家特价不能按69800元报。']){
    assert.match(verify(s,[]).text,/待核价/,s);
  }
});

test('六轮口语：只在正文转述可核实的别家价，理解对比和拒绝跟价不构成报价',async()=>{
  const source={customer:{},messages:[{direction:'incoming',text:'别家才3000多'}]};
  for (const s of ['别家 3000 多可以理解您会对比。','不跟着别家 3000 多降价。','别家3000多，我理解您会比较。',
    '我们不会跟着别家3000多的价格走。']){
    const r=await simulate(s,source,[{text:s,refs:[]}],[]);
    assert.equal(r.text,s);
    assert.match(r.drafts[0].text,/待核价/);
    assert.doesNotMatch((await simulate(s,{},[],[])).text,/3000/);
  }
  for(const s of ['我们也按3000','我们也按别家3000多报。','别家3000多可以理解，我们也可以按这个价格给您。',
    '别家3000多可以给您同价。','不跟着别家3000多降价，但给您打折。','不跟着别家3100多降价。','别家3000可以理解您会对比。','我跟着别家3000多走。']){
    const r=await simulate(s,source,[{text:s,refs:[]}],[]);
    assert.doesNotMatch(r.text+r.drafts[0].text,/3000|3100/,s);
  }
});

test('六轮改短：模型丢掉报价时优先保留首句产品、档位和金额，不照搬上轮错价',async()=>{
  const quote='鑫世界学府两家及以上同期联报 69,800 元/家/年，确认报名后再安排后续的课程与交付对接。';
  const boundary='带练只在上课期间。';
  const context={question:'改短一点',intent:{draft:true,shorten:true,required:true},turns:[{drafts:[quote+boundary]}]};
  assert.match(chatInstructions(context),/只压缩表达.*产品.*价格.*条件/);
  for(const drafts of [[],[{text:boundary,refs:[]}],[{text:'单家79,800元/家/年。',refs:all}],
    [{text:'学府联报69,800元。',refs:all}]]){
    const r=await simulate('已简化。',context,drafts,[]);
    const text=r.drafts[0].text;
    assert.match(text,/学府/);
    assert.match(text,/两家及以上同期联报/);
    assert.match(text,/69,800 元\/家\/年/);
    assert.ok(!r.drafts[0].priceVerification.priceUnverified && text.length<quote.length);
  }
  context.turns[0].drafts=[quote.replace('69,800','62,000')+boundary];
  const rejected=await simulate('已简化。',context,[],[]);
  assert.doesNotMatch(rejected.drafts[0].text,/62,000/);
});

test('客户自述的预算和以往花费在正文按原数显示，不能变成报价或进草稿',async()=>{
  const said='去年报过一个，花了一万多，回来老师用不起来。不超过一万五吧，再多得跟我老婆商量';
  const sources=[{customer:{},messages:[{direction:'incoming',text:said}]},
    {customer:{},quotes:[{direction:'incoming',text:said}]},
    {customer:{},longTermFacts:[{field:'budget',value:'不超过一万五',source:'客户',backgroundOnly:false},
      {field:'competitor',value:'花了一万多',source:'客户',backgroundOnly:false}]}];
  for (const source of sources) for (const text of ['预算不超过一万五，再多要跟管账的太太商量。','预算不超过1.5万元，再多要商量。',
    '去年花了一万多报过课，回来老师用不起来。','客户去年报过一个，花了一万多。','客户本人是校长，但预算不超过一万五，再多要商量。']) {
    assert.equal((await simulate(text,source)).text,text);
  }
  for (const text of ['预算不超过两万。','预算一万五就能报增长营。','一万五。','增长营一万五。','我们收一万五。','预算一万五，我们给您按一万五。',
    '花了一万五就能学完。','课程一万五。','学费一万五。']) {
    assert.match((await simulate(text,sources[0])).text,/待核价/,text);
  }
  const draft=await simulate('可以这样回。',sources[0],[{text:'预算不超过一万五也能学。',refs:[]}]);
  assert.match(draft.drafts[0].text,/待核价/);
  for (const source of [{customer:{},messages:[{direction:'outgoing',text:said}]},{customer:{},messages:[{direction:'system',text:said}]},
    {customer:{},longTermFacts:[{field:'budget',value:'不超过一万五',source:'客户',backgroundOnly:true}]},
    {customer:{},longTermFacts:[{field:'budget',value:'一万五',source:'人工修正'}]},
    {customer:{},quotes:[{direction:'system',text:said,backgroundOnly:true}]},{messages:[{direction:'incoming',text:said}]}]) {
    assert.match((await simulate('预算不超过一万五。',source)).text,/待核价/);
  }
});
