// Run in a fresh module graph because the real hold list is loaded once at startup.
import assert from 'node:assert/strict';
import { workerData } from 'node:worker_threads';
import { DatabaseSync } from 'node:sqlite';
import { followupPool } from '../../sales-inbox/followup-pool.mjs';
import { readMaterialMetadata } from '../../sales-inbox/modules/read-tools/readers/material-metadata.mjs';
import { salesCustomersSearch } from '../../sales-inbox/modules/brain/tools/sales-customers-search.mjs';

const {card,bindingId,expected}=workerData;
const {tenantKey,id,owner,wecom}=card;
const db=new DatabaseSync(':memory:');
db.exec(`CREATE TABLE customers(id,owner_id,version,body);
  CREATE TABLE documents(namespace,key,body);
  CREATE TABLE intake_event_facts(customer_id,tenant_key,corp_id,source_seq,state_changed,event_type);
  CREATE TABLE evidence_messages(customer_id,tenant_key,corp_id,observed_at,revoked_at,source);
  CREATE TABLE screenshot_jobs(customer_id,person_id,binding_id,tenant_key,corp_id,state,batch_id);
  CREATE TABLE employee_wecom_accounts(id INTEGER,employee_id,corp_id,status,binding_status);`);
db.prepare('INSERT INTO customers VALUES(?,?,1,?)').run(id,owner.id,JSON.stringify(card));
db.prepare("INSERT INTO employee_wecom_accounts VALUES(?,?,?,'active','verified')").run(bindingId,owner.id,wecom.corpId);
db.prepare("INSERT INTO screenshot_jobs VALUES(?,?,?,?,?,'running','batch')").run(id,owner.id,String(bindingId),tenantKey,wecom.corpId);
const storage={read:fn=>fn(db)};
const context={tenantKey,allowedPersonIds:new Set([owner.id]),asOf:'2026-12-30T01:00:00Z',actor:{},nameOf:()=>owner.name};
const deps={storage,accounts:{},sourceEnv:{},customerAccess:{snapshot:()=>({access:()=>true})}};
assert.equal(followupPool(storage)(card),expected);
const metadata=readMaterialMetadata({db,context,deps,tables:new Set(['screenshot_jobs']),companyProof:()=>({decision:'keep'})});
assert.equal(metadata.recognizingScreenshots,Number(expected));
const search=salesCustomersSearch.execute({db,context,deps,args:{limit:10,uploadState:'all'}});
assert.equal(search.data.totalMatched,Number(expected));
db.close();
