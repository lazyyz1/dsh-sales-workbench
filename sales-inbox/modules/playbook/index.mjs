import { ensurePlaybookSchema } from './schema.mjs';
import { createPlaybookWorker } from './worker.mjs';
import { readRestrictionPolicy } from '../sidebar/restricted-knowledge-sources.mjs';
import { playbookEnabled } from '../merge/auto-filing-policy.mjs';
import { selectMergedInternalGuidance } from './recall.mjs';

export * from './recall.mjs';
export * from './customer-signals.mjs';

export function createPlaybookService(options) {
  const {storage,sourceEnv,readKnowledgeTarget,now=Date.now}=options;
  const worker=createPlaybookWorker(options);
  function prepare() {
    if (storage.readOnly) return;
    const needed=playbookEnabled(sourceEnv) || storage.read(db=>db.prepare(
      "SELECT 1 FROM sqlite_schema WHERE name='sales_playbook_meta'").get());
    if (needed) storage.read(ensurePlaybookSchema);
  }
  function restrictionPolicy(tenantKey) {
    const target=readKnowledgeTarget?.();
    return readRestrictionPolicy(storage,target?.tenantKey ?? tenantKey,target);
  }
  return {...worker,prepare,restrictionPolicy,now,
    select:params=>storage.read(db=>selectMergedInternalGuidance({...params,db,sourceEnv,now:now()}))};
}
