import { createHmac, randomBytes } from 'node:crypto';
import { customerLifecycle } from '../customer-lifecycle.mjs';
import { followupPool } from '../followup-pool.mjs';
import { pendingTakeover } from '../wecom-takeovers.mjs';
import { RequestError } from './request-error.mjs';
import { directoryKey, deletionEvidence } from './wecom-directory-sync.mjs';

const secret = randomBytes(32);
const conflict = message => new RequestError(409, message);
const lifetime = 5 * 60_000;

function impact(db, binding, tenant, inPool, now) {
  const { employee_id, corp_id, user_id, id } = binding;
  let legacyPlans = 0;
  const refs = db.prepare(`SELECT id,version,body FROM customers WHERE owner_id=?
    AND (body->>'$.tenantKey' IS NULL OR body->>'$.tenantKey'=?)
    AND body->>'$.wecom.corpId'=? AND body->>'$.wecom.memberId'=? ORDER BY id`)
    .all(employee_id, tenant, corp_id, user_id)
    .map(row => {
      const lead = JSON.parse(row.body);
      const { activePlan } = customerLifecycle(lead);
      if (activePlan.nextAt || activePlan.nextStep) legacyPlans++;
      return [row.id, row.version, inPool(lead)];
    });
  const activeCustomers = refs.filter(row => row[2]).length;
  const ids = JSON.stringify(refs.map(row => row[0]));
  const has = table => db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table);
  // OR on a single row set counts each turn once, including PC turns without a binding.
  const turns = !has('coach_chat_turns') ? [] : db.prepare(`SELECT id,
    (person_id=? AND binding_id IS ?) AS removed FROM coach_chat_turns
    WHERE (person_id=? AND binding_id=?) OR customer_id IN (SELECT value FROM json_each(?)) ORDER BY id`)
    .all(employee_id, id, employee_id, id, ids);
  const batches = new Set();
  for (const [table, condition] of [['screenshot_jobs', "state IN ('queued','running')"],
    ['pending_screenshot_batches', 'confirmed_at IS NULL AND expires_at>?']]) {
    if (!has(table)) continue;
    const rows = db.prepare(`SELECT batch_id FROM ${table} WHERE tenant_key=? AND corp_id=?
      AND ((person_id=? AND binding_id=?) OR customer_id IN (SELECT value FROM json_each(?))) AND ${condition}`)
      .all(tenant, corp_id, employee_id, String(id), ids, ...(table === 'screenshot_jobs' ? [] : [now]));
    for (const row of rows) batches.add(row.batch_id);
  }
  const plans = db.prepare(`SELECT d.key,d.version,p.key AS ordinal FROM json_each(?) c JOIN documents d
    ON d.namespace='a-followup-plans-v1' AND d.key=json_array(?,?,c.value), json_each(d.body) p
    WHERE p.value->>'$.state' IN ('open','retry') ORDER BY d.key,p.key`).all(ids,tenant,corp_id);
  const archives = db.prepare(`SELECT key,version FROM documents WHERE namespace='customer-followup-bindings'
    AND substr(key,1,instr(key,'|')-1) IN (SELECT value FROM json_each(?)) ORDER BY key`).all(ids);
  return { proof: [refs, turns, [...batches].sort(), plans, archives],
    counts: { activeCustomers, historicalHold: refs.length - activeCustomers,
      coachTurns: turns.length, removedCoachTurns: turns.filter(t => t.removed).length,
      pendingScreenshots: batches.size, openPlans: plans.length + legacyPlans, archives: archives.length } };
}

