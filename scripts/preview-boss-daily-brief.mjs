// Offline preview only. No Core startup, session issuance, jobs or publication adapters.
import { readFileSync, realpathSync } from 'node:fs';
import { dirname } from 'node:path';
import { constants as sqlite } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { requireCopy, readonlyCopyPath, withReadonlyCopy, checkReadOnly, authorizeRead,
  inspectIntake, resolveRoster } from './verify-boss-4a-cohort.mjs';
import { createWorkbench } from '../sales-inbox/store/index.mjs';
import { briefPeriod, buildBossDailyBrief, buildBossDailyBriefCard, formatBossDailyBriefText }
  from '../sales-inbox/modules/brain/daily-brief.mjs';

function protect(db) {
  const guard = { forbiddenReads:0, deniedOperations:0 };
  db.setAuthorizer((action,table,column) => {
    const read = action === sqlite.SQLITE_READ;
    const sensitive = read && (/^(?:private_reviews|coach_chat_turns|brain_turns|sales_playbook_)/i.test(table) ||
      /^evidence_messages$/i.test(table) && /^content$/i.test(column) ||
      /^directives$/i.test(table) && /^(instruction|receipt_text|context_label|restriction_snapshot_json)$/i.test(column));
    const decision = sensitive ? sqlite.SQLITE_DENY : authorizeRead(action,table,column);
    if (decision === sqlite.SQLITE_DENY) {
      if (read) guard.forbiddenReads++;
      else guard.deniedOperations++;
    }
    return decision;
  });
  checkReadOnly(db);
  return guard;
}

// Dedicated, already-open read-only transaction. Leave the authorizer installed until close.
export async function previewBossDailyBriefSnapshot({ db, office, tenantKey, configuredCorps = [],
  bossId, bossPersonId, at, asOf, date, businessDate, allowReadonlyCopy = false }) {
  readonlyCopyPath(db.location(),allowReadonlyCopy);
  if (!db.isTransaction) throw new Error('READ_ONLY');
  const guard = protect(db);
  const period = briefPeriod(at ?? asOf ?? Date.now(), date ?? businessDate);
  const id = bossId ?? bossPersonId;
  if (typeof id !== 'string' || !/^P-[\w-]{1,120}$/.test(id) || (bossPersonId && id !== bossPersonId) ||
      !Array.isArray(configuredCorps) || !configuredCorps.every(c => typeof c === 'string' && c.trim()))
    throw new Error('CONTEXT');
  const tables = new Set(db.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all().map(r => r.name));
  if (!['people','employee_wecom_accounts','documents'].every(name => tables.has(name))) throw new Error('CONTEXT');
  const storage = createWorkbench(dirname(db.location()),null,{ sqlite:true, previewOnly:true, log:() => {} });
  const brief = storage.runOn(db,() => {
    const roster = resolveRoster(storage,{ tenantKey, office, bossId:id },() => period.at);
    const { checkpoint, coverage } = inspectIntake(db,tenantKey,period.at,period.window);
    const { covered, paused, fresh, continuous, complete } = coverage;
    return buildBossDailyBrief({ db, storage, tenantKey, configuredCorps, tables, ...period, ...roster,
      intake:{ covered, paused, fresh, continuous, complete }, checkpoint });
  });
  checkReadOnly(db);
  const totalChanges = db.prepare('SELECT total_changes() n').get().n;
  if (totalChanges || guard.forbiddenReads || guard.deniedOperations || !db.isTransaction) throw new Error('READ_ONLY');
  Object.assign(brief.meta,{ totalChanges, forbiddenReads:guard.forbiddenReads });
  return brief;
}

export async function previewBossDailyBriefCopy({ dbPath, allowReadonlyCopy = false, ...input }) {
  return withReadonlyCopy(dbPath,allowReadonlyCopy,db => previewBossDailyBriefSnapshot({ ...input, db, allowReadonlyCopy }));
}

function readConfig(v) {
  const file = v.config ?? v['office-json'];
  if (v.config !== undefined ? v.tenant !== undefined || v['office-json'] !== undefined : !v.tenant || !file)
    throw new Error('CONTEXT');
  requireCopy(file);
  const path = realpathSync(file);
  requireCopy(path);
  const config = JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,''));
  const office = v.config ? config.office : config.office ?? config;
  const tenants = [v.tenant,config.company?.tenantKey,config.tenantKey,office?.salesGovernance?.tenantKey]
    .filter(t => t !== undefined);
  const owned = config.worker?.intakeMaster?.ownedCorpIds ?? config.intakeMaster?.ownedCorpIds ?? config.configuredCorps ?? [];
  if (new Set(tenants).size !== 1 || !Array.isArray(owned)) throw new Error('CONTEXT');
  const primary = config.worker?.corpId ?? config.wecom?.corpId ?? config.wecomLogin?.corpId ?? config.corpId;
  return { office, tenantKey:tenants[0], configuredCorps:[...new Set(primary ? [primary,...owned] : owned)] };
}

const errors = {
  COPY_REQUIRED:'请指定独立的 SQLite 副本', COPY_CHANGED:'预览期间副本发生变化', READ_ONLY:'只读校验失败',
  INVALID_AT:'--at 需要带时区的 ISO 时间', INVALID_DATE:'--date 需要有效的 YYYY-MM-DD 日期',
  BUSINESS_DAY_NOT_COMPLETED:'拒绝未来或尚未到北京时间 22:00 的业务日',
  CONTEXT:'请核验租户、老板显式角色、在职状态和销售资格',
  USAGE:'用法 --db snapshot.sqlite (--config core.json 或 --office-json office.json --tenant 租户) --boss-id P-编号 [--date YYYY-MM-DD] [--at ISO] [--allow-readonly-copy] [--json 或 --card]',
  PREVIEW_ERROR:'无法读取副本或配置，请核对文件与数据结构',
};

export async function main(args = process.argv.slice(2)) {
  try {
    const string = { type:'string' }, flag = { type:'boolean' };
    const { values:v, tokens } = parseArgs({ args, tokens:true, options:{
      db:string, config:string, tenant:string, 'office-json':string, 'boss-id':string, date:string, at:string,
      'allow-readonly-copy':flag, json:flag, card:flag,
    } });
    if (!v.db || !v['boss-id'] || v.json && v.card || new Set(tokens.map(t => t.name)).size !== tokens.length)
      throw new Error('USAGE');
    const brief = await previewBossDailyBriefCopy({ dbPath:v.db, ...readConfig(v), bossId:v['boss-id'],
      date:v.date, at:v.at, allowReadonlyCopy:v['allow-readonly-copy'] });
    console.log(v.card ? JSON.stringify(buildBossDailyBriefCard(brief)) : v.json ? JSON.stringify(brief)
      : formatBossDailyBriefText(brief));
    return 0;
  } catch (error) {
    const issue = Object.hasOwn(errors,error.message) ? error.message :
      error.code?.startsWith('ERR_PARSE_ARGS') ? 'USAGE' : 'PREVIEW_ERROR';
    if (args.includes('--json')) console.log(JSON.stringify({ issue, message:errors[issue] }));
    else console.error(issue,errors[issue]);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await main();
