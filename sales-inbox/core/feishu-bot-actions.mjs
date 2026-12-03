import { randomBytes } from 'node:crypto';
import { shiftBusinessDate } from '../business-clock.mjs';
import { customerLifecycle } from '../customer-lifecycle.mjs';
import { groupTimeoutType, validChatId } from '../feishu-notify.mjs';
import { quotedReplyPhrase } from '../feishu-bot-intent.mjs';
import { wecomBindingStatus } from '../people.mjs';
import { muteLayers, muteScopes } from '../store/notification-mutes.mjs';
import { actorContext, can, canAccessOwner } from './authorization.mjs';
import { RequestError } from './request-error.mjs';

const globalMute = 'bot:mute:global';
const scopedMute = 'bot:mute:scoped';
const summaryRead = 'bot:summary:read';
const clarify = '我没太确定你想调整哪项提醒，请明确要静默的对象或时长～你可以直接说「暂停超时提醒」「把杨杨的超时静音2小时」「恢复提醒」，或直接问我「今天谁有超时没回」。';
const denied = '当前账号无权执行此操作。';
const help = '我可以帮你处理这些事：\n1. 暂停/恢复超时提醒（如「测试中暂停超时播报」「暂停2小时」「把杨杨静音到今天结束」「恢复提醒」，不影响新客进线和日报）\n2. 查状态与今日数据（如「现在提醒开着吗」「今天谁有超时没回」「今日销售汇总」）\n3. 引用超时卡片回复「我已回复」直接确认首响/跟进。';
const normalize = value => typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase() : '';

