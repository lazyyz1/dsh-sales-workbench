import { RequestError } from '../../core/request-error.mjs';
import { readSnapshot } from '../mobile-api/shared.mjs';
import { authenticate } from './auth.mjs';
import { forbidden, resolveScope } from './scope.mjs';
import { entryEnabled, readToolsEnabled, toolEnabled } from './policy.mjs';
import { validateScopeArgs } from './schema.mjs';

const closed = () => new RequestError(404, '未开放');
function requireOutermost(db) {
  if (db.isTransaction) throw new RequestError(503, '无法独立核验授权');
}
function unchanged(pre, current) {
  if (current.scopeVersion !== pre.scopeVersion || current.businessDate !== pre.businessDate) throw forbidden();
}

// Do not reuse an enclosing transaction. Both live checks must see committed changes.
export async function runSnapshot({ request, tool, args, deps, audit }, compute) {
  const { sourceEnv, now = Date.now } = deps;
  const live = () => authenticate({ request, tool, args, deps, at: new Date(now()) });
  if (!entryEnabled(sourceEnv, tool)) throw closed();
  return runVerifiedSnapshot({ deps, tool, args, audit, live,
    inside:pre => resolveScope({ identity:pre.identity, desktop:pre.desktop, deps, tool, args, at:new Date(pre.asOf) }),
    beforeExit(pre) {
      if (!readToolsEnabled(sourceEnv, pre.personId) ||
          (tool && !toolEnabled(sourceEnv, pre.personId, tool, pre.scopeLevel))) throw closed();
    },
  }, compute);
}

export async function runVerifiedSnapshot({ deps, tool, args, audit, live, inside, beforeExit }, compute) {
  const { storage } = deps;
  storage.read(requireOutermost);
  const pre = await live();
  if (audit) {
    audit.personId = pre.personId;
    audit.scopeLevel = pre.scopeLevel;
  }
  validateScopeArgs(tool, args, pre);

  const result = storage.read(db => {
    requireOutermost(db);
    return storage.runOn(db, () => readSnapshot(storage, () => {
      const current = inside(pre);
      unchanged(pre, current);
      // Never hand the original ticket, parent session or unrestricted actor to a reader.
      const { identity, desktop, ...context } = current;
      const projected = compute({ db, context, args, deps });
      if (projected?.then) throw new RequestError(503, '只读计算必须同步完成');
      return projected;
    }));
  });

  beforeExit?.(pre);
  try {
    const post = await live();
    unchanged(pre, post);
  } catch (error) {
    if (error instanceof RequestError && [401, 403].includes(error.status)) throw forbidden();
    throw error;
  }
  return result;
}
