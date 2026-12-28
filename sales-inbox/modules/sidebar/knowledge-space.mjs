import { AsyncLocalStorage } from 'node:async_hooks';
import { bindRestrictionPolicy, readRestrictionPolicy, recordRestrictedDocuments, isRestrictedKnowledgeResource } from './restricted-knowledge-sources.mjs';
import { fingerprint } from './coach-conversations.mjs';
import { spaceReader, readIssue, hasSectionPaths } from './knowledge-reader.mjs';
import { projectKnowledge } from './pricing-source-guard.mjs';
import { buildKnowledgeIndex } from './knowledge-index.mjs';
import { parseWikiNodeToken } from '../../followup-feishu.mjs';

const token = value => typeof value==='string' && /^[a-zA-Z0-9_-]{1,160}$/.test(value);
const iso = at => new Date(at).toISOString();
const maxAge = 600_000;
const denied = reason => ({reason});

export function knowledgeScope(config,tenant,application) {
  const k=config?.knowledge, archive=config?.followup;
  const own=row=>row && (row.tenantKey ?? config.tenantKey)===tenant;
  if (!token(tenant) || config?.tenantKey && config.tenantKey!==tenant || !own(k) || k.enabled===false ||
      !token(k.space)) return denied('知识库空间或租户配置不完整');
  if (!token(application)) return denied('需要配置飞书应用身份');
  const url=URL.parse(k.url || 'https://open.feishu.cn/wiki/');
  if (url?.protocol!=='https:' || url.username || url.password) return denied('知识库链接无效');
  const root=parseWikiNodeToken(archive?.rootNode);
  if (!own(archive) || archive.space!==k.space || !token(root)) return denied('无法核实 followup.rootNode 和所属空间');
  if (![k.businessRoot,k.pendingRoot].every(token) || k.archiveRoot!==null && !token(k.archiveRoot))
    return denied('请核实 knowledge.businessRoot、pendingRoot 和 archiveRoot（确认无归档时填 null）');
  const required=[root,k.businessRoot,k.pendingRoot,...(k.archiveRoot?[k.archiveRoot]:[])];
  if (new Set(required).size!==required.length || !Array.isArray(k.excludeNodes ?? []) ||
      !(k.excludeNodes ?? []).every(token)) return denied('排除根目录重复或额外排除节点无效');
  const excluded=new Set([...required,...(k.excludeNodes ?? []),...Object.values(archive.parents || {})]);
  const table=row=>own(row) && token(row.base) && token(row.table);
  if (![config.aiTable,config.master,config.wecom].some(table) ||
      ![config.daily,config.workJournal?.dailyTable].some(table) || !Array.isArray(config.retiredTables))
    return denied('缺少可核实的客户总表、日报或 retiredTables 清单');
  for (const row of [...['master','daily','aiTable','wecom','leads','focus'].map(key=>config[key]),
    ...config.retiredTables,config.workJournal?.dailyTable,config.workJournalVerification?.dailyTable]) {
    if (!row || row.enabled===false && !row.base && !row.table) continue;
    if (!token(row.base) || !token(row.table)) return denied('业务表或退役表标识不完整');
    excluded.add(row.base);
    excluded.add(row.table);
    if (row.url) {
      const wiki=URL.parse(row.url)?.pathname.match(/^\/wiki\/([\w-]+)/)?.[1];
      if (wiki) excluded.add(wiki);
    }
  }
  // 其他已配置的业务表（包括插件的独立目标）同样按 Base 和数据表 ID 排除。
  function excludeTables(value) {
    if (!value || typeof value!=='object') return;
    if (token(value.base)) excluded.add(value.base);
    if (token(value.table)) excluded.add(value.table);
    for (const child of Object.values(value)) excludeTables(child);
  }
  excludeTables(config);
  for (const job of [config.workJournal,config.workJournalVerification]) {
    const root=job?.archive;
    if (root?.spaceId===k.space) {
      excluded.add(root.parentNodeToken);
      for (const parent of Object.values(root.employeeParents || {})) excluded.add(parent);
    }
  }
  if (![...excluded].every(token)) return denied('存在无法核实的排除标识');
  if ([k.product,k.principles,k.industry].some(key=>excluded.has(key))) return denied('知识入口与排除目标冲突');
  if (token(k.playbookRoot)) excluded.add(k.playbookRoot);
  const scope={tenant,application,space:k.space,origin:url.origin,required,excluded:[...excluded].sort(),
    product:k.product,principles:k.principles,industry:k.industry};
  // 清理链接和识别表头发生变化时，旧版快照不能证明满足当前隔离要求。
  return {...scope,key:fingerprint([2,scope])};
}

