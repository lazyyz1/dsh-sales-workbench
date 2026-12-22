import assert from 'node:assert/strict';
import test from 'node:test';
import {buildKnowledgeIndex} from '../sales-inbox/modules/sidebar/knowledge-index.mjs';
import {verifyPrices} from '../sales-inbox/modules/sidebar/coach-prices.mjs';

// 同价、不同计费单位和多档都是测试数据。预期金额不从被测解析器反推。
const tiers=[
  ['晨露坊','','3,160','人/坊'],['青松坊','','3,160','人/坊'],['海棠坊','','3,160','人/坊'],
  ['海风营','','6,120','人'],['未来星','单年级','6,120','年'],['未来星','小学全阶','31,200','年'],
  ['长青学府','单家','72,800','家/年'],['长青学府','两家及以上同期联报','65,800','家/年'],
  ['北极星联合校','','10.2 万','',true]
];
const headers=['产品编号与名称','官方报价与周期'];
const money=([,,value,unit,from])=>value+' 元'+(unit?' / '+unit:'')+(from?'起':'');
const rows=[...new Set(tiers.map(t=>t[0]))].map((name,i)=>{
  const cells=[name,tiers.filter(t=>t[0]===name).map(t=>t[1]+money(t)+(t[4]?'，按工程量核定':'')).join('\n')];
  return {firstCell:name,headers,cells,anchor:'a'+i,section:'正式价格',text:cells.join('；')};
});
const index=buildKnowledgeIndex([{key:'p',title:'产品目录',path:'官方报价',url:'https://offline.example/wiki/prices',
  content:{revision:1,rows}}],{product:'p'});
const knowledge=index.search([],{question:'全部产品多少钱'}).candidates.map(k=>({...k,text:k.excerpt,catalog:index.products}));
const all=knowledge.map(k=>k.ref);

const styles=[
  (n,p)=>n+'本期的报名标准为'+p,
  (n,p)=>'在我们的课程中，'+n+'目前收取'+p,
  (n,p)=>'### '+n+'\n- 学费为 '+p,
  (n,p)=>'可以考虑'+n+'（'+p+'）',
  (n,p)=>'目前按'+p+'收取的是'+n,
  (n,p)=>n+'适合希望长期学习的团队。它的费用大约为'+p,
  (n,p)=>'| 项目 | 费用 |\n|---|---|\n| '+n+' | '+p+' |',
  (n,p)=>'说到选课，**'+n+'** 这项费用是 **'+p+'**',
  (n,p)=>n+'请按'+p+'介绍，不允许擅自降价',
  (n,p)=>'不要额外承诺优惠。'+n+'仍然执行'+p,
  (n,p)=>'与其他方案对比，'+n+'的标准是'+p,
  (n,p)=>'核对下来，'+n+'和上次提到的金额相同，均为'+p,
  (n,p)=>'① '+n+'｜'+p,
  (n,p)=>'先介绍'+n+'。这款目前公开的费用为'+p,
  (n,p)=>'参加'+n+'的话，预算表里的官方标准是'+p,
  (n,p)=>'比较'+(n.includes('晨露')?'青松坊':'晨露坊')+'与'+n+'，后者的费用是'+p,
];

