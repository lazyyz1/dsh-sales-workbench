import { shiftBusinessDate, validBusinessDate } from '../business-clock.mjs';
import { customerLifecycle } from '../customer-lifecycle.mjs';
import { actorContext, can, canAccessOwner } from './authorization.mjs';
import { RequestError } from './request-error.mjs';

const globalMute = 'bot:mute:global';
const scopedMute = 'bot:mute:scoped';
const summaryRead = 'bot:summary:read';
const muteLayers = ['tenant', 'team'];
const muteScopes = ['global', 'owner', 'customer'];
const emptyMutes = () => ({ active: [], globalUntil: null });
const denied = '当前账号无权执行此操作。';
const retiredNotice = '首响与超时提醒考核已下线，不再支持暂停/恢复提醒或回复确认。你可以直接问我今日新增客户、重点客户跟进或日报情况。';
const clarify = '我没太确定你想查询什么，你可以直接发送「/今日汇总」，或问我「今天新增了多少客户」「重点客户有哪些逾期」「今天日报谁还没交」。';
const help = '我可以帮你查询销售数据（按你的可见权限范围）：\n1. 发送「/今日汇总」查看今日新增客户与重点客户跟进概况\n2. 直接 @我 提问（如「今天新增了多少客户」「S/A 级重点客户有哪些逾期」「今日与昨日日报上传情况」）';
const unsupportedText = '这条指令我无法执行哦。如果需要查看今日汇总、重点客户跟进或日报情况，直接告诉我即可。';

