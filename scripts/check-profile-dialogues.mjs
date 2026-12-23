// Synthetic fixtures only. --inputs exports requests for an isolated model runner.
// --score reads JSONL replies on stdin. No customer storage is opened.
import { cases, gradeCases, callCases, extraCalls } from '../tests/profile-dialogues.mjs';
import { instructions, materialTurns, segmentsFor, extractSegment, additions, fieldHints } from '../sales-inbox/customer-fact-materials.mjs';
import { allDossierFields } from '../sales-inbox/customer-dossier.mjs';
import { chatGradeInstructions, validateChatGrade } from '../sales-inbox/chat-grading.mjs';
import { speakerPrompt, speakerInstructions } from '../sales-inbox/modules/merge/speaker-analysis.mjs';
import { assessCall } from '../sales-inbox/markdown-calls.mjs';
import { readFileSync } from 'node:fs';

const jobs=[];
const at=i=>new Date(Date.UTC(2026,11,1,0,i)).toISOString();
for (const [id,expected,words] of callCases) {
  const lines=words.map((text,i)=>({text,label:i%2?'客户':'销售',side:i%2?'客户方':'我方',primary:!!(i%2),scene:'客户沟通'}));
  jobs.push({id,kind:'call',input:{instructions:speakerInstructions,context:speakerPrompt({lines},{})},
    check:result=>Boolean(assessCall(lines,result.callAssessment))===expected});
}
for(const [id,talk,grade,identity] of gradeCases) {
  const messages=talk.map(([who,text],i)=>({ref:'M'+(i+1),at:at(i),text,from:who==='S'?'销售':'客户'}));
  jobs.push({id,kind:'grade',input:{instructions:chatGradeInstructions,messages},check:result=>{
    const got=validateChatGrade(result,messages);
    return got?.grade===grade && new RegExp('('+identity+')$').test(got.identity);
  }});
}
for(const {id,kind,talk,must,not} of cases) {
  const chat=kind==='chat';
  const messages=talk.map(([who,text],i)=>({id:'m'+i,direction:who==='S'?'outgoing':'incoming',at:at(i),text}));
  const md={id:'md-test',state:'ready',kind:'markdown',occurredAt:at(0),transcript:{reviewed:true,
    segments:talk.map(([who,text])=>({text,primary:who==='C',side:who==='S'?'我方':'客户方'}))}};
  const [segment]=segmentsFor(materialTurns({id:'test'},chat?messages:[],chat?[]:[md]));
  jobs.push({id,kind:'facts',input:{instructions,evidenceOnly:true,customerContext:{fields:{...allDossierFields,...additions,...fieldHints},prior:[]},
    messages:segment.rows.map(t=>({at:t.at,ref:t.ref,text:t.text,from:chat?t.speaker:t.trusted?'MD 客户本人':t.role==='客户'?'MD 客户方其他人':'MD 我方'}))},
    check:result=>{
      const facts=extractSegment(segment,result).filter(f=>!f.action);
      const found=([field,value])=>facts.some(f=>field.test(f.field)&&value.test(f.interpretation || f.value));
      return must.every(found)&&!not.some(found);
    }});
}
for (const [id,expected,text] of extraCalls) {
  const lines=text.split('|').map((text,i)=>({text,label:'发言人'+(i%2+1),side:i%2?'客户方':'我方',primary:!!(i%2),scene:'客户沟通'}));
  jobs.push({id,kind:'holdout',input:{instructions:speakerInstructions,context:speakerPrompt({lines},{})},
    check:result=>Boolean(assessCall(lines,result.callAssessment))===expected});
}
if(process.argv.includes('--inputs')) console.log(JSON.stringify(jobs.map(({kind,input})=>({kind:kind==='holdout'?'call':kind,input}))));
else if(process.argv.includes('--score')) {
  const replies=new Map(readFileSync(0,'utf8').split(/\r?\n/).filter(l=>l.startsWith('[')).map(l=>JSON.parse(l)));
  for(const [kind,group] of Map.groupBy(jobs,j=>j.kind)) {
    const failed=group.filter(job=>{try{return !job.check(replies.get(jobs.indexOf(job)))}catch{return true}});
    console.log(kind,group.length-failed.length+'/'+group.length,failed.map(j=>j.id));
  }
} else throw Error('请选择 --inputs 或 --score');