// 仅在后台取已知档案的资源标识，防止被挪到其他目录的原件进入共享索引。
function fileExclusions(storage,scope) {
  const deny=new Set(scope.excluded);
  storage.read(db=>{
    for (const row of db.prepare("SELECT body->>'$.nodeToken' node,body->>'$.documentId' doc FROM documents "+
      "WHERE namespace IN ('customer-followup-bindings','followup-owner-locations','customer-followup-create-claims')").iterate()) {
      if (row.node) deny.add(row.node);
      if (row.doc) deny.add(row.doc);
    }
  });
  return {...scope,excluded:[...deny],denied:deny};
}

// 只剔除隔离区的链接与标识，保留正式资料中介绍归档、报表等操作的说明。
function safeContent(content,scope) {
  let filtered=false;
  const url=/https?:\/\/[a-z0-9_.~:/?#@!$&'*,;=%-]+/gi;
  function restricted(part) {
    let decoded=part;
    try { decoded=decodeURIComponent(part); } catch { /* 无法解码时仍核对原始标识 */ }
    return (decoded.match(/[a-zA-Z0-9_-]+/g) || []).some(key=>scope.denied.has(key));
  }
  function clean(value) {
    if (typeof value!=='string') return value;
    // 飞书链接标识为 ASCII，紧跟在链接后面的中文说明属于正文。
    const cleaned=value.replace(url,part=>restricted(part)?'':part)
      .replace(/[a-z0-9_-]+/gi,key=>scope.denied.has(key)?'':key);
    if (cleaned!==value) {
      filtered=true;
      return cleaned.replace(/\[([^\]\n]+)\]\(\)/g,'$1');
    }
    return value;
  }
  const rows=content.rows.map(row=>({...row,section:clean(row.section),sectionPath:row.sectionPath?.map(clean),text:clean(row.text),
    firstCell:clean(row.firstCell),headers:row.headers?.map(clean),cells:row.cells?.map(clean)}));
  return filtered ? {...content,rows,unsupported:[...new Set([...content.unsupported,'已隐藏受限目录引用'])]} : content;
}