export function createFeishuBotActions({ storage, mutes: _mutes, events, accounts, load, gradeOf, getLead: _getLead,
  firstResponse: _firstResponse, followupResponse: _followupResponse, notices: _notices,
  readConfig, editable, now, dateFor, timezone: _timezone, daily = null, collection = null }) {
  const directory = accounts.directory;
  const teamsFor = id => id ? directory.access(id).teamIds ?? [] : [];
  const inTenant = (person, tenant) => person?.status === 'active' && !person.sales_removed && person.feishu_tenant === tenant;
  function actorFor(person, tenant) {
    return inTenant(person, tenant) ? actorContext(person.id, accounts.rolesFor(person), null, {
      tenantId: tenant, teamIds: teamsFor(person.id), teamsFor,
    }) : null;
  }
  function activeLead(lead, tenant) {
    return Boolean(lead?.owner?.id && (!lead.tenantKey || lead.tenantKey === tenant) &&
      !lead.wecom?.removed && !customerLifecycle(lead).isClosed && inTenant(directory.get(lead.owner.id), tenant));
  }
  function visibleSummary(actor, tenant, date) {
    const leads = load().filter(lead => activeLead(lead, tenant) && canAccessOwner(actor, lead.owner.id, summaryRead));
    const enteredLeads = leads.filter(lead => dateFor(lead.enteredAt) === date).length;
    const focusLeads = leads.filter(lead => /^[SA]$/.test(gradeOf ? gradeOf(lead) : lead.grade || ''));
    const overdueFocus = focusLeads.filter(lead => {
      const nextAt = customerLifecycle(lead).activePlan?.nextAt;
      return validBusinessDate(nextAt) && nextAt < date;
    });
    return { enteredLeads, focusLeads, overdueFocus };
  }
  function reply(event, action, outcome, text, kind = 'result') {
    events.audit(event.tenant_key, event.app_id, event.event_id, event.person_id, action, outcome);
    events.queueReply(event, kind, text);
    return outcome;
  }
  function readAction(event, actor, cfg, intent) {
    if (!can(actor, summaryRead)) return reply(event, intent.intent, 'denied', denied);
    if (intent.confidence < 0.75) return reply(event, intent.intent, 'clarify', clarify);
    const date = dateFor(now());
    const { enteredLeads, focusLeads, overdueFocus } = visibleSummary(actor, cfg.tenant, date);
    return reply(event, intent.intent, 'read',
      `${date} 销售汇总（按你的可见范围）\n新增客户 ${enteredLeads} 位，S/A 级重点客户 ${focusLeads.length} 位（逾期 ${overdueFocus.length} 位）。`);
  }
  function qaFacts(person, cfg, inGroup) {
    const actor = actorFor(person, cfg.tenant);
    if (!actor || !can(actor, summaryRead)) return null;
    const date = dateFor(now());
    const yesterday = shiftBusinessDate(date, -1);
    const { enteredLeads, focusLeads, overdueFocus } = visibleSummary(actor, cfg.tenant, date);
    let collectionSummary = [];
    try {
      const rows = collection ? collection() : [];
      collectionSummary = rows.filter(row => canAccessOwner(actor, row.ownerId, summaryRead)).slice(0, 20).map(row => ({
        name: String(row.name || directory.get(row.ownerId)?.name || row.ownerId).slice(0, 40),
        freshness: row.freshness || 'unknown',
        paired: row.paired !== false,
      }));
    } catch { collectionSummary = []; }
    let funnel = null;
    let dailyStatus = [];
    try {
      if (daily?.aggregate) {
        const agg = daily.aggregate([yesterday, date], id => canAccessOwner(actor, id, summaryRead));
        const todayRep = agg.reports?.[1];
        const yestRep = agg.reports?.[0];
        const totals = todayRep?.preview?.totals || todayRep?.metrics;
        if (totals) {
          funnel = {
            wechatAdded: totals.wechatAdded ?? 0,
            communicationConfirmed: totals.communicationConfirmed ?? 0,
            appointmentConfirmed: totals.appointmentConfirmed ?? 0,
            diagnosisConfirmed: totals.diagnosisConfirmed ?? 0,
            sales: totals.sales ?? 0,
          };
        }
        const statusText = row => row.dailyStatus || (row.receipt?.mode === 'withdrawn' ? '已撤回'
          : row.syncState === 'synced' ? '已上传' : row.hasBusiness ? '待上传' : '无业务');
        const todayMap = new Map((todayRep?.activity || []).map(r => [r.id, statusText(r)]));
        const yestMap = new Map((yestRep?.activity || []).map(r => [r.id, statusText(r)]));
        const repIds = [...new Set([...todayMap.keys(), ...yestMap.keys()])].slice(0, 20);
        dailyStatus = repIds.map(id => ({
          name: String(directory.get(id)?.name || id).slice(0, 40),
          today: todayMap.get(id) || '无业务',
          yesterday: yestMap.get(id) || '无业务',
        }));
      }
    } catch { funnel = null; dailyStatus = []; }
    return {
      date, inGroup: Boolean(inGroup),
      senderName: String(person.name || '').slice(0, 40),
      today: {
        enteredLeads,
        ...(funnel && { funnel }),
      },
      focus: {
        totalSA: focusLeads.length,
        overdueSA: overdueFocus.length,
      },
      ...(collectionSummary.length && { collection: collectionSummary }),
      ...(dailyStatus.length && { dailyReports: dailyStatus }),
    };
  }
  function decide(event, person, cfg, intent, aiReply = '') {
    const actor = actorFor(person, cfg.tenant);
    if (intent.retiredResponse) return reply(event, 'retired_response', 'ignored', retiredNotice);
    if (intent.intent === 'get_today_summary') return readAction(event, actor, cfg, intent);
    if (intent.intent === 'unsupported') return reply(event, 'unsupported', 'ignored', unsupportedText);
    if (aiReply && can(actor, summaryRead)) return reply(event, intent.intent, 'read', aiReply);
    return reply(event, intent.intent, 'read', intent.intent === 'clarify' ? clarify : help);
  }
  function unmute(body, actorId) {
    if (!editable()) throw new RequestError(409, '当前模式暂停操作');
    const cfg = readConfig();
    const actor = actorFor(actorId && directory.get(actorId), cfg.tenant);
    if (!can(actor, globalMute) && !can(actor, scopedMute)) throw new RequestError(403, denied);
    const { layer, scope, targetKey, all, revision } = body || {};
    if ((all === true && [layer, scope, targetKey, revision].some(value => value !== undefined)) ||
        (all !== true && (!muteLayers.includes(layer) || !muteScopes.includes(scope) || typeof targetKey !== 'string' ||
          !targetKey || targetKey.length > 128 || (layer === 'tenant' && scope === 'global' && targetKey !== '*'))) ||
        (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1))) throw new RequestError(400, '请核对参数范围和版本');
    return storage.read(() => ({ updated: 0, mutes: emptyMutes() }));
  }
  return { decide, unmute, viewMutes: emptyMutes, qaFacts };
}
