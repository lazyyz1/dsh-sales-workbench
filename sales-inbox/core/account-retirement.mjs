import { createHmac, randomBytes } from 'node:crypto';
import { accountImpact } from './account-impact.mjs';
import { followupPool } from '../followup-pool.mjs';
import { pendingTakeover } from '../wecom-takeovers.mjs';
import { RequestError } from './request-error.mjs';
import { directoryKey, deletionEvidence } from './wecom-directory-sync.mjs';

const secret = randomBytes(32);
const conflict = message => new RequestError(409, message);
const lifetime = 5 * 60_000;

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
    const { counts, proof } = accountImpact(db, target, rows, tenantKey, pool(storage), now(), 'retire');
    const view = { employeeId, corpId, userId, reason, ...counts, expiresAt };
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
