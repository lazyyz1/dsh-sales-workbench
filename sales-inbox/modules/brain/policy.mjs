import { createHash } from 'node:crypto';
import { parseEmployeeAllowlist } from '../merge/auto-filing-policy.mjs';

function employees(env, key) {
  return env?.[key] === '1' ? parseEmployeeAllowlist(env[key + '_EMPLOYEES']) : null;
}

export const bossBrainEntryEnabled = env => Boolean(employees(env, 'DSH_BOSS_BRAIN'));
export const feishuBossBrainEntryEnabled = env => Boolean(employees(env, 'DSH_FEISHU_BOSS_BRAIN'));
export const feishuBossBrainEnabled = (env, personId) => employees(env, 'DSH_FEISHU_BOSS_BRAIN')?.has(personId) === true;
export const bossDirectivesEntryEnabled = env => Boolean(employees(env, 'DSH_BOSS_DIRECTIVES'));
export const bossBrainEnabled = (env, personId) => employees(env, 'DSH_BOSS_BRAIN')?.has(personId) === true;
export const bossDirectivesEnabled = (env, personId) => employees(env, 'DSH_BOSS_DIRECTIVES')?.has(personId) === true;
export const feishuBossDirectivesEntryEnabled = env => env?.DSH_FEISHU_BOSS_DIRECTIVES === '1' &&
  feishuBossBrainEntryEnabled(env) && bossDirectivesEntryEnabled(env);
export const feishuBossDirectivesEnabled = (env, personId) => env?.DSH_FEISHU_BOSS_DIRECTIVES === '1' &&
  feishuBossBrainEnabled(env, personId) && bossDirectivesEnabled(env, personId);

export function brainSwitchHash(env) {
  return createHash('sha256').update(JSON.stringify([
    env.DSH_BOSS_BRAIN, env.DSH_BOSS_BRAIN_EMPLOYEES,
    env.DSH_FEISHU_BOSS_BRAIN, env.DSH_FEISHU_BOSS_BRAIN_EMPLOYEES,
    env.DSH_BOSS_DIRECTIVES, env.DSH_BOSS_DIRECTIVES_EMPLOYEES,
    // Preserve outstanding Wave 2 leases when the new switch is absent.
    ...(env.DSH_FEISHU_BOSS_DIRECTIVES === undefined ? [] : [env.DSH_FEISHU_BOSS_DIRECTIVES]),
  ])).digest('hex');
}
