// Offline only. Both inputs must be immutable SQLite snapshots made via VACUUM INTO.
// Optional output is the protected historical index for Core, never a live database.
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { realpathSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { archiveCandidates, archiveDecision, buildArchiveHistory, historyMatches } from '../sales-inbox/followup-recovery.mjs';

export function previewRecovery(db, history, until, nodes) {
  const rows=archiveCandidates(db,history.tenant,history.since,until);
  const byKey=db.prepare("SELECT body->>'$.documentId' doc FROM documents WHERE namespace=? AND instr(key,?)=1");
  const card=db.prepare("SELECT body->>'$.name' name FROM customers WHERE id=?");
  return rows.map(row=>{
    const current=byKey.all('customer-followup-bindings',row.id+'|').map(x=>x.doc);
    const uncertain=!current.length && !!byKey.get('customer-followup-create-claims',row.id+'|');
    const matches=nodes && historyMatches(history,row.id,card.get(row.id).name,nodes);
    const action=archiveDecision(history,row,{current,uncertain,matches,complete:!!nodes});
    const {id,corp,...stats}=row;
    return { suffix:id.slice(-6),...stats,action };
  });
}

export function runPreview(v) {
  const open=file=>{
    if (realpathSync(resolve(file)).replaceAll('\\','/').startsWith('/var/lib/dsh-sales/data/')) throw Error('仅可核查副本');
    const db=new DatabaseSync(file,{readOnly:true});
    try {
      if (db.prepare('pragma quick_check').get().quick_check!=='ok') throw Error('副本未通过一致性核查');
      return db;
    } catch (error) {
      try { db.close(); } finally { throw error; }
    }
  };
  let before, current;
  try {
    before=open(v.before);
    current=open(v.snapshot);
    const history=buildArchiveHistory(before,{tenant:v.tenant,space:v.space,rootNode:v.root,oldRoot:v['old-root'],since:v.since});
    if (!history.count) throw Error('历史绑定为空，禁止初始化');
    const rows=previewRecovery(current,history,v.until);
    // No remote inventory is passed on the CLI. Show reservations only, never authorize creation from missing matches.
    console.log(JSON.stringify({dryRun:true,bindings:history.count,remoteChecked:false,rows},null,2));
    if (v['index-output']) writeFileSync(v['index-output'],JSON.stringify(history),{mode:0o600,flag:'wx'});
  } finally {
    try { before?.close(); } finally { current?.close(); }
  }
}

if (import.meta.main) {
  const options=Object.fromEntries(['before','snapshot','tenant','space','root','old-root','since','until','index-output'].map(k=>[k,{type:'string'}]));
  const {values:v}=parseArgs({options});
  for (const key of Object.keys(options)) if (key!=='index-output' && !v[key]) throw Error('缺少参数 --'+key);
  runPreview(v);
}
