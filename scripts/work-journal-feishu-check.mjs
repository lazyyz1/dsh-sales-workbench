import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { createFeishuApi } from '../sales-inbox/feishu-api.mjs';
import { createJournalFeishu } from '../company/shared/feishu-journal.mjs';
import { readWorkJournalTarget } from '../company/shared/work-journal-target.mjs';

const help = `用法：
  node scripts/work-journal-feishu-check.mjs --config /etc/dsh-sales/core.json
  node scripts/work-journal-feishu-check.mjs --config /etc/dsh-sales/core.json --apply --state /受限目录/work-journal-check.json

默认只验本地配置并显示计划，不发请求。--apply 需要持久化收据文件，复跑使用同一文件。
使用 core.json 的 feishuOAuth.appId 和 appSecretEnv（或 appSecret），以及
feishuTargets.workJournalVerification（enabled: true，purpose: "work-journal-verification"）。
验证环境需要独立 Wiki 空间内的专用节点和独立 Base 内的专用测试表。
飞书应用需要企业信息查询、Wiki 节点查询/创建、Docx 块读取/写入、多维表格字段读取和记录查询/创建/更新，
并被添加到测试 Wiki 或父节点和测试 Base。脚本只写合成记录，保留飞书产物供人工检查。
`;

async function main() {
  const { values } = parseArgs({ options: { config: { type: 'string' }, state: { type: 'string' },
    apply: { type: 'boolean' }, help: { type: 'boolean' } } });
  if (values.help) return console.log(help);
  if (!values.config || values.apply && !values.state) throw new Error(help);
  const config = JSON.parse(readFileSync(resolve(values.config), 'utf8').replace(/^\uFEFF/, ''));
  const targets = config.feishuTargets;
  const verification = targets?.workJournalVerification;
  if (verification?.purpose !== 'work-journal-verification' || Object.keys(verification.archive?.employeeParents ?? {}).length) {
    throw new Error('须声明专用验证目标，且不能映射生产员工目录');
  }
  const target = readWorkJournalTarget(targets, config.company?.tenantKey, 'workJournalVerification');
  const production = targets?.workJournal;
  if (!target || !production?.dailyTable?.base || !production.archive?.spaceId ||
      production.dailyTable.base === target.dailyTable.base || production.archive.spaceId === target.archive.spaceId) {
    throw new Error('请同时声明正式目标供比对。验证使用不同的 Wiki 空间和 Base。');
  }
  console.log(JSON.stringify({ 模式: values.apply ? '写入验证' : '预检配置', 租户: target.tenantKey,
    Wiki空间: target.archive.spaceId, 测试父节点: target.archive.parentNodeToken, 测试表: target.dailyTable.url,
    验证步骤: ['校验列类型', '创建一篇员工测试月文档', '写入两个日期分区和两行', '重写第一天并读回两天'] }, null, 2));
  if (!values.apply) return;
  const { appId, appSecretEnv, appSecret } = config.feishuOAuth ?? {};
  const secret = appSecretEnv ? process.env[appSecretEnv] : appSecret;
  if (!appId || !secret) throw new Error('未提供飞书应用凭据');

  const file = resolve(values.state);
  const binding = JSON.stringify(target);
  const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { binding, runId: randomUUID(), collections: {} };
  if (state.binding !== binding || !/^[a-f0-9-]{36}$/.test(state.runId)) throw new Error('收据文件与当前验证目标不一致');
  const save = () => {
    const temp = file + '.' + randomUUID() + '.partial';
    writeFileSync(temp, JSON.stringify(state), { flag: 'wx', mode: 0o600, flush: true });
    renameSync(temp, file);
  };
  if (!existsSync(file)) save();
  const receipts = { collection(name) {
    const rows = state.collections[name] ??= {};
    return { get: key => rows[key], set(key, value) { rows[key] = value; save(); } };
  } };
  const feishu = createJournalFeishu({ api: createFeishuApi({ appId, appSecret: secret }), target, receipts });
  await feishu.verifyTarget();
  const employee = { personId: '验证-' + state.runId, name: '工作记录验证员工' };
  const month = await feishu.ensureArchive(employee, '2020-01');
  const first = '2020-01-05', second = '2020-01-06';
  async function upsert(date, content, options) {
    const section = await feishu.upsertSection(month, date, content, options);
    const url = new URL(section.url);
    if (url.origin !== target.archive.origin || url.pathname !== '/wiki/' + month.nodeId || url.hash !== '#' + section.blockId) {
      throw new Error('日期分区链接格式不匹配');
    }
    const row = await feishu.upsertRow([target.tenantKey, date, employee.personId].join('|'), {
      日期: Date.parse(date + 'T00:00:00+08:00'), 人员: employee.name, 部门: '合成验证数据',
      核心产出: content, 明日计划: '', 业务摘要: '', 有效办公时长: null, 专注时长: null,
      工作详报: { text: '查看工作详报', link: section.url },
    }, options);
    return { url: section.url, recordId: row.recordId };
  }
  const initial = await upsert(first, '第一天 · 初版');
  const other = await upsert(second, '第二天 · 保持原内容');
  const updated = await upsert(first, '第一天 · 修订版');
  if (initial.recordId !== updated.recordId || initial.url !== updated.url || other.url === updated.url ||
      other.recordId === updated.recordId) throw new Error('同一天更新产生了新表行或新锚点');
  const readOnly = { beforeWrite() { throw new Error('最终读回不一致，需要重新核对'); } };
  await upsert(first, '第一天 · 修订版', readOnly);
  await upsert(second, '第二天 · 保持原内容', readOnly);
  console.log(JSON.stringify({ 已验证: true, 第一天: updated, 第二天: other, 人工验证: '请点击两个链接核对页面定位和角色权限' }, null, 2));
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
