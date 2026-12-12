import { createCustomerFollowup } from '../customer-followup.mjs';
import { createFollowupPublisher, createFollowupFeishuTransport, parseWikiNodeToken, validateFollowupTarget, verifyWikiNodeInScope } from '../followup-feishu.mjs';
import { communicationSourcesByDate } from '../communication-review.mjs';
import { appointmentStatus } from '../appointment-review.mjs';
import { businessDate } from '../sales-daily.mjs';
import { RequestError } from './request-error.mjs';
import { readBody, reply } from './http.mjs';
import { actorId, can, canReadOwner, canWriteOwner } from './authorization.mjs';
import { meterHarnessPublication } from '../followup-harness.mjs';

export function createFollowupServices({ storage, settings, accounts, getLead, readMessages, readRecordings, lastScreenshotAt, dossiers, gradeSuggestions,
  appointmentReviews, feishuTransport, feishuConfig, originalCustomers, wecomReportTable, customerMaster,
  harness, canWrite, isSandbox, folder, now, companyIdentity, accessTokenFor, aiExecution, autoPublish, workbenchOrigin, dateFor = businessDate,
  env = settings.env, targets, listLeads, analysisFor, gradeFor, deferred }) {
  const ownerLocations = storage.doc('followup-owner-locations');
  const followupConfig = () => targets ? targets.value('followup', settings.get('followup')) : settings.get('followup');
  const original = () => {
    const target = targets?.table(originalCustomers() ? 'wecom' : 'master');
    const base = target?.base || feishuConfig.base;
    const table = target?.table || (originalCustomers() ? wecomReportTable() : env.DSH_SALES_FEISHU_MASTER_TABLE);
    return { base, table, url: target?.url || feishuConfig.url, keyField: originalCustomers() ? '同步键' : '客户 ID',
      retired: targets && targets.retired(base, table).status === 'retired' };
  };
  const readTarget = () => {
    try { return validateFollowupTarget(followupConfig(), original()); }
    catch { return null; }
  };
  const transport = () => {
    const api = feishuTransport.application();
    return api ? createFollowupFeishuTransport(api, { accessTokenFor }) : null;
  };
  function membersFor(id) {
    const tenant = companyIdentity?.()?.tenantKey;
    const app = settings.env.DSH_SALES_FEISHU_APP_ID?.trim();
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
    if (saved && (!target || saved.space === target.space)) {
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
    readTarget, harness, aiExecution, autoPublish, status: () => harness?.status() || proxyRunner.status(),
    publicationBlock: ownerId => !canWrite() ? '只读验收，档案留在工作台' : !readTarget() ? '飞书档案位置待配置' :
      !transport() ? '飞书发布应用待配置' : !ownerLocationFor(ownerId)?.nodeToken ?
        (readTarget().allowSalesSelfSelect ? '请先在「我的飞书档案位置」选择你在知识库中的个人目录' : '未配置当前负责销售的客户跟进目录') : '',
    publish: { isBound: id => publisher.isBound(id), run: (...args) => publisher.run(...args), tick: () => publisher.tick(),
      aclStatus: (...args) => publisher.aclStatus(...args), needsMigration: id => publisher.needsMigration(id) }, now, dateFor,
  });
  publisher = createFollowupPublisher({
    storage, source: followup.source, dateFor, readTarget, transport, ownerLocationFor,
    workbenchUrlFor: id => {
      const base = typeof workbenchOrigin === 'function' ? workbenchOrigin() : '';
      return base ? base.replace(/\/$/, '') + '/sales/team?customer=' + encodeURIComponent(id) : '';
    },
    checkInput: followup.checkInput, expectedRow: id => customerMaster.originalReceipt(id), canWrite, now, membersFor, autoPublish,
    ownerFor: id => getLead(id)?.owner?.id,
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
      assertNodeNotClaimed(target, nodeToken, personId);
      const saved = {
        personId, space: target.space, nodeToken: node.node_token,
        title: node.title || node.node_token, pathTitles,
        url: target.origin + '/wiki/' + node.node_token,
        selectedBy: personId, selectedAt: stamp(),
      };
      ownerLocations.set(personId, saved);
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
      let parentTitles = [];
      if (parentToken) {
        const verified = await verifyWikiNodeInScope(api, target, parentToken);
        parentTitles = verified.pathTitles;
      }
      const person = accounts.list({ includeCustomers: false }).find(item => item.id === personId);
      const title = String(body.title || ((person?.name || '销售') + '｜客户跟进')).trim().slice(0, 80);
      if (!title) throw new RequestError(400, '请填写个人目录名称');
      const created = await api.createFolder(target.space, parentToken || undefined, title);
      if (!created?.node_token) throw new RequestError(502, '飞书知识库目录创建结果待核对');
      // Best-effort grant edit/container permission to this salesperson on their newly created folder
      const incoming = membersFor(personId);
      if (incoming.length && typeof api.grant === 'function') {
        try { await api.grant({ type: 'wiki', token: created.node_token }, incoming[0], false); }
        catch { /* App collaborator permission may already inherit via wiki space membership. */ }
      }
      const saved = {
        personId, space: target.space, nodeToken: created.node_token,
        title: created.title || title, pathTitles: [...parentTitles, created.title || title],
        url: target.origin + '/wiki/' + created.node_token,
        selectedBy: personId, selectedAt: stamp(),
      };
      ownerLocations.set(personId, saved);
      const migration = body.migrateExisting === true && target.allowMove
        ? await publisher.migrateOwnerDocuments(personId, created.node_token) : null;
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
        config: followupConfig() || {},
        original: { configured: Boolean(original().base && original().table),
          table: original().table || null, keyField: original().keyField },
        people, locations,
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
      const fieldName = String(body.fieldName || settings.get('followup')?.linkField || '跟进纪要').trim();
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
    const allowedKeys = ['enabled', 'auto', 'allowMove', 'allowSalesSelfSelect', 'allowSalesCreateFolder',
      'space', 'spaceName', 'rootNode', 'parents', 'linkField', 'progressField', 'bitableEnabled',
      'renderMode', 'enableGraphics', 'model', 'baseUrl'];
    const config = Object.fromEntries(allowedKeys.filter(key => Object.hasOwn(body.config, key)).map(key => [key, body.config[key]]));
    validateFollowupTarget(config, original());
    settings.setMany({ followup: config });
    return reply(200, { saved: true, config });
  }
  return {
    ...followup, configuration, location,
    syncLinkBackfill: customerId => publisher.syncLinkBackfill(customerId),
    model: () => settings.get('followup')?.model || env.DSH_SALES_FOLLOWUP_MODEL || '',
    heartbeat(ready) { heartbeat = { ready, at: now() }; },
    configured: () => Boolean(readTarget()),
  };
}
