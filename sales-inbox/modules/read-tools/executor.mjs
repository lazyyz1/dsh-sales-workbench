import { RequestError } from '../../core/request-error.mjs';
import { can } from '../../platform/authorization.mjs';
import { isBrainGrant } from '../brain/auth.mjs';
import { bossCohortEnabled } from '../merge/auto-filing-policy.mjs';
import { forbidden, resolveBossScope } from './scope.mjs';
import { runVerifiedSnapshot } from './snapshot.mjs';
import { envelope } from './coverage.mjs';
import { execute as summary } from './tools/summary.mjs';
import { execute as cohort } from './tools/cohort.mjs';
import { execute as focusCustomers } from './tools/focus-customers.mjs';
import { execute as workItems } from './tools/work-items.mjs';
import { project as projectSummary } from './projections/summary.mjs';
import { project as projectCohort } from './projections/cohort.mjs';
import { project as projectFocus } from './projections/focus-customers.mjs';
import { project as projectWorkItems } from './projections/work-items.mjs';

const implementations = new Map([
  ['sales.summary.v1', [summary, projectSummary]],
  ['sales.cohort.v1', [cohort, projectCohort]],
  ['sales.focusCustomers.v1', [focusCustomers, projectFocus]],
  ['sales.workItems.v1', [workItems, projectWorkItems]],
]);

export function executeReadTool(metadata, input) {
  const [execute, project] = implementations.get(metadata.id);
  const raw = execute(input);
  if (raw?.then) throw new RequestError(503);
  return envelope(metadata, input.context, project(raw, input.context, input.args));
}

// Cookie authority is independent of the mobile transport and its rollout.
// Only the source approval for company cohort data is shared across entries.
export async function runBossAllReadSnapshot({ actor, deps, tool, permission, args }, compute) {
  if (!isBrainGrant(actor, deps)) throw forbidden();
  const { storage, sourceEnv, now = Date.now } = deps;
  function scope(boss) {
    if (!can(boss.boardActor, permission) || boss.boardActor.scopeOf(permission) !== 'ALL') throw forbidden();
    const context = resolveBossScope({ boss, deps, tool, at:new Date(now()) });
    const cohortAllowed = bossCohortEnabled(sourceEnv, context.personId);
    if (tool === 'sales.cohort.v1' && !cohortAllowed) throw forbidden();
    return { ...context, cohortAllowed };
  }
  async function live() {
    const boss = await actor.reverify();
    return storage.read(db => storage.runOn(db, () => scope(boss)));
  }
  try {
    return await runVerifiedSnapshot({ deps, tool, args, live,
      inside:pre => ({ ...scope(actor.reverify({ snapshot:true })), asOf:pre.asOf }),
    }, compute);
  } catch (error) {
    if (error instanceof RequestError && [401, 403, 404].includes(error.status)) throw forbidden();
    throw error;
  }
}