export function createFeishuBotActions({ storage, mutes, events, accounts, load, gradeOf, getLead, firstResponse, followupResponse, notices,
  readConfig, editable, now, dateFor, timezone, daily = null, collection = null }) {
  const directory = accounts.directory;
  const teamsFor = id => id ? directory.access(id).teamIds ?? [] : [];
  const inTenant = (person, tenant) => person?.status === 'active' && person.feishu_tenant === tenant;
  function actorFor(person, tenant) {
    return inTenant(person, tenant) ? actorContext(person.id, accounts.rolesFor(person), null, {
      tenantId: tenant, teamIds: teamsFor(person.id), teamsFor,
    }) : null;
  }
  function activeLead(lead, tenant) {
    return Boolean(lead?.owner?.id && (!lead.tenantKey || lead.tenantKey === tenant) &&
      !lead.wecom?.removed && !customerLifecycle(lead).isClosed && inTenant(directory.get(lead.owner.id), tenant));
  }
  function muteAllowed(actor, target, ownerId) {
    if (target.layer === 'tenant' && target.scope === 'global') return can(actor, globalMute);
    if (!can(actor, scopedMute)) return false;
    if (can(actor, globalMute)) return true;
    if (target.layer !== 'team') return false;
    return target.scope === 'global' ? actor.teamIds.includes(target.targetKey) :
      teamsFor(ownerId).some(team => actor.teamIds.includes(team));
  }
  function targetFor(intent, actor, config, text) {
    if (intent.scope === 'global') return { tenant: config.tenant, layer: 'tenant', scope: 'global', targetKey: '*', label: '全局' };
    const ref = normalize(intent.ref);
    if (!ref || !normalize(text).includes(ref)) return null;
    const people = intent.scope === 'owner';
    const candidates = people ? accounts.members().filter(row => inTenant(row, config.tenant)) : load().filter(row => activeLead(row, config.tenant));
    let matches = candidates.filter(row => [row.id, row.name].some(value => normalize(value) === ref));
    if (!matches.length && [...ref].length >= 2) {
      matches = candidates.filter(row => normalize(row.name).includes(ref));
    }
    if (matches.length !== 1) return null;
    const match = matches[0];
    const layer = can(actor, globalMute) ? 'tenant' : 'team';
    return { tenant: config.tenant, layer, scope: intent.scope, targetKey: match.id,
      ownerId: people ? match.id : match.owner.id, ownerFence: !people && layer === 'team' ? match.owner.id : '',
      label: `${people ? '负责人' : '客户'} ${String(match.name || match.id).slice(0, 80)}` };
  }
  function effectiveRows(actor, tenant) {
    if (!actor) return [];
    return mutes.list(tenant).filter(row => {
      if (row.scope === 'owner') return inTenant(directory.get(row.target_key), tenant) && canAccessOwner(actor, row.target_key, summaryRead);
      if (row.scope === 'global') {
        return row.layer === 'tenant' || can(actor, globalMute) || actor.teamIds.includes(row.target_key);
      }
      const lead = getLead(row.target_key);
      return activeLead(lead, tenant) && (!row.owner_fence || lead.owner.id === row.owner_fence) &&
        canAccessOwner(actor, lead.owner.id, summaryRead);
    });
  }
  function labelForMuteRow(row) {
    if (row.scope === 'global') return row.layer === 'team' ? '团队全局超时提醒' : '全公司超时提醒';
    if (row.scope === 'owner') return '负责人 · ' + String(directory.get(row.target_key)?.name || row.target_key).slice(0, 60);
    return '客户 · ' + String(getLead(row.target_key)?.name || row.target_key).slice(0, 60);
  }
  function viewMutes(actor) {
    const tenant = readConfig().tenant;
    const rows = actor === undefined ? mutes.list(tenant) : effectiveRows(actor, tenant);
    const active = rows.map(row => ({
      layer: row.layer, scope: row.scope, targetKey: row.target_key, ownerFence: row.owner_fence || null,
      targetLabel: labelForMuteRow(row),
      mutedAt: new Date(row.muted_at).toISOString(), mutedUntil: new Date(row.muted_until).toISOString(),
      mutedBy: row.muted_by, revision: row.revision,
    }));
    return { active, globalUntil: active.find(row => row.scope === 'global' && row.layer === 'tenant')?.mutedUntil ?? null };
  }
  const clock = at => new Intl.DateTimeFormat('zh-CN', { timeZone: timezone(), month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(at);
  function durationEnd(action, at) {
    const duration = action.untilEndOfDay ? dateFor.instant(shiftBusinessDate(dateFor(at), 1), '00:00') - at :
      (action.durationMinutes ?? 60) * 60000;
    return at + Math.min(86400000, Math.max(300000, duration));
  }
  function reply(event, action, outcome, text, kind = 'result') {
    events.audit(event.tenant_key, event.app_id, event.event_id, event.person_id, action, outcome);
    events.queueReply(event, kind, text);
    return outcome;
  }
  function applyMute(event, person, action, target, expectedRevision, commandAt) {
    const resume = action.intent === 'resume_timeout';
    const old = mutes.get(target);
    if (resume && (!old || old.ended_at !== null || (target.ownerFence && target.ownerFence !== old.owner_fence))) {
      if (expectedRevision !== undefined && expectedRevision !== (old?.revision ?? 0)) {
        return reply(event, action.intent, 'conflict', '静默状态已变化，请重新发起操作。');
      }
      return reply(event, action.intent, 'inactive', `${target.label}当前没有生效的这层静默。`);
    }
    const at = now();
    const args = { commandAt, sourceEventId: event.event_id, expectedRevision: expectedRevision ?? old?.revision ?? 0, at };
    const row = resume ? mutes.resume(target, args) :
      mutes.mute(target, { ...args, actorId: person.id, until: durationEnd(action, at) });
    if (!row) return reply(event, action.intent, 'conflict', '静默状态已变化，请重新发起操作。');
    const operator = String(person.name || person.id).slice(0, 80);
    const undo = target.scope === 'global' ? '随时 @我 说「恢复提醒」即可取消' :
      `随时 @我 说「恢复${target.label}的提醒」或发送「/恢复 ${target.scope === 'owner' ? '负责人' : '客户'} ${target.targetKey}」即可取消`;
    const scopeNote = target.scope === 'global'
      ? '全局首响与跟进超时提醒（新客进线、日报和采集通知照常播报）'
      : `${target.label}超时提醒（其他同事及进线播报不受影响）`;
    return reply(event, action.intent, 'applied', resume
      ? `收到，${operator}已恢复${target.label}超时提醒。接下来的新轮次将按规则正常播报，不会补发静默期间的旧积压。`
      : `收到，${operator}已静默${scopeNote}，将于 ${clock(row.muted_until)} 自动恢复；恢复后仅提醒新轮次。${undo}。`);
  }
  function timeoutAction(event, person, actor, cfg, intent, contextText = event.input) {
    if (!can(actor, intent.scope === 'global' ? globalMute : scopedMute)) return reply(event, intent.intent, 'denied', denied);
    if (intent.confidence < 0.75) return reply(event, intent.intent, 'clarify', clarify);
    const target = targetFor(intent, actor, cfg, contextText);
    if (!target) return reply(event, intent.intent, 'clarify', clarify);
    if (!muteAllowed(actor, target, target.ownerId)) return reply(event, intent.intent, 'denied', denied);
    if (intent.confidence >= 0.9 && (target.scope !== 'global' || !cfg.requireGlobalConfirmation)) {
      return applyMute(event, person, intent, target, undefined, event.created_at);
    }
    const token = randomBytes(12).toString('hex');
    const action = { intent: intent.intent, scope: intent.scope, durationMinutes: intent.durationMinutes,
      untilEndOfDay: intent.untilEndOfDay === true, ref: target.targetKey, layer: target.layer, ownerFence: target.ownerFence,
      enabledAt: cfg.enabledAt, commandAt: event.created_at };
    const verb = intent.intent === 'mute_timeout' ? `静默超时提醒${action.untilEndOfDay ? '至今日结束' : ' ' + (action.durationMinutes ?? 60) + ' 分钟'}` : '恢复超时提醒';
    events.audit(event.tenant_key, event.app_id, event.event_id, event.person_id, intent.intent, 'preview');
    const uuid = events.queueReply(event, 'preview',
      `准备为${target.label}${verb}。请在 5 分钟内在此会话${event.in_group ? ' @我' : ''}发送「确认 ${token}」。`);
    events.confirmPreview(event, { token, uuid, action, revision: mutes.get(target)?.revision ?? 0 });
    return 'preview';
  }
  function confirmToken(event, person, actor, cfg, token) {
    const entry = token && events.consumeConfirmation(event, token);
    if (!entry) return reply(event, 'confirm_token', 'invalid', '确认码无效、已使用或已过期，请重新发起操作。');
    const action = JSON.parse(entry.action);
    const target = targetFor(action, actor, cfg, action.ref);
    if (!target || action.enabledAt !== cfg.enabledAt || target.layer !== action.layer || target.ownerFence !== action.ownerFence ||
        !muteAllowed(actor, target, target.ownerId)) return reply(event, 'confirm_token', 'conflict', '操作范围或权限已变化，请重新发起操作。');
    return applyMute(event, person, action, target, entry.expected_revision, action.commandAt);
  }
  function confirmCard(event, person, actor, cfg) {
    const invalid = () => reply(event, 'confirm_reply', 'invalid', '请引用当前轮次的通知卡片，并使用该客户当前负责人的飞书账号。');
    if (!can(actor, 'bot:reply:confirm-own') || !event.parent_id || !quotedReplyPhrase(event.input)) return invalid();
    const row = notices.uniqueCardReceipt(event.parent_id);
    const legacyGroup = event.in_group && !row?.card_tenant && !row?.card_chat_id && row?.recipient === event.chat_id && validChatId(row.recipient);
    if (!row || row.card_app !== cfg.appId || row.owner_id !== person.id ||
        (!legacyGroup && (row.card_tenant !== cfg.tenant || row.card_chat_id !== event.chat_id)) ||
        (!groupTimeoutType(row.type) && row.type !== 'assigned')) return invalid();
    const lead = getLead(row.lead);
    if (!activeLead(lead, cfg.tenant) || !lead.wecom || lead.owner.id !== person.id ||
        wecomBindingStatus(person) !== 'verified' || !person.wecom_corp_id ||
        (cfg.corpId && person.wecom_corp_id !== cfg.corpId) ||
        (lead.wecom.corpId && person.wecom_corp_id !== lead.wecom.corpId)) return invalid();
    try {
      if (row.type.startsWith('followup-response-')) {
        if (!row.batch || !Number.isFinite(Date.parse(row.round_since))) return invalid();
        followupResponse.confirm(lead.id, person.id, row.batch, { expectedSince: row.round_since });
      } else {
        const assigned = row.type === 'assigned';
        if (!row.batch || (assigned && !lead.events?.some(item => item.id === row.batch &&
            item.type === 'import' && item.wecomNotice?.type === 'assigned'))) return invalid();
        firstResponse.confirm(lead.id, person.id, { fastClick: true, ...(assigned ? { intakeOnly: true } : { batch: row.batch }) });
      }
    } catch (error) {
      if (error instanceof RequestError && [404, 409].includes(error.status)) return invalid();
      throw error;
    }
    return reply(event, 'confirm_reply', 'applied', '已记录该轮次的回复确认。');
  }
  function readAction(event, actor, cfg, intent, contextText = event.input) {
    if (!can(actor, summaryRead)) return reply(event, intent.intent, 'denied', denied);
    if (intent.confidence < 0.75) return reply(event, intent.intent, 'clarify', '请说明要查看提醒状态还是今日汇总。');
    if (intent.intent === 'get_alert_status') {
      if (intent.scope === 'owner' || intent.scope === 'customer') {
        const target = targetFor(intent, actor, cfg, contextText);
        if (!target) return reply(event, intent.intent, 'clarify', clarify);
        if (!canAccessOwner(actor, target.ownerId, summaryRead)) return reply(event, intent.intent, 'denied', denied);
        const state = mutes.effective({ tenant: cfg.tenant, ownerId: target.ownerId,
          customerId: target.scope === 'customer' ? target.targetKey : '', teamIds: teamsFor(target.ownerId) });
        return reply(event, intent.intent, 'read', `${target.label}的超时提醒${state.muted ? '处于静默' : '未被静默'}。`);
      }
      const visible = viewMutes(actor);
      return reply(event, intent.intent, 'read', `你可查看的范围内有 ${visible.active.length} 条生效静默。` +
        (visible.globalUntil ? `全局静默将在 ${clock(Date.parse(visible.globalUntil))} 自动恢复。` : ''));
    }
    const date = dateFor(now());
    const leads = load().filter(lead => activeLead(lead, cfg.tenant) && canAccessOwner(actor, lead.owner.id, summaryRead));
    const ids = new Set(leads.map(lead => lead.id));
    const entered = leads.filter(lead => dateFor(lead.enteredAt) === date).length;
    const timeouts = notices.timeouts(date).filter(row => ids.has(row.lead) && canAccessOwner(actor, row.owner, summaryRead)).length;
    return reply(event, intent.intent, 'read', `${date} 销售汇总（按你的可见范围）\n新增客户 ${entered} 位，首响超时 ${timeouts} 次。`);
  }
  function qaFacts(person, cfg, inGroup) {
    const actor = actorFor(person, cfg.tenant);
    if (!actor || !can(actor, summaryRead)) return null;
    const date = dateFor(now());
    const yesterday = shiftBusinessDate(date, -1);
    const leads = load().filter(lead => activeLead(lead, cfg.tenant) && canAccessOwner(actor, lead.owner.id, summaryRead));
    const ids = new Set(leads.map(lead => lead.id));
    const enteredLeads = leads.filter(lead => dateFor(lead.enteredAt) === date).length;
    const timeoutRows = notices.timeouts(date).filter(row => ids.has(row.lead) && canAccessOwner(actor, row.owner, summaryRead));
    const byOwner = new Map();
    for (const row of timeoutRows) {
      const name = String(directory.get(row.owner)?.name || row.owner).slice(0, 40);
      byOwner.set(name, (byOwner.get(name) || 0) + 1);
    }
    const visibleMutes = viewMutes(actor);
    const focusLeads = leads.filter(lead => /^[SA]$/.test(gradeOf ? gradeOf(lead) : lead.grade || ''));
    const overdueFocus = focusLeads.filter(lead => lead.nextFollowUpAt && String(lead.nextFollowUpAt).slice(0, 10) < date);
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
        if (todayRep?.metrics) {
          const m = todayRep.metrics;
          funnel = {
            wechatAdded: m.wechatAdded ?? 0,
            communicationConfirmed: m.communicationConfirmed ?? 0,
            appointmentConfirmed: m.appointmentConfirmed ?? 0,
            diagnosisConfirmed: m.diagnosisConfirmed ?? 0,
            sales: m.sales ?? 0,
          };
        }
        const statusText = row => row.receipt?.mode === 'withdrawn' ? '已撤回'
          : row.syncState === 'synced' ? '已上传'
            : row.needsConfirmation ? '待确认'
              : row.hasBusiness ? '待上传' : '无业务';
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
      canGlobalMute: can(actor, globalMute),
      canScopedMute: can(actor, scopedMute),
      activeMutes: visibleMutes.active.slice(0, 10).map(row => ({
        scope: row.targetLabel, until: clock(Date.parse(row.mutedUntil)),
      })),
      today: {
        enteredLeads,
        timeoutCount: timeoutRows.length,
        timeoutsByOwner: [...byOwner.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([name, count]) => ({ name, count })),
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
  function decide(event, person, cfg, intent, aiReply = '', contextText = event.input) {
    const actor = actorFor(person, cfg.tenant);
    if (/^确认(?:\s|$)/u.test(event.input)) return confirmToken(event, person, actor, cfg, /^确认\s+([a-f0-9]{24})$/u.exec(event.input)?.[1]);
    if (intent.intent === 'confirm_reply') return confirmCard(event, person, actor, cfg);
    if (['mute_timeout', 'resume_timeout'].includes(intent.intent)) return timeoutAction(event, person, actor, cfg, intent, contextText);
    if (['get_alert_status', 'get_today_summary'].includes(intent.intent)) return readAction(event, actor, cfg, intent, contextText);
    if (intent.intent === 'unsupported') return reply(event, 'unsupported', 'ignored', '这条指令我无法执行哦。如果需要暂停/恢复超时提醒或查今日数据，直接告诉我即可。');
    if (aiReply && can(actor, summaryRead)) return reply(event, intent.intent, 'read', aiReply);
    return reply(event, intent.intent, 'read', intent.intent === 'clarify' ? clarify : help);
  }
  function unmute(body, actorId) {
    if (!editable()) throw new RequestError(409, '当前模式暂停静默操作');
    const cfg = readConfig();
    const actor = actorFor(actorId && directory.get(actorId), cfg.tenant);
    if (!can(actor, globalMute) && !can(actor, scopedMute)) throw new RequestError(403, denied);
    const { layer, scope, targetKey, all, revision } = body;
    if ((all === true && [layer, scope, targetKey, revision].some(value => value !== undefined)) ||
        (all !== true && (!muteLayers.includes(layer) || !muteScopes.includes(scope) || typeof targetKey !== 'string' ||
          !targetKey || targetKey.length > 128 || (layer === 'tenant' && scope === 'global' && targetKey !== '*'))) ||
        (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 1))) throw new RequestError(400, '请核对静默范围和版本');
    const updated = storage.transaction(() => {
      const at = now();
      const requested = { tenant: cfg.tenant, layer, scope, targetKey };
      const rows = all === true ? mutes.list(cfg.tenant, at) : [mutes.get(requested, at)].filter(Boolean);
      let count = 0;
      for (const row of rows) {
        const key = { tenant: cfg.tenant, layer: row.layer, scope: row.scope, targetKey: row.target_key, ownerFence: row.owner_fence };
        const ownerId = row.scope === 'owner' ? row.target_key : row.scope === 'customer' ? getLead(row.target_key)?.owner?.id : '';
        if (!muteAllowed(actor, key, ownerId) || (!can(actor, globalMute) && row.owner_fence && ownerId !== row.owner_fence)) {
          if (all !== true) throw new RequestError(403, denied);
          continue;
        }
        if (revision !== undefined && revision !== row.revision) throw new RequestError(409, '静默状态已变化，请刷新后重试');
        if (mutes.resume(key, { expectedRevision: row.revision, commandAt: at, at })) {
          count++;
          events.audit(cfg.tenant, cfg.appId || '', null, actorId, 'web_unmute', 'applied');
        }
      }
      if (all !== true && !rows.length && !muteAllowed(actor, requested, scope === 'owner' ? targetKey : getLead(targetKey)?.owner?.id)) {
        throw new RequestError(403, denied);
      }
      return count;
    });
    return { updated, mutes: viewMutes(actor) };
  }
  return { decide, unmute, viewMutes, qaFacts };
}
