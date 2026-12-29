import { currentBoss, readOnlyBoardActor, resolveBossBrainActor, resolveFeishuBossDmActor, resolveFeishuBossDirectiveActor } from './auth.mjs';
import { parseEmployeeAllowlist } from '../merge/auto-filing-policy.mjs';

export { resolveFeishuBossDmActor, resolveFeishuBossDirectiveActor };

export function resolveBossChannel(channel, input) {
  switch (channel) {
    case 'web_boss': return resolveBossBrainActor({ ...input, requireSwitch:'brain' });
    case 'daily_brief': return resolveDailyBriefBoss(input);
    case 'feishu_dm_readonly': return resolveFeishuBossDmActor(input);
    case 'feishu_directive': return resolveFeishuBossDirectiveActor(input);
    default: return null;
  }
}

function dailyBriefEmployees(env) {
  return env?.DSH_BOSS_DAILY_BRIEF_PUSH === '1'
    ? parseEmployeeAllowlist(env.DSH_BOSS_DAILY_BRIEF_PUSH_EMPLOYEES) : null;
}

export function resolveDailyBriefBoss(input) {
  const resolve = () => dailyBriefEmployees(input.sourceEnv)?.has(input.personId) ? currentBoss(input) : null;
  const grant = resolve();
  if (!grant) return null;
  const boardActor = readOnlyBoardActor(grant,() => {
    const live = resolve();
    if (!live || live.tenantKey !== grant.tenantKey || live.personId !== grant.personId ||
        live.salesEpoch !== grant.salesEpoch) throw new Error('CONTEXT');
    return grant.personId;
  });
  return boardActor && Object.freeze({ ...grant, boardActor });
}

export function listEligibleDailyBriefBosses(input, alreadyQueued = new Set()) {
  return [...(dailyBriefEmployees(input.sourceEnv) ?? [])]
    .filter(personId => !alreadyQueued.has(personId))
    .map(personId => resolveDailyBriefBoss({ ...input, personId })).filter(Boolean);
}
