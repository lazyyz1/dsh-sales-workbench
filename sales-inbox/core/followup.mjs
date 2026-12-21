import { isSalesDelegate } from '../plugins-registry.mjs';
import { checkDepartmentException, readDepartmentException } from './archive-exception.mjs';
import { archivePolicy } from './archive-policy.mjs';
import { createCustomerFollowup } from '../customer-followup.mjs';
import { createFollowupPublisher, createFollowupFeishuTransport, parseWikiNodeToken, validateFollowupTarget, verifyWikiNodeInScope } from '../followup-feishu.mjs';
import { communicationSourcesByDate } from '../communication-review.mjs';
import { appointmentStatus } from '../appointment-review.mjs';
import { businessDate } from '../sales-daily.mjs';
import { RequestError } from './request-error.mjs';
import { readBody, reply } from './http.mjs';
import { actorId, can, canReadOwner, canWriteOwner } from './authorization.mjs';
import { meterHarnessPublication } from '../followup-harness.mjs';
import { confirmEditor } from '../followup-acl.mjs';
import { isDeepStrictEqual } from 'node:util';

export function createFollowupServices({ storage, settings, accounts, getLead, readMessages, readRecordings, lastScreenshotAt, dossiers, gradeSuggestions,
  appointmentReviews, feishuTransport, feishuConfig, originalCustomers, wecomReportTable, customerMaster,
  harness, canWrite, isSandbox, folder, now, companyIdentity, accessTokenFor, aiExecution, autoPublish, workbenchOrigin, dateFor = businessDate,
  env = settings.env, cloud = false, logger, targets, listLeads, analysisFor, gradeFor, deferred, feishuAppId }) {
  const ownerLocations = storage.doc('followup-owner-locations');
  const folderClaims = storage.doc('followup-folder-claims');
  const pendingFolders = new Map();
  const section = () => !targets || targets.legacyEnabled?.() ? 'followup' : 'feishuTargets';
  const followupConfig = () => targets ? targets.value('followup', settings.get('followup')) : settings.get('followup');
  const original = () => {
    const target = targets?.table(originalCustomers() ? 'wecom' : 'master');
    const base = target?.base || feishuConfig.base;
    const table = target?.table || (originalCustomers() ? wecomReportTable() : env.DSH_SALES_FEISHU_MASTER_TABLE);
    return { base, table, url: target?.url || feishuConfig.url, keyField: originalCustomers() ? '同步键' : '客户 ID',
      retired: targets && targets.retired(base, table).status === 'retired' };
  };
  let targetIssue = '';
  const readTarget = () => {
    targetIssue = '';
    try { return validateFollowupTarget(followupConfig(), original()); }
    catch (error) { targetIssue=error instanceof RequestError ? error.message : '飞书目标配置无法读取'; return null; }
  };
  const automatic = () => {
    const value = followupConfig();
    return value?.enabled === true && value.auto === true;
  };
  const policy = archivePolicy({env,cloud,now:now || Date.now,tenant:()=>companyIdentity()?.tenantKey,target:readTarget,
    requireHistory:followupConfig()?.autoPrepareFolders===true});
  const exception=readDepartmentException(env.DSH_SALES_ARCHIVE_EXCEPTION_FILE);
  const configurationIssue = () => {
    const target=readTarget();
    return targetIssue || policy.issue(target);
  };
  const transport = () => {
    const api = feishuTransport.application();
    return api ? createFollowupFeishuTransport(api, { accessTokenFor }) : null;
  };
  function membersFor(id) {
    const tenant = companyIdentity?.()?.tenantKey;
    const app = feishuAppId?.() || settings.env.DSH_SALES_FEISHU_APP_ID?.trim();
    const person = accounts.directory.get(id);
    if (!tenant || person?.feishu_tenant !== tenant) return [];
    const openId = app && accounts.directory.feishuOpenIdFor(id, app, tenant);
    const company = companyIdentity();
    const unionId = accounts.directory.feishuUnionIdFor(id, tenant, company.feishuProviders?.[app] ?? company.providerId);
    return [
      ...(person.feishu_user_id ? [{ member_type: 'userid', member_id: person.feishu_user_id }] : []),
      ...(openId ? [{ member_type: 'openid', member_id: openId }] : []),
      ...(unionId ? [{ member_type: 'unionid', member_id: unionId }] : []),
    ];
  }
  function ownerLocationFor(personId) {
    if (!personId) return null;
    const target = readTarget();
    const saved = ownerLocations.get(personId);
    if (saved && (!target || saved.space === target.space &&
        (saved.rootNode === target.rootNode || saved.rootNode === undefined && !target.autoPrepareFolders))) {
      return { ...saved, source: 'self' };
    }
    const adminNode = target?.parents?.[personId];
    if (adminNode) {
      return {
        personId, space: target.space, nodeToken: adminNode,
        title: adminNode, pathTitles: [target.spaceName || '客户跟进知识库', adminNode],
        url: target.origin + '/wiki/' + adminNode, source: 'admin',
      };
    }
    return null;
  }
  function claimedByMap(target) {
    const map = new Map();
    if (!target) return map;
    const peopleById = new Map(accounts.list({ includeCustomers: false }).map(p => [p.id, p.name]));
    for (const [id, nodeToken] of Object.entries(target.parents || {})) {
      if (nodeToken) map.set(nodeToken, { personId: id, name: peopleById.get(id) || id });
    }
    for (const [id, loc] of ownerLocations.entries()) {
      if (loc?.space === target.space && loc.nodeToken) {
        map.set(loc.nodeToken, { personId: id, name: peopleById.get(id) || id });
      }
    }
    return map;
  }
  function assertNodeNotClaimed(target, nodeToken, selfPersonId) {
    const claimed = claimedByMap(target).get(nodeToken);
    if (claimed && claimed.personId !== selfPersonId) {
      throw new RequestError(409, '该目录已被「' + claimed.name + '」选为个人跟进目录，请选择或新建其他目录');
    }
    if (storage.read(db=>db.prepare(`SELECT 1 FROM documents WHERE namespace='customer-followup-bindings'
      AND body->>'$.nodeToken'=? LIMIT 1`).get(nodeToken)))
      throw new RequestError(409,'客户原档案不能用作个人目录');
  }
  const normalize = text => String(text || '').normalize('NFKC').replace(/\s/g,'');
  const folderKey = (tenant,target,id) => JSON.stringify([tenant,target.space,target.rootNode,id]);
  function ensureFolder(personId, target, api, parentToken, title, authorized = () => {}, selectedBy = personId) {
    const tenant = companyIdentity()?.tenantKey;
    const key = folderKey(tenant,target,personId);
    const employee = { ...accounts.directory.get(personId) }, app = feishuAppId?.();
    if (pendingFolders.has(key)) {
      const current = pendingFolders.get(key);
      if (current.parentToken !== parentToken || current.title !== title || current.selectedBy!==selectedBy)
        throw new RequestError(409,'正在创建另一目录，请稍后核对');
      return current.task;
    }
    const previous = ownerLocationFor(personId)?.nodeToken;
    const active = () => {
      authorized();
      const person = accounts.directory.get(personId);
      if (!tenant || companyIdentity()?.tenantKey !== tenant || person?.feishu_tenant !== tenant ||
          person.status && person.status !== 'active' || person.sales_removed || person.placeholder ||
          person.sales_epoch!==employee?.sales_epoch || person.feishu_user_id!==employee?.feishu_user_id ||
          person.name!==employee?.name || app!==feishuAppId?.() ||
          accounts.officeRolesFor && !accounts.officeRolesFor(person).sales ||
          !canWrite() || readTarget()?.id !== target.id || previous !== ownerLocationFor(personId)?.nodeToken)
        throw new RequestError(409,'销售身份、目录或权限已变化，请重新核对');
    };
    const task = (async () => {
      active();
      const incoming = membersFor(personId);
      if (!incoming.length) throw new RequestError(409,'尚未核验接手人的飞书身份');
      if (parentToken) await verifyWikiNodeInScope(api,target,parentToken);
      for (const token of new Set([parentToken,target.rootNode].filter(Boolean))) {
        if (!['closed','tenant_readable'].includes(await api.linkSharing({type:'wiki',token})))
          throw new RequestError(409,'上级目录分享范围待核实，请先检查组织内只读权限');
      }
      active();
      const saved = ownerLocations.get(personId);
      if (saved?.nodeToken && saved.title === title && saved.space === target.space && saved.rootNode === target.rootNode) {
        const existing = await verifyWikiNodeInScope(api,target,saved.nodeToken);
        if ((existing.node.parent_node_token || '') === (parentToken || '')) {
          active();
          if (!await confirmEditor(api,{type:'wiki',token:saved.nodeToken},incoming,active,false))
            throw new RequestError(409,'已有个人目录，请核实编辑权限');
          return saved;
        }
      }
      // A title match prevents duplicate creation. Never grant rights to an
      // existing folder unless we have the exact creation receipt for this employee.
      const siblings = await api.children(target.space,parentToken || undefined);
      const matches = siblings.filter(n=>normalize(n.title)===normalize(title));
      if (matches.length>1 || matches.length && (matches[0].node_type!=='origin' || !matches[0].node_token))
        throw new RequestError(409,'同名目录不唯一或为快捷方式，请管理员核对原件');
      active();
      const existing = matches[0]?.node_token;
      let createdHere = false;
      let token = storage.transaction(() => {
        const prior = folderClaims.get(key);
        if (prior) {
          if (prior.parent !== parentToken || (prior.title && prior.title!==title) ||
              (!prior.token && !existing) || (prior.token && existing && prior.token!==existing))
            throw new RequestError(409,'已有建目录请求待核实，请核对原目录，勿重复创建');
          createdHere = Boolean(prior.token && prior.title===title && prior.employee===employee.feishu_user_id &&
            prior.epoch===employee.sales_epoch);
          return prior.token || existing;
        }
        if (existing) return existing;
        folderClaims.set(key,{parent:parentToken,title,at:now(),employee:employee.feishu_user_id,epoch:employee.sales_epoch});
      });
      if (!token) {
        const created = await api.createFolder(target.space,parentToken || undefined,title);
        if (!created?.node_token) throw new RequestError(502,'飞书知识库目录创建结果待核对');
        token = created.node_token;
        createdHere=true;
        folderClaims.set(key,{...folderClaims.get(key),token});
      }
      const {node,pathTitles} = await verifyWikiNodeInScope(api,target,token);
      active();
      if ((node.parent_node_token || '') !== (parentToken || '') || node.obj_type!=='docx' ||
          normalize(node.title)!==normalize(title) || !node.obj_token)
        throw new RequestError(409,'目录位置或名称发生了变化，请核对');
      assertNodeNotClaimed(target, token, personId);
      for (const resource of [{type:'wiki',token},{type:'docx',token:node.obj_token}]) {
        if (!['closed','tenant_readable'].includes(await api.linkSharing(resource)))
          throw new RequestError(409,'目录分享超出组织内只读范围或无法确认，请核对');
      }
      active();
      if (!await confirmEditor(api,{type:'wiki',token},incoming,active,createdHere))
        throw new RequestError(409,'已有个人目录，请先核实该员工的目录编辑权限');
      active();
      return storage.transaction(() => {
        assertNodeNotClaimed(target, token, personId);
        const saved = {personId,space:target.space,rootNode:target.rootNode,nodeToken:token,title:node.title || title,pathTitles,
          url:target.origin + '/wiki/' + token,selectedBy,selectedAt:new Date(now()).toISOString()};
        ownerLocations.set(personId,saved);
        if (ownerLocationFor(personId)?.nodeToken !== token) throw new RequestError(409,'个人目录保存后未生效');
        folderClaims.delete(key);
        return saved;
      });
    })().finally(() => pendingFolders.delete(key));
    pendingFolders.set(key,{task,parentToken,title,selectedBy});
    return task;
  }
  const canProvision = target => target?.auto && (target.autoPrepareFolders || target.allowSalesCreateFolder) && target.rootNode;
  function employeeFolder(id) {
    const target=readTarget();
    if (!target) return {state:'unavailable'};
    if (ownerLocationFor(id)?.nodeToken) return {state:'configured'};
    if (!target.rootNode) return {state:'unavailable'};
    return {state:folderClaims.get(folderKey(companyIdentity()?.tenantKey,target,id))?'review':'missing'};
  }
  async function prepareEmployeeFolder(id,authorized,selectedBy) {
    authorized();
    const person=accounts.directory.get(id), target=readTarget();
    if (!target?.rootNode || !canWrite() || isSandbox?.()) throw new RequestError(409,'请先核实可写的公司知识库总目录');
    if (!person?.name || person.feishu_tenant!==companyIdentity()?.tenantKey || person.status!=='active' ||
        !accounts.officeRolesFor?.(person).sales) throw new RequestError(403,'仅能为本公司在职销售准备目录');
    if (ownerLocationFor(id)?.nodeToken) return employeeFolder(id);
    const api=transport();
    if (!api) throw new RequestError(409,'飞书应用尚未配置');
    await ensureFolder(id,target,api,target.rootNode,person.name+'｜客户跟进',authorized,selectedBy);
    return employeeFolder(id);
  }
  let nextScan=0, nextIndex=0;
  async function prepareNextFolder(stopped = () => false) {
    const enabled=()=>!stopped() && !storage.readOnly && !isSandbox?.() && canWrite() &&
      readTarget()?.autoPrepareFolders && readTarget()?.rootNode && autoPublish?.() && !policy.issue();
    if (now()<nextScan || !enabled()) return;
    nextScan=now()+300000;
    const pilotOwners=policy.pilot && new Set((listLeads?.() || []).filter(lead=>policy.allowed(lead.id)).map(lead=>lead.owner?.id));
    const candidates=accounts.activeSalesMembers(companyIdentity()?.tenantKey).filter(p=>
      (!pilotOwners || pilotOwners.has(p.id)) && accounts.officeRolesFor(p).sales==='sales' && employeeFolder(p.id).state==='missing');
    if (!candidates.length) return;
    const {id}=candidates[nextIndex++%candidates.length];
    try {
      return await prepareEmployeeFolder(id,()=>{
        if (!enabled() || accounts.officeRolesFor(accounts.directory.get(id)).sales!=='sales')
          throw new RequestError(409,'自动建目录条件已变化');
      },'automatic');
    } catch { return {state:'review'}; }
  }
  let heartbeat;
  const proxyRunner = { status() {
    return heartbeat && now() - heartbeat.at < 20000 && heartbeat.ready
      ? { ready: true, bridge: true } : { ready: false, reason: '等待 Harness 任务桥连接' };
  } };
  let publisher;
  const followup = createCustomerFollowup({
    storage, getLead, readMessages, readRecordings, lastScreenshotAt, dossierFor: dossiers.view, ratingFor: gradeSuggestions.rating, listLeads, analysisFor, gradeFor, deferred,
    credentialEpoch: accounts.credentialEpoch, ownerLocationFor,
    appointmentsFor(lead, messages) {
      const saved = appointmentReviews.load();
      const acceptedDates = Object.keys(saved).filter(key => key.endsWith('|' + lead.id));
      if (!acceptedDates.length) return [];
      const days = communicationSourcesByDate(lead, dateFor, () => messages, readRecordings);
      return acceptedDates.flatMap(key => {
        const state = appointmentStatus(lead, key.slice(0, 10), days, saved);
        const item = state?.confirmation;
        if (state?.stale || !item?.scheduledAt || item.decision === 'none') return [];
        const at = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(item.scheduledAt) ? item.scheduledAt + ':00+08:00' : item.scheduledAt;
        return [{ id: item.eventId || key, at, precision: 'minute', text: item.reason || '已确认预约',
          source: item.source || '预约核验', evidence: (item.evidence || []).map(evidence => evidence.evidenceId).filter(Boolean) }];
      });
    },
    readTarget, autoEnabled:automatic, autoSince:policy.since, harness, aiExecution, autoPublish, status: () => harness?.status() || proxyRunner.status(),
    publicationBlock: (ownerId,id) => !canWrite() ? '只读验收，档案留在工作台' : configurationIssue() ? configurationIssue() :
      !policy.allowed(id) ? '已在工作台保存，等待本批开放同步' : !readTarget() ? '飞书档案位置待配置' :
      !transport() ? '飞书发布应用待配置' : !ownerLocationFor(ownerId)?.nodeToken && !canProvision(readTarget()) ?
        (readTarget().allowSalesSelfSelect ? '请先在「我的飞书档案位置」选择你在知识库中的个人目录' : '未配置当前负责销售的客户跟进目录') : '',
    publish: { isBound: id => publisher.isBound(id), run: (...args) => publisher.run(...args), tick: () => publisher.tick(),
      aclStatus: (...args) => publisher.aclStatus(...args), needsMigration: id => publisher.needsMigration(id) }, now, dateFor,
  });
  publisher = createFollowupPublisher({
    storage, source: followup.source, dateFor, readTarget, transport, ownerLocationFor, requireOwnerApproval:true,
    historyFor:policy.historyFor, publishAllowed:policy.allowed,
    departmentException(scope) {
      const tenant=companyIdentity()?.tenantKey;
      const isActive=id=>{
        const person=accounts.directory.get(id);
        return person?.status==='active' && !person.placeholder && !person.sales_removed && person.feishu_tenant===tenant;
      };
      return checkDepartmentException(exception,{...scope,tenant,isActive,api:feishuTransport.application(),
        openId:id=>membersFor(id).find(m=>m.member_type==='openid')?.member_id});
    },
    isPlaceholder(id) {
      const p=accounts.directory.get(id);
      if (!p?.placeholder || p.status!=='pending-login' || p.feishu_tenant || p.feishu_open_id ||
          p.feishu_user_id || p.feishu_union_id) return false;
      return !storage.read(db=>db.prepare(`SELECT 1 FROM people_feishu WHERE person_id=?
        UNION ALL SELECT 1 FROM people_feishu_union WHERE person_id=?
        UNION ALL SELECT 1 FROM people_feishu_user WHERE person_id=? LIMIT 1`).get(id,id,id));
    },
    recordedApproval(id,owner,version) {
      if (!storage.sqlite || !owner || !version || !accounts.officeRolesFor) return null;
      const event=storage.read(db=>db.prepare(`SELECT id,actor_id FROM people_events
        WHERE person_id=? AND type='archive-claim-approval'
          AND detail->>'$.customerId'=? AND detail->>'$.version'=? ORDER BY id DESC LIMIT 1`).get(owner,id,version));
      if (!event) return null;
      const admin=accounts.directory.get(event.actor_id);
      if (!admin || admin.status!=='active' || admin.placeholder || admin.sales_removed ||
          !admin.feishu_tenant || admin.feishu_tenant!==companyIdentity()?.tenantKey) return null;
      const roles=accounts.officeRolesFor(admin);
      return roles.sales==='admin' || isSalesDelegate(roles) ? String(event.id) : null;
    },
    customerScope:id=>({tenant:companyIdentity()?.tenantKey,corp:getLead(id)?.wecom?.corpId}),
    isCurrentMember(id) {
      const person = accounts.directory.get(id);
      const tenant = companyIdentity()?.tenantKey;
      return Boolean(tenant && person?.feishu_tenant === tenant && person.status === 'active' && !person.placeholder);
    },
    eligibleOwner(id,customerId) {
      if (deferred?.(getLead(customerId))) return false;
      if (!accounts.officeRolesFor) return true;
      const person = accounts.directory.get(id);
      const tenant = companyIdentity()?.tenantKey;
      const lead = getLead(customerId);
      return Boolean(tenant && person?.feishu_tenant === tenant && accounts.officeRolesFor(person).sales &&
        lead?.owner?.id === id && (!lead.tenantKey || lead.tenantKey === tenant));
    },
    ensureParent: async (id,target,api,check) => {
      if (!canProvision(target)) return;
      const person = accounts.directory.get(id);
      return (await ensureFolder(id,target,api,target.rootNode,(person?.name || '销售') + '｜客户跟进',check)).nodeToken;
    },
    workbenchUrlFor: id => {
      const base = typeof workbenchOrigin === 'function' ? workbenchOrigin() : '';
      return base ? base.replace(/\/$/, '') + '/sales/team?customer=' + encodeURIComponent(id) : '';
    },
    checkInput: followup.checkInput, expectedRow: id => customerMaster.originalReceipt(id), canWrite, now, membersFor, autoPublish,
    ownerFor: id => getLead(id)?.owner?.id,
    claimFor(id) {
      const lead = getLead(id);
      const claim = lead?.events?.find(e => e.type === 'handoff');
      return claim?.id || claim?.at || lead?.archiveReview?.claimEventId || null;
    },
    formerOwnersFor: id => (getLead(id)?.events || []).filter(event => event.type === 'handoff').map(event => event.fromOwner?.id),
  });

  function existingDocCount(personId) {
    const target = readTarget();
    if (!target) return 0;
    const bindings = storage.doc('customer-followup-bindings');
    return bindings.entries().filter(([key, row]) => key.endsWith('|' + target.id) && row?.owner === personId).length;
  }

  async function location(request, actor) {
    const personId = actorId(actor);
    if (!personId || !canWriteOwner(actor, personId)) throw new RequestError(403, '无权配置个人跟进档案位置');
    const target = readTarget();
    const url = new URL(request.url);
    if (request.method === 'GET') {
      if (url.searchParams.get('view') === 'tree') {
        if (!target) throw new RequestError(409, '管理员尚未配置公司客户跟进知识库');
        if (!target.allowSalesSelfSelect && !can(actor, 'settings:manage')) {
          throw new RequestError(403, '当前未开启销售自助选择目录，请联系管理员');
        }
        const api = transport();
        if (!api) throw new RequestError(409, '飞书发布应用尚未配置');
        const requestedParent = parseWikiNodeToken(url.searchParams.get('parent') || '');
        const parent = requestedParent || target.rootNode || '';
        let breadcrumb = [];
        if (parent) {
          const verified = await verifyWikiNodeInScope(api, target, parent);
          breadcrumb = verified.pathTitles;
        }
        const items = await api.children(target.space, parent || undefined);
        const claimed = claimedByMap(target);
        const nodes = items.filter(item => item.node_type === 'origin').map(item => {
          const holder = claimed.get(item.node_token);
          return {
            nodeToken: item.node_token, title: item.title || '未命名节点',
            objType: item.obj_type, hasChild: Boolean(item.has_child),
            url: target.origin + '/wiki/' + item.node_token,
            isMine: holder?.personId === personId,
            claimedByOther: Boolean(holder && holder.personId !== personId),
            ownerName: holder?.name || null,
          };
        });
        return reply(200, { space: target.space, spaceName: target.spaceName || '', rootNode: target.rootNode,
          parent: parent || null, breadcrumb, nodes });
      }
      return reply(200, {
        configured: Boolean(target),
        allowSelfSelect: Boolean(target?.allowSalesSelfSelect),
        allowCreateFolder: Boolean(target?.allowSalesCreateFolder),
        allowMove: Boolean(target?.allowMove),
        space: target ? { id: target.space, name: target.spaceName || '', rootNode: target.rootNode, origin: target.origin } : null,
        current: ownerLocationFor(personId),
        existingDocCount: existingDocCount(personId),
      });
    }

    const body = await readBody(request);
    if (!target) throw new RequestError(409, '管理员尚未配置公司客户跟进知识库');
    if (!target.allowSalesSelfSelect && !can(actor, 'settings:manage')) {
      throw new RequestError(403, '当前未开启销售自助选择目录，请联系管理员');
    }
    const api = transport();
    if (!api) throw new RequestError(409, '飞书发布应用尚未配置');
    const stamp = () => new Date(now()).toISOString();

    if (body.action === 'clear') {
      ownerLocations.delete(personId);
      return reply(200, { cleared: true, current: ownerLocationFor(personId) });
    }
    if (body.action === 'select') {
      const nodeToken = parseWikiNodeToken(body.nodeToken || body.url || '');
      if (!nodeToken) throw new RequestError(400, '请选择目录节点或粘贴有效的飞书知识库链接');
      const { node, pathTitles } = await verifyWikiNodeInScope(api, target, nodeToken);
      actor?.assertCurrent?.();
      if (nodeToken === target.rootNode || readTarget()?.id !== target.id)
        throw new RequestError(409,'请选择公司根目录下的个人目录');
      assertNodeNotClaimed(target, nodeToken, personId);
      const saved = {
        personId, space: target.space, rootNode: target.rootNode, nodeToken: node.node_token,
        title: node.title || node.node_token, pathTitles,
        url: target.origin + '/wiki/' + node.node_token,
        selectedBy: personId, selectedAt: stamp(),
      };
      ownerLocations.set(personId, saved);
      if (ownerLocationFor(personId)?.nodeToken !== saved.nodeToken) throw new RequestError(409,'未能读回个人目录');
      const migration = body.migrateExisting === true && target.allowMove
        ? await publisher.migrateOwnerDocuments(personId, node.node_token) : null;
      return reply(200, { saved: true, current: { ...saved, source: 'self' }, ...(migration && { migration }) });
    }
    if (body.action === 'create') {
      if (!target.allowSalesCreateFolder && !can(actor, 'settings:manage')) {
        throw new RequestError(403, '当前不允许新建个人目录，请在已有目录中选择');
      }
      if (!canWrite()) throw new RequestError(409, '当前为只读模式，无法在飞书创建目录');
      const parentToken = parseWikiNodeToken(body.parentToken || '') || target.rootNode || '';
      const person = accounts.list({ includeCustomers: false }).find(item => item.id === personId);
      const title = String(body.title || ((person?.name || '销售') + '｜客户跟进')).trim().slice(0, 80);
      if (!title) throw new RequestError(400, '请填写个人目录名称');
      const saved = await ensureFolder(personId,target,api,parentToken,title,()=>actor?.assertCurrent?.());
      const migration = body.migrateExisting === true && target.allowMove
        ? await publisher.migrateOwnerDocuments(personId, saved.nodeToken) : null;
      return reply(200, { created: true, current: { ...saved, source: 'self' }, ...(migration && { migration }) });
    }
    throw new RequestError(400, '不支持的目录操作');
  }

  async function configuration(request, actor = 'manager') {
    const people = accounts.list({ includeCustomers: false }).map(({ id, name }) => ({ id, name }));
    if (request.method === 'GET') {
      const target = readTarget();
      const locations = people.map(person => ({ ...person, location: ownerLocationFor(person.id) }));
      return reply(200, {
        config: followupConfig() || {}, configSource:section(), managed: Boolean(settings.deploymentManaged?.(section())),
        original: { configured: Boolean(original().base && original().table),
          table: original().table || null, keyField: original().keyField },
        people, locations,
        configurationIssue:configurationIssue(),pilot:policy.pilot,
        permissionDeniedCount: publisher.permissionDeniedCount(), targetReady: Boolean(target), transportReady: Boolean(transport()), writePermitted: canWrite(),
        runtime: harness?.status() || proxyRunner.status(),
      });
    }
    const body = await readBody(request);
    if (body.action === 'spaces') {
      const api = transport();
      if (!api) throw new RequestError(409, '请先配置飞书自建应用 App ID 和 Secret');
      const items = await api.spaces();
      return reply(200, { spaces: items.map(item => ({
        spaceId: String(item.space_id), name: item.name || item.space_id, description: item.description || '',
      })) });
    }
    if (body.action === 'tree') {
      const api = transport();
      if (!api) throw new RequestError(409, '请先配置飞书自建应用');
      const space = String(body.space || readTarget()?.space || '').trim();
      if (!space) throw new RequestError(400, '请先选择飞书知识库');
      const parent = parseWikiNodeToken(body.parent || '');
      const items = await api.children(space, parent || undefined);
      return reply(200, {
        space, parent: parent || null,
        nodes: items.filter(item => item.node_type === 'origin').map(item => ({
          nodeToken: item.node_token, title: item.title || '未命名节点',
          objType: item.obj_type, hasChild: Boolean(item.has_child),
        })),
      });
    }
    if (body.action === 'ensure-link-field') {
      const api = transport();
      const source = original();
      if (!api || !source.base || !source.table) throw new RequestError(409, '请先配置飞书应用与客户主表');
      if (!canWrite()) throw new RequestError(409, '当前为只读验收模式，无法修改飞书表结构');
      const fieldName = String(body.fieldName || followupConfig()?.linkField || '跟进纪要').trim();
      const result = await api.ensureLinkField(source, fieldName);
      return reply(200, {
        ...result,
        message: result.created
          ? '已在飞书客户主表末尾自动创建超链接列「' + result.fieldName + '」'
          : '飞书客户主表已存在「' + result.fieldName + '」字段（类型：' + result.type + '）',
      });
    }
    if (body.action === 'candidates') {
      const lead = getLead(body.id);
      if (!canReadOwner(actor, lead?.owner?.id)) throw new RequestError(403, '无权读取此客户的跟进档案');
      const target = readTarget();
      const api = transport();
      const parent = ownerLocationFor(lead?.owner?.id)?.nodeToken;
      if (!lead || !parent || !api) throw new RequestError(409, '待核对客户身份、销售目录或飞书应用');
      await verifyWikiNodeInScope(api, target, parent);
      const nodes = await api.children(target.space, parent);
      return reply(200, { candidates: nodes.filter(node => node.obj_type === 'docx' &&
        (node.title?.startsWith(lead.id + '｜') || node.title?.includes(lead.name))).slice(0, 15)
        .map(node => ({ title: node.title, nodeToken: node.node_token })), warning: '标题只供定位，请先核对客户再绑定。' });
    }
    if (body.action === 'bind') {
      const lead = getLead(body.id);
      actor.customers?.requireCustomer(lead, true);
      if (!canWriteOwner(actor, lead?.owner?.id)) throw new RequestError(403, '无权绑定此客户的跟进档案');
      if (!lead?.owner?.id) throw new RequestError(404, '找不到已分派的客户');
      const result = await publisher.bind(lead.id, lead.owner.id, body.nodeToken);
      return reply(200, { url: result.url });
    }
    if (body.action === 'check') {
      const target = readTarget();
      const api = transport();
      if (!target || !api) throw new RequestError(409, '飞书档案位置或应用未配置');
      if (target.rootNode) {
        const root = await api.node(target.rootNode);
        if (String(root?.space_id) !== target.space || root?.node_token !== target.rootNode) throw new RequestError(409, '客户跟进根节点不匹配');
      } else {
        await api.children(target.space);
      }
      for (const token of Object.values(target.parents || {})) {
        await verifyWikiNodeInScope(api, target, token);
      }
      if (target.bitableEnabled) await api.preflight(target);
      return reply(200, { checked: true, message: target.bitableEnabled
        ? '知识库目录和客户主表链接字段已读通。发布权限以实际发布回执为准。'
        : '飞书知识库目录已读通（当前未启用主表回写）。发布权限以实际发布回执为准。' });
    }
    if (body.action !== 'save' || !body.config || typeof body.config.enabled !== 'boolean') throw new RequestError(400, '档案设置格式有误');
    const allowedKeys = ['enabled', 'auto', 'autoPrepareFolders', 'allowMove', 'allowSalesSelfSelect', 'allowSalesCreateFolder',
      'space', 'spaceName', 'rootNode', 'parents', 'linkField', 'progressField', 'bitableEnabled',
      'renderMode', 'enableGraphics', 'model', 'baseUrl'];
    const config = Object.fromEntries(allowedKeys.filter(key => Object.hasOwn(body.config, key)).map(key => [key, body.config[key]]));
    validateFollowupTarget(config, original());
    const key = section();
    if (settings.deploymentManaged?.(key)) throw new RequestError(409,'档案配置由部署环境管理，未写入无效的本地副本');
    const tenant = companyIdentity()?.tenantKey;
    storage.transaction(() => {
      const group = settings.get(key);
      if (key === 'feishuTargets' && (!tenant || group?.tenantKey && group.tenantKey !== tenant ||
          group?.followup?.tenantKey && group.followup.tenantKey !== tenant))
        throw new RequestError(409,'飞书目标配置与本公司不一致');
      const value = key === 'followup' ? config : {...config,tenantKey:tenant};
      settings.setMany({[key]:key === 'followup' ? value : {...group,followup:value}});
      const effective = config.enabled ? followupConfig() : settings.get(key)?.followup ?? settings.get(key);
      if (!isDeepStrictEqual(value,effective)) throw new RequestError(409,'飞书档案配置读回不一致，请核对配置来源');
    });
    return reply(200, { saved: true, config });
  }
  let lastCheck = -Infinity, lastAlert;
  function checkHealth() {
    if (now()-lastCheck < 300000) return;
    lastCheck=now();
    const problem = configurationIssue();
    const totals = { overdue:0, review:0, failed:0 };
    for (const [id] of followup.source.files.entries()) {
      const progress=followup.progressState(id);
      if (progress?.overdue) totals.overdue++;
      if (progress?.state==='review') totals.review++;
      if (progress?.state==='failed') totals.failed++;
    }
    const message=JSON.stringify({problem,...totals});
    if ((problem || Object.values(totals).some(Boolean)) && lastAlert!==message)
      logger?.warn('[sales-inbox] 一户一档待处理',message);
    lastAlert=message;
  }
  return {
    ...followup, automatic, configuration, location, checkHealth, retryAcl:publisher.retryAcl, employeeFolder, prepareEmployeeFolder, prepareNextFolder,
    folderScope: () => [readTarget()?.id,feishuAppId?.()],
    archiveState(id,owner) {
      const state = publisher.aclStatus(id,owner);
      const progress=followup.progressState(id);
      if (progress && (!policy.allowed(id) || state && state.status!=='verified')) {
        progress.state='review';
        delete progress.url;
      }
      return { progress, departmentException:state?.departmentException, authorized:state?.authorized, status:state?.status || (publisher.isBound(id) ? 'bound' : 'unbound'),claimVersion:state?.claimVersion,
          checks:state?.checks, organizationReadable:state?.organizationReadable, at:state?.at, issues:state?.issues ?? [] };
    },
    syncLinkBackfill: customerId => publisher.syncLinkBackfill(customerId),
    model: () => followupConfig()?.model || env.DSH_SALES_FOLLOWUP_MODEL || '',
    heartbeat(ready) { heartbeat = { ready, at: now() }; },
    configured: () => Boolean(readTarget()),
  };
}
