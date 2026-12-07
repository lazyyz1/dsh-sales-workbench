/**
 * 公司模块通过下列服务工作。租户、员工和任职批次由身份服务提供。
 *
 * identity.resolveSession(request) -> { tenantId, personId, employmentEpoch } | null
 * identity.getEmployee(tenantId, personId) -> 员工或 null，含 active、departmentIds、employmentEpoch
 * identity.listActive(tenantId) -> 在职员工
 * identity.getAccess(employee) -> { role, departmentIds }
 * identity.onEmploymentRevoked(listener) -> 取消订阅函数
 *
 * store.transaction(work) -> 同步事务。store.collection(name) -> { get, set, entries }
 * receipts.collection(name) -> 同一事务内的持久化收据、写入意图和远端 ID
 * clock.now(), clock.date(at), clock.at(date, time), clock.cutoff(), clock.timezone()
 * scheduler.register({ id, interval, run }) -> 加入宿主的单实例任务调度
 *
 * feishu.verifyTarget() -> 校验远端租户与表结构
 * feishu.ensureArchive(employee, month, { beforeWrite }) -> 文档及知识库节点
 * feishu.upsertSection(archive, date, content, { beforeWrite }) -> 日期块和深链接
 * feishu.upsertRow(syncKey, fields, { beforeWrite }) -> 已读回的行收据
 * ai.generateStructured({ purpose, system, input, deadlineMs, validate }) -> 校验过的对象或 null
 *
 * 阶段 3 的视觉能力预留为采集侧 summarizeFrame({ image, signal })。
 * 公司日报模块只接收结构化文字，视觉输入与文本生成接口独立。
 */
export class CompanyError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function createEmploymentEvents() {
  const listeners = new Set();
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    revoke(event) {
      for (const listener of listeners) listener(event);
    },
  };
}