export function createAccountRetirement({ storage, directory, tenant, corp, authorize,
  env = process.env, now = Date.now, pool = followupPool, deletion = binding => deletionEvidence(storage,binding) }) {
  const enabled = () => env.DSH_SALES_WECOM_ACCOUNT_RETIRE === '1';
  function scope(db, actorId, input, expiresAt) {
    if (!enabled()) throw new RequestError(404, '工作号退役未启用');
    const { employeeId, userId, corpId, reason } = input;
    const tenantKey = tenant();
    const actor = directory.get(actorId);
    if (!tenantKey || !corpId || corpId !== corp() || actor?.status !== 'active' || actor.sales_removed ||
        actor.feishu_tenant !== tenantKey || authorize(actorId) !== 'admin')
      throw new RequestError(403, '仅本公司销售超级管理员可退役工作号');
    if (!employeeId || typeof employeeId !== 'string' || !userId || typeof userId !== 'string' ||
        !['confirmed_deleted','voluntary_deprecated'].includes(reason))
      throw new RequestError(400, '请明确选择员工、工作号和退役原因');
    const employee = directory.get(employeeId);
    if (employee?.status !== 'active' || employee.feishu_tenant !== tenantKey || employee.sales_removed)
      throw conflict('员工状态已变化，请核对离职交接');
    const rows = db.prepare(`SELECT * FROM employee_wecom_accounts WHERE employee_id=? AND status='active'
      ORDER BY is_primary DESC,id DESC`).all(employeeId);
    const target = rows.find(row => row.corp_id === corpId && row.user_id === userId);
    if (!target || pendingTakeover(storage, corpId, userId)) throw conflict('工作号已变化或正在交接');
    const key = directoryKey(tenantKey,corpId,userId);
    const observation = storage.doc('wecom-directory-state').get(key);
    const proofOfDeletion = reason === 'confirmed_deleted' ? deletion(target) : null;
    if (reason === 'confirmed_deleted' && !proofOfDeletion) throw conflict('没有本次绑定的企微删除回执，不能按已注销退役');
    const note = typeof input.note === 'string' ? input.note.trim() : '';
    if (!note || note.length > 200) throw new RequestError(400, '请填写核实依据，最多 200 字');
    const evidence = proofOfDeletion ? { source:'delete_user', ...proofOfDeletion, note }
      : { source:'admin_decision', note };
    const remaining = rows.filter(row => row !== target);
    const primary = target.is_primary ? remaining.find(row => row.binding_status === 'verified') || remaining[0]
      : remaining.find(row => row.is_primary);
    const { counts, proof } = impact(db, target, tenantKey, pool(storage), now());
    const view = { employeeId, corpId, userId, reason, ...counts, expiresAt, lastAccount: !remaining.length,
      primary: primary ? { corpId:primary.corp_id, userId:primary.user_id, name:primary.name,
        verified:primary.binding_status === 'verified' } : null };
    const signature = createHmac('sha256', secret).update(JSON.stringify([tenantKey, actorId, actor.sales_epoch,
      employee.sales_epoch, rows, view, evidence, observation, proof])).digest('hex');
    return { view, evidence, bindingId:target.id, primary:Boolean(target.is_primary), tenantKey, preview: expiresAt + '.' + signature };
  }

  function preview(actorId, input) {
    const result = storage.read(db => scope(db, actorId, input, now() + lifetime));
    return { ...result.view, preview:result.preview };
  }

  function confirm(actorId, input) {
    return storage.transaction(() => storage.read(db => {
      const expiresAt = Number(String(input.preview).split('.')[0]);
      if (!Number.isSafeInteger(expiresAt) || expiresAt <= now()) throw conflict('请重新预览退役影响');
      const { view, evidence, bindingId, primary, tenantKey, preview } = scope(db, actorId, input, expiresAt);
      if (expiresAt <= now() || preview !== input.preview) throw conflict('退役范围已变化，请重新预览');
      if (view.pendingScreenshots) throw conflict('请先处理在途或待确认截图');
      if (view.removedCoachTurns && input.acceptCoachLoss !== true) throw conflict('请确认不可恢复的军师记录清理');
      if (view.lastAccount && input.acceptLastAccount !== true) throw conflict('请确认末号退役后将无法继续接待');
      directory.retireBinding(db, view.employeeId, { corpId:view.corpId, userId:view.userId, bindingId, primary }, actorId, view.reason);
      const retiredAt = new Date(now()).toISOString();
      storage.doc('wecom-account-retirements').set(JSON.stringify([tenantKey,bindingId]),
        { ...view, tenantKey, actorId, evidence, bindingId, retiredAt });
      return { ok:true, bindingId, retiredAt };
    }));
  }
  return { preview, confirm, enabled };
}
