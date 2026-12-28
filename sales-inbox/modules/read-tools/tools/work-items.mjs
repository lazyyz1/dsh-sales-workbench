import { cohortCategoryAllowed } from '../policy.mjs';

export function execute({ db, context, args, deps }) {
  return { status: 'unavailable',
    cohortAllowed: cohortCategoryAllowed(deps.sourceEnv, context.personId, context.scopeLevel) };
}