test('泛化矩阵：七款九档，模型引用缺失、错误或完整均按当前知识核价',()=>{
  const totals={correct:0,wrong:0,masked:0,leaked:0},errors=[];
  function check(text,ok,category,i) {
    const wrong=knowledge.find(k=>k.firstCell!==tiers[i][0]).ref;
    const checks=[[],[wrong],all].flatMap(refs=>[true,false].map(partial=>
      verifyPrices(text,knowledge,refs,{strict:true,partial})));
    totals[ok?'correct':'wrong']++;
    const failure=checks.find(r=>ok ? r.text!==text || r.priceVerification.priceUnverified ||
      !r.priceVerification.citations.some(ref=>knowledge.some(k=>k.ref===ref && k.firstCell===tiers[i][0]))
      : !r.priceVerification.priceUnverified || !r.text.includes('［待核价］'));
    if (failure) {
      totals[ok?'masked':'leaked']++;
      if(errors.length<20)errors.push([category,text,failure.text]);
    }
  }
  for(const [i,tier] of tiers.entries()){
    const [name,level,,,from]=tier;
    const clause=from?'，最终费用根据实际工程量核定。':'。';
    const cost=money(tier),label=name+level;
    const other=i===0?'长青学府':'晨露坊';
    const changed=i<3?'海风营':other;
    const wrongTier=i===4?'小学全阶':i===5?'单年级':i===6?'两家联报':'单家';
    for (const style of styles) {
      check(style(label,cost)+clause,true,'原价',i);
      check(style(changed+level,cost)+clause,false,'产品',i);
      check(style(name+wrongTier,cost)+clause,false,'档位',i);
      check(style(label,cost.replace(' 元',' 元/周'))+clause,false,'单位',i);
      check(style(label,'打八折后'+cost)+clause,false,'折扣',i);
      check(style(label,'竞品报价'+cost)+clause,false,'外部报价',i);
    }
  }
  console.log('价格矩阵',totals);
  assert.equal(totals.correct,tiers.length*styles.length);
  assert.equal(totals.wrong,5*totals.correct);
  assert.deepEqual(errors,[]);
});

test('额外矛盾：计费周期前置、折扣完成态和其他机构产品',()=>{
  for (const text of ['海风营按年收费6120元。','按月收费，海风营6120元。','其他培训营的价格是6120元/人。',
    '六千一百二十元是海风营打完折的价。','海风营按周交费6120元。','海风营打过折以后是6120元。']){
    assert.match(verifyPrices(text,knowledge,[],{strict:true,partial:true}).text,/待核价/,text);
  }
});

test('第四轮矩阵：未知名称、无归属、特殊价格、缺少适用档位均不因金额真实而通过',()=>{
  const special=['内部价','关系价','员工价','熟人价','特批价','活动价','打包价','友情价','渠道价','内部优惠价'];
  const missing=['AI 名师特训营','夏季研学营','翡翠实操坊','暑期强化班','飞鸟精品课程','周末编程课'];
  const counts={unknown:0,anonymous:0,unofficial:0,missingTier:0};
  const leaks=[];
  function blocked(s,kind,extra={}){
    counts[kind]++;
    for(const refs of [[],[all.at(-1)],all])for(const partial of [true,false]){
      const r=verifyPrices(s,knowledge,refs,{strict:true,partial,...extra});
      if(!r.priceVerification.priceUnverified || !r.text.includes('［待核价］'))leaks.push({kind,s,partial});
    }
  }
  for(const tier of tiers){
    const [name,level,,,from]=tier;
    const fee=money(tier)+(from?'，按实际工程量核定。':'。');
    for(const other of missing){
      for(const s of ['新推出的'+other+level+'收费'+fee,'**'+other+'**\n- '+level+'价格：'+fee,
        '现在按'+fee.slice(0,-1)+'收费的是'+other+level+'。']){
        blocked(s,'unknown',{question:name+'多少钱',relatedTexts:[name]});
      }
    }
    for(const label of ['报名费用是','官方报价：','可以按这个数','学完整套只要'])blocked(label+fee,'anonymous');
    for(const label of special){
      blocked(name+level+label+fee,'unofficial');
      blocked('可以申请'+label+fee,'unofficial',{question:name+'多少钱'});
      blocked(name+'：'+level+fee.slice(0,-1)+'（'+label+'）。','unofficial');
    }
    if(level && level!=='单家' || from){
      for(const intro of [name+'：',name+'统一按','课程费用是']) {
        blocked(intro+fee.replace('起',''),'missingTier',{question:name+'多少钱'});
      }
    }
  }
  console.log('第四轮矩阵',counts,'漏遮',leaks.length);
  assert.deepEqual(leaks.slice(0,6),[]);
});
