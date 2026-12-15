import assert from 'node:assert/strict';
import test from 'node:test';
import { customerMediaTarget, readSessionMedia } from '../sales-inbox/customer-media.mjs';
import { createEvidenceList } from '../mobile-client/src/evidence-logic.js';
import { chatRows } from '../mobile-client/src/pages/chat-timeline.js';

const origin='https://offline.example';
const expired=()=>Object.assign(new Error('expired'),{code:'MEDIA_LINK_INVALID'});
const audio='/sales/m-api/customers/c/recording-media?recordingId=r&expires=1';
const photo='/sales/m-api/customers/c/screenshot-media?ref=shot&expires=1';

test('待核对原图签名更新只查本人当前绑定的同一批次和图片，不能换成已入档原图',async()=>{
  const source=photo.replace('ref=shot','ref=pending%3Abatch%3A1');
  const fresh=source.replace('expires=1','expires=2');
  let loads=0;
  const value=await readSessionMedia(source,{customerId:'c',origin,
    load(url){if(++loads===1)throw expired();return url;},
    request(path){
      assert.equal(path,'/customers/c/screenshots/pending');
      return {items:[
        {status:'pending_confirmation',sameBinding:false,originalUrls:[fresh+'0']},
        {status:'pending_confirmation',sameBinding:true,originalUrls:[fresh.replace('batch','other'),null,fresh]},
      ]};
    }});
  assert.equal(value,fresh);
  assert.equal(loads,2);
});

test('媒体续期 · 仅接受当前工作台同一客户的媒体地址',async()=>{
  for(const value of ['https://external.invalid'+audio,'//external.invalid'+photo,audio.replace('customers/c','customers/b'),photo+'&ref=another','/sales/m-api/customers/c']) {
    assert.equal(customerMediaTarget(value,'c',origin),null);
    await assert.rejects(readSessionMedia(value,{customerId:'c',origin,load:()=>assert.fail()}),{code:'MEDIA_PATH_INVALID'});
  }
  assert.equal(customerMediaTarget(origin+photo,'c',origin).path,photo);
});

test('媒体续期 · 原授权过期后只重新签发相同资源并且只重试一次',async()=>{
  for(const url of [audio,photo]) {
    const renewed=url.replace('expires=1','expires=2');
    const calls=[], reads=[];
    const value=await readSessionMedia(url,{customerId:'c',origin,load(path) {
      calls.push(path);
      if(path===url)throw expired();
      return path;
    },request(path) {
      reads.push(path);
      return {recordings:[{mediaUrl:renewed.replace('recordingId=r','recordingId=z')},{mediaUrl:renewed}],
        messages:reads.length===1 ? [{imageUrl:'https://external.invalid'+renewed},{imageUrl:renewed.replace('ref=shot','ref=other')}] : [{imageUrl:renewed}],
        nextCursor:'second'};
    }});
    assert.equal(value,renewed);
    assert.deepEqual(calls,[url,renewed]);
    assert.equal(reads.length,url===photo?2:1);
  }
  let n=0;
  await assert.rejects(readSessionMedia(audio,{customerId:'c',origin,load(){n++;throw expired();},request:()=>({recordings:[{mediaUrl:audio+'2'}]})}),{code:'MEDIA_LINK_INVALID'});
  assert.equal(n,2);
  await assert.rejects(readSessionMedia(photo,{customerId:'c',origin,load(){throw Object.assign(new Error(),{code:'CUSTOMER_ACCESS_REVOKED'});},request:()=>assert.fail()}),{code:'CUSTOMER_ACCESS_REVOKED'});
});

test('H5 · 刷新后旧的聊天响应晚到也不能覆盖最新材料。内部速记与客户消息区分并按时间混排',async()=>{
  const old=Promise.withResolvers();
  let n=0;
  const list=createEvidenceList(()=>++n===1 ? old.promise : {messages:[{id:'fresh',occurredAt:'2026-12-12T09:00:00Z'}]},'c');
  const first=list.load();
  list.reset();
  await list.load();
  old.resolve({messages:[{id:'old'}]});
  await first;
  assert.deepEqual(list.state.messages.map(it=>it.id),['fresh']);
  const note={type:'follow',source:'note',at:'2026-12-12T08:00:00Z',text:'内部安排'};
  const rows=chatRows(list.state,[note,{...note,revokedAt:note.at},{...note,type:'grade'}]);
  assert.equal(rows.length,2);
  assert.equal(rows[0].note.text,'内部安排');
  assert.equal(rows[1].id,'fresh');
});