export function createCoachKnowledge({storage,config,tenant,application,app,now=Date.now,sleep}) {
  // Observe metadata during discovery only. Never descend into a denied directory to find aliases.
  let discovery;
  const reader=spaceReader({now,sleep,app:()=>discovery ? {
    async authorized(path,options) {
      const state=discovery;
      const response=await app().authorized(path,options);
      if (recordRestrictedDocuments(state.policy,response?.data?.items ?? [])) state.changed=true;
      return response;
    }
  } : app()});
  // GET projections memoize settings until the request ends. Read only the two configuration
  // getters in the service's construction context. Keep all authorization and DB work in the caller.
  const outsideRequest=AsyncLocalStorage.snapshot();
  const liveConfig=()=>outsideRequest(()=>({settings:config(),owner:tenant()}));
  function policyNow({settings,owner}=liveConfig()) {
    const knowledge=settings?.knowledge;
    const own=(!settings?.tenantKey || settings.tenantKey===owner) && (knowledge?.tenantKey ?? settings?.tenantKey)===owner;
    return readRestrictionPolicy(storage,owner,own ? knowledge : undefined);
  }
  bindRestrictionPolicy(app,policyNow);
  function scopeNow() {
    const {settings,owner}=liveConfig();
    const policy=policyNow({settings,owner});
    if (!policy.ok) return denied('无法核实知识隔离范围');
    const scope=knowledgeScope(settings,owner,app() ? application() : null);
    if (!scope.key || !policy.active) return {...scope,policy};
    return {...scope,policy,excluded:[...new Set([...scope.excluded,...policy.denied])],
      key:fingerprint([3,scope.key,policy.version,policy.configDigest])};
  }
  function safeSnapshot(data,scope) {
    if (!scope.policy.active) return data;
    // Products have no URL once inferred. Remove the whole source before constructing any index.
    const pages=data.pages.filter(page=>token(page.key) && token(page.object) &&
      !isRestrictedKnowledgeResource(scope.policy,page));
    return {...data,pages};
  }
  let cache,flight,controller,checkedAt=-Infinity;
  function restore(scope) {
    if (!scope.key) return;
    if (cache?.key===scope.key) return cache;
    const saved=storage.read(db=>db.prepare('SELECT body FROM coach_knowledge_snapshot WHERE id=1 AND scope=?').get(scope.key));
    if (saved) {
      const data=safeSnapshot(JSON.parse(saved.body),scope);
      cache={key:scope.key,data,index:buildKnowledgeIndex(data.pages,scope)};
      return cache;
    }
  }
  function publish(scope,data) {
    if (controller.signal.aborted || scopeNow().key!==scope.key) return;
    data=safeSnapshot(data,scope);
    const index=buildKnowledgeIndex(data.pages,scope);
    const body=JSON.stringify(data);
    const written=storage.transaction(()=>{
      if (controller.signal.aborted || scopeNow().key!==scope.key) return false;
      storage.read(db=>db.prepare('INSERT OR REPLACE INTO coach_knowledge_snapshot VALUES (1,?,?)').run(scope.key,body));
      return true;
    });
    if (written) cache={key:scope.key,data,index};
  }
  async function refresh(scope,retry=true) {
    const before=restore(scope)?.data;
    const previous=new Map((before?.pages || []).map(page=>[page.key,page]));
    const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(150000)]);
    const started=now();
    try {
      scope=fileExclusions(storage,scope);
      const state={policy:scope.policy,changed:false};
      if (scope.policy.active) discovery=state;
      let discovered;
      try { discovered=await reader.discover(scope,signal); }
      finally { discovery=undefined; }
      if (state.changed) {
        const next=scopeNow();
        if (retry && next.key && !signal.aborted) return refresh(next,false);
        return;
      }
      const {nodes,issues}=discovered;
      const pages=[];
      for (const node of nodes) {
        signal.throwIfAborted();
        const prior=previous.get(node.key);
        const same=prior && prior.object===node.object && prior.type===node.type;
        const reuse=same && !prior.stale && node.edited && node.edited===prior.edited && now()-prior.checked<120000 &&
          (node.type!=='docx' || hasSectionPaths(prior.content));
        let content;
        try {
          // 没有可靠编辑时间的表每轮重读。即使时间戳未变也定期复查权限及版本。
          if (reuse) content=prior.content;
          else content=await reader.read(node,same && !prior.stale ? prior.content : null,signal,scope);
        } catch(error) {
          const issue=readIssue(error,node.type);
          issues.push({title:node.path,type:node.type,...issue});
          if (issue.temporary && same && prior.path===node.path && now()-prior.at<maxAge) {
            pages.push({...prior,stale:true});
          }
          continue;
        }
        content=safeContent(content,scope);
        if (content.unsupported.length) issues.push({title:node.path,type:node.type,reason:'存在无法读取的内容',parts:content.unsupported});
        pages.push({...node,content,checked:reuse ? prior.checked : now(),at:reuse ? prior.at : now()});
      }
      signal.throwIfAborted();
      publish(scope,{pages,issues,at:started,attempt:started});
    } catch(error) {
      if (controller.signal.aborted) return;
      const issue=readIssue(error,'wiki');
      // 目录归属、权限或排除边界有疑问时不回退。网络故障仅使用同一配置的限时快照。
      const fallback=issue.temporary && scope.denied && before?.at!=null && started-before.at<maxAge;
      const pages=fallback ? before.pages.filter(page=>!scope.denied.has(page.key) && !scope.denied.has(page.object)) : [];
      publish(scope,{pages,at:fallback ? before.at : null,attempt:started,
        stale:!!fallback,issues:[issue,...(fallback ? before.issues.filter(i=>i.title) : [])]});
    }
  }
  function sync(force=false) {
    if (flight) return flight;
    if (storage.readOnly) return;
    const scope=scopeNow();
    if (!scope.key || !force && now()-checkedAt<60000 && cache?.key===scope.key) return;
    checkedAt=now();
    controller=new AbortController();
    flight=refresh(scope).finally(()=>{flight=undefined;});
    return flight;
  }
  function current() {
    const scope=scopeNow();
    const saved=restore(scope);
    if (!saved) return {status:{state:scope.key?'pending':'unconfigured',issues:[{reason:scope.reason || '等待首次同步'}]}};
    const {data}=saved;
    if (data.pages.some(p=>p.stale && now()-p.at>=maxAge)) {
      data.pages=data.pages.filter(p=>!p.stale || now()-p.at<maxAge);
      saved.index=buildKnowledgeIndex(data.pages,scope);
    }
    const expired=data.at==null || now()<data.at || now()-data.at>=maxAge;
    const staleAll=!!data.stale || now()-data.at>=300000;
    const stale=staleAll || data.pages.some(p=>p.stale);
    const status={state:expired?'failed':stale?'stale':data.issues.length?'partial':'ready',
      syncedAt:data.at!=null ? iso(data.pages.reduce((min,p)=>Math.min(min,p.at),data.at)) : null,
      attemptedAt:iso(data.attempt),pages:data.pages.length,issues:data.issues,
      tables:data.pages.flatMap(p=>(p.content.counts || []).map(t=>({title:p.path,...t,stale:staleAll || !!p.stale})))};
    const allowed=row=>!isRestrictedKnowledgeResource(scope.policy,row);
    return {index:expired?null:saved.index,status,staleAll,tenant:scope.tenant,allowed};
  }
  function load(input,options={}) {
    const {index,status,staleAll,tenant,allowed}=current();
    const sync={state:status.state,syncedAt:status.syncedAt ?? null};
    if (!index) return {candidates:[],status:status.state==='unconfigured'?'unconfigured':'failed',sync,
      ...(config()?.knowledge && {hit:false})};
    // 时效是展示时的判断，不写入段落指纹。个别页临时失败时不影响其他刚核实的报价。
    const mark=item=>status.state==='stale' ? projectKnowledge(item,{...item,priceStale:staleAll || !!item.stale},{tenantKey:tenant}) : item;
    if (options.reviewUrls) return {candidates:index.review([...options.reviewUrls].filter(allowed)).filter(allowed).map(mark),sync};
    const result=index.search(input.messages,options.coach);
    const candidates=result.candidates.filter(allowed);
    const selected=new Set(candidates.map(k=>k.url+'#'+k.paragraphHash));
    const evidence=staleAll || result.privateQuery ? [] :
      index.evidence.filter(k=>allowed(k) && !selected.has(k.url+'#'+k.paragraphHash));
    return {...result,candidates:candidates.map(mark),evidence,priceCatalog:index.products.filter(allowed),sync,readCount:status.pages,failedCount:status.issues.length,
      status:status.state==='stale'?'partial':result.hit?'matched':'no-match'};
  }
  load.catalog=()=>{
    const {index,allowed}=current();
    return index?.products.filter(allowed) ?? [];
  };
  return {load,sync,status:()=>current().status,stop:()=>controller?.abort()};
}
