import { createCustomerFollowup } from '../customer-followup.mjs';
import { createFollowupTestPublication } from '../followup-test-publication.mjs';
import { createFollowupPublisher, createFollowupFeishuTransport, validateFollowupTarget } from '../followup-feishu.mjs';
import { communicationSourcesByDate } from '../communication-review.mjs';
import { appointmentStatus } from '../appointment-review.mjs';
import { businessDate } from '../sales-daily.mjs';
import { RequestError } from './request-error.mjs';
import { readBody, reply } from './http.mjs';
import { canReadOwner } from './authorization.mjs';
import { meterHarnessPublication } from '../followup-harness.mjs';

export function createFollowupServices({ storage, settings, accounts, getLead, readMessages, readRecordings, dossiers, gradeSuggestions,
  appointmentReviews, feishuTransport, feishuConfig, originalCustomers, wecomReportTable, customerMaster,
  harness, canWrite, isSandbox, folder, now, companyIdentity, accessTokenFor, aiExecution, autoPublish, dateFor = businessDate,
  env = settings.env }) {
  const original = () => ({
    base: feishuConfig.base, table: originalCustomers() ? wecomReportTable() : env.DSH_SALES_FEISHU_MASTER_TABLE,
    keyField: originalCustomers() ? '同步键' : '客户 ID', url: feishuConfig.url,
  });
  const readTarget = () => {
    try { return validateFollowupTarget(settings.get('followup'), original()); }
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
  let heartbeat;
  const proxyRunner = { status() {
    return heartbeat && now() - heartbeat.at < 20000 && heartbeat.ready
      ? { ready: true, bridge: true } : { ready: false, reason: '等待 Harness 任务桥连接' };
  } };
  let publisher;
  const testPublication = createFollowupTestPublication({
    storage, folder, harness: meterHarnessPublication(harness, aiExecution), now, env,
    readConfig: () => isSandbox() ? null : settings.get('followupTest'),
    readOriginal: original, expectedRow: id => customerMaster.originalReceipt(id),
    checkInput: id => followup.checkInput(id),
    readSnapshot(id) {
      const file = followup.source.files.get(id);
      if (!file?.version || followup.checkInput(id)?.inputVersion !== file.inputVersion) return null;
      return followup.source.versions.get(id + '|' + file.version);
    },
  });
  const followup = createCustomerFollowup({
    storage, getLead, readMessages, readRecordings, dossierFor: dossiers.view, ratingFor: gradeSuggestions.rating,
    credentialEpoch: accounts.credentialEpoch,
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
    readTarget, harness, testPublication, aiExecution, autoPublish, status: () => harness?.status() || proxyRunner.status(),
    publicationBlock: () => !canWrite() ? '只读验收，档案留在工作台' : !readTarget() ? '飞书档案位置待配置' :
      !transport() ? '飞书发布应用待配置' : '',
    publish: { run: (...args) => publisher.run(...args), tick: () => publisher.tick(),
      aclStatus: (...args) => publisher.aclStatus(...args), needsMigration: id => publisher.needsMigration(id) }, now, dateFor,
  });
  publisher = createFollowupPublisher({ storage, source: followup.source, readTarget, transport,
    checkInput: followup.checkInput, expectedRow: id => customerMaster.originalReceipt(id), canWrite, now, membersFor, autoPublish,
    ownerFor: id => getLead(id)?.owner?.id,
    formerOwnersFor: id => (getLead(id)?.events || []).filter(event => event.type === 'handoff').map(event => event.fromOwner?.id) });

  async function configuration(request, actor = 'manager') {
    if (request.method === 'GET') {
      return reply(200, { config: settings.get('followup') || {}, original: { configured: Boolean(original().base && original().table),
        table: original().table || null, keyField: original().keyField }, people: accounts.list({ includeCustomers: false }).map(({ id, name }) => ({ id, name })),
      targetReady: Boolean(readTarget()), transportReady: Boolean(transport()), writePermitted: canWrite(),
      runtime: harness?.status() || proxyRunner.status() });
    }
    const body = await readBody(request);
    if (body.action === 'candidates') {
      const lead = getLead(body.id);
      if (!canReadOwner(actor, lead?.owner?.id)) throw new RequestError(403, '无权读取此客户的跟进档案');
      const target = readTarget();
      const api = transport();
      const parent = target?.parents[lead?.owner?.id];
      if (!lead || !parent || !api) throw new RequestError(409, '待核对客户身份、销售目录或飞书应用');
      const directory = await api.node(parent);
      if (directory?.parent_node_token !== target.rootNode || String(directory.space_id) !== target.space) {
        throw new RequestError(409, '销售目录与客户跟进根节点不匹配');
      }
      const nodes = await api.children(target.space, parent);
      return reply(200, { candidates: nodes.filter(node => node.obj_type === 'docx' &&
        (node.title?.startsWith(lead.id + '｜') || node.title?.includes(lead.name))).slice(0, 15)
        .map(node => ({ title: node.title, nodeToken: node.node_token })), warning: '标题只供定位，请先核对客户再绑定。' });
    }
    if (body.action === 'bind') {
      const lead = getLead(body.id);
      if (!canReadOwner(actor, lead?.owner?.id)) throw new RequestError(403, '无权绑定此客户的跟进档案');
      if (!lead?.owner?.id) throw new RequestError(404, '找不到已分派的客户');
      const result = await publisher.bind(lead.id, lead.owner.id, body.nodeToken);
      return reply(200, { url: result.url });
    }
    if (body.action === 'check') {
      const target = readTarget();
      const api = transport();
      if (!target || !api) throw new RequestError(409, '飞书档案位置或应用未配置');
      const root = await api.node(target.rootNode);
      if (String(root?.space_id) !== target.space || root?.node_token !== target.rootNode) throw new RequestError(409, '客户跟进根节点不匹配');
      for (const token of Object.values(target.parents)) {
        if ((await api.node(token))?.parent_node_token !== target.rootNode) throw new RequestError(409, '销售目录不在客户跟进根节点下');
      }
      await api.preflight(target);
      return reply(200, { checked: true, message: '目录和原表字段已读通。发布权限以实际发布回执为准。' });
    }
    if (body.action !== 'save' || !body.config || typeof body.config.enabled !== 'boolean') throw new RequestError(400, '档案设置格式有误');
    const config = Object.fromEntries(['enabled', 'auto', 'allowMove', 'space', 'rootNode', 'parents', 'linkField', 'progressField', 'baseUrl']
      .filter(key => Object.hasOwn(body.config, key)).map(key => [key, body.config[key]]));
    validateFollowupTarget(config, original());
    settings.setMany({ followup: config });
    return reply(200, { saved: true, config });
  }
  return { ...followup, configuration, heartbeat(ready) { heartbeat = { ready, at: now() }; }, configured: () => Boolean(readTarget()) };
}
