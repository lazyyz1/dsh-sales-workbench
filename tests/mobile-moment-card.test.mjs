import test from 'node:test';
import assert from 'node:assert/strict';
import {drawMomentCard,momentCardLines} from '../mobile-client/src/moment-card.js';

test('朋友圈本地配图按字素分行，保留换行与表情，不把句末标点单独挤到下行',()=>{
  const rows=momentCardLines('排课要留白。\n\n👩‍🏫 和家长',5,s=>[...new Intl.Segmenter('zh',{granularity:'grapheme'}).segment(s)].length);
  assert.deepEqual(rows,['排课要留','白。','','👩‍🏫 和家长']);
});

test('两种本地配图共用完整文字，超过版面时禁止导出残缺文案',()=>{
  const text='我们先确定老师的共同空档，再安排校区的课程。';
  for (const theme of ['book','paper']) {
    const printed=[];
    const ctx=new Proxy({
      measureText:value=>({width:Array.from(value).length*60}),
      fillText:(row,x,y)=>{assert.ok(x>=90 && y<1040);printed.push(row);},
    },{get:(o,p)=>o[p] || (()=>{})});
    const canvas={getContext:()=>ctx};
    drawMomentCard(canvas,'排课笔记',text,theme);
    assert.equal(printed.join(''),'排课笔记'+text);
    assert.throws(()=>drawMomentCard(canvas,'标题','字'.repeat(161),theme),/160/);
    assert.throws(()=>drawMomentCard(canvas,'标题',('字\n').repeat(22),theme),/行数太多/);
    assert.throws(()=>drawMomentCard(canvas,'  ','正文',theme),/补充/);
  }
});
